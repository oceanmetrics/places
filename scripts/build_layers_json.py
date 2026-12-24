#!/usr/bin/env python3
"""build layers.json, the manifest the apps read (CalCOFI explore spatial_layers, atlas boot.json units).

merges two sources of truth, local staged builds win over published ones.
  (a) catalog/staging/*/collection.json   (fresh, not yet published builds)
  (b) <base>/catalog.json -> each child collection.json, plus versions.json for the current version
a collection is a map layer when it carries a PMTiles asset (`kind: "vector"`) or a `gazetteer:raster` tile source
(`kind: "raster"`: a reference layer drawn from its publisher's own tile service, e.g. Marine Regions' WMTS, with no
parquet or PMTiles of ours; `raster` = {tiles, tile_size, minzoom, maxzoom, link, feature_url, info_url, info_id}: `info_url` (a WMS GetFeatureInfo
template taking `{bbox}`) names the place under a click, `info_id` is its response field; `feature_url` fetches one
place's boundary from the publisher, with the index row's `{source_id}`) or a `gazetteer:display` block (`kind: "derived"`:
pieces computed from a reference collection, with no tiles of their own; `display` = {via, id_from}: draw the PMTiles of
the collection `via` and show each place in that layer's feature whose place_id is the place's `source_id`, which holds the
`id_from` column's value, e.g. `fao_high_seas` place FAOHS:21 had source_id FAO:21 and was drawn by `fao_major_areas` until
2026-12-22, when it became a `download: false` vector layer with PMTiles of its own; no layer is `derived` since).
either source may be absent. every row has `source_link` ({href, title}: the source gazetteer or publisher page apps link back to).

URLs: every layer's `pmtiles` is CANONICAL, on the storage host (`base`, https://storage.oceanmetrics.io/gazetteer/).
since the storage cutover of 2026-10-23 that host is the om-gazetteer Worker over R2 with no redirect, so `base_direct`
(the redirect-free host apps MAY rewrite a `pmtiles` URL onto by replacing the `base` prefix) is the storage host too;
until then it was the bucket's path-style S3 host, behind Caddy's 302. the manifest itself is published at <base>index/layers.json (the client falls back to
<base>layers.json).

status and versions (all null when unknown, so an older collection still makes a valid row):
  status / status_history  the layer-level status ({value, date, source, note}) and its ascending events, from the
                           collection's `gazetteer:status` / `gazetteer:status_history` (the source YAML's `layer_status`)
  status_label             "rescinded 2025-07-30": status value ('_' -> ' ') then its date; apps show `title (status_label)`
  created                  date of the collection's FIRST published version (<slug>/versions.json versions[0].created)
  updated                  the current build's timestamp (collection.json `updated`)
  source_date              latest upstream data edit date across the collection's sources (provenance data_last_edit)
  parquet / parquet_sha256 absolute URL of places.parquet and its sha256 at `version` (the ledger entry for that version,
                           else the collection's own file:checksum); consumers pin `version` + `parquet_sha256`
  h3                       absolute URL of <slug>/h3/membership.json, the place x H3 membership (res 1-7, share of each
                           cell inside; scripts/build_h3_membership.py), only while it was built from this row's
                           parquet_sha256; else null. a row has h3 exactly when it is a vector polygon layer whose
                           membership is current (platform packages/catalog/schemas/places-layers.schema.json)
  download                 only on a row whose collection is `download: false` (then always `false`): an ordinary
                           `kind: "vector"` row (pmtiles, parquet, h3) that apps read in code but must not offer as
                           files: no link to `pmtiles` or `parquet` in a page, a menu or a credit; show the
                           `source_link` and say the files come from the publisher (web/src/lib/downloads.ts `offersFiles`).
                           Absent = files offered. e.g. the Marine Regions `mr_*` since 2026-12-20
  access                   "public" or "unlisted", the collection's `gazetteer:access` (the source YAML's `access`,
                           default public). an unlisted layer is in the manifest, so a link to it works, but apps
                           leave it out of lists unless asked (client: layers({ includeUnlisted: true })) and
                           build_index.py leaves its places out of search
  series                   the id of the place series the layer is in (sources/series.yml), null for none

a collection retired in sources/retired.yml (gazetteer/retire.py: `places`, superseded by noaa_sanctuaries on 2026-12-21)
has no row, whatever the catalog links: the apps then read its slug as its successor's (@oceanmetrics/places/alias).

series and sets (sources/series.yml, gazetteer/series.py), at the top of the manifest beside `layers`:
  series  [{id, title, layers, note}]   the kinds of place a picker offers (national marine sanctuaries, EEZs ...), in
                                        order; `layers` only those in this manifest, a series with none left out
  sets    [{id, title, groups, note}]   named lists of layers offered as one choice (`set:<id>`), the indicators viewer's
                                        place_sets shape; a set is written only while the manifest holds all its groups

  python scripts/build_layers_json.py [--out catalog/staging/layers.json] [--h3 catalog/h3] [--no-remote] [--no-local]
"""
from __future__ import annotations

import argparse
import html
import json
import re
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from gazetteer import store  # noqa: E402
from gazetteer.dedup import search_rank  # noqa: E402
from gazetteer.legacy import legacy_title  # noqa: E402
from gazetteer.retire import RETIRED_FILE, drop_retired, load_retired  # noqa: E402
from gazetteer.series import load_series, manifest_series, manifest_sets, series_of  # noqa: E402

BASE = "https://storage.oceanmetrics.io/gazetteer/"
# the redirect-free host written as `base_direct`: the storage host itself since the cutover of 2026-10-23 (was path-style S3)
BASE_DIRECT = BASE
SCHEMA = 1          # additive keys keep it (2026-12-20: `series`, `sets` and row `series`; places-layers schema v1.2.0)
SERIES_FILE = ROOT / "sources" / "series.yml"

# default paint per geometry kind (MapLibre paint properties), overridden by a collection's styles/default.json ----
PAINT = {
  "polygon": {
    "fill": {"fill-color": "#e08a1e", "fill-opacity": 0.45},
    "line": {"line-color": "#a85f00", "line-width": 1},
  },
  "line": {
    "line": {"line-color": "#a85f00", "line-width": 1.5},
  },
  "point": {
    "circle": {"circle-color": "#e08a1e", "circle-radius": 4, "circle-stroke-color": "#ffffff", "circle-stroke-width": 1},
  },
  "raster": {
    "raster": {"raster-opacity": 0.8},
  },
}
LICENSE_URLS = {
  "CC-BY-4.0": "https://creativecommons.org/licenses/by/4.0/",
  "CC-BY-SA-4.0": "https://creativecommons.org/licenses/by-sa/4.0/",
  "CC0-1.0": "https://creativecommons.org/publicdomain/zero/1.0/",
  "CC-PDDC": "https://www.usa.gov/publicdomain/label/1.0/",
}


# helpers ----
def geom_kind(geom_type: str | list | None) -> str:
  """point | line | polygon, or `mixed` for a collection holding several kinds (geoparquet:geometry_type is then a list)."""
  kinds = {geom_kind(g) for g in geom_type} if isinstance(geom_type, (list, tuple)) else None
  if kinds is not None:
    return kinds.pop() if len(kinds) == 1 else "mixed" if kinds else "polygon"
  g = (geom_type or "").lower()
  return "point" if "point" in g else "line" if "line" in g else "polygon"


def pmtiles_url(slug: str, base: str = BASE) -> str:
  return f"{base.rstrip('/')}/{slug}/places.pmtiles"


def parquet_asset(coll: dict) -> dict | None:
  """the collection's places.parquet asset (the `places` key, else the first parquet data asset)."""
  assets = coll.get("assets") or {}
  if (assets.get("places") or {}).get("type") == "application/vnd.apache.parquet":
    return assets["places"]
  return next((a for a in assets.values() if a.get("type") == "application/vnd.apache.parquet"
               and str(a.get("href", "")).endswith("places.parquet")), None)


def layer_bbox(coll: dict) -> list[float] | None:
  """the collection extent for fitting a map: a crossing extent (west > east, RFC 7946) is UNWRAPPED, east + 360, so
  [177.8, s, -64.5, n] becomes [177.8, s, 295.5, n]; the same convention as the index bbox."""
  b = (((coll.get("extent") or {}).get("spatial") or {}).get("bbox") or [None])[0]
  if not b:
    return None
  return [b[0], b[1], b[2] + 360, b[3]] if b[0] > b[2] else b


def status_label(status: dict | None) -> str | None:
  """'rescinded 2025-07-30': the value with '_' as space, then the date; None without a status."""
  if not status or not status.get("value"):
    return None
  return " ".join(x for x in (str(status["value"]).replace("_", " "), str(status.get("date") or "")) if x)


def created_date(ledger: dict | None) -> str | None:
  """ISO date of the first published version in a collection's versions.json ledger."""
  vs = (ledger or {}).get("versions") or []
  if not vs:
    return None
  return str(vs[0].get("created") or "")[:10] or None


def parquet_sha256(coll: dict, version: str | None, ledger: dict | None) -> str | None:
  """sha256 (hex) of places.parquet at `version`: the ledger's entry for that version, else the collection's
  file:checksum (a sha2-256 multihash, '1220' + hex)."""
  for v in (ledger or {}).get("versions") or []:
    if version and v.get("version") == version:
      sha = ((v.get("assets") or {}).get("places.parquet") or {}).get("sha256")
      if sha:
        return sha
  mh = str((parquet_asset(coll) or {}).get("file:checksum") or "")
  return mh[4:] if mh.startswith("1220") and len(mh) == 68 else None


def source_date(coll: dict) -> str | None:
  """latest upstream data edit date (ISO date) across the provenance sources; None when no source serves one."""
  days = [str(s.get("data_last_edit"))[:10] for s in (coll.get("gazetteer:provenance") or {}).get("sources") or []
          if s.get("data_last_edit")]
  return max(days) if days else None


def raster_source(coll: dict) -> dict | None:
  """a reference collection's tile source (`gazetteer:raster`), normalised: {tiles, tile_size, minzoom, maxzoom, link}."""
  r = coll.get("gazetteer:raster")
  if not r or not r.get("tiles"):
    return None
  tiles = r["tiles"] if isinstance(r["tiles"], list) else [r["tiles"]]
  return {"tiles": tiles, "tile_size": r.get("tile_size", 256), "minzoom": r.get("minzoom", 0),
          "maxzoom": r.get("maxzoom", 22), "link": r.get("link"), "feature_url": r.get("feature_url"),
          "info_url": r.get("info_url"), "info_id": r.get("info_id")}


def source_link(coll: dict) -> dict | None:
  """the source gazetteer or publisher page to link back to: {href, title}. `gazetteer:source_link` (written since
  2026-10-19), else the collection's 'Upstream publisher page' link titled by its first producer."""
  sl = coll.get("gazetteer:source_link") or {}
  if sl.get("href"):
    return {"href": sl["href"], "title": sl.get("title") or sl["href"]}
  href = next((l["href"] for l in coll.get("links") or [] if l.get("rel") == "via"
               and l.get("title") == "Upstream publisher page" and l.get("href")), None)
  if not href:
    return None
  title = next((p["name"] for p in providers_of(coll) if "producer" in p.get("roles", [])), None)
  return {"href": href, "title": title or href}


def display_source(coll: dict) -> dict | None:
  """a derived reference collection's `gazetteer:display` ({via, id_from}): drawn by another collection's tiles."""
  d = coll.get("gazetteer:display")
  return {"via": d["via"], "id_from": d["id_from"]} if isinstance(d, dict) and d.get("via") and d.get("id_from") else None


def is_map_layer(coll: dict) -> bool:
  return has_pmtiles(coll) or raster_source(coll) is not None or display_source(coll) is not None


def has_pmtiles(coll: dict) -> bool:
  if any(a.get("type") == "application/vnd.pmtiles" for a in (coll.get("assets") or {}).values()):
    return True
  return any(l.get("rel") == "pmtiles" for l in coll.get("links") or [])


def squash(s: str | None) -> str:
  return " ".join((s or "").split())


def default_paint(kind: str, style: dict | None = None) -> dict:
  """per-geometry defaults, with the paint of any fill/line/circle layer in the collection's default style on top."""
  kinds = ["polygon", "line", "point"] if kind == "mixed" else [kind]
  paint = {k: dict(v) for knd in kinds for k, v in PAINT[knd].items()}
  if kind == "mixed":  # one entry per drawn layer type; the polygon outline wins over the line default
    paint["line"] = dict(PAINT["polygon"]["line"])
  for lyr in (style or {}).get("layers", []):
    t = lyr.get("type")
    if t in ("fill", "line", "circle", "raster") and isinstance(lyr.get("paint"), dict):
      paint.setdefault(t, {}).update(lyr["paint"])
  return paint


def providers_of(coll: dict) -> list[dict]:
  return [p for p in coll.get("providers") or [] if p.get("name")]


def attribution_text(coll: dict) -> str:
  txt = squash(coll.get("gazetteer:attribution"))
  if txt:
    return txt
  names = [p["name"] for p in providers_of(coll) if "producer" in p.get("roles", []) or "licensor" in p.get("roles", [])]
  names = list(dict.fromkeys(names))
  return (", ".join(names) + ". " if names else "") + "Processed by Ocean Metrics."


def attribution_html(coll: dict) -> str:
  """the attribution line as safe HTML, each provider name found in the text linked to its url."""
  txt = html.escape(attribution_text(coll), quote=False)
  for p in sorted(providers_of(coll), key=lambda p: -len(p["name"])):
    if not p.get("url"):
      continue
    name = html.escape(p["name"], quote=False)
    if name in txt and f">{name}<" not in txt:
      txt = txt.replace(name, f'<a href="{html.escape(p["url"], quote=True)}">{name}</a>', 1)
  return txt


def license_url(coll: dict) -> str | None:
  for l in coll.get("links") or []:
    if l.get("rel") == "license" and l.get("href"):
      return l["href"]
  return LICENSE_URLS.get(coll.get("license") or "")


def citation(coll: dict, slug: str, version: str | None, updated: str | None, base: str) -> str:
  if coll.get("citation"):
    return squash(coll["citation"])
  year = (updated or "")[:4] or str(datetime.now(timezone.utc).year)
  v = f", v{version}" if version else ""
  return f"{attribution_text(coll)} {legacy_title(slug, coll.get('title')) or slug}{v}. Ocean Metrics gazetteer, {year}. {base.rstrip('/')}/{slug}/"


def layer_row(coll: dict, style: dict | None = None, version: str | None = None, base: str = BASE,
              ledger: dict | None = None) -> dict:
  """the manifest row for one STAC collection (pure: no I/O). `ledger` is the collection's versions.json."""
  slug = coll["id"]
  geom_type = coll.get("geoparquet:geometry_type") or "MultiPolygon"
  n = coll.get("geoparquet:feature_count", coll.get("table:row_count"))
  ver = coll.get("version") or (coll.get("gazetteer:provenance") or {}).get("version") or version
  layers = coll.get("pmtiles:layers") or []
  updated = coll.get("updated")
  status = coll.get("gazetteer:status") or None
  raster = raster_source(coll)
  display = None if raster else display_source(coll)
  return {
    "slug"            : slug,
    "title"           : legacy_title(slug, coll.get("title")) or slug,
    "collection"      : slug,
    "kind"            : "raster" if raster else "derived" if display else "vector",
    "raster"          : raster,
    "display"         : display,
    "pmtiles"         : None if raster or display else pmtiles_url(slug, base),
    "source_layer"    : None if raster or display else layers[0] if layers else slug,
    "geom_type"       : geom_type if isinstance(geom_type, str) else geom_type[0] if len(geom_type) == 1 else "Mixed",
    "n"               : n,
    "updated"         : updated,
    "version"         : ver,
    "paint"           : default_paint("raster" if raster else geom_kind(geom_type), style),
    "authority"       : coll.get("gazetteer:authority"),
    "place_type"      : coll.get("gazetteer:place_type"),
    "bbox"            : layer_bbox(coll),
    "attribution"     : attribution_text(coll),
    "attribution_html": attribution_html(coll),
    "license"         : coll.get("license"),
    "license_url"     : license_url(coll),
    "citation"        : citation(coll, slug, ver, updated, base),
    "source_link"     : source_link(coll),
    "status"          : status,
    "status_history"  : coll.get("gazetteer:status_history") or None,
    "status_label"    : status_label(status),
    "search_rank"     : search_rank(slug),
    "series"          : None,                 # attach_series: the place series (sources/series.yml) the layer is in
    "created"         : created_date(ledger),
    "source_date"     : source_date(coll),
    "parquet"         : f"{base.rstrip('/')}/{slug}/places.parquet" if parquet_asset(coll) else None,
    "parquet_sha256"  : parquet_sha256(coll, ver, ledger) if parquet_asset(coll) else None,
    "h3"              : None,
    "access"          : coll.get("gazetteer:access") or "public",
    # `download: false` (source YAML; collection.json `gazetteer:download`): the parquet and PMTiles are read by the apps in
    # code but never offered as files to people. written only when false, so every other row keeps its shape
    **({"download": False} if coll.get("gazetteer:download") is False else {}),
  }


def h3_url(slug: str, base: str = BASE) -> str:
  return f"{base.rstrip('/')}/{slug}/h3/membership.json"


def attach_h3(rows: list[dict], manifests: dict[str, dict], base: str = BASE) -> list[dict]:
  """set each row's `h3` to its membership.json URL when that membership was built from the row's own places.parquet
  (places_sha256 == parquet_sha256); a stale or missing one leaves it null."""
  out = []
  for r in rows:
    man = manifests.get(r["slug"]) or {}
    ok = r.get("parquet_sha256") and man.get("places_sha256") == r["parquet_sha256"]
    out.append({**r, "h3": h3_url(r["slug"], base) if ok else None})
  return out


def h3_manifests(slugs: list[str], local_dir: Path | None, base: str = BASE, fetch=None) -> dict[str, dict]:
  """membership.json per slug: the local build (<local_dir>/<slug>/h3/membership.json) first, else the published one."""
  got = {}
  for s in slugs:
    f = local_dir / s / "h3" / "membership.json" if local_dir else None
    if f is not None and f.exists():
      got[s] = json.loads(f.read_text())
    elif fetch is not None:
      try:
        got[s] = fetch(h3_url(s, base))
      except (urllib.error.URLError, OSError, ValueError):
        pass
  return got


def attach_series(rows: list[dict], doc: dict) -> list[dict]:
  """set each row's `series` to the id of the series (sources/series.yml) that lists its slug, else null."""
  of = series_of(doc)
  return [{**r, "series": of.get(r["slug"])} for r in rows]


def merge_rows(published: list[dict], local: list[dict]) -> list[dict]:
  """one row per slug, a local staged build replacing the published one; sorted by slug."""
  by = {r["slug"]: r for r in published}
  by.update({r["slug"]: r for r in local})
  return [by[k] for k in sorted(by)]


def manifest(rows: list[dict], base: str = BASE, generated: str | None = None, groups: dict | None = None) -> dict:
  """the manifest; `groups` is sources/series.yml as load_series reads it (its series and sets, each cut to the rows)."""
  slugs = [r["slug"] for r in rows]
  return {"schema": SCHEMA, "generated": generated or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
          "base": base, "base_direct": BASE_DIRECT, "series": manifest_series(groups or {}, slugs),
          "sets": manifest_sets(groups or {}, slugs), "layers": rows}


# sources ----
def local_rows(staging: Path, base: str = BASE, fetch=None) -> list[dict]:
  """rows for staged builds. the ledger (for `created`) is the staged <slug>/versions.json, else the published one
  (fetched when `fetch` is given), else none: a never-published collection has `created` null."""
  rows = []
  for f in sorted(staging.glob("*/collection.json")):
    coll = json.loads(f.read_text())
    if not is_map_layer(coll):
      continue
    style_f = f.parent / "styles" / "default.json"
    style = json.loads(style_f.read_text()) if style_f.exists() else None
    ledger_f = f.parent / "versions.json"
    ledger = json.loads(ledger_f.read_text()) if ledger_f.exists() else None
    if ledger is None and fetch is not None:
      try:
        ledger = fetch(urljoin(base, f"{coll['id']}/versions.json"))
      except (urllib.error.URLError, OSError, ValueError):
        ledger = None
    rows.append(layer_row(coll, style, base=base, ledger=ledger))
  return rows


# reads of the published catalog go to the store itself, not a host in front of it: a URL on the storage host is read by
# its key through om-publish.sh (gazetteer/store.py), so the manifest is built from the versions.json and ledgers the
# store holds right after a publish (a host once served them a day old, 2026-10-16; these reads then went to the S3
# bucket's own host until it was retired). a key that is not published is a FileNotFoundError, which the callers skip
# as they skipped a 403/404; a store that cannot be read raises store.StoreError and stops the build, so an empty or
# partial manifest is never written from a failed read. any other URL (--base on another host, file://) is read as
# given. URLs written out keep `base`
def get_json(url: str, timeout: int = 60):
  key = store.key_of(url)
  if key is not None:
    return store.get_json(key)
  req = urllib.request.Request(url, headers={"User-Agent": "oceanmetrics-places/layers-json"})
  with urllib.request.urlopen(req, timeout=timeout) as r:
    return json.load(r)


def remote_rows(base: str = BASE, fetch=get_json) -> list[dict]:
  """rows for the collections in the published catalog; [] (with a warning) when it is unreachable."""
  try:
    cat = fetch(urljoin(base, "catalog.json"))
  except (urllib.error.URLError, OSError, ValueError) as e:
    print(f"warning: published catalog unreachable ({e}); remote layers skipped", file=sys.stderr)
    return []
  try:
    versions = (fetch(urljoin(base, "versions.json")).get("collections") or {})
  except (urllib.error.URLError, OSError, ValueError):
    versions = {}
  hrefs = [urljoin(base, l["href"]) for l in cat.get("links", []) if l.get("rel") == "child"]

  def one(href: str):
    try:
      coll = fetch(href)
    except (urllib.error.URLError, OSError, ValueError) as e:
      print(f"warning: {href}: {e}", file=sys.stderr)
      return None
    if not is_map_layer(coll):
      return None
    style = None
    ref = (coll.get("assets") or {}).get("styles/default")
    if ref and ref.get("href"):
      try:
        style = fetch(urljoin(href, ref["href"]))
      except (urllib.error.URLError, OSError, ValueError):
        pass
    try:
      ledger = fetch(urljoin(href, "versions.json"))
    except (urllib.error.URLError, OSError, ValueError):
      ledger = None
    return layer_row(coll, style, version=(versions.get(coll["id"]) or {}).get("current_version"), base=base,
                     ledger=ledger)

  with ThreadPoolExecutor(8) as ex:
    return [r for r in ex.map(one, hrefs) if r]


def main(argv=None) -> int:
  ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--out", default=str(ROOT / "catalog" / "staging" / "layers.json"))
  ap.add_argument("--staging", default=str(ROOT / "catalog" / "staging"))
  ap.add_argument("--base", default=BASE, help="published catalog base URL")
  ap.add_argument("--h3", default=str(ROOT / "catalog" / "h3"), help="local membership builds (build_h3_membership.py)")
  ap.add_argument("--series", default=str(SERIES_FILE), help="the place series and sets (sources/series.yml)")
  ap.add_argument("--retired", default=str(RETIRED_FILE), help="the retired collections (sources/retired.yml): no row")
  ap.add_argument("--no-remote", action="store_true")
  ap.add_argument("--no-local", action="store_true")
  a = ap.parse_args(argv)
  staging = Path(a.staging)
  loc = [] if a.no_local or not staging.is_dir() else local_rows(staging, a.base, None if a.no_remote else get_json)
  rem = [] if a.no_remote else remote_rows(a.base)
  retired = load_retired(a.retired)
  rows = drop_retired(merge_rows(rem, loc), lambda r: r["slug"], retired)
  rows = attach_h3(rows, h3_manifests([r["slug"] for r in rows], Path(a.h3), a.base, None if a.no_remote else get_json),
                   a.base)
  groups = load_series(a.series)
  rows = attach_series(rows, groups)
  doc = manifest(rows, a.base, groups=groups)
  out = Path(a.out)
  out.parent.mkdir(parents=True, exist_ok=True)
  out.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
  print(f"wrote {out}: {len(rows)} layers ({len(rem)} published, {len(loc)} local staged, "
        f"{sum(1 for r in rows if r['h3'])} with h3 membership; {len(doc['series'])} series, {len(doc['sets'])} sets; "
        f"retired, no row: {', '.join(sorted(retired)) or 'none'})")
  return 0


if __name__ == "__main__":
  sys.exit(main())

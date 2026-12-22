#!/usr/bin/env python3
"""build the gazetteer's geometry-free place index and id crosswalk (what the JS client searches and resolves).

  catalog/staging/index/places_index.parquet   one row per place, no geometry (range-read by hyparquet)
  catalog/staging/index/collections/<slug>.parquet   the same columns, one collection's rows (a picker's one series)
  catalog/staging/index/crosswalk.parquet      place_id <-> external ids (rows with at least one id)
  catalog/staging/index/collection.json        STAC collection `index` (CC0-1.0) + README.md

collections come from (a) catalog/staging/*/places.parquet (local, wins on a slug clash) and (b) the published
catalog's children that carry a places.parquet asset (erddap/stats/rasters/... children have none and are skipped).
a collection with `gazetteer:access: unlisted` (the YAML's `access`) is left out: its places are not searchable.
a collection retired in sources/retired.yml (gazetteer/retire.py: `places`, superseded by noaa_sanctuaries) is left out
too: its places are its successor's, and an old id is read as the successor's place (@oceanmetrics/places/alias).
`region` and `parent` say where a place sits (gazetteer/hierarchy.py): the FAO major area holding it, and the place it
belongs to by its collection's YAML `parent` rule.
rerunnable and deterministic: the same inputs give the same bytes. python: pyarrow + shapely (project deps).

  python scripts/build_index.py [--out DIR] [--staging DIR] [--base URL] [--no-remote] [--no-local]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import tempfile
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urljoin

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import shapely
from pyproj import Geod

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from gazetteer import store  # noqa: E402
from gazetteer.bbox import union_bbox, wrap_bbox  # noqa: E402
from gazetteer.config import load_all  # noqa: E402
from gazetteer.dedup import same_place_groups  # noqa: E402
from gazetteer.fmt import render  # noqa: E402
from gazetteer.hierarchy import REGION_LAYER, Areas, Hierarchy, parent_rule, representative_points  # noqa: E402
from gazetteer.legacy import legacy_place_type  # noqa: E402
from gazetteer.retire import RETIRED_FILE, drop_retired, load_retired  # noqa: E402

BASE = "https://storage.oceanmetrics.io/gazetteer/"
INTERNAL = Path("~/data/oceanmetrics/places-internal")   # the build machine's private reference copies (env PLACES_INTERNAL)
ROW_GROUP = 5000
# 1.1.0 (2026-12-20): `region` and `parent` columns appended, one index file per collection (collections/<slug>.parquet)
INDEX_VERSION = "1.1.0"

# schemas (plain utf8/double so hyparquet can range-read them) ----
# the client fixture platform/packages/places/test/fixtures/index/places_index.parquet (oceanmetrics/platform) must mirror this schema (see make_fixtures.sh)
BBOX_T = pa.struct([("xmin", pa.float64()), ("ymin", pa.float64()), ("xmax", pa.float64()), ("ymax", pa.float64())])
INDEX_SCHEMA = pa.schema([
  ("place_id", pa.string()), ("name", pa.string()), ("authority", pa.string()), ("place_type", pa.string()),
  ("geom_type", pa.string()), ("collection", pa.string()), ("bbox", BBOX_T),
  ("centroid_lon", pa.float64()), ("centroid_lat", pa.float64()), ("area_km2", pa.float64()),
  ("license", pa.string()), ("attribution", pa.string()), ("version", pa.string()), ("updated", pa.string()),
  ("group_id", pa.string()), ("source_id", pa.string()), ("url", pa.string()), ("keywords", pa.string()),
  ("region", pa.string()), ("parent", pa.string()),   # index 1.1.0: appended, so a reader by column name is unchanged
])
XW_COLS = ["mrgid", "psgid", "wdpa_id", "mpainv_site_id", "mpatlas_id", "wikidata_qid", "gers_id"]
XW_SCHEMA = pa.schema([("place_id", pa.string())] + [(c, pa.string()) for c in XW_COLS])

# crosswalk id columns found in a source layer (lower-cased column name -> crosswalk column) ----
XW_SOURCE_COLS = {
  "mrgid": "mrgid", "psgid": "psgid", "proseasid": "psgid", "wdpa_cd": "wdpa_id", "wdpa_id": "wdpa_id",
  "wdpaid": "wdpa_id", "mpainv_site_id": "mpainv_site_id", "mpatlas_id": "mpatlas_id",
  "wikidata_qid": "wikidata_qid", "gers_id": "gers_id",
}
# place_id prefix -> (crosswalk column, regex capturing the id); MPA: is the NOAA MPA Inventory's authority
XW_PREFIX = {
  "MRGID": ("mrgid", re.compile(r"^(\d+)")),
  "PSGID": ("psgid", re.compile(r"^(.+)$")),
  "MPAINV": ("mpainv_site_id", re.compile(r"^(.+)$")),
  "MPA": ("mpainv_site_id", re.compile(r"^(.+)$")),
}
NULL_IDS = {"", "0", "nan", "none", "null", "na", "n/a"}
GEOM_NAMES = {0: "Point", 1: "LineString", 2: "LinearRing", 3: "Polygon", 4: "MultiPoint", 5: "MultiLineString",
              6: "MultiPolygon", 7: "GeometryCollection"}


# helpers ----
EDGE = 1e-6
GEOD = Geod(ellps="WGS84")
POLYGONAL = {3, 6}   # shapely type ids of Polygon, MultiPolygon


def geodesic_km2(geom) -> float | None:
  """area on the WGS84 ellipsoid in km2 (3 dp) of a polygonal geometry, else None. a place stored split at +/-180
  has the same area as its unwrapped parts, so the stored geometry is used as is."""
  if geom is None or shapely.get_type_id(geom) not in POLYGONAL:
    return None
  a, _ = GEOD.geometry_area_perimeter(geom)
  return round(abs(a) / 1e6, 3)



def unwrap_crossing(geom):
  """a multi-part geometry stored split at the antimeridian, unwrapped to contiguous longitudes, else None.

  mirrors the client's unwrapAntimeridian: it crosses when one part touches +180 and another -180; every part
  whose longitude centre is west of 0 is then shifted by +360 (so 170..180 plus -180..-164 becomes 170..196).
  """
  if geom is None or shapely.is_empty(geom) or shapely.get_num_geometries(geom) < 2:
    return None
  parts = list(shapely.get_parts(geom))
  b = shapely.bounds(parts)
  if not ((b[:, 2] >= 180 - EDGE).any() and (b[:, 0] <= -180 + EDGE).any()):
    return None
  moved = [shapely.transform(p, lambda a: a + [360.0, 0.0]) if (b[i, 0] + b[i, 2]) / 2 < 0 else p
           for i, p in enumerate(parts)]
  out = shapely.GeometryCollection(moved)
  x0, _, x1, _ = out.bounds
  return out if x1 - x0 < 360 else None      # a part spanning the whole globe cannot be unwrapped usefully


def squash(s) -> str | None:
  s = " ".join(str(s).split()) if s is not None else ""
  return s or None


def clean_id(v) -> str | None:
  """a source id as a clean string: 1234.0 -> '1234', blanks and 0/nan/none -> None."""
  if v is None:
    return None
  if isinstance(v, float):
    if v != v:
      return None
    v = int(v) if v == int(v) else v
  s = re.sub(r"^(\d+)\.0+$", r"\1", str(v).strip())
  return None if s.lower() in NULL_IDS else s


def prefix_id(place_id: str | None) -> tuple[str, str] | None:
  """(crosswalk column, id) implied by a place_id prefix, e.g. MRGID:8439:part -> ('mrgid', '8439')."""
  if not place_id or ":" not in place_id:
    return None
  pre, rest = place_id.split(":", 1)
  hit = XW_PREFIX.get(pre.upper())
  if not hit:
    return None
  m = hit[1].match(rest.strip())
  return (hit[0], m.group(1)) if m else None


def attribution_of(coll: dict) -> str | None:
  txt = squash(coll.get("gazetteer:attribution"))
  if txt:
    return txt
  names = list(dict.fromkeys(
    p["name"] for p in coll.get("providers") or []
    if p.get("name") and ({"producer", "licensor"} & set(p.get("roles", [])))))
  return (", ".join(names) + ". " if names else "") + "Processed by Ocean Metrics."


def authority_of(place_id: str | None) -> str | None:
  return place_id.split(":", 1)[0] if place_id and ":" in place_id else None


# discovery ----
@dataclass
class Source:
  slug: str
  path: Path
  coll: dict
  origin: str  # local | internal | published
  version: str | None = None
  place_url: str | None = None   # the config's `place_url` template: each place's page at its source
  area_field: str | None = None  # the config's `area_field`: the source's own area (km2) wins over a geodesic one
  search_fields: list[str] | None = None   # the config's `search_fields`: native columns the search also matches
  parent: str | dict | None = None   # the config's `parent` rule: a template of native fields, or {within: <slug>}


TEMPLATE_FIELD = re.compile(r"\{([^{}|]+)")


def with_config(sources: list[Source], cfgs: dict[str, dict]) -> list[Source]:
  """copy each source's link-back template, area field, search fields and parent rule from its YAML (collections without
  one keep None)."""
  for s in sources:
    cfg = cfgs.get(s.slug) or {}
    s.place_url, s.area_field, s.search_fields = cfg.get("place_url"), cfg.get("area_field"), cfg.get("search_fields")
    s.parent = cfg.get("parent")
  return sources


def keywords(fields: list[str] | None, batch: pa.RecordBatch, cols: dict[str, str], names: list) -> list[str | None]:
  """the search keywords per row: the distinct `fields` values not already in the name, joined by ' · '; null if none.
  e.g. Marine Regions names say "Belgian Exclusive Economic Zone", so "Belgium" (territory1) found nothing (2026-10-20)."""
  n = batch.num_rows
  vals = [batch.column(cols[f.lower()]).to_pylist() for f in (fields or []) if f.lower() in cols]
  out = []
  for i in range(n):
    name = (names[i] or "").lower()
    seen = []
    for v in (col[i] for col in vals):
      v = squash(v) if isinstance(v, str) else None
      if v and not re.search(rf"(?<!\w){re.escape(v.lower())}(?!\w)", name) and v not in seen:   # whole words: BEL is not in "Belgian"
        seen.append(v)
    out.append(" · ".join(seen) or None)
  return out


def place_links(template: str | None, batch: pa.RecordBatch, cols: dict[str, str]) -> list[str | None]:
  """the place's page at its source per row, rendered from `template`; null unless it is an http(s) URL."""
  n = batch.num_rows
  if not template:
    return [None] * n
  names = list(dict.fromkeys(TEMPLATE_FIELD.findall(template)))
  vals = {f: batch.column(cols[f.lower()]).to_pylist() if f.lower() in cols else [None] * n for f in names}
  out = []
  for i in range(n):
    if any(vals[f][i] is None for f in names):
      out.append(None)
      continue
    u = render(template, {f: clean_id(vals[f][i]) if isinstance(vals[f][i], float) else vals[f][i] for f in names})
    out.append(u if re.match(r"^https?://\S+$", u) else None)
  return out


# reads of the published catalog go to the store itself, not a host in front of it: a URL on the storage host is read by
# its key through om-publish.sh (gazetteer/store.py), so the index is built from what the store holds right after a
# publish (a host once served day-old JSON, 2026-10-16; these reads then went to the S3 bucket's own host until it was
# retired). a key that is not published is a FileNotFoundError, which the callers below skip as they skipped a 403/404;
# a store that cannot be read raises store.StoreError and stops the build. any other URL (--base on another host) is
# read over https as given. URLs written out keep BASE
def get_json(url: str, timeout: int = 60):
  key = store.key_of(url)
  if key is not None:
    return store.get_json(key)
  req = urllib.request.Request(url, headers={"User-Agent": "oceanmetrics-places/build-index"})
  with urllib.request.urlopen(req, timeout=timeout) as r:
    return json.load(r)


def download(url: str, dest: Path, timeout: int = 300) -> Path:
  key = store.key_of(url)
  if key is not None:
    return store.get(key, dest)
  dest.parent.mkdir(parents=True, exist_ok=True)
  req = urllib.request.Request(url, headers={"User-Agent": "oceanmetrics-places/build-index"})
  with urllib.request.urlopen(req, timeout=timeout) as r, open(dest, "wb") as f:
    while chunk := r.read(1 << 20):
      f.write(chunk)
  return dest


def parquet_href(coll: dict) -> str | None:
  """href of the collection's places.parquet asset (any asset whose file is places.parquet), else None."""
  for a in (coll.get("assets") or {}).values():
    h = a.get("href") or ""
    if h.split("?")[0].rsplit("/", 1)[-1] == "places.parquet":
      return h
  return None


def local_sources(staging: Path, origin: str = "local") -> list[Source]:
  out = []
  for f in sorted(staging.glob("*/places.parquet")):
    cj = f.parent / "collection.json"
    coll = json.loads(cj.read_text()) if cj.exists() else {}
    out.append(Source(f.parent.name, f, coll, origin, coll.get("version")
                      or (coll.get("gazetteer:provenance") or {}).get("version")))
  return out


def internal_sources(internal: Path | None) -> list[Source]:
  """the build machine's private copies of reference collections (e.g. Marine Regions: never published as files, but
  their places are in the index), <internal>/<slug>/places.parquet + collection.json."""
  return local_sources(internal, "internal") if internal and internal.is_dir() else []


def remote_sources(base: str, cache: Path, fetch=get_json, get_file=download) -> list[Source]:
  """published children with a places.parquet asset, downloaded into cache; [] (warned) when unreachable."""
  try:
    cat = fetch(urljoin(base, "catalog.json"))
  except (urllib.error.URLError, OSError, ValueError) as e:
    print(f"warning: published catalog unreachable ({e}); remote collections skipped", file=sys.stderr)
    return []
  try:
    versions = fetch(urljoin(base, "versions.json")).get("collections") or {}
  except (urllib.error.URLError, OSError, ValueError):
    versions = {}
  hrefs = [urljoin(base, l["href"]) for l in cat.get("links", []) if l.get("rel") == "child"]

  def one(href: str):
    try:
      coll = fetch(href)
      h = parquet_href(coll)
      if not h:
        return None
      slug = coll["id"]
      path = get_file(urljoin(href, h), cache / slug / "places.parquet")
    except (urllib.error.URLError, OSError, ValueError, KeyError) as e:
      print(f"warning: {href}: {e}", file=sys.stderr)
      return None
    ver = coll.get("version") or (versions.get(slug) or {}).get("current_version")
    return Source(slug, path, coll, "published", ver)

  with ThreadPoolExecutor(8) as ex:
    return [s for s in ex.map(one, hrefs) if s]


def listed(sources: list[Source], retired: dict | set = ()) -> list[Source]:
  """the sources whose collection is public (`gazetteer:access`, default public) and not retired (sources/retired.yml):
  an unlisted collection is published and reachable by link, a retired one's files stay published, but the places of
  neither are ever in the search index or the crosswalk."""
  return drop_retired([s for s in sources if (s.coll.get("gazetteer:access") or "public") != "unlisted"],
                      lambda s: s.slug, retired)


def merge_sources(published: list[Source], local: list[Source], internal: list[Source] = ()) -> list[Source]:
  """one source per slug: a local staged build, else the published one, else the internal copy (a reference collection,
  whose files are never published); sorted by slug. a published parquet wins over an internal copy (2026-12-22): the
  internal copies of the `mr_*` and `fao_high_seas` are older than their published files."""
  by = {s.slug: s for s in internal}
  by.update({s.slug: s for s in published})
  by.update({s.slug: s for s in local})
  return [by[k] for k in sorted(by)]


# per-collection rows ----
def _col(batch: pa.RecordBatch, cols: dict[str, str], name: str):
  return batch.column(cols[name]) if name in cols else None


def _strs(arr, n: int) -> list:
  return [squash(v) for v in arr.to_pylist()] if arr is not None else [None] * n


def batch_rows(batch: pa.RecordBatch, src: Source, hier: Hierarchy | None = None) -> tuple[dict, list[dict]]:
  """(index columns, crosswalk rows) for one record batch of a source layer; `hier` gives `region` and `parent`."""
  n = batch.num_rows
  cols = {c.lower(): c for c in batch.schema.names}
  coll = src.coll
  ids = [v for v in batch.column(cols["place_id"]).to_pylist()]

  # geometry-derived: bounds, centroid, type ----
  if "geometry" in cols:
    wkb = batch.column(cols["geometry"]).to_pylist()
    geoms = shapely.from_wkb(wkb, on_invalid="ignore")
    ok = ~shapely.is_missing(geoms) & ~shapely.is_empty(geoms)
    bounds = shapely.bounds(geoms)
    tids = shapely.get_type_id(geoms)
  else:
    geoms = ok = bounds = tids = None

  bb = [None] * n
  if "bbox" in cols:
    st = batch.column(cols["bbox"])
    f = {k: st.field(k).to_pylist() for k in ("xmin", "ymin", "xmax", "ymax")}
    bb = [(f["xmin"][i], f["ymin"][i], f["xmax"][i], f["ymax"][i]) if None not in (f["xmin"][i], f["ymin"][i], f["xmax"][i], f["ymax"][i]) else None for i in range(n)]
  bbox, clon, clat, gtype = [], [], [], []
  for i in range(n):
    b = bb[i]
    if b is None and geoms is not None and ok[i]:
      b = tuple(float(x) for x in bounds[i])
    c = None
    if geoms is not None and ok[i]:
      # a place split at +/-180 has bbox -180..180 and a centroid averaged over both halves (mid-ocean, wrong side):
      # use the unwrapped bbox (xmax may exceed 180, e.g. 177..199) and the centroid of the unwrapped parts
      # (centroid_lon may exceed 180 too, e.g. 188)
      u = unwrap_crossing(geoms[i]) if b is not None and b[0] <= -180 + EDGE and b[2] >= 180 - EDGE else None
      if u is not None:
        b = tuple(float(x) for x in u.bounds)
        pt = shapely.centroid(u)
        c = (pt.x, pt.y)
      else:
        pt = shapely.centroid(geoms[i])
        c = (pt.x, pt.y)
    elif b is not None:
      c = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)
    bbox.append(None if b is None else {"xmin": b[0], "ymin": b[1], "xmax": b[2], "ymax": b[3]})
    clon.append(None if c is None else c[0])
    clat.append(None if c is None else c[1])
    gtype.append(GEOM_NAMES.get(int(tids[i])) if tids is not None and ok[i] else None)

  # attributes: row column wins, then collection metadata, then the place_id prefix ----
  row_gt = _strs(_col(batch, cols, "geom_type"), n)
  coll_gt = squash(coll.get("geoparquet:geometry_type"))
  def pick_gt(row, computed):
    # the collection's declared type (Polygon rows of a MultiPolygon layer) unless the stored geometry is another kind
    fam = lambda t: "point" if "Point" in t else "line" if "Line" in t else "polygon"
    if row:
      return row
    return coll_gt if coll_gt and (not computed or fam(computed) == fam(coll_gt)) else computed or coll_gt
  geom_type = [pick_gt(row_gt[i], gtype[i]) for i in range(n)]
  row_auth = _strs(_col(batch, cols, "authority") if "authority" in cols else _col(batch, cols, "gazetteer"), n)
  authority = [row_auth[i] or squash(coll.get("gazetteer:authority")) or authority_of(ids[i]) for i in range(n)]
  row_pt = _strs(_col(batch, cols, "place_type"), n)
  place_type = [v or squash(coll.get("gazetteer:place_type")) or legacy_place_type(src.slug, ids[i]) for i, v in enumerate(row_pt)]
  row_lic = _strs(_col(batch, cols, "license"), n)
  lic = [v or squash(coll.get("license")) for v in row_lic]
  row_att = _strs(_col(batch, cols, "attribution"), n)
  att = [v or attribution_of(coll) for v in row_att]
  row_ver = _strs(_col(batch, cols, "version"), n)
  ver = [v or src.version for v in row_ver]
  updated = squash(coll.get("updated") or (coll.get("gazetteer:provenance") or {}).get("built"))
  # area: the source's own column, else the geodesic area of a polygon (the search ranks and labels by it) ----
  area = _col(batch, cols, (src.area_field or "").lower()) if src.area_field else None
  if area is None:
    area = _col(batch, cols, "area_km2")
  area = [None if v is None or v != v else float(v) for v in area.to_pylist()] if area is not None else [None] * n
  if geoms is not None:
    area = [a if a is not None else geodesic_km2(geoms[i]) if ok[i] else None for i, a in enumerate(area)]

  index = {
    "place_id": ids, "name": _strs(_col(batch, cols, "name"), n), "authority": authority, "place_type": place_type,
    "geom_type": geom_type, "collection": [src.slug] * n, "bbox": bbox, "centroid_lon": clon, "centroid_lat": clat,
    "area_km2": area, "license": lic, "attribution": att, "version": ver, "updated": [updated] * n,
    "group_id": [None] * n, "source_id": [clean_id(v) for v in _col(batch, cols, "source_id").to_pylist()]
    if "source_id" in cols else [None] * n, "url": place_links(src.place_url, batch, cols),
  }
  index["keywords"] = keywords(src.search_fields, batch, cols, index["name"])
  # where the place sits (gazetteer/hierarchy.py): region by its representative point, parent by the YAML rule ----
  points = representative_points(geoms, ok) if geoms is not None else [None] * n
  widths = [None if b is None else b["xmax"] - b["xmin"] for b in bbox]
  index["region"], index["parent"] = (hier or Hierarchy()).rows(src.parent, batch, cols, points, widths)

  # crosswalk: source columns, then the place_id prefix fills what is still unknown ----
  src_cols = {XW_SOURCE_COLS[k]: cols[k] for k in XW_SOURCE_COLS if k in cols}
  xw_vals = {c: [clean_id(v) for v in batch.column(src_cols[c]).to_pylist()] if c in src_cols else [None] * n
             for c in XW_COLS}
  xw = []
  for i in range(n):
    row = {c: xw_vals[c][i] for c in XW_COLS}
    p = prefix_id(ids[i])
    if p and not row[p[0]]:
      row[p[0]] = p[1]
    if any(row.values()):
      xw.append({"place_id": ids[i], **row})
  return index, xw


def source_batches(src: Source):
  """record batches of ROW_GROUP rows with only the columns the index needs (never both geometry twice)."""
  pf = pq.ParquetFile(src.path)
  low = {c.lower(): c for c in pf.schema_arrow.names}
  want = ["place_id", "name", "authority", "gazetteer", "place_type", "geom_type", "bbox", "geometry", "area_km2",
          "license", "attribution", "version", "source_id"] + list(XW_SOURCE_COLS)
  want += [f.lower() for f in TEMPLATE_FIELD.findall(src.place_url or "")] + ([src.area_field.lower()] if src.area_field else [])
  want += [f.lower() for f in src.search_fields or []]
  rule = parent_rule(src.parent)
  want += [f.lower() for f in TEMPLATE_FIELD.findall(rule[1])] if rule and rule[0] == "template" else []
  cols = [low[w] for w in dict.fromkeys(want) if w in low]
  if "place_id" not in low:
    raise ValueError(f"{src.slug}: no place_id column")
  yield from pf.iter_batches(batch_size=ROW_GROUP, columns=cols)


# build ----
def _table(rows_by_col: dict[str, list], schema: pa.Schema) -> pa.Table:
  return pa.table({f.name: pa.array(rows_by_col[f.name], type=f.type) for f in schema}, schema=schema)


def hierarchy_for(sources: list[Source]) -> Hierarchy:
  """the region areas (REGION_LAYER's places) and the areas of every collection a `parent: {within: ...}` rule names,
  read from the sources' own parquet; an absent one is warned about and its column stays null."""
  by = {s.slug: s for s in sources}

  def areas(slug: str, why: str) -> Areas | None:
    if slug not in by:
      print(f"warning: {slug} is not among the sources: {why} stays null", file=sys.stderr)
      return None
    try:
      return Areas.from_parquet(by[slug].path)
    except (ValueError, OSError, pa.ArrowException) as e:
      print(f"warning: {slug}: {e}: {why} stays null", file=sys.stderr)
      return None

  within = sorted({r[1] for r in map(parent_rule, (s.parent for s in sources)) if r and r[0] == "within"})
  return Hierarchy(regions=areas(REGION_LAYER, "region"),
                   within={w: a for w in within if (a := areas(w, f"parent of the places within {w}")) is not None})


COLLECTIONS_DIR = "collections"


def write_collection_indexes(table: pa.Table, out: Path, opts: dict) -> dict[str, int]:
  """one index file per collection, `<out>/collections/<slug>.parquet`: the whole index's columns and rows (group_id,
  region and parent included), only that collection's, in the same order; earlier files of collections no longer
  indexed are removed so the folder is exactly this build's. returns {slug: rows}."""
  d = out / COLLECTIONS_DIR
  d.mkdir(parents=True, exist_ok=True)
  slugs = list(dict.fromkeys(table.column("collection").to_pylist()))
  for f in d.glob("*.parquet"):
    if f.stem not in slugs:
      f.unlink()
  counts = {}
  coll = table.column("collection")
  for slug in slugs:
    part = table.filter(pc.equal(coll, slug))
    pq.write_table(part, d / f"{slug}.parquet", row_group_size=ROW_GROUP, **opts)
    counts[slug] = part.num_rows
  return counts


def build(sources: list[Source], out: Path) -> dict:
  """write places_index.parquet + crosswalk.parquet for the sources; returns {slug: n_rows} and crosswalk counts."""
  out.mkdir(parents=True, exist_ok=True)
  counts: dict[str, int] = {}
  seen: dict[str, str] = {}
  dups = 0
  xw_n = {c: 0 for c in XW_COLS}
  xw_rows = 0
  ext: list[float] | None = None
  updated = []
  opts = dict(compression="snappy", data_page_version="1.0", use_dictionary=False, write_statistics=True)
  hier = hierarchy_for(sources)
  whole: pa.Table | None = None
  with pq.ParquetWriter(out / "places_index.parquet", INDEX_SCHEMA, **opts) as iw, \
       pq.ParquetWriter(out / "crosswalk.parquet", XW_SCHEMA, **opts) as xw_w:
    pend_i: list[dict] = []
    pend_x: list[dict] = []

    def flush_index():
      # every row at once: group_id compares places across collections (gazetteer.dedup)
      nonlocal pend_i, whole
      if pend_i:
        cols = {k: sum((p[k] for p in pend_i), []) for k in INDEX_SCHEMA.names}
        keys = ("place_id", "name", "collection", "geom_type", "bbox")
        cols["group_id"] = same_place_groups([dict(zip(keys, v)) for v in zip(*(cols[k] for k in keys))])
        whole = _table(cols, INDEX_SCHEMA)
        iw.write_table(whole, row_group_size=ROW_GROUP)
        pend_i = []

    for src in sources:
      counts[src.slug] = 0
      try:
        for batch in source_batches(src):
          index, xw = batch_rows(batch, src, hier)
          for pid in index["place_id"]:
            if pid in seen and seen[pid] != src.slug:
              dups += 1
            seen.setdefault(pid, src.slug)
          # the STAC extent stays within [-180, 180]: an unwrapped place bbox (east beyond 180) counts as a crossing one,
          # and the union crosses +/-180 (west > east) when that is the smaller box (gazetteer.bbox)
          boxes = [wrap_bbox([b["xmin"], b["ymin"], b["xmax"], b["ymax"]]) for b in index["bbox"] if b]
          if boxes:
            ext = union_bbox(boxes + ([ext] if ext else []))
          counts[src.slug] += batch.num_rows
          pend_i.append(index)
          pend_x.extend(xw)
      except (ValueError, OSError, pa.ArrowException) as e:
        print(f"warning: {src.slug}: skipped ({e})", file=sys.stderr)
      if src.coll.get("updated"):
        updated.append(src.coll["updated"])
    flush_index()
    if pend_x:
      cols = {k: [r[k] for r in pend_x] for k in XW_SCHEMA.names}
      xw_w.write_table(_table(cols, XW_SCHEMA), row_group_size=ROW_GROUP)
      xw_rows = len(pend_x)
      for c in XW_COLS:
        xw_n[c] = sum(1 for r in pend_x if r[c])
  per_collection = write_collection_indexes(whole if whole is not None else INDEX_SCHEMA.empty_table(), out, opts)
  if dups:
    print(f"warning: {dups} place_id(s) occur in more than one collection", file=sys.stderr)
  return {"counts": counts, "crosswalk": xw_n, "crosswalk_rows": xw_rows, "bbox": ext,
          "updated": max(updated) if updated else None, "duplicates": dups, "collections": per_collection}


def collection_json(stats: dict, out: Path) -> dict:
  total = sum(stats["counts"].values())
  asset = lambda name, desc, extra: {
    "href": f"./{name}", "type": "application/vnd.apache.parquet", "title": desc,
    "file:size": (out / name).stat().st_size, "roles": ["data", "index"], **extra}
  coll = {
    "type": "Collection", "id": "index", "stac_version": "1.1.0",
    "title": "Gazetteer index and crosswalk",
    "description": (
      "Geometry-free search index of every place in the Ocean Metrics gazetteer (one row per place: id, name, "
      "authority, type, collection, bbox, centroid, area, licence, attribution, version; a place cut at the "
      "antimeridian has an unwrapped bbox and centroid whose longitudes may exceed 180) and a crosswalk from "
      "place_id to external identifiers (MarineRegions MRGID, ProtectedSeas PSGID, WDPA, NOAA MPA Inventory, "
      "MPAtlas, Wikidata, Overture GERS). Each row also says where the place sits: `region`, the FAO Major Fishing "
      "Area holding it, and `parent`, the place_id of the place it belongs to. The same rows, one file per "
      "collection, are in collections/<collection>.parquet, so a picker showing one series reads only its own. "
      "Read by the client with range requests to search and resolve places "
      "without loading any geometry. Rebuilt by scripts/build_index.py whenever a collection is published. The "
      "per-place licence and attribution of the underlying geometry are in the index rows and must be honoured "
      "when the geometry is used; the index itself is CC0-1.0."),
    "license": "CC0-1.0", "version": INDEX_VERSION,
    "extent": {"spatial": {"bbox": [stats["bbox"]]}, "temporal": {"interval": [[None, None]]}},
    "links": [
      {"rel": "root", "href": "../catalog.json", "type": "application/json"},
      {"rel": "parent", "href": "../catalog.json", "type": "application/json"},
      {"rel": "license", "href": "https://creativecommons.org/publicdomain/zero/1.0/", "type": "text/html"},
      {"rel": "describedby", "href": "./README.md", "type": "text/markdown"},
    ],
    "assets": {
      "places_index": asset("places_index.parquet", "Place index (no geometry)",
                            {"table:row_count": total}),
      "crosswalk": asset("crosswalk.parquet", "place_id to external ids",
                         {"table:row_count": stats["crosswalk_rows"]}),
      "documentation": {"href": "./README.md", "type": "text/markdown", "roles": ["documentation"]},
      # one per collection, keyed `collection:<slug>` (index 1.1.0)
      **{f"collection:{slug}": asset(f"{COLLECTIONS_DIR}/{slug}.parquet", f"Place index of {slug} (no geometry)",
                                     {"table:row_count": n, "gazetteer:collection": slug})
         for slug, n in sorted((stats.get("collections") or {}).items())},
    },
    "gazetteer:collections": stats["counts"],
  }
  if stats["updated"]:
    coll["updated"] = stats["updated"]
  return coll


def readme(stats: dict, origins: dict[str, str]) -> str:
  rows = "\n".join(f"| {k} | {origins.get(k, '')} | {v} |" for k, v in stats["counts"].items())
  xw = "\n".join(f"| {c} | {n} |" for c, n in stats["crosswalk"].items())
  return f"""# Gazetteer index and crosswalk

Geometry-free companions to the gazetteer collections, for searching and resolving places in the browser.
Licence of the index itself: CC0-1.0. Each row carries the `license` and `attribution` of the geometry it
points to; honour them when you use that geometry.

## `places_index.parquet`

One row per place ({sum(stats["counts"].values())} rows, row groups of {ROW_GROUP}, snappy, plain columns).

| column | type | note |
|---|---|---|
| place_id | utf8 | `<authority>:<source_id>`, stable |
| name | utf8 | |
| authority | utf8 | |
| place_type | utf8 | |
| geom_type | utf8 | Point, LineString, Polygon, Multi* |
| collection | utf8 | slug; the PMTiles/GeoParquet live at `<base><collection>/` |
| bbox | struct | xmin, ymin, xmax, ymax (double). Convention: a place stored split at the antimeridian has the UNWRAPPED bbox, western parts shifted +360, so **xmax may exceed 180** (e.g. 177..199); fit bounds with it as is, wrap a longitude back with `((x + 540) % 360) - 180`. Other places have the stored bbox |
| centroid_lon, centroid_lat | double | planar centroid of the stored geometry (bbox centre if absent). Same convention as the bbox: for a place stored split at the antimeridian it is the centroid of the UNWRAPPED parts, so `centroid_lon` may exceed 180 (e.g. 188) and lies inside the bbox |
| area_km2 | double | the source's own area, else the geodesic (WGS84) area of a polygon; null for points and lines |
| license, attribution, version, updated | utf8 | per row, from the collection |
| source_id | utf8 | the place's id at its source (MRGID, ps_id, ...); fills a reference layer's `feature_url` |
| url | utf8 | the place's own page at its source (e.g. its Marine Regions gazetteer page, or the managing authority's page for a Navigator site); null when the source has none |
| group_id | utf8 | rows that are the same place in different collections (or listed twice in one) share it: same name after normalising, same geometry kind, bbox IoU >= 0.8 (points within 0.001 deg); `<collection>/<place_id>` of the group's first member; null for a place with no other copy. Every copy keeps its own row, licence and geometry; apps pick which to show (layers.json `search_rank`) |
| region | utf8 | the FAO Major Fishing Area (collection `fao_major_areas`, FAO, CC BY 4.0) that holds the place's representative point (a point on the place itself), by its English name, e.g. `Atlantic, Northwest`. A point on land by FAO's coastline-erased areas takes the nearest area within 1 degree. Null without geometry, farther than that from every area, or for an ocean-scale place (unwrapped bbox wider than 180 degrees). Since index 1.1.0 |
| parent | utf8 | the `place_id` of the place this one belongs to, by its collection's `parent` rule (source YAML): rendered from the place's own columns (e.g. a territorial sea's `MRGID:<mrgid_eez>`, a high-seas piece's FAO area), or the place of another collection that holds its representative point (e.g. the BOEM OCS planning area of a lease). Null without a rule or a match. Since index 1.1.0 |

Index version {INDEX_VERSION}: 1.1.0 appended `region` and `parent` (a reader that selects columns by name is unchanged).

## `collections/<collection>.parquet`

The same columns and rows as `places_index.parquet`, one file per collection (only that collection's rows, same order),
so an app listing one series reads a few kB instead of the whole index. Each is an asset of `collection.json`
(`collection:<collection>`).

## `crosswalk.parquet`

`place_id` plus `mrgid`, `psgid`, `wdpa_id`, `mpainv_site_id`, `mpatlas_id`, `wikidata_qid`, `gers_id` (all utf8,
null where unknown); only places with at least one external id have a row ({stats["crosswalk_rows"]} rows).
Sources: `MRGID:`, `PSGID:`, `MPAINV:` and `MPA:` (NOAA MPA Inventory) place_id prefixes; id columns in a source
layer (`mrgid`, `psgid`, `ProSeasID` as psgid, `WDPA_Cd` as wdpa_id). `mpatlas_id`, `wikidata_qid` and `gers_id`
are reserved for later.

| column | non-null |
|---|---|
{xw}

## Collections indexed

| collection | origin | places |
|---|---|---|
{rows}

Rebuild with `python scripts/build_index.py` (local `catalog/staging/*/places.parquet` wins over the published
catalog; `--no-remote` / `--no-local` restrict it).
"""


def table_text(stats: dict, origins: dict[str, str]) -> str:
  w = max([len(k) for k in stats["counts"]] + [10])
  lines = [f"{'collection':<{w}}  {'origin':<9}  {'rows':>8}"]
  lines += [f"{k:<{w}}  {origins.get(k, ''):<9}  {v:>8}" for k, v in stats["counts"].items()]
  lines.append(f"{'TOTAL':<{w}}  {'':<9}  {sum(stats['counts'].values()):>8}")
  return "\n".join(lines)


def main(argv=None) -> int:
  ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--out", default=str(ROOT / "catalog" / "staging" / "index"))
  ap.add_argument("--staging", default=str(ROOT / "catalog" / "staging"))
  ap.add_argument("--base", default=BASE, help="published catalog base URL")
  ap.add_argument("--no-remote", action="store_true")
  ap.add_argument("--no-local", action="store_true")
  ap.add_argument("--internal", default=os.environ.get("PLACES_INTERNAL", str(INTERNAL)),
                  help="private copies of reference collections (<dir>/<slug>/places.parquet); skipped when absent")
  ap.add_argument("--no-internal", action="store_true", help="leave the private reference copies out")
  ap.add_argument("--retired", default=str(RETIRED_FILE), help="the retired collections (sources/retired.yml): left out")
  a = ap.parse_args(argv)
  staging, out = Path(a.staging), Path(a.out)
  loc = [] if a.no_local or not staging.is_dir() else local_sources(staging)
  # read even with --no-local (the sync's mode): reference collections exist nowhere else
  intern = [] if a.no_internal else internal_sources(Path(a.internal).expanduser())
  with tempfile.TemporaryDirectory(prefix="places-index-") as tmp:
    rem = [] if a.no_remote else remote_sources(a.base, Path(tmp))
    sources = with_config(listed(merge_sources(rem, loc, intern), load_retired(a.retired)), load_all(ROOT / "sources"))
    stats = build(sources, out)
  origins = {s.slug: s.origin for s in sources}
  (out / "collection.json").write_text(json.dumps(collection_json(stats, out), indent=2, ensure_ascii=False) + "\n")
  (out / "README.md").write_text(readme(stats, origins))
  print(table_text(stats, origins))
  print("crosswalk rows: " + str(stats["crosswalk_rows"]) + "; non-null: "
        + ", ".join(f"{c}={n}" for c, n in stats["crosswalk"].items()))
  print(f"wrote {out}")
  return 0


if __name__ == "__main__":
  sys.exit(main())

"""STAC collection.json, README.md, AGENTS.md and the default map style for one built collection."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import pyarrow as pa

from .status import layer_status

STAC_EXTENSIONS = [
  "https://stac-extensions.github.io/table/v1.2.0/schema.json",
  "https://stac-extensions.github.io/file/v2.1.0/schema.json",
  "https://schemas.portolan-sdi.org/portolan/v0.2.0/schema.json",
  "https://stac-extensions.github.io/web-map-links/v1.3.0/schema.json",
]
OCEAN_METRICS = {"name": "Ocean Metrics LLC", "roles": ["processor", "host"], "url": "https://oceanmetrics.io"}
COLUMN_DOCS = {
  "place_id": "prefixed, unique id (e.g. BOEM:OCS-P 0561, BOEM:PA:SOC, AOA:N1-A)",
  "authority": "organisation that publishes the boundary (BOEM, AOA = NOAA Aquaculture Opportunity Areas)",
  "source_id": "the source layer's own identifier for the feature (lease number, planning-area code, OBJECTID, AOA code)",
  "name": "human-readable name",
  "place_type": "kind of place: lease, planning_area or aoa",
  "geom_type": "geometry type after normalisation (MultiPolygon)",
  "status": "lifecycle status (e.g. active, cancelled, relinquished, settlement_pending, rescinded, draft_proposed, identified)",
  "status_source": "URL that documents the status",
  "status_date": "ISO date (or year) the status took effect or was last confirmed; may be empty",
  "status_upstream": "the source's own status code, verbatim (e.g. BOEM LEASE_STATUS_CD, AREA_STATUS); null when the source has none. may disagree with `status`",
  "status_history": "JSON array of dated status events [{date, value, source, note}], ascending; null when none is logged",
  "source_url": "the service endpoint or download the boundary was fetched from",
  "source_date": "date of the source's last data edit (retrieval date when the source serves none)",
  "retrieved": "UTC time the boundary was fetched",
  "version": "collection release version this row was built for",
  "license": "SPDX identifier of the licence (CC-PDDC = public-domain U.S. government work)",
  "attribution": "credit line to show with the data",
  "component": "which source layer of the collection the row comes from",
  "bbox": "GeoParquet bbox-covering column (xmin, ymin, xmax, ymax)",
  "geometry": "MULTIPOLYGON, EPSG:4326, split at +/-180 antimeridian",
}


def multihash(path: Path) -> str:
  """sha-256 as a multihash hex string (0x12 0x20 prefix), the form Portolan records in file:checksum."""
  h = hashlib.sha256()
  with open(path, "rb") as fh:
    for chunk in iter(lambda: fh.read(1 << 20), b""):
      h.update(chunk)
  return "1220" + h.hexdigest()


def size_label(n: int) -> str:
  return f"{n / 1e6:.1f} MB" if n >= 1e6 else f"{n / 1e3:.0f} kB"


def style_json(slug: str, max_zoom: int, geometry_type: str = "MultiPolygon", style: dict | None = None) -> dict:
  """the collection's default MapLibre style. `style` (config, polygon layers only) overrides the fill / outline paint:
  fill_color, fill_opacity, line_color, line_width (e.g. one colour per ProtectedSeas Navigator group)."""
  src = {"data": {"type": "vector", "url": "pmtiles://../places.pmtiles", "minzoom": 0, "maxzoom": max_zoom}}
  st = style or {}
  if geometry_type == "Mixed":   # points, lines and polygons share one tile layer: one style layer per geometry kind
    return {"version": 8, "name": "Default", "sources": src, "layers": [
      {"id": f"{slug}-fill", "type": "fill", "source": "data", "source-layer": slug, "filter": ["==", ["geometry-type"], "Polygon"],
       "paint": {"fill-color": "#0b6e99", "fill-opacity": 0.25}},
      {"id": f"{slug}-outline", "type": "line", "source": "data", "source-layer": slug, "filter": ["==", ["geometry-type"], "Polygon"],
       "paint": {"line-color": "#0b6e99", "line-width": 1}},
      {"id": f"{slug}-line", "type": "line", "source": "data", "source-layer": slug, "filter": ["==", ["geometry-type"], "LineString"],
       "paint": {"line-color": "#0b6e99", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 10, 2.5]}},
      {"id": f"{slug}-point", "type": "circle", "source": "data", "source-layer": slug, "filter": ["==", ["geometry-type"], "Point"],
       "paint": {"circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2, 8, 4, 12, 6], "circle-color": "#0b6e99",
                 "circle-stroke-color": "#ffffff", "circle-stroke-width": 1, "circle-opacity": 0.9}}]}
  if geometry_type == "Point":
    return {"version": 8, "name": "Default", "sources": src, "layers": [
      {"id": f"{slug}-circle", "type": "circle", "source": "data", "source-layer": slug,
       "paint": {"circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2, 8, 5, 12, 7], "circle-color": "#0b6e99",
                 "circle-stroke-color": "#ffffff", "circle-stroke-width": 1, "circle-opacity": 0.9}}]}
  if geometry_type in ("LineString", "MultiLineString"):
    return {"version": 8, "name": "Default", "sources": src, "layers": [
      {"id": f"{slug}-line", "type": "line", "source": "data", "source-layer": slug,
       "paint": {"line-color": "#0b6e99", "line-width": ["interpolate", ["linear"], ["zoom"], 3, 1, 10, 2.5]}}]}
  return {"version": 8, "name": "Default",
          "sources": src,
          "layers": [
            {"id": f"{slug}-fill", "type": "fill", "source": "data", "source-layer": slug,
             "paint": {"fill-color": st.get("fill_color", "#e08a1e"), "fill-opacity": st.get("fill_opacity", 0.45)}},
            {"id": f"{slug}-line", "type": "line", "source": "data", "source-layer": slug,
             "paint": {"line-color": st.get("line_color", "#a85f00"), "line-width": st.get("line_width", 1)}}]}


def build_collection(cfg: dict, table: pa.Table, geo: dict, provenance: dict, dir: Path, header: dict, now: str,
                     descriptions: dict[str, str]) -> dict:
  """the STAC Collection (1.1.0) mirroring the catalog places collection, for files already in `dir`."""
  slug = cfg["slug"]
  bbox = geo["columns"]["geometry"]["bbox"]
  gt = cfg.get("geometry_type", "MultiPolygon")
  docs = {**COLUMN_DOCS, "geom_type": f"geometry type ({gt})", "geometry": f"{gt.upper()}, EPSG:4326, split at +/-180 antimeridian"}
  gts = geo["columns"]["geometry"]["geometry_types"]
  cols = []
  for f in table.schema:
    desc = descriptions.get(f.name) or docs.get(f.name) or f"native attribute of the source layer ({f.name})"
    cols.append({"name": f.name, "type": str(f.type).replace("timestamp[ms, tz=UTC]", "timestamp[ms, tz=UTC]"),
                 "description": desc})
  links = [
    {"rel": "root", "href": "../catalog.json", "type": "application/json", "title": "Ocean Metrics gazetteer"},
    {"rel": "parent", "href": "../catalog.json", "type": "application/json", "title": "Ocean Metrics gazetteer"},
    {"rel": "agents", "href": "./AGENTS.md", "type": "text/markdown", "title": "Agent/LLM usage guide"},
    {"rel": "describedby", "href": "./README.md", "type": "text/markdown", "title": "Human-readable documentation"},
    {"rel": "pmtiles", "href": "./places.pmtiles", "type": "application/vnd.pmtiles", "pmtiles:layers": [slug]},
    {"rel": "license", "href": cfg["license_url"], "type": "text/html", "title": cfg.get("license_note", "").strip()[:200] or cfg["license"]},
    {"rel": "via", "href": cfg["source_page"], "type": "text/html", "title": "Upstream publisher page"},
  ]
  for s in provenance["sources"]:
    # rashid (PTL-PRO-001) wants every `via` link typed text/html; the ArcGIS REST layer page is an HTML page
    links.append({"rel": "via", "href": s["source_url"], "type": "text/html",
                  "title": "Source layer" + (f" ({s['component']})" if s.get("component") else "")})
  ref = reference_fields(cfg)
  if ref:
    # a reference collection: no parquet or pmtiles of ours in public (the publisher asked us not to republish), so no
    # pmtiles link; the map draws the publisher's tiles (`xyz`, STAC web-map-links)
    links = [l for l in links if l["rel"] != "pmtiles"]
    if "gazetteer:raster" in ref:
      links.append({"rel": "xyz", "href": ref["gazetteer:raster"]["tiles"][0], "type": "image/png",
                    "title": "Map tiles served by the publisher"})
    elif "gazetteer:display" in ref:
      links.append({"rel": "related", "href": f"../{ref['gazetteer:display']['via']}/collection.json", "type": "application/json",
                    "title": f"Drawn by the map tiles of {ref['gazetteer:display']['via']}"})
  def asset(name, href, typ, roles, title=None):
    p = dir / href
    a = {"href": f"./{href}", "type": typ}
    if title:
      a["title"] = title
    a.update({"file:size": p.stat().st_size, "file:checksum": multihash(p), "roles": roles})
    return name, a
  data = [] if ref else [
    asset("places", "places.parquet", "application/vnd.apache.parquet", ["data"]),
    asset("places-tiles", "places.pmtiles", "application/vnd.pmtiles", ["visual"], f"{slug} (vector tiles)"),
  ]
  if not offers_files(cfg):
    # `download: false`: the files stay in the catalog (portolan and the apps read them through layers.json) but no
    # human-facing page lists them as downloads: each data asset says so, and the README and AGENTS.md name no file URL
    for _, a in data:
      a["gazetteer:download"] = False
  assets = dict(data + [
    asset("styles/default", "styles/default.json", "application/vnd.mapbox.style+json", ["style", "default"], "Default"),
    asset("provenance", "provenance.json", "application/json", ["metadata"], "Source provenance and change-detection record"),
    asset("documentation", "README.md", "text/markdown", ["documentation"]),
  ])
  tiles = {} if ref else {"pmtiles:min_zoom": header["min_zoom"], "pmtiles:max_zoom": header["max_zoom"],
                          "pmtiles:tile_type": "mvt", "pmtiles:center": header["center"], "pmtiles:layers": [slug]}
  return {
    "type": "Collection", "id": slug, "stac_version": "1.1.0",
    "description": " ".join(cfg["description"].split()) + f" Built by build.py from {len(provenance['sources'])} source layer(s).",
    "links": links, "stac_extensions": STAC_EXTENSIONS,
    "geoparquet:geometry_type": (gts[0] if len(gts) == 1 else gts), "geoparquet:feature_count": table.num_rows,
    "table:row_count": table.num_rows, "table:primary_geometry": "geometry", "table:columns": cols,
    "updated": now, **tiles,
    "title": cfg["title"],
    "extent": {"spatial": {"bbox": [bbox]}, "temporal": {"interval": [[None, None]]}},
    "license": cfg.get("stac_license") or cfg["license"],   # SPDX id, or "other" (+ the license link) for a custom one
    "providers": [*cfg["providers"], OCEAN_METRICS],
    "gazetteer:authority": cfg["authority"], "gazetteer:place_type": cfg["place_type"],
    "gazetteer:cadence": cfg.get("cadence", "weekly"), "gazetteer:attribution": " ".join(cfg["attribution"].split()),
    "gazetteer:provenance": provenance,
    "gazetteer:source_link": source_link(cfg),
    **({"citation": " ".join(cfg["citation"].split())} if cfg.get("citation") else {}),
    **layer_status_fields(cfg),
    **access_fields(cfg),
    **download_fields(cfg),
    **ref,
    "assets": assets,
  }


def offers_files(cfg: dict) -> bool:
  """False for a collection with config `download: false`: built and published like any vector collection, read by the
  apps in code, but its parquet and PMTiles are not offered to people (no link to them in a page, README or listing)."""
  return cfg.get("download", True) is not False


def download_fields(cfg: dict) -> dict:
  """{'gazetteer:download': False} for a `download: false` collection, {} otherwise (an absent key means files offered)."""
  return {} if offers_files(cfg) else {"gazetteer:download": False}


def no_download_line(cfg: dict) -> str:
  """the one line that replaces a file link on a README / AGENTS.md of a `download: false` collection."""
  link = source_link(cfg)
  page = cfg.get("source_page") or link["href"]
  return (f"Data from {link['title']} ({link['href']}); the files are available from the publisher ({page}). "
          f"Ocean Metrics apps read this layer in code; the files are not offered for download here.")


def source_link(cfg: dict) -> dict:
  """the source gazetteer or publisher page every app links back to: {href, title}."""
  title = cfg.get("source_title") or next((p["name"] for p in cfg.get("providers") or [] if p.get("name")), None)
  return {"href": cfg.get("source_home") or cfg.get("source_page"), "title": title}


def is_reference(cfg: dict) -> bool:
  """a collection whose data files are never published: config `reference` (the publisher's tiles draw it) or
  `display` (another collection's tiles draw it, e.g. a derived piece of a reference collection)."""
  return bool(cfg.get("reference") or cfg.get("display"))


def reference_fields(cfg: dict) -> dict:
  """{'gazetteer:reference', 'gazetteer:raster'} for a reference collection (config `reference`), {'gazetteer:reference',
  'gazetteer:display'} for a `display` one, else {}. the raster block is what build_layers_json.py turns into a
  `kind: "raster"` row, the display block into a `kind: "derived"` row."""
  ref = cfg.get("reference")
  if not ref and cfg.get("display"):
    return {"gazetteer:reference": True, "gazetteer:display": {"via": cfg["display"]["via"], "id_from": cfg["display"]["id_from"]}}
  if not ref:
    return {}
  raster = {"tiles": [ref["tiles"]], "tile_size": ref.get("tile_size", 256), "minzoom": ref.get("minzoom", 0),
            "maxzoom": ref.get("maxzoom", 22), "link": ref.get("link") or cfg.get("source_page"),
            "feature_url": ref.get("feature_url"), "info_url": ref.get("info_url"), "info_id": ref.get("info_id")}
  return {"gazetteer:reference": True, "gazetteer:raster": raster}


def layer_status_fields(cfg: dict) -> dict:
  """{'gazetteer:status', 'gazetteer:status_history'} for a config that documents a layer-level status; {} otherwise."""
  st, hist = layer_status(cfg)
  return {"gazetteer:status": st, "gazetteer:status_history": hist} if st else {}


def access_fields(cfg: dict) -> dict:
  """{'gazetteer:access'}: `public` (default) or `unlisted` from the config's `access`. an unlisted collection is
  published and reachable by link but never listed: build_index.py leaves it out of search, the client's layers() drops
  its layers.json row unless asked."""
  return {"gazetteer:access": cfg.get("access") or "public"}


def semver(v: str) -> tuple[int, ...]:
  return tuple(int(x) for x in str(v).split("."))


def changes_text(cfg: dict, version: str) -> str:
  """the README "Changes" list. a config's `changes` ({version: note}, written with the change that bumps `version`)
  gives the notes up to the built version, newest first; a build at a version with no note of its own (the sync's patch
  bumps) leads with a plain rebuild line. a config without `changes` keeps the single "first release" line."""
  notes = {str(v): " ".join(str(n).split()) for v, n in (cfg.get("changes") or {}).items()}
  if not notes:
    return f"- **{version}**: first release."
  lines = [] if version in notes else [f"- **{version}**: rebuilt from the source (see Sources and provenance)."]
  lines += [f"- **{v}**: {notes[v]}" for v in sorted(notes, key=semver, reverse=True) if semver(v) <= semver(version)]
  return "\n".join(lines)


def refresh_rule(cfg: dict) -> str:
  """what makes the sync re-fetch the collection, for the README: by the kind of its first source."""
  kind = (cfg.get("sources") or [{}])[0].get("kind")
  if kind == "onms_gis_page":
    rule = "re-fetched only when the page's list of zip links or a zip's HTTP validators (ETag, Last-Modified, size) changed"
    if cfg.get("rebuild") == "on_request":
      rule += ("; and then only by a run that names it: the monthly area check (`.github/workflows/area-check.yml`) "
               "compares each zip with the published row and opens an issue for a boundary change of more than 1 %")
    return rule
  return "re-fetched only when the source's `editingInfo.dataLastEditDate` or record count changed"


def files_text(provenance: dict) -> str:
  """a README table of the files of a source made of one download per place (provenance `files`, e.g. onms_gis_page),
  with how each row's geometry was made (carried from an earlier build or rebuilt from the file) and, below it, the
  rows that were simplified and by how much; '' when no source has any file."""
  files = [f for s in provenance["sources"] for f in s.get("files") or []]
  if not files:
    return ""
  n = lambda v: f"{v:,}" if isinstance(v, int) else "-"
  how = lambda f: (f"carried from {f['geometry_from']}" if f.get("geometry") == "carried" and f.get("geometry_from")
                   else f.get("geometry") or "-")
  rows = [f"| {f.get('code') or '-'} | [{f['file']}]({f['url']}) | {(f.get('date') or '')[:10] or '-'} | {f.get('shp_date') or '-'} | "
          f"{f.get('polygons', '-')} | {n(f.get('source_vertices'))} | {n(f.get('vertices'))} | {how(f)} | "
          f"`{(f.get('sha256') or '')[:16]}...` | `{(f.get('wkb_sha256') or '')[:16]}...` |" for f in files]
  out = ("\nOne file per place. File date is the row's `source_date`: the download's HTTP Last-Modified, else the shapefile "
         "date (the newest date inside the zip's shapefile). A place whose zip is the file its geometry was last built "
         "from keeps that geometry byte for byte (carried); any other is built from the shapefile (rebuilt).\n\n"
         "| Code | File | File date | Shapefile date | Polygons | Vertices in the file | Vertices in the row | Geometry | "
         "Checksum (sha-256 of the zip, `source_sha256`) | Checksum (sha-256 of the row's WKB) |\n"
         "|---|---|---|---|---|---|---|---|---|---|\n" + "\n".join(rows) + "\n")
  simplified = [f for f in files if f.get("simplified_deg")]
  if simplified:
    out += "\nSimplified (topology preserved: no part or hole is lost; `simplified_deg` on the row, null on every other):\n\n"
    for f in simplified:
      area = (f", area {f['source_area_km2']:,.2f} -> {f['area_km2']:,.2f} km2 on the spheroid "
              f"({(f['area_km2'] - f['source_area_km2']) / f['source_area_km2']:+.3%})" if f.get("source_area_km2") else "")
      out += (f"- **{f.get('code')}**: tolerance {f['simplified_deg']:g} degrees (about {f['simplified_deg'] * 111_320:,.0f} m), "
              f"{n(f.get('source_vertices'))} vertices in NOAA's file -> {n(f.get('vertices'))} in the row{area}. "
              f"NOAA's full-resolution boundary is the file itself.\n")
  return out


def readme(cfg: dict, table: pa.Table, provenance: dict, collection: dict, version: str) -> str:
  slug = cfg["slug"]
  rows = [f"| {c['name']} | {c['type']} | {c['description']} |" for c in collection["table:columns"]]
  srcs = []
  for s in provenance["sources"]:
    srcs.append(f"| {s.get('component') or '-'} | {s['source_url']} | {s.get('source_item_id') or '-'} | "
                f"{s.get('data_last_edit') or 'not served'} | {s['retrieved']} | {s['record_count']} | `{s['checksum'][:16]}...` |")
  files = [f"| {k} | {size_label(a['file:size'])} | `{a['file:checksum'][:16]}...` |"
           for k, a in collection["assets"].items()]
  overlay = ""
  ev = cfg["status"].get("events")
  if ev:
    overlay = (f"\n## Status event log\n\nThe source layer has no status field. `status`, `status_source` and `status_date` "
               f"are the latest event in the hand-maintained, dated event log `sources/{ev['file']}` (one row per event, each "
               f"with its source URL), joined on the exact `{ev['key']}`; `status_history` holds every event of the place as "
               f"JSON. Places with no event are `{cfg['status']['value']}` as of the layer's last edit. The log is the place "
               f"to record BOEM's changes until the layer catches up.\n")
  if cfg["status"].get("upstream"):
    overlay += (f"\n`status_upstream` is the source's own `{cfg['status']['upstream']}`, verbatim; where it disagrees with "
                f"`status`, `status` is ours and documented by `status_source`.\n")
  st, hist = layer_status(cfg)
  if st:
    events = "\n".join(f"- {e['date']}: {e['value']} ({e['source']}){' - ' + e['note'] if e.get('note') else ''}" for e in hist)
    overlay += f"\n## Layer status\n\n**{st['value'].replace('_', ' ')} {st['date']}** ({st['source']}).\n\n{events}\n"
  ref = is_reference(cfg)
  link = source_link(cfg)
  files_section = ("" if not offers_files(cfg) else
                   f"## Files\n\n| File | Size | Checksum |\n|---|---|---|\n{chr(10).join(files)}\n\n")
  if ref and cfg.get("display"):
    what = (f"`{slug}` v{version}, {table.num_rows} features: a **derived reference collection**. It is computed from a "
            f"collection whose publisher asked that its products not be republished, so there is no parquet or PMTiles "
            f"copy here; this folder holds metadata only")
    quick = reference_quick_start(cfg)
  elif ref:
    what = (f"`{slug}` v{version}, {table.num_rows} features: a **reference collection**. The publisher asked that its "
            f"products not be republished, so there is no parquet or PMTiles copy here; this folder holds metadata only")
    quick = reference_quick_start(cfg)
  elif not offers_files(cfg):
    what = f"`{slug}` v{version}, {table.num_rows} features. {no_download_line(cfg)}"
    quick = f"""Search it in the gazetteer index (names, ids, extents, areas and links back):

```sql
SELECT place_id, source_id, name, area_km2, url
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet')
WHERE collection = '{slug}'
ORDER BY name;
```"""
  else:
    what = (f"`{slug}` v{version}, {table.num_rows} features, GeoParquet 1.1 (`places.parquet`) and PMTiles "
            f"(`places.pmtiles`, layer `{slug}`)")
    quick = f"""```sql
SELECT place_id, name, status, status_date
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/{slug}/places.parquet')
ORDER BY place_id;
```"""
  place_link = (f"\n- **Each place at the source**: `{cfg['place_url']}` (the `url` column of the gazetteer index)"
                if cfg.get("place_url") else "")
  return f"""# {cfg['title']}

{' '.join(cfg['description'].split())}

- **Collection**: {what}
- **Source**: [{link['title']}]({link['href']}){place_link}
- **Licence**: {cfg['license']} - {' '.join(cfg.get('license_note', '').split())} {cfg['license_url']}
- **Attribution**: {' '.join(cfg['attribution'].split())}
- **Refresh**: {cfg.get('cadence', 'weekly')}, by `.github/workflows/sync.yml` ({refresh_rule(cfg)})
{overlay}
## Sources and provenance

| Component | Source | Item | Data last edit | Retrieved | Records | Checksum (sha-256 of payload) |
|---|---|---|---|---|---|---|
{chr(10).join(srcs)}
{files_text(provenance)}
Machine-readable copy: [`provenance.json`](./provenance.json) (also in `collection.json` and the Parquet footer).

## Schema

| Column | Type | Description |
|---|---|---|
{chr(10).join(rows)}

Native attributes keep the source layer's names; a native name equal to a gazetteer column ignoring case
(`NAME` vs `name`) is suffixed `_src`.

{files_section}## Quick start

{quick}

## Changes

{changes_text(cfg, version)}
"""


def display_text(cfg: dict) -> str:
  """how a `display` collection is drawn (README / AGENTS), for outside readers: no geometry here, draw `via`."""
  d, slug = cfg["display"], cfg["slug"]
  return f"""Search it in the gazetteer index (names, ids, extents, areas; no geometry):

```sql
SELECT place_id, source_id, name, area_km2
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet')
WHERE collection = '{slug}'
ORDER BY name;
```

**Drawing it.** `{slug}` has no map tiles of its own. In `layers.json` its row has `kind: "derived"` and
`display: {{"via": "{d['via']}", "id_from": "{d['id_from']}"}}`: draw the PMTiles of the `{d['via']}` collection (layer
`{d['via']}`) and show each `{slug}` place in the `{d['via']}` feature whose `place_id` equals the place's `{d['id_from']}`
value. That value is the parquet column `{d['id_from']}` and also the index row's `source_id`, so a reader of the public
index needs no parquet (e.g. place `FAOHS:21` has `source_id` `FAO:21`: draw feature `FAO:21`). The `{d['via']}` feature
is the whole parent area, not the piece itself: highlight or label it, and say that the piece is only the part of it
that this collection covers. Do not mirror or redistribute the pieces."""


def reference_quick_start(cfg: dict) -> str:
  if cfg.get("display") and not cfg.get("reference"):
    return display_text(cfg)
  ref = cfg["reference"]
  wfs =(f"\nOne place's boundary, from the publisher (replace `{{source_id}}` with the index row's `source_id`):\n\n"
         f"```\n{ref['feature_url']}\n```\n") if ref.get("feature_url") else ""
  return f"""Search it in the gazetteer index (names, ids, extents, areas and links back; no geometry):

```sql
SELECT place_id, source_id, name, area_km2, url
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet')
WHERE collection = '{cfg['slug']}'
ORDER BY name;
```

Map tiles, served by the publisher (XYZ, {ref.get('tile_size', 256)} px PNG; `layers.json` row `kind: "raster"`):

```
{ref['tiles']}
```
{wfs}"""


def agents(cfg: dict) -> str:
  slug = cfg["slug"]
  if is_reference(cfg):
    why = ("The collection is computed from a collection whose publisher asked that its products not be republished"
           if cfg.get("display") else "The publisher asked that its products not be republished")
    return f"""# AGENTS.md - {cfg['title']}

Guidance for AI agents and LLMs working with this collection.

## Overview

{' '.join(cfg['description'].split())}

Licence {cfg['license']}; credit: {' '.join(cfg['attribution'].split())}

## This is a reference collection

{why}, so there is **no parquet or PMTiles here**. Do not mirror
or redistribute its boundaries; link to the publisher ({source_link(cfg)['href']}) and each place's own page (the
index `url` column).

{reference_quick_start(cfg)}"""
  if not offers_files(cfg):
    return f"""# AGENTS.md - {cfg['title']}

Guidance for AI agents and LLMs working with this collection.

## Overview

{' '.join(cfg['description'].split())}

Licence {cfg['license']}; credit: {' '.join(cfg['attribution'].split())}

## Data

{no_download_line(cfg)} Do not mirror or redistribute the files; link to the publisher and each place's own page (the
index `url` column).

## Find a place

```sql
SELECT place_id, source_id, name, area_km2, url
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/index/places_index.parquet')
WHERE collection = '{slug}' AND name ILIKE '%california%';
```
"""
  return f"""# AGENTS.md - {cfg['title']}

Guidance for AI agents and LLMs working with this collection.

## Overview

{' '.join(cfg['description'].split())}

Licence {cfg['license']}; credit: {' '.join(cfg['attribution'].split())}

## Find a place

```sql
SELECT * FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/{slug}/places.parquet')
WHERE name ILIKE '%california%';
```

`place_id` is unique and prefixed; `status` / `status_source` / `status_date` say whether the place is current and
where that is documented. Check `status` before treating a lease or area as live.

## Render on a map

Load `places.pmtiles` (layer `{slug}`) into MapLibre GL via the PMTiles protocol; `styles/default.json` is a starting style.
"""

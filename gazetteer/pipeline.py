"""build one collection end to end (fetch -> normalise -> GeoParquet -> PMTiles -> STAC) and detect source changes."""
from __future__ import annotations

import json
import logging
import shutil
from pathlib import Path

import pyarrow.parquet as pq
import requests

from . import calcofi, fetch, stac, store, tiles
from .fetch import SourceResult
from .table import build_rows, to_table, write_geoparquet
from .validate import check_parquet, check_pmtiles

log = logging.getLogger(__name__)


REPO = Path(__file__).resolve().parent.parent
CARRY_KINDS = {"onms_gis_page"}   # source kinds that carry the geometry of an unchanged file from the published catalog
NO_TILES = {"min_zoom": 0, "max_zoom": 0, "center": [0, 0, 0]}   # the PMTiles header of a collection that has none (`display`)


def fetch_source(src: dict, cache: Path, delay: float = 0.5, s=None, cfg: dict | None = None,
                 published_base: str | None = None, rebuild_geometry: list[str] | None = None) -> SourceResult:
  """fetch one configured source (ArcGIS layer, zipped shapefile, WFS layer, a page of zips ...) into the cache directory.

  `cfg`, `published_base` and `rebuild_geometry` serve a kind that carries the geometry of an unchanged file from the
  published catalog (onms_gis_page): the collection's config, the catalog to read (see published_file) and the codes
  to build from their file anyway."""
  if src["kind"] == "arcgis":
    return fetch.fetch_arcgis(src, delay=delay, raw_dir=cache / "raw" / (src.get("component") or "layer"), s=s)
  if src["kind"] == "shapefile_zip":
    return fetch.fetch_shapefile_zip(src, cache, s=s)
  if src["kind"] == "calcofi_positions":
    return calcofi.fetch_calcofi(src, cache, s=s)
  if src["kind"] == "wfs":
    from .fetch_wfs import fetch_wfs   # OGC WFS 2.0 GeoJSON (Marine Regions product layers)
    return fetch_wfs(src, delay=max(delay, 1.0), s=s)
  if src["kind"] == "navigator_export":
    from .navigator import fetch_navigator_export   # ProtectedSeas Navigator Direct Data Export (local files)
    return fetch_navigator_export(src, cache)
  if src["kind"] == "derive":
    from .derive import fetch_derive   # computed from other collections' built parquet (PLACES_INTERNAL / PLACES_STAGING)
    return fetch_derive(src)
  if src["kind"] == "onms_gis_page":
    from .onms import fetch_onms_gis_page   # NOAA ONMS GIS data page: one zipped boundary shapefile per sanctuary
    read = (lambda rel, dest: published_file(published_base, rel, dest, s)) if published_base else None
    return fetch_onms_gis_page(src, cache, s=s, slug=(cfg or {}).get("slug"),
                               config_dir=Path(cfg["_path"]).parent if cfg and cfg.get("_path") else None,
                               published=read, rebuild=rebuild_geometry)
  raise ValueError(f"unknown source kind {src['kind']}")


def provenance_record(cfg: dict, results: list[SourceResult], rows: int, dropped: list[str], version: str, now: str) -> dict:
  """per-layer provenance: source url, item id, data last edit, retrieval time, record count, payload checksum."""
  return {
    "slug": cfg["slug"], "version": version, "built": now, "record_count": rows,
    "sources": [{"source_url": r.source_url, "source_item_id": r.item_id, "component": r.component,
                 "data_last_edit": r.data_last_edit, "retrieved": r.retrieved, "record_count": r.record_count,
                 "checksum": r.checksum, **{k: v for k, v in r.extra.items() if v not in (None, "")}} for r in results],
    "dropped": dropped,
  }


def build_layer(cfg: dict, staging: Path, cache: Path, version: str | None = None, delay: float = 0.5,
                published_base: str | None = None, rebuild_geometry: list[str] | None = None) -> dict:
  """fetch, normalise and write catalog/staging/<slug>/; returns a summary dict. raises on any failed check.

  `published_base` (the catalog's URL or `store:<prefix>`, as for `detect`) is where a source that carries the geometry
  of an unchanged file reads its published rows; `rebuild_geometry` names the places to build from their file anyway
  (`['*']`: all of them). both go to fetch_source for the kinds in CARRY_KINDS only; every other kind is fetched as before."""
  slug = cfg["slug"]
  version = version or cfg["version"]
  out = staging / slug
  if out.exists():
    shutil.rmtree(out)
  (out / "styles").mkdir(parents=True)
  s = fetch.session()
  carry = {"cfg": cfg, "published_base": published_base, "rebuild_geometry": rebuild_geometry}
  results = [fetch_source(src, cache / slug, delay, s, **(carry if src["kind"] in CARRY_KINDS else {})) for src in cfg["sources"]]
  now = fetch.now_iso()
  rows, fields, dropped = build_rows(cfg, results, version)
  table = to_table(rows, fields)
  prov = provenance_record(cfg, results, len(rows), dropped, version, now)
  geo = write_geoparquet(table, out / "places.parquet", prov, cfg.get("row_group_size"))
  if cfg.get("display"):
    header = NO_TILES       # drawn by another collection's PMTiles (config `display`): none of our own
  else:
    tiles.build_pmtiles(out / "places.parquet", out / "places.pmtiles", slug, cfg["title"],
                        cfg["description"], cfg["attribution"], cfg.get("tile_properties"), cfg.get("tile_maxzoom"),
                        bool(cfg.get("tile_keep_all")), cfg.get("tile_args"))
    header, _ = tiles.read_pmtiles(out / "places.pmtiles")
  write_metadata(cfg, out, table, geo, prov, header, now, version)
  problems = check_parquet(out / "places.parquet", cfg) + ([] if cfg.get("display") else check_pmtiles(out / "places.pmtiles", slug))
  if problems:
    raise RuntimeError(f"{slug}: " + "; ".join(problems))
  return {"slug": slug, "features": table.num_rows, "parquet_bytes": (out / "places.parquet").stat().st_size,
          "pmtiles_bytes": (out / "places.pmtiles").stat().st_size if (out / "places.pmtiles").exists() else 0,
          "license": cfg["license"], "dropped": dropped, "max_zoom": header["max_zoom"]}


def write_metadata(cfg: dict, out: Path, table, geo: dict, prov: dict, header: dict, now: str, version: str) -> dict:
  """style, provenance.json, AGENTS.md, README.md and collection.json for the files already in `out`."""
  (out / "styles").mkdir(exist_ok=True)
  (out / "styles" / "default.json").write_text(json.dumps(stac.style_json(cfg["slug"], header["max_zoom"], "Mixed" if cfg.get("mixed_geometry") else cfg.get("geometry_type", "MultiPolygon"), cfg.get("style")), indent=2) + "\n")
  (out / "provenance.json").write_text(json.dumps(prov, indent=2, default=str) + "\n")
  (out / "AGENTS.md").write_text(stac.agents(cfg))
  # the README lists the asset sizes, so write a placeholder first, build the collection, then fill it in
  (out / "README.md").write_text("")
  coll = stac.build_collection(cfg, table, geo, prov, out, header, now, cfg.get("column_docs") or {})
  (out / "README.md").write_text(stac.readme(cfg, table, prov, coll, version))
  coll = stac.build_collection(cfg, table, geo, prov, out, header, now, cfg.get("column_docs") or {})
  (out / "collection.json").write_text(json.dumps(coll, indent=2, default=str) + "\n")
  return coll


def restac_layer(cfg: dict, staging: Path, version: str | None = None) -> dict:
  """rewrite a staged collection's metadata from its YAML and staged files, without fetching or rebuilding the data
  (e.g. after a metadata-only config change such as `reference` or `place_url`). the build time stays the staged one.
  `version` sets a new collection version for a metadata-only republish (e.g. mr_* 1.0.1 for `info_url`, 2026-10-20:
  a rebuild would re-download every Marine Regions layer from VLIZ); the rows keep the version they were built with."""
  import pyarrow.parquet as pq
  out = staging / cfg["slug"]
  pf = pq.ParquetFile(out / "places.parquet")
  geo = json.loads(pf.schema_arrow.metadata[b"geo"])
  prov = json.loads((out / "provenance.json").read_text())
  header = NO_TILES if cfg.get("display") else tiles.read_pmtiles(out / "places.pmtiles")[0]
  old = json.loads((out / "collection.json").read_text())
  if version:
    prov["version"] = version
  coll = write_metadata(cfg, out, _SchemaRows(pf), geo, prov, header, old["updated"], prov["version"])
  return {"slug": cfg["slug"], "reference": bool(coll.get("gazetteer:reference")), "assets": sorted(coll["assets"])}


def repack_layer(cfg: dict, staging: Path) -> dict:
  """rewrite a staged collection's places.parquet and PMTiles from its staged rows with the current writer and tile
  settings, without fetching: for a writer change (small row groups, so one place is a range read: the mr_* of
  2026-10-08 were one 164 MB group) or a tile setting change (`tile_args`), where a rebuild would re-download the layer
  (Marine Regions from VLIZ). the rows, provenance and build time stay; the metadata is rewritten as restac_layer does."""
  slug = cfg["slug"]
  out = staging / slug
  pf = pq.ParquetFile(out / "places.parquet")
  prov = json.loads(pf.schema_arrow.metadata[b"gazetteer:provenance"])
  table = pf.read().replace_schema_metadata(None)
  tmp = out / "places.parquet.tmp"
  write_geoparquet(table, tmp, prov, cfg.get("row_group_size"))
  tmp.replace(out / "places.parquet")
  if not cfg.get("display"):
    tiles.build_pmtiles(out / "places.parquet", out / "places.pmtiles", slug, cfg["title"],
                        cfg["description"], cfg["attribution"], cfg.get("tile_properties"), cfg.get("tile_maxzoom"),
                        bool(cfg.get("tile_keep_all")), cfg.get("tile_args"))
  restac_layer(cfg, staging)
  problems = check_parquet(out / "places.parquet", cfg) + ([] if cfg.get("display") else check_pmtiles(out / "places.pmtiles", slug))
  if problems:
    raise RuntimeError(f"{slug}: " + "; ".join(problems))
  md = pq.ParquetFile(out / "places.parquet").metadata
  return {"slug": slug, "features": md.num_rows, "row_groups": md.num_row_groups,
          "parquet_bytes": (out / "places.parquet").stat().st_size,
          "pmtiles_bytes": (out / "places.pmtiles").stat().st_size if (out / "places.pmtiles").exists() else 0}


class _SchemaRows:
  """what stac.build_collection / readme read from a table (schema and row count), without loading the geometry."""
  def __init__(self, pf):
    self.schema, self.num_rows = pf.schema_arrow, pf.metadata.num_rows


def published_json(base_url: str, rel: str, s=None) -> dict | None:
  """a JSON file of the published catalog, or None when it is not published (yet). `base_url` is the catalog's URL, read
  over https (403 / 404 is "not published"), or `store:<prefix>` (e.g. `store:gazetteer`, what the sync workflow
  passes): the store itself through om-publish.sh (gazetteer/store.py), where "not published" is the store saying so
  and any other failure raises store.StoreError, which stops the run (it is not one collection's failed probe)."""
  if base_url.startswith(store.SCHEME):
    try:
      return store.get_json(f"{store.key_of(base_url.rstrip('/'))}/{rel}")
    except store.NotPublished:
      return None
  s = s or fetch.session()
  r = s.get(f"{base_url.rstrip('/')}/{rel}", timeout=60)
  if r.status_code in (403, 404):
    return None
  r.raise_for_status()
  return r.json()


def published_file(base_url: str, rel: str, dest: Path, s=None) -> Path | None:
  """a file of the published catalog written to `dest` (returned), or None when it is not published. `base_url` as for
  published_json: the catalog's URL over https (403 / 404 is "not published") or `store:<prefix>` for the store itself.
  any other failure raises, and nothing is left at `dest` by a read that failed."""
  dest = Path(dest)
  if base_url.startswith(store.SCHEME):
    try:
      return store.get(f"{store.key_of(base_url.rstrip('/'))}/{rel}", dest)
    except store.NotPublished:
      return None
  s = s or fetch.session()
  r = s.get(f"{base_url.rstrip('/')}/{rel}", timeout=300)
  if r.status_code in (403, 404):
    return None
  r.raise_for_status()
  dest.parent.mkdir(parents=True, exist_ok=True)
  part = dest.with_name(dest.name + ".part")
  part.write_bytes(r.content)
  part.replace(dest)
  return dest


def published_provenance(base_url: str, slug: str, s=None) -> dict | None:
  """the provenance.json published for a collection, or None when it is not published (yet)."""
  return published_json(base_url, f"{slug}/provenance.json", s)


def changed_sources(cfg: dict, published: dict | None, probes: list[dict]) -> str | None:
  """None when every source matches the published record, else a short reason.

  per source: a served data_last_edit and the record count are compared; static downloads compare the HTTP
  validators (ETag / Last-Modified / Content-Length); a layer that serves no edit date is re-fetched (small) and
  compared on its payload checksum, which the caller puts in probe['checksum']; a source made of several downloads
  (probe['files'], e.g. onms_gis_page) is compared file by file (`changed_files`).
  """
  if published is None:
    return "not published yet"
  old = published.get("sources", [])
  if len(old) != len(probes):
    return "source list changed"
  for o, p in zip(old, probes):
    if p.get("data_last_edit") is not None:
      if o.get("data_last_edit") != p["data_last_edit"]:
        return f"data_last_edit {o.get('data_last_edit')} -> {p['data_last_edit']}"
      if o.get("record_count") != p.get("record_count"):
        return f"record_count {o.get('record_count')} -> {p.get('record_count')}"
    elif "checksum" in p:
      if o.get("checksum") != p["checksum"]:
        return "payload checksum changed"
    elif "files" in p:
      why = changed_files(o.get("files"), p["files"])
      if why:
        return why
    else:
      oh = o.get("http") or {}
      for k in ("etag", "last_modified", "content_length"):
        if p.get(k) and oh.get(k) != p[k]:
          return f"download {k} {oh.get(k)} -> {p[k]}"
  return None


def changed_files(old: list[dict] | None, new: list[dict]) -> str | None:
  """a source made of several downloads listed on a page (onms_gis_page: one zip per sanctuary): None when the list of
  files and every file's url and HTTP validators match the published record, else what changed, by file name. a
  validator the server does not send now is not compared (as for a single download)."""
  if not old:
    return "the published record lists no files (not built from this page yet)"
  o, n = {f["file"]: f for f in old}, {f["file"]: f for f in new}
  added, gone = sorted(set(n) - set(o)), sorted(set(o) - set(n))
  if added or gone:
    return "file list changed: " + ", ".join([f"+{f}" for f in added] + [f"-{f}" for f in gone])
  for name in sorted(n):
    for k in ("url", "etag", "last_modified", "content_length"):
      if n[name].get(k) and o[name].get(k) != n[name][k]:
        return f"{name} {k} {o[name].get(k)} -> {n[name][k]}"
  return None


def detect(cfg: dict, base_url: str, s=None) -> dict:
  """{'slug', 'changed', 'reason'} by comparing the sources' change tokens with the published provenance."""
  s = s or fetch.session()
  published = published_provenance(base_url, cfg["slug"], s)
  probes = []
  for src in cfg["sources"]:
    if src["kind"] == "arcgis":
      p = fetch.probe_arcgis(s, src)
      if p["data_last_edit"] is None:               # no edit date served: compare the payload itself
        p["checksum"] = fetch.fetch_arcgis(src, s=s).checksum
      probes.append(p)
    elif src["kind"] == "wfs":
      from .fetch_wfs import probe_wfs      # layer title (product version) + feature count
      probes.append(probe_wfs(s, src))
    elif src["kind"] == "derive":
      from .derive import probe_derive      # the inputs' checksum (unchanged when they are not on this machine)
      probes.append(probe_derive(src, published))
    elif src["kind"] == "navigator_export":
      from .navigator import probe_navigator_export   # the local export's checksum (none on the runner: unchanged)
      probes.append(probe_navigator_export(src, REPO / "cache" / cfg["slug"], published))
    elif src["kind"] == "onms_gis_page":
      from .onms import probe_onms_gis_page   # the page's zip links and every zip's validators after redirects
      probes.append(probe_onms_gis_page(s, src))
    elif src["kind"] == "calcofi_positions":
      probes.append(calcofi.probe_calcofi(s, src))   # the station table where the station page links it now
    else:
      probes.append(fetch.probe_shapefile_zip(s, src))
  reason = changed_sources(cfg, published, probes)
  return {"slug": cfg["slug"], "changed": reason is not None, "reason": reason or "unchanged"}


def detect_all(cfgs: list[dict], base_url: str, detect_one=None) -> list[dict]:
  """`detect` for every config; a collection whose probe fails is reported (`changed` False, `error` True, the reason)
  instead of stopping the others. e.g. NOAA's CDN served a cached redirect to an expired pre-signed S3 URL over IPv6
  (403 "Request has expired", 2026-10-16) while IPv4 got the file; NOAA's maritime boundaries MapServer answered
  "Could not find service" (an ArcGIS error body, RuntimeError, 2026-10-19)."""
  detect_one = detect_one or detect
  out = []
  for cfg in cfgs:
    try:
      out.append(detect_one(cfg, base_url))
    except (requests.RequestException, OSError, RuntimeError, ValueError, KeyError) as e:
      out.append({"slug": cfg["slug"], "changed": False, "error": True,
                  "reason": f"probe failed: {type(e).__name__}: {str(e)[:200]}"})
  return out


def held(row: dict, cfg: dict, named: bool) -> dict:
  """a detect row as the scheduled sync acts on it: a collection whose YAML says `rebuild: on_request` and whose source
  changed is reported (`held` True, the reason kept) but not marked changed, unless the run names it (`named`: a
  dispatch of sync.yml with its slug). noaa_sanctuaries: the monthly area check (area_check.py) decides whether a changed
  zip is a change of the boundary, and a person rebuilds it; the weekly sync never rebuilds it by itself."""
  if named or not row.get("changed") or cfg.get("rebuild", "auto") != "on_request":
    return row
  return {**row, "changed": False, "held": True,
          "reason": f"{row['reason']} (held: rebuilt on request, after the monthly area check; run sync.yml with slug "
                    f"{cfg['slug']})"}


def bump_patch(version: str) -> str:
  """'1.0.3' -> '1.0.4' (the sync workflow's version for a rebuilt collection)."""
  major, minor, patch = (int(x) for x in version.split("."))
  return f"{major}.{minor}.{patch + 1}"


def next_version(cfg: dict, base_url: str, s=None) -> str:
  """the version the sync builds: the published current_version of the collection with its patch number bumped. the
  config's version instead when the collection is not in the published versions.json yet, or when the config is ahead
  of what is published: a minor or major bump made by hand with the change that needs it (noaa_sanctuaries 2.0.0: new
  ids and row count), which a patch bump of the published 1.1.1 would have released as 1.1.2."""
  root = published_json(base_url, "versions.json", s)
  if root is None:
    return cfg["version"]
  cur = (root.get("collections", {}).get(cfg["slug"]) or {}).get("current_version")
  if not cur or stac.semver(cfg["version"]) > stac.semver(cur):
    return cfg["version"]
  return bump_patch(cur)

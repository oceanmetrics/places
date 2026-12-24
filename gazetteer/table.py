"""rows -> the gazetteer GeoParquet 1.1 table (common columns, native attributes, bbox struct, WKB geometry)."""
from __future__ import annotations

import datetime as dt
import json
import logging
from pathlib import Path

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pyproj
import shapely

from .bbox import geometries_bbox
from .config import source_setting
from .fetch import SourceResult
from .calcofi import clean_simple_geometry
from .geom import clean_geometry, rings_counterclockwise
from .ids import build_place_ids, check_place_ids, suffix_duplicates
from .mixed import clean_mixed_geometry, morton_order
from .lines import clean_multiline_geometry
from .fmt import render
from .status import history_json, load_events, resolve_status, row_events, unmatched_events, upstream_status

log = logging.getLogger(__name__)

COMMON = ["place_id", "authority", "source_id", "name", "place_type", "geom_type", "status", "status_source",
          "status_date", "status_upstream", "status_history", "source_url", "source_date", "retrieved", "version",
          "license", "attribution"]
# added 2026-10 (status_upstream: the source's own status code; status_history: JSON event list): written on every
# build, but collections built before then lack them, so the checks do not require them
COMMON_ADDED = ["status_upstream", "status_history"]
RESERVED = {c.lower() for c in COMMON} | {"component", "bbox", "geometry"}
TS = pa.timestamp("ms", tz="UTC")
BBOX = pa.struct([("xmin", pa.float64()), ("ymin", pa.float64()), ("xmax", pa.float64()), ("ymax", pa.float64())])


def native_names(fields: list[dict]) -> dict[str, str]:
  """native attribute name -> parquet column name. natives keep their names, except one that equals a gazetteer
  column ignoring case (NAME vs name: DuckDB treats column names case-insensitively) gets a '_src' suffix."""
  out = {}
  for f in fields:
    n = f["name"]
    out[n] = f"{n}_src" if n.lower() in RESERVED else n
  return out


def coerce(value, typ: str):
  """a native value -> the Python value for its Arrow type (Esri dates are epoch milliseconds)."""
  if value is None or (isinstance(value, float) and np.isnan(value)):
    return None
  if typ == "bool":
    return bool(value)
  if typ == "int":
    return int(value)
  if typ == "float":
    return float(value)
  if typ == "date":
    if isinstance(value, (int, float)):
      return dt.datetime.fromtimestamp(value / 1000, dt.timezone.utc)
    if isinstance(value, str):
      return dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    return value
  return str(value)


def arrow_type(typ: str) -> pa.DataType:
  return {"int": pa.int64(), "float": pa.float64(), "date": TS, "bool": pa.bool_()}.get(typ, pa.string())


def _iso_day(iso: str | None) -> dt.date | None:
  return dt.date.fromisoformat(iso[:10]) if iso else None


def build_rows(cfg: dict, results: list[SourceResult], version: str | None = None) -> tuple[list[dict], list[dict], list[str]]:
  """normalise fetched sources into (rows, native field defs, dropped notes).

  each row dict holds the common columns, `component` (when configured), the natives under their column
  names and `_geom` (clean shapely MultiPolygon). features with no usable polygon are dropped and reported.

  a feature that carries `wkb` (the bytes of a geometry built before, e.g. onms_gis_page for a file that did not
  change) is not cleaned again: its `geometry` is those bytes parsed, and the row keeps them as `_wkb`, which
  `to_table` writes as they are. cleaning would re-derive the outline (ring order, a vertex here and there), and
  what is keyed on the exact outline downstream (cached statistics) would be computed again for nothing.
  """
  maps = cfg.get("maps") or {}
  events_cfg = (cfg.get("status") or {}).get("events")
  events = load_events(Path(cfg["_sources_dir"]) / events_cfg["file"]) if events_cfg else None
  events_key = events_cfg["key"] if events_cfg else None
  version = version or cfg["version"]
  gtype = cfg.get("geometry_type", "MultiPolygon")   # Point / LineString collections skip the polygon cleaning
  rows, fields, dropped = [], [], []
  seen_types: dict[str, str] = {}
  for src_cfg, res in zip(cfg["sources"], results):
    names = native_names(res.fields)
    for f in res.fields:
      col = names[f["name"]]
      if seen_types.setdefault(col, f["type"]) != f["type"]:
        raise ValueError(f"column {col} has type {seen_types[col]} and {f['type']} in different sources")
      if col not in [x["name"] for x in fields]:
        fields.append({"name": col, "type": f["type"], "native": f["name"]})
    keep = []
    dropped += res.extra.get("dropped") or []
    for ft in res.features:
      g = (ft["geometry"] if ft.get("wkb") is not None
           else clean_mixed_geometry(ft["geometry"]) if cfg.get("mixed_geometry")
           else clean_geometry(ft["geometry"]) if gtype == "MultiPolygon"
           else clean_multiline_geometry(ft["geometry"]) if gtype == "MultiLineString"
           else clean_simple_geometry(ft["geometry"], gtype))
      if g is None:
        dropped.append(f"{ft.get('source_url') or res.source_url}: dropped feature with no polygon (attributes: "
                       f"{ {k: v for k, v in ft['properties'].items() if v not in (None, '')} })")
        continue
      keep.append((ft, g))
    attrs = [ft["properties"] for ft, _ in keep]
    pid_cfg = source_setting(cfg, src_cfg, "place_id")
    ids = build_place_ids(pid_cfg, attrs, maps)
    check_place_ids(ids, pid_cfg["pattern"])
    if events:
      unmatched_events(events, attrs, events_key)
    ftypes = {f["name"]: f["type"] for f in res.fields}
    for (ft, g), pid in zip(keep, ids):
      props = ft["properties"]
      # a source made of one file per place (onms_gis_page) gives each feature its own url and edit date
      url, edit = ft.get("source_url") or res.source_url, ft.get("data_last_edit") or res.data_last_edit
      st = resolve_status(cfg["status"], props, edit, events, events_key, res.retrieved)
      row = {
        "place_id": pid, "authority": cfg["authority"],
        "source_id": render(source_setting(cfg, src_cfg, "source_id"), props, maps),
        "name": render(source_setting(cfg, src_cfg, "name"), props, maps),
        "place_type": cfg["place_type"], "geom_type": g.geom_type if cfg.get("mixed_geometry") else gtype,
        "status": st[0], "status_source": st[1], "status_date": st[2],
        "status_upstream": upstream_status(cfg["status"], props),
        "status_history": history_json(row_events(props, events, events_key)),
        "source_url": url,
        "source_date": _iso_day(edit) or _iso_day(res.retrieved),
        "retrieved": dt.datetime.fromisoformat(res.retrieved.replace("Z", "+00:00")),
        "version": version, "license": cfg["license"], "attribution": " ".join(cfg["attribution"].split()),
        "_geom": g,
      }
      if ft.get("wkb") is not None:
        row["_wkb"] = ft["wkb"]
      if src_cfg.get("component"):
        row["component"] = src_cfg["component"]
      for nat, col in names.items():
        row[col] = coerce(props.get(nat), ftypes[nat])
      rows.append(row)
  if cfg.get("id_collisions") == "suffix_component":
    # one feature served as a point and a polygon: the first source in the config keeps the bare id, the others get ':<component>'
    comp_rank = {s.get("component"): k for k, s in enumerate(cfg["sources"])}
    new = suffix_duplicates([r["place_id"] for r in rows], [r.get("component") or "part" for r in rows],
                            [(comp_rank[r.get("component")], i) for i, r in enumerate(rows)])
    for r, pid in zip(rows, new):
      r["place_id"] = pid
  all_ids = [r["place_id"] for r in rows]
  if len(set(all_ids)) != len(all_ids):
    raise ValueError("place_id is not unique across the collection's sources")
  if cfg.get("spatial_sort"):     # cluster neighbours so a reader can skip row groups (row groups are tiny, see auto_row_group_size)
    rows = [rows[i] for i in morton_order([r["_geom"] for r in rows])]
  elif cfg.get("id_sort"):        # narrow place_id ranges per row group: getPlace reads one group (spatial order made a
    rows = sorted(rows, key=lambda r: r["place_id"])   # Navigator place page fetch ~1 GB, 2026-10-20)
  return rows, fields, dropped


def to_table(rows: list[dict], fields: list[dict]) -> pa.Table:
  """rows -> Arrow table: common columns, component, natives, bbox struct, WKB geometry (last). a row's `_wkb` (a
  geometry carried from an earlier build, see build_rows) is written byte for byte instead of its `_geom` encoded."""
  has_component = any("component" in r for r in rows)
  cols, arrays = [], []

  def add(name: str, typ: pa.DataType, values: list):
    cols.append(name)
    arrays.append(pa.array(values, type=typ))

  for c in COMMON:
    add(c, pa.date32() if c == "source_date" else TS if c == "retrieved" else pa.string(), [r[c] for r in rows])
  if has_component:
    add("component", pa.string(), [r.get("component") for r in rows])
  for f in fields:
    add(f["name"], arrow_type(f["type"]), [r.get(f["name"]) for r in rows])
  geoms = np.array([r["_geom"] for r in rows], dtype=object)
  b = shapely.bounds(geoms)
  cols.append("bbox")
  arrays.append(pa.StructArray.from_arrays([pa.array(b[:, i]) for i in range(4)], fields=list(BBOX)))
  cols.append("geometry")
  wkb = shapely.to_wkb(geoms, output_dimension=2, byte_order=1)
  arrays.append(pa.array([r.get("_wkb") or w for r, w in zip(rows, wkb)], type=pa.binary()))
  return pa.Table.from_arrays(arrays, names=cols)


def geo_metadata(table: pa.Table) -> dict:
  """GeoParquet 1.1 `geo` metadata for the table: WKB (the geom_type column: MultiPolygon, Point or LineString) in EPSG:4326 with the bbox covering.

  the file bbox crosses +/-180 (west > east) for a layer with places cut there (`bbox.geometries_bbox`), while the
  per-row bbox covering stays plain min/max for xmin <= x <= xmax filters. `orientation: counterclockwise` is stated
  only when it is true of every ring: `clean_geometry` winds them so, but a geometry carried byte for byte from another
  build (build_rows, `wkb`) keeps its own winding (the PMNM row of `places` 2.0.0 has clockwise shells)."""
  types = sorted(set(table.column("geom_type").to_pylist())) or ["MultiPolygon"]
  geoms = shapely.from_wkb([w for w in table.column("geometry").to_pylist() if w is not None])
  bbox = geometries_bbox(geoms)
  ccw = types == ["MultiPolygon"] and rings_counterclockwise(geoms)
  return {"version": "1.1.0", "primary_column": "geometry", "columns": {"geometry": {
    "encoding": "WKB", "geometry_types": types, "crs": pyproj.CRS.from_epsg(4326).to_json_dict(),
    "edges": "planar", **({"orientation": "counterclockwise"} if ccw else {}),
    "bbox": bbox,
    "covering": {"bbox": {k: ["bbox", k] for k in ("xmin", "ymin", "xmax", "ymax")}}}}}


# row groups ----
# a place lookup is a range read: the client fetches the footer, keeps the row groups whose place_id min/max admit the id,
# and reads those. so groups must be small (each group's place_id range near-exact, its bytes small), but every group
# adds ~ncols x FOOTER_BYTES_PER_COLUMN to the footer that every reader downloads once. auto_row_group_size picks the
# smallest group (1, 2, 3, ... rows) that keeps the footer under FOOTER_BUDGET; the row ORDER is untouched (spatial_sort
# keeps the per-group bbox tight).
FOOTER_BUDGET = 1 << 20           # at most ~1 MB of footer, and at most FOOTER_SHARE of the table's own bytes
FOOTER_SHARE = 0.10
FOOTER_BYTES_PER_COLUMN = 70      # measured: ~3.9 kB of footer per row group of the 55-column mpa_inventory
STATS_COLUMNS = ["place_id", "bbox.xmin", "bbox.ymin", "bbox.xmax", "bbox.ymax"]   # the only statistics a reader prunes on


def auto_row_group_size(table: pa.Table) -> int:
  """rows per row group: as few as the footer budget allows (1 for most polygon/line layers), all rows when tiny.

  budget = min(FOOTER_BUDGET, FOOTER_SHARE x table bytes); groups = budget / (columns x FOOTER_BYTES_PER_COLUMN);
  rows per group = ceil(rows / groups). a table whose budget cannot pay for a second group stays one group.
  """
  n = table.num_rows
  if n <= 1:
    return max(n, 1)
  budget = min(FOOTER_BUDGET, FOOTER_SHARE * table.nbytes)
  groups = int(budget // (table.num_columns * FOOTER_BYTES_PER_COLUMN))
  return n if groups <= 1 else -(-n // min(groups, n))


def write_geoparquet(table: pa.Table, path: Path, provenance: dict, row_group_size: int | None = None) -> dict:
  """write GeoParquet 1.1 (zstd) with the geo metadata and the provenance record; returns the geo metadata.

  `row_group_size` None picks auto_row_group_size (small groups, so a getPlace by place_id is a real range read);
  a config's `row_group_size` overrides it. pyarrow writes any group size (DuckDB cannot go below 2048 rows).
  statistics are kept only for place_id and the bbox fields, which keeps the footer small.
  """
  geo = geo_metadata(table)
  meta = {b"geo": json.dumps(geo).encode(), b"gazetteer:provenance": json.dumps(provenance).encode()}
  path.parent.mkdir(parents=True, exist_ok=True)
  pq.write_table(table.replace_schema_metadata(meta), path, compression="zstd",
                 row_group_size=row_group_size or auto_row_group_size(table), write_statistics=STATS_COLUMNS)
  return geo

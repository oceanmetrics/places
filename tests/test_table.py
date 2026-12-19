import datetime as dt
import json

import pyarrow.parquet as pq
import pytest
import shapely
from shapely.geometry import Polygon

from conftest import lease_cfg, lease_result, square
from gazetteer.table import COMMON, build_rows, coerce, native_names, to_table, write_geoparquet
from gazetteer.validate import check_parquet


def build(tmp_path, rows=None):
  cfg = lease_cfg(tmp_path)
  rows = rows or [(71, "OCS-P 0561", "Commercial", "RWE", square(-124, 41)),
                  (500, "OCS-A 0497", "Easement", "VA DOE", square(-75, 36)),
                  (477, "OCS-A 0497", "Commercial", "VA DOE", square(-76, 36))]
  r, fields, dropped = build_rows(cfg, [lease_result(rows)])
  return cfg, r, fields, dropped, to_table(r, fields)


def test_common_columns_come_first_then_natives_then_bbox_and_geometry(tmp_path):
  _, _, _, _, t = build(tmp_path)
  assert t.column_names[:len(COMMON)] == COMMON
  assert t.column_names[-2:] == ["bbox", "geometry"]
  assert {"OBJECTID", "LEASE_NUMBER", "LEASE_TYPE", "COMPANY"} <= set(t.column_names)


def test_native_name_equal_to_a_common_column_ignoring_case_is_suffixed(tmp_path):
  _, rows, fields, _, t = build(tmp_path)
  assert native_names([{"name": "NAME"}, {"name": "STATE"}, {"name": "Version"}]) == {
    "NAME": "NAME_src", "STATE": "STATE", "Version": "Version_src"}
  assert "NAME_src" in t.column_names and "NAME" not in t.column_names
  assert len({c.lower() for c in t.column_names}) == t.num_columns          # DuckDB is case-insensitive
  assert rows[0]["name"].startswith("OCS-P 0561 Commercial - RWE")          # the derived name is not clobbered


def test_license_and_attribution_on_every_row(tmp_path):
  _, rows, _, _, t = build(tmp_path)
  assert set(t.column("license").to_pylist()) == {"CC-PDDC"}
  assert all(v == "BOEM test credit" for v in t.column("attribution").to_pylist())


def test_place_ids_unique_and_extra_polygon_suffixed(tmp_path):
  _, _, _, _, t = build(tmp_path)
  assert sorted(t.column("place_id").to_pylist()) == ["BOEM:OCS-A 0497", "BOEM:OCS-A 0497:easement", "BOEM:OCS-P 0561"]


def test_feature_without_a_polygon_is_dropped_and_reported(tmp_path):
  rows = [(1, "OCS-A 0001", "Commercial", "X", square(0, 0)), (2, "OCS-A 0002", "Commercial", "Y", None)]
  _, r, _, dropped, t = build(tmp_path, rows)
  assert t.num_rows == 1 and len(dropped) == 1 and "no polygon" in dropped[0]


def test_a_feature_with_its_own_source_url_and_edit_date_puts_them_on_its_row(tmp_path):
  # a source made of one file per place (onms_gis_page: one zip per sanctuary); the other rows keep the source's
  cfg = lease_cfg(tmp_path, event_rows=[])
  res = lease_result([(1, "OCS-A 0001", "Commercial", "X", square(0, 0)), (2, "OCS-A 0002", "Commercial", "Y", square(5, 5))])
  res.features[1].update(source_url="https://example.test/files/two.zip", data_last_edit="2017-07-28T21:26:38Z")
  rows, _, _ = build_rows(cfg, [res])
  assert [r["source_url"] for r in rows] == ["https://example.test/FeatureServer/8", "https://example.test/files/two.zip"]
  assert [r["source_date"].isoformat() for r in rows] == ["2025-03-04", "2017-07-28"]
  assert [r["status_date"] for r in rows] == ["2025-03-04", "2017-07-28"]        # status.date: data_last_edit


def test_antimeridian_crossing_geometry_is_split_in_the_table(tmp_path):
  wrapped = Polygon([(170, 50), (-170, 50), (-170, 60), (170, 60), (170, 50)])
  _, _, _, _, t = build(tmp_path, [(1, "OCS-A 0001", "Commercial", "X", wrapped)])
  g = shapely.from_wkb(t.column("geometry").to_pylist())[0]
  assert g.geom_type == "MultiPolygon" and len(g.geoms) == 2 and g.bounds[0] == -180 and g.bounds[2] == 180


def test_esri_epoch_ms_becomes_a_utc_timestamp_and_numbers_are_coerced():
  assert coerce(686534400000, "date") == dt.datetime(1991, 10, 4, 0, 0, tzinfo=dt.timezone.utc)
  assert coerce(-55296000000, "date").year == 1968
  assert coerce("12", "int") == 12 and coerce(float("nan"), "float") is None and coerce(None, "string") is None


def test_geoparquet_roundtrip_is_valid_geoparquet_1_1(tmp_path):
  cfg, _, _, _, t = build(tmp_path)
  path = tmp_path / "places.parquet"
  geo = write_geoparquet(t, path, {"sources": [], "slug": "t_leases"})
  back = pq.ParquetFile(path)
  meta = json.loads(back.schema_arrow.metadata[b"geo"])
  assert meta["version"] == "1.1.0" and meta["primary_column"] == "geometry"
  col = meta["columns"]["geometry"]
  assert col["encoding"] == "WKB" and col["geometry_types"] == ["MultiPolygon"]
  assert col["covering"]["bbox"]["xmin"] == ["bbox", "xmin"]
  assert col["crs"]["id"] == {"authority": "EPSG", "code": 4326}
  assert back.read().num_rows == 3 and geo == meta
  assert json.loads(back.schema_arrow.metadata[b"gazetteer:provenance"])["slug"] == "t_leases"


def test_check_parquet_passes_a_good_file_and_flags_a_missing_licence(tmp_path):
  cfg, rows, fields, _, t = build(tmp_path)
  good = tmp_path / "good.parquet"
  write_geoparquet(t, good, {"sources": []})
  assert check_parquet(good, cfg) == []
  for r in rows:
    r["license"] = ""
  bad = tmp_path / "bad.parquet"
  write_geoparquet(to_table(rows, fields), bad, {"sources": []})
  assert any("empty license" in p for p in check_parquet(bad, cfg))


# row groups: a getPlace is a range read, so groups are small and the footer stays bounded ----
def _wide_table(n, cols=30, payload=2000):
  import pyarrow as pa
  data = {"place_id": [f"T:{i:05d}" for i in range(n)], "geom_type": ["Polygon"] * n}
  for c in range(cols - 4):
    data[f"c{c}"] = ["x"] * n
  data["bbox"] = pa.StructArray.from_arrays([pa.array([float(i)] * n) for i in range(4)], names=["xmin", "ymin", "xmax", "ymax"])
  # real WKB of about `payload` bytes (geo_metadata parses it for the file bbox): a circle of payload / 16 vertices
  wkb = shapely.to_wkb(shapely.Point(0, 0).buffer(1, quad_segs=max(1, payload // 64)))
  data["geometry"] = pa.array([wkb] * n, type=pa.binary())
  return pa.table(data)


def test_auto_row_group_size_is_one_row_for_a_modest_polygon_layer():
  from gazetteer.table import auto_row_group_size
  assert auto_row_group_size(_wide_table(300, payload=100_000)) == 1


def test_auto_row_group_size_grows_when_the_footer_budget_runs_out():
  from gazetteer.table import FOOTER_BUDGET, FOOTER_BYTES_PER_COLUMN, auto_row_group_size
  t = _wide_table(3000, payload=100_000)
  rg = auto_row_group_size(t)
  assert rg > 1 and -(-t.num_rows // rg) * t.num_columns * FOOTER_BYTES_PER_COLUMN <= FOOTER_BUDGET


def test_auto_row_group_size_keeps_a_tiny_table_in_one_group():
  from gazetteer.table import auto_row_group_size
  t = _wide_table(40, payload=10)
  assert auto_row_group_size(t) == 40


def test_written_row_groups_prune_a_place_id_lookup(tmp_path):
  """regression: one 5 MB row group (or Morton groups with overlapping place_id ranges) made getPlace read the whole file."""
  t = _wide_table(300, payload=50_000)
  write_geoparquet(t, tmp_path / "p.parquet", {})
  md = pq.ParquetFile(tmp_path / "p.parquet").metadata
  assert md.num_row_groups == 300 and all(md.row_group(i).num_rows == 1 for i in range(md.num_row_groups))
  pid = next(j for j in range(md.row_group(0).num_columns) if md.row_group(0).column(j).path_in_schema == "place_id")
  hit = [i for i in range(md.num_row_groups)
         if md.row_group(i).column(pid).statistics.min <= "T:00123" <= md.row_group(i).column(pid).statistics.max]
  assert hit == [123]
  # statistics only for place_id and bbox: the name-like columns carry none (a small footer)
  assert not md.row_group(0).column(1).is_stats_set


def test_a_feature_with_wkb_keeps_those_bytes_and_is_not_cleaned_again(tmp_path):
  # a geometry carried from an earlier build (onms_gis_page, an unchanged zip): clockwise shell, another ring start
  cfg = lease_cfg(tmp_path, event_rows=[])
  ring = [(1, 1), (1, 2), (2, 2), (2, 1), (1, 1)]
  carried = shapely.MultiPolygon([Polygon(ring)])
  wkb = shapely.to_wkb(carried, output_dimension=2, byte_order=1)
  res = lease_result([(1, "OCS-A 0001", "Commercial", "X", square(0, 0)), (2, "OCS-A 0002", "Commercial", "Y", carried)])
  res.features[1]["wkb"] = wkb
  rows, fields, dropped = build_rows(cfg, [res])
  t = to_table(rows, fields)
  first, second = t.column("geometry").to_pylist()
  assert second == wkb and not dropped
  assert first == shapely.to_wkb(shapely.MultiPolygon([square(0, 0)]), output_dimension=2, byte_order=1)   # cleaned as ever
  assert t.column("bbox").to_pylist()[1] == {"xmin": 1.0, "ymin": 1.0, "xmax": 2.0, "ymax": 2.0}
  # without `wkb` the same feature is cleaned: the shell is turned counter-clockwise and the bytes differ
  res.features[1].pop("wkb")
  rows, fields, _ = build_rows(cfg, [res])
  again = to_table(rows, fields).column("geometry").to_pylist()[1]
  assert again != wkb and shapely.from_wkb(again).equals(carried)


def test_orientation_is_stated_only_when_every_ring_winds_counterclockwise(tmp_path):
  from gazetteer.table import geo_metadata
  cfg = lease_cfg(tmp_path, event_rows=[])
  res = lease_result([(1, "OCS-A 0001", "Commercial", "X", square(0, 0)), (2, "OCS-A 0002", "Commercial", "Y", square(3, 3))])
  rows, fields, _ = build_rows(cfg, [res])
  assert geo_metadata(to_table(rows, fields))["columns"]["geometry"]["orientation"] == "counterclockwise"
  clockwise = shapely.MultiPolygon([Polygon([(3, 3), (3, 4), (4, 4), (4, 3), (3, 3)])])
  res.features[1].update(geometry=clockwise, wkb=shapely.to_wkb(clockwise, output_dimension=2, byte_order=1))
  rows, fields, _ = build_rows(cfg, [res])
  t = to_table(rows, fields)
  geo = geo_metadata(t)["columns"]["geometry"]
  assert "orientation" not in geo and geo["geometry_types"] == ["MultiPolygon"]
  write_geoparquet(t, tmp_path / "p.parquet", {})
  assert check_parquet(tmp_path / "p.parquet", cfg) == []                   # a valid file all the same


def test_check_parquet_flags_row_groups_larger_than_the_writer_makes(tmp_path):
  """regression: the staged mr_* of 2026-10-08 (mr_eez: 285 EEZs in one 164 MB group) predate auto_row_group_size and
  were only restac'd since, so reading one EEZ read the whole file; nothing flagged it."""
  t = _wide_table(300, payload=50_000)
  write_geoparquet(t, tmp_path / "old.parquet", {}, row_group_size=300)
  write_geoparquet(t, tmp_path / "new.parquet", {})
  cfg = {"slug": "mr_x", "license": "CC-BY-4.0"}
  rg = [p for p in check_parquet(tmp_path / "old.parquet", cfg) if "row groups" in p]
  assert rg == ["row groups of up to 300 rows where the writer makes 1: rewrite offline with `uv run build.py repack --slug mr_x`"]
  assert not [p for p in check_parquet(tmp_path / "new.parquet", cfg) if "row groups" in p]
  # a config's own row_group_size is the writer's rule for that collection
  assert not [p for p in check_parquet(tmp_path / "old.parquet", {**cfg, "row_group_size": 300}) if "row groups" in p]


def test_geo_bbox_crosses_the_antimeridian_while_the_row_bbox_stays_plain(tmp_path):
  """regression: the file bbox (and so the STAC extent) of a layer with a place cut at +/-180 was -180..180."""
  wrapped = Polygon([(170, 50), (-170, 50), (-170, 60), (170, 60), (170, 50)])
  _, _, _, _, t = build(tmp_path, [(1, "OCS-A 0001", "Commercial", "X", wrapped),
                                   (2, "OCS-A 0002", "Commercial", "Y", square(-160, 55))])
  path = tmp_path / "x.parquet"
  geo = write_geoparquet(t, path, {"sources": []})
  assert geo["columns"]["geometry"]["bbox"] == pytest.approx([170, 50, -159, 60])
  assert t.column("bbox").combine_chunks().field("xmin").to_pylist()[0] == -180     # covering: plain min/max
  assert check_parquet(path, lease_cfg(tmp_path)) == []


def test_check_parquet_flags_a_globe_spanning_geo_bbox(tmp_path):
  wrapped = Polygon([(170, 50), (-170, 50), (-170, 60), (170, 60), (170, 50)])
  _, _, _, _, t = build(tmp_path, [(1, "OCS-A 0001", "Commercial", "X", wrapped)])
  path = tmp_path / "x.parquet"
  write_geoparquet(t, path, {"sources": []})
  f = pq.ParquetFile(path)
  meta = dict(f.schema_arrow.metadata)
  geo = json.loads(meta[b"geo"])
  geo["columns"]["geometry"]["bbox"] = [-180.0, 50.0, 180.0, 60.0]                    # the old min/max
  meta[b"geo"] = json.dumps(geo).encode()
  pq.write_table(f.read().replace_schema_metadata(meta), path)
  assert any("antimeridian-aware" in p for p in check_parquet(path, lease_cfg(tmp_path)))

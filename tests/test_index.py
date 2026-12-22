"""scripts/build_index.py: exact index rows, bbox struct and the id crosswalk for a synthetic two-collection fixture."""
import importlib.util
import json
import sys
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import shapely
from shapely.geometry import LineString, Polygon

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "build_index.py"
spec = importlib.util.spec_from_file_location("build_index", SCRIPT)
bi = importlib.util.module_from_spec(spec)
sys.modules["build_index"] = bi
spec.loader.exec_module(bi)

BBOX_T = pa.struct([("xmin", pa.float64()), ("ymin", pa.float64()), ("xmax", pa.float64()), ("ymax", pa.float64())])


def square(x0, y0, size=2.0):
  return Polygon([(x0, y0), (x0 + size, y0), (x0 + size, y0 + size), (x0, y0 + size), (x0, y0)])


def bbox_of(g):
  x0, y0, x1, y1 = g.bounds
  return {"xmin": x0, "ymin": y0, "xmax": x1, "ymax": y1}


def write_layer(dirpath: Path, cols: dict, coll: dict):
  """a staged collection: places.parquet (WKB geometry + bbox struct) and collection.json."""
  dirpath.mkdir(parents=True, exist_ok=True)
  geoms = cols.pop("_geoms")
  cols["bbox"] = pa.array([bbox_of(g) for g in geoms], type=BBOX_T)
  cols["geometry"] = pa.array([shapely.to_wkb(g) for g in geoms], type=pa.binary())
  pq.write_table(pa.table(cols), dirpath / "places.parquet")
  (dirpath / "collection.json").write_text(json.dumps(coll))


@pytest.fixture
def staging(tmp_path):
  st = tmp_path / "staging"
  # collection 1: MPA Inventory rows carrying ProSeasID and WDPA_Cd (and a place with neither)
  g1, g2, g3 = square(-120, 30), square(-118, 33, 4.0), square(-100, 20)
  write_layer(st / "noaa_mpa_inventory", {
    "place_id": ["MPA:AAA1", "MPA:BBB2", "MPA:CCC3"], "name": ["Alpha", "Beta", "Gamma"],
    "place_type": ["protected_area"] * 3, "geom_type": ["MultiPolygon"] * 3, "area_km2": [10.5, None, 3.0],
    "license": ["CC-PDDC"] * 3, "attribution": ["NOAA MPA Center"] * 3, "version": ["1.0.0"] * 3,
    "ProSeasID": ["939", "1204.0", None], "WDPA_Cd": ["555", "0", " "], "_geoms": [g1, g2, g3],
  }, {"id": "noaa_mpa_inventory", "updated": "2026-10-01T00:00:00Z", "gazetteer:authority": "MPA"})
  # collection 2: marine regions with MRGID place_ids (one with a part suffix) and a native mrgid column;
  # no license/version/authority columns, so those come from the collection metadata
  l1 = LineString([(-10, 0), (10, 4)])
  write_layer(st / "mr_eez", {
    "place_id": ["MRGID:8439", "MRGID:5668:north", "PSGID:77"], "name": ["EEZ A", "EEZ B", "Reserve"],
    "mrgid": [8439, 5668, None], "_geoms": [square(-133, -28, 12.0), square(5, 5), l1],
  }, {"id": "mr_eez", "updated": "2026-10-02T00:00:00Z", "license": "CC-BY-4.0", "version": "2.0.0",
      "geoparquet:geometry_type": "MultiPolygon", "gazetteer:authority": "MRGID", "gazetteer:place_type": "eez",
      "gazetteer:attribution": "Flanders Marine Institute  (VLIZ)."})
  return st


def run(staging, out):
  srcs = bi.merge_sources([], bi.local_sources(staging))
  stats = bi.build(srcs, out)
  return srcs, stats, pq.read_table(out / "places_index.parquet").to_pylist(), pq.read_table(out / "crosswalk.parquet").to_pylist()


def test_discovery_is_sorted_local_and_wins_over_published(staging, tmp_path):
  loc = bi.local_sources(staging)
  assert [s.slug for s in loc] == ["mr_eez", "noaa_mpa_inventory"]
  pub = [bi.Source("mr_eez", tmp_path / "x.parquet", {}, "published"), bi.Source("zzz", tmp_path / "z.parquet", {}, "published")]
  merged = bi.merge_sources(pub, loc)
  assert [(s.slug, s.origin) for s in merged] == [("mr_eez", "local"), ("noaa_mpa_inventory", "local"), ("zzz", "published")]


def test_parquet_href_only_for_collections_with_a_places_parquet():
  assert bi.parquet_href({"assets": {"places": {"href": "./places.parquet"}, "t": {"href": "./places.pmtiles"}}}) == "./places.parquet"
  assert bi.parquet_href({"assets": {"data": {"href": "./dhw_5km.json"}}}) is None
  assert bi.parquet_href({}) is None


def test_index_rows_exact(staging, tmp_path):
  _, stats, rows, _ = run(staging, tmp_path / "out")
  assert stats["counts"] == {"mr_eez": 3, "noaa_mpa_inventory": 3}
  by = {r["place_id"]: r for r in rows}
  assert len(rows) == 6 and list(by) == ["MRGID:8439", "MRGID:5668:north", "PSGID:77", "MPA:AAA1", "MPA:BBB2", "MPA:CCC3"]
  assert by["MPA:AAA1"] == {
    "place_id": "MPA:AAA1", "name": "Alpha", "authority": "MPA", "place_type": "protected_area",
    "geom_type": "MultiPolygon", "collection": "noaa_mpa_inventory",
    "bbox": {"xmin": -120.0, "ymin": 30.0, "xmax": -118.0, "ymax": 32.0},
    "centroid_lon": -119.0, "centroid_lat": 31.0, "area_km2": 10.5, "license": "CC-PDDC",
    "attribution": "NOAA MPA Center", "version": "1.0.0", "updated": "2026-10-01T00:00:00Z", "group_id": None,
        "source_id": None, "url": None, "keywords": None, "region": None, "parent": None}
  # no area column value: the geodesic area of the polygon (a 4 x 4 degree square at 33-37 N)
  assert 161_000 < by["MPA:BBB2"]["area_km2"] < 163_000      # about 444 km x 365 km
  # no row columns for these: collection metadata fills them; squash() collapses the doubled space
  b = by["MRGID:8439"]
  assert (b["authority"], b["place_type"], b["license"], b["version"], b["geom_type"]) == ("MRGID", "eez", "CC-BY-4.0", "2.0.0", "MultiPolygon")
  assert b["attribution"] == "Flanders Marine Institute (VLIZ)."
  assert b["area_km2"] > 0
  # geometry-derived type and centroid for a line without a geom_type column
  line = by["PSGID:77"]
  assert (line["geom_type"], line["centroid_lon"], line["centroid_lat"]) == ("LineString", 0.0, 2.0)


def test_bbox_is_a_struct_of_doubles_and_matches_the_geometry(staging, tmp_path):
  run(staging, tmp_path / "out")
  schema = pq.read_schema(tmp_path / "out" / "places_index.parquet")
  assert schema.field("bbox").type == BBOX_T
  assert [str(schema.field(n).type) for n in ("place_id", "centroid_lon", "area_km2", "updated")] == ["string", "double", "double", "string"]
  assert "geometry" not in schema.names
  for r in pq.read_table(tmp_path / "out" / "places_index.parquet").to_pylist():
    assert r["bbox"]["xmin"] <= r["centroid_lon"] <= r["bbox"]["xmax"]
    assert r["bbox"]["ymin"] <= r["centroid_lat"] <= r["bbox"]["ymax"]


def test_bbox_and_type_fall_back_to_the_geometry_when_the_columns_are_absent(tmp_path):
  d = tmp_path / "st" / "bare"
  d.mkdir(parents=True)
  g = square(10, 10, 4.0)
  pq.write_table(pa.table({"place_id": ["X:1"], "geometry": pa.array([shapely.to_wkb(g)], type=pa.binary())}), d / "places.parquet")
  _, _, rows, _ = run(tmp_path / "st", tmp_path / "out")
  assert rows[0]["bbox"] == {"xmin": 10.0, "ymin": 10.0, "xmax": 14.0, "ymax": 14.0}
  assert (rows[0]["geom_type"], rows[0]["authority"], rows[0]["centroid_lon"]) == ("Polygon", "X", 12.0)
  assert rows[0]["name"] is None and rows[0]["license"] is None


def test_area_is_geodesic_for_polygons_and_null_for_lines_and_points_regression(tmp_path):
  # only erddap-places' `places` had area_km2 (20 of 14,730 rows), so search's larger-area tiebreak floated it up
  d = tmp_path / "st" / "mixed"
  d.mkdir(parents=True)
  geoms = [square(0, 0, 1.0), LineString([(0, 0), (1, 1)]), shapely.Point(3, 3)]
  pq.write_table(pa.table({"place_id": ["X:poly", "X:line", "X:pt"],
                           "geometry": pa.array([shapely.to_wkb(g) for g in geoms], type=pa.binary())}), d / "places.parquet")
  _, _, rows, _ = run(tmp_path / "st", tmp_path / "out")
  by = {r["place_id"]: r["area_km2"] for r in rows}
  assert 12_300 < by["X:poly"] < 12_320          # 1 x 1 degree at the equator, WGS84: 12,308.8 km2
  assert by["X:line"] is None and by["X:pt"] is None


def test_the_same_place_in_two_collections_shares_a_group_id(tmp_path):
  for slug, pid in (("noaa_sanctuaries", "ONMS:MBNMS"), ("mpa_inventory", "MPAINV:NMS11")):
    d = tmp_path / "st" / slug
    d.mkdir(parents=True)
    pq.write_table(pa.table({"place_id": [pid, f"{pid}-other"], "name": ["Monterey Bay NMS", "Elsewhere"],
                             "geometry": pa.array([shapely.to_wkb(square(-123, 35)), shapely.to_wkb(square(10 if slug == "mpa_inventory" else 20, 0))],
                                                  type=pa.binary())}), d / "places.parquet")
  _, _, rows, _ = run(tmp_path / "st", tmp_path / "out")
  by = {r["place_id"]: r["group_id"] for r in rows}
  assert by["ONMS:MBNMS"] == by["MPAINV:NMS11"] == "mpa_inventory/MPAINV:NMS11"
  assert by["ONMS:MBNMS-other"] is None and by["MPAINV:NMS11-other"] is None


def test_legacy_places_rows_get_a_place_type_from_the_id_prefix_regression(tmp_path):
  # erddap-places' `places` has no place_type column or gazetteer:place_type: its rows showed "NMS · · 15,790 km²"
  d = tmp_path / "st" / "places"
  d.mkdir(parents=True)
  ids = ["MRGID:8439", "NMS:MBNMS", "PSGID:939"]
  geoms = [square(i * 5, 0) for i in range(3)]
  pq.write_table(pa.table({"place_id": ids, "geometry": pa.array([shapely.to_wkb(g) for g in geoms], type=pa.binary())}), d / "places.parquet")
  (d / "collection.json").write_text(json.dumps({"id": "places", "title": "Places"}))
  _, _, rows, _ = run(tmp_path / "st", tmp_path / "out")
  assert {r["place_id"]: (r["authority"], r["place_type"]) for r in rows} == {
    "MRGID:8439": ("MRGID", "eez"), "NMS:MBNMS": ("NMS", "protected_area"), "PSGID:939": ("PSGID", "protected_area")}


def test_a_place_type_column_wins_over_the_legacy_table(tmp_path):
  d = tmp_path / "st" / "places"
  d.mkdir(parents=True)
  pq.write_table(pa.table({"place_id": ["NMS:MBNMS"], "place_type": ["sanctuary"],
                           "geometry": pa.array([shapely.to_wkb(square(0, 0))], type=pa.binary())}), d / "places.parquet")
  _, _, rows, _ = run(tmp_path / "st", tmp_path / "out")
  assert rows[0]["place_type"] == "sanctuary"


def test_dateline_crossing_place_gets_the_unwrapped_bbox_and_a_wrapped_centroid(tmp_path):
  """regression: a place stored split at +/-180 had bbox -180..180, useless for fitBounds; xmax may now exceed 180."""
  split = shapely.MultiPolygon([Polygon([(177, 10), (180, 10), (180, 14), (177, 14)]),      # east of the antimeridian cut
                                Polygon([(-180, 10), (-161, 10), (-161, 14), (-180, 14)])])  # west part, 19 deg wide
  plain = square(10, 10)
  write_layer(tmp_path / "st" / "pm", {
    "place_id": ["X:PM", "X:PLAIN"], "name": ["Crosser", "Plain"], "_geoms": [split, plain],
  }, {"id": "pm", "gazetteer:authority": "X"})
  _, stats, rows, _ = run(tmp_path / "st", tmp_path / "out")
  by = {r["place_id"]: r for r in rows}
  assert by["X:PM"]["bbox"] == {"xmin": 177.0, "ymin": 10.0, "xmax": 199.0, "ymax": 14.0}
  # centroid on the unwrapped parts (area-weighted: x = 188), NOT wrapped back and not the mid-ocean average of the split parts
  assert by["X:PM"]["centroid_lon"] > 180
  assert by["X:PM"]["centroid_lon"] == pytest.approx(188.0) and by["X:PM"]["centroid_lat"] == pytest.approx(12.0)
  assert by["X:PM"]["bbox"]["xmin"] <= by["X:PM"]["centroid_lon"] <= by["X:PM"]["bbox"]["xmax"]
  assert by["X:PLAIN"]["bbox"] == {"xmin": 10.0, "ymin": 10.0, "xmax": 12.0, "ymax": 12.0}      # untouched
  assert stats["bbox"][2] <= 180.0 and stats["bbox"][0] >= -180.0                                # STAC extent stays valid
  assert stats["bbox"] == pytest.approx([10.0, 10.0, -161.0, 14.0])          # and crosses +/-180 (west > east, RFC 7946)


def test_unwrap_crossing_leaves_non_crossers_alone():
  assert bi.unwrap_crossing(square(10, 10)) is None
  two_east = shapely.MultiPolygon([square(170, 0), square(175, 0)])
  assert bi.unwrap_crossing(two_east) is None
  assert bi.unwrap_crossing(None) is None


def test_crosswalk_maps_mpa_inventory_to_psgid_and_wdpa(staging, tmp_path):
  _, stats, _, xw = run(staging, tmp_path / "out")
  by = {r["place_id"]: r for r in xw}
  assert by["MPA:AAA1"] == {"place_id": "MPA:AAA1", "mrgid": None, "psgid": "939", "wdpa_id": "555",
                            "mpainv_site_id": "AAA1", "mpatlas_id": None, "wikidata_qid": None, "gers_id": None}
  # 1204.0 -> '1204'; WDPA_Cd 0 and blank are unknown
  assert (by["MPA:BBB2"]["psgid"], by["MPA:BBB2"]["wdpa_id"], by["MPA:BBB2"]["mpainv_site_id"]) == ("1204", None, "BBB2")
  assert (by["MPA:CCC3"]["psgid"], by["MPA:CCC3"]["wdpa_id"]) == (None, None)


def test_crosswalk_prefixes_and_native_columns(staging, tmp_path):
  _, stats, _, xw = run(staging, tmp_path / "out")
  by = {r["place_id"]: r for r in xw}
  assert by["MRGID:8439"]["mrgid"] == "8439"
  assert by["MRGID:5668:north"]["mrgid"] == "5668"  # part suffix is not part of the MRGID
  assert by["PSGID:77"]["psgid"] == "77" and by["PSGID:77"]["mrgid"] is None
  assert stats["crosswalk"] == {"mrgid": 2, "psgid": 3, "wdpa_id": 1, "mpainv_site_id": 3, "mpatlas_id": 0,
                                "wikidata_qid": 0, "gers_id": 0}
  assert stats["crosswalk_rows"] == len(xw) == 6
  assert pq.read_schema(tmp_path / "out" / "crosswalk.parquet").names == ["place_id"] + bi.XW_COLS


def test_mpainv_prefix_is_also_recognised():
  assert bi.prefix_id("MPAINV:12") == ("mpainv_site_id", "12")
  assert bi.prefix_id("NMS:FKNMS") is None and bi.prefix_id("nocolon") is None
  assert [bi.clean_id(v) for v in (None, "", " 0 ", 7.0, "abc", float("nan"))] == [None, None, None, "7", "abc", None]


def test_row_groups_are_capped_at_5000(tmp_path):
  d = tmp_path / "st" / "big"
  d.mkdir(parents=True)
  n = 12000
  pq.write_table(pa.table({"place_id": [f"B:{i}" for i in range(n)],
                           "geometry": pa.array([shapely.to_wkb(shapely.Point(i % 100, 0)) for i in range(n)], type=pa.binary())}),
                 d / "places.parquet", row_group_size=3000)
  run(tmp_path / "st", tmp_path / "out")
  md = pq.ParquetFile(tmp_path / "out" / "places_index.parquet").metadata
  assert md.num_rows == n and max(md.row_group(i).num_rows for i in range(md.num_row_groups)) <= 5000


def test_cli_is_idempotent_and_writes_collection_json_and_readme(staging, tmp_path, capsys):
  out = tmp_path / "out"
  # --no-internal: on the build machine the default ~/data/oceanmetrics/places-internal holds the real mr_* copies
  args = ["--staging", str(staging), "--out", str(out), "--no-remote", "--no-internal"]
  files = lambda: {p.relative_to(out).as_posix(): p.read_bytes() for p in sorted(out.rglob("*")) if p.is_file()}
  assert bi.main(args) == 0
  first = files()
  assert bi.main(args) == 0
  assert files() == first
  assert sorted(first) == ["README.md", "collection.json", "collections/mr_eez.parquet",
                           "collections/noaa_mpa_inventory.parquet", "crosswalk.parquet", "places_index.parquet"]
  coll = json.loads(first["collection.json"])
  assert (coll["id"], coll["license"], coll["version"]) == ("index", "CC0-1.0", "1.1.0")
  assert set(coll["assets"]) == {"places_index", "crosswalk", "documentation", "collection:mr_eez", "collection:noaa_mpa_inventory"}
  assert coll["assets"]["collection:mr_eez"]["href"] == "./collections/mr_eez.parquet"
  assert coll["assets"]["collection:mr_eez"]["table:row_count"] == 3
  assert coll["assets"]["places_index"]["table:row_count"] == 6
  assert coll["updated"] == "2026-10-02T00:00:00Z"
  text = capsys.readouterr().out
  assert "noaa_mpa_inventory" in text and "TOTAL" in text


def test_unreachable_published_catalog_is_skipped_with_a_warning(tmp_path, capsys):
  def boom(url, timeout=60):
    raise OSError("offline")
  assert bi.remote_sources("https://example.test/", tmp_path, fetch=boom) == []
  assert "unreachable" in capsys.readouterr().err


def test_remote_children_without_a_places_parquet_are_skipped(tmp_path):
  docs = {
    "https://example.test/g/catalog.json": {"links": [{"rel": "child", "href": "./places/collection.json"},
                                                      {"rel": "child", "href": "./erddap/x/collection.json"}]},
    "https://example.test/g/versions.json": {"collections": {"places": {"current_version": "1.2.0"}}},
    "https://example.test/g/places/collection.json": {"id": "places", "assets": {"places": {"href": "./places.parquet"}}},
    "https://example.test/g/erddap/x/collection.json": {"id": "x", "assets": {"data": {"href": "./x.json"}}},
  }
  got = []

  def get_file(url, dest):
    got.append(url)
    return dest

  srcs = bi.remote_sources("https://example.test/g/", tmp_path, fetch=lambda u, timeout=60: docs[u], get_file=get_file)
  assert [(s.slug, s.version, s.origin) for s in srcs] == [("places", "1.2.0", "published")]
  assert got == ["https://example.test/g/places/places.parquet"]


def test_reads_of_the_published_catalog_go_to_the_store_not_a_host(fake_store, tmp_path, monkeypatch):
  """regression: a host served versions.json a day old, so a build right after a publish read the old versions; the
  published catalog is read by key from the store itself (om-publish get), the S3 bucket's own host no longer."""
  fake_store.put("gazetteer/places/versions.json", {"current_version": "2.0.0"})
  fake_store.put("gazetteer/places/places.parquet", b"PAR1")
  monkeypatch.setattr(bi.urllib.request, "urlopen", lambda *a, **k: pytest.fail("a storage-host URL is not fetched over http"))
  assert bi.get_json(bi.BASE + "places/versions.json") == {"current_version": "2.0.0"}
  dest = tmp_path / "cache" / "places" / "places.parquet"
  assert bi.download(bi.BASE + "places/places.parquet", dest) == dest and dest.read_bytes() == b"PAR1"
  assert fake_store.reads() == ["gazetteer/places/versions.json", "gazetteer/places/places.parquet"]


def test_a_url_on_another_host_is_read_as_given(fake_store, monkeypatch):
  import io
  asked = []
  monkeypatch.setattr(bi.urllib.request, "urlopen", lambda req, timeout=None: asked.append(req.full_url) or io.BytesIO(b'{"a": 1}'))
  assert bi.get_json("https://example.org/g/catalog.json") == {"a": 1}
  assert asked == ["https://example.org/g/catalog.json"] and fake_store.log() == []


def published_places(fs) -> None:
  fs.put("gazetteer/catalog.json", {"links": [{"rel": "child", "href": "./places/collection.json"},
                                              {"rel": "child", "href": "./stats/collection.json"}]})
  fs.put("gazetteer/versions.json", {"collections": {"places": {"current_version": "1.2.0"}}})
  fs.put("gazetteer/places/collection.json", {"id": "places", "assets": {"places": {"href": "./places.parquet"}}})
  fs.put("gazetteer/places/places.parquet", b"PAR1")
  fs.put("gazetteer/stats/collection.json", {"id": "stats", "assets": {}})       # no places.parquet: skipped


def test_remote_sources_are_built_from_what_the_store_holds(fake_store, tmp_path):
  published_places(fake_store)
  srcs = bi.remote_sources(bi.BASE, tmp_path / "cache")
  assert [(s.slug, s.version, s.origin) for s in srcs] == [("places", "1.2.0", "published")]
  assert (tmp_path / "cache" / "places" / "places.parquet").read_bytes() == b"PAR1"
  assert sorted(fake_store.reads()) == ["gazetteer/catalog.json", "gazetteer/places/collection.json",
                                        "gazetteer/places/places.parquet", "gazetteer/stats/collection.json",
                                        "gazetteer/versions.json"]


def test_a_child_that_is_not_published_is_skipped_but_a_store_that_cannot_be_read_stops_the_build(fake_store, tmp_path, monkeypatch, capsys):
  published_places(fake_store)
  (fake_store.dir / "gazetteer" / "stats" / "collection.json").unlink()           # linked, not published: a warning
  assert [s.slug for s in bi.remote_sources(bi.BASE, tmp_path / "cache")] == ["places"]
  assert "stats/collection.json" in capsys.readouterr().err
  # regression guard: a failed download used to drop the collection from the index with a warning; from the store it
  # stops the build, so an index is never published without a collection the store still holds
  monkeypatch.setenv("FAKE_FAIL_KEY", "gazetteer/places/places.parquet")
  with pytest.raises(bi.store.StoreError, match="gazetteer/places/places.parquet"):
    bi.remote_sources(bi.BASE, tmp_path / "cache2")
  monkeypatch.setenv("FAKE_FAIL", "1")
  with pytest.raises(bi.store.StoreError, match="gazetteer/catalog.json"):
    bi.remote_sources(bi.BASE, tmp_path / "cache3")


def test_place_url_area_field_and_source_id_link_back_to_the_source(tmp_path):
  # marine regions and navigator places link to their own page at the source (2026-10-19); navigator's area is the
  # supplied full-resolution total_area, not the area of the simplified geometry
  st = tmp_path / "staging"
  write_layer(st / "mr_eez", {
    "place_id": ["MRGID:8439", "MRGID:5668"], "name": ["EEZ A", "EEZ B"], "source_id": ["8439", "5668"],
    "mrgid": [8439, None], "_geoms": [square(-133, -28, 12.0), square(5, 5)],
  }, {"id": "mr_eez", "gazetteer:authority": "MRGID"})
  write_layer(st / "protectedseas_navigator", {
    "place_id": ["PSGID:CA1", "PSGID:CA2"], "name": ["Reserve 1", "Reserve 2"], "source_id": ["CA1", "CA2"],
    "url": ["https://agency.example/ca1", "not a link"], "total_area": [12.25, None], "_geoms": [square(0, 0), square(4, 4)],
  }, {"id": "protectedseas_navigator", "gazetteer:authority": "PSGID"})
  cfgs = {"mr_eez": {"place_url": "https://www.marineregions.org/gazetteer.php?p=details&id={mrgid}"},
          "protectedseas_navigator": {"place_url": "{url}", "area_field": "total_area"}}
  out = tmp_path / "index"
  bi.build(bi.with_config(bi.merge_sources([], bi.local_sources(st)), cfgs), out)
  rows = {r["place_id"]: r for r in pq.read_table(out / "places_index.parquet").to_pylist()}
  assert rows["MRGID:8439"]["url"] == "https://www.marineregions.org/gazetteer.php?p=details&id=8439"
  assert rows["MRGID:8439"]["source_id"] == "8439"
  assert rows["MRGID:5668"]["url"] is None                       # no mrgid: no link rather than a broken one
  assert rows["PSGID:CA1"]["url"] == "https://agency.example/ca1"
  assert rows["PSGID:CA2"]["url"] is None                        # not an http(s) URL
  assert rows["PSGID:CA1"]["area_km2"] == 12.25
  assert rows["PSGID:CA2"]["area_km2"] == pytest.approx(49_000, rel=0.05)   # no supplied area: geodesic


def test_internal_reference_copy_is_indexed_below_a_local_build(tmp_path):
  # marine regions files are never published (VLIZ's request), so the index reads the build machine's private copy
  st, internal = tmp_path / "staging", tmp_path / "internal"
  for d, name in ((internal, "internal copy"), (st, "staged copy")):
    write_layer(d / "mr_eez", {"place_id": ["MRGID:1"], "name": [name], "_geoms": [square(0, 0)]}, {"id": "mr_eez"})
  write_layer(internal / "mr_goas", {"place_id": ["MRGID:2"], "name": ["Ocean"], "_geoms": [square(0, 0)]}, {"id": "mr_goas"})
  srcs = bi.merge_sources([], bi.local_sources(st), bi.internal_sources(internal))
  assert [(s.slug, s.origin) for s in srcs] == [("mr_eez", "local"), ("mr_goas", "internal")]
  assert bi.internal_sources(tmp_path / "absent") == []


def test_published_parquet_wins_over_an_internal_copy(tmp_path):
  """regression (2026-12-22): the index read the ten `mr_*` and `fao_high_seas` from their older internal copies although
  their parquet was published, so a fresh publish was undone by the next sync. internal fills only what is unpublished."""
  internal = tmp_path / "internal"
  for slug in ("mr_eez", "mr_goas"):
    write_layer(internal / slug, {"place_id": ["MRGID:1"], "name": ["internal copy"], "_geoms": [square(0, 0)]}, {"id": slug})
  pub = [bi.Source("mr_eez", tmp_path / "x.parquet", {}, "published")]
  srcs = bi.merge_sources(pub, [], bi.internal_sources(internal))
  assert [(s.slug, s.origin) for s in srcs] == [("mr_eez", "published"), ("mr_goas", "internal")]


def test_keywords_add_search_fields_not_already_in_the_name():
  """regression: Marine Regions names say "Belgian Exclusive Economic Zone", so a search for "Belgium" (territory1)
  found nothing (2026-10-20); `search_fields` values go to the index `keywords` column."""
  b = pa.record_batch({"Territory1": ["Belgium", "Belgium", None], "Sovereign1": ["Belgium", "Belgium", "France"],
                       "ISO_TER1": ["BEL", "BEL", None]})
  cols = {n.lower(): n for n in b.schema.names}
  names = ["Belgian Exclusive Economic Zone", "Belgium 12 NM", "Clipperton"]
  assert bi.keywords(["territory1", "sovereign1", "iso_ter1", "missing"], b, cols, names) == \
    ["Belgium · BEL", "BEL", "France"]
  assert bi.keywords(None, b, cols, names) == [None, None, None]
  assert "keywords" in bi.INDEX_SCHEMA.names


# region and parent (gazetteer/hierarchy.py), one index per collection (index 1.1.0) ----
def regions_layer(st):
  """a synthetic stand-in for fao_major_areas: two areas side by side at x 0..10 and 10..20, y 0..10."""
  write_layer(st / "fao_major_areas", {"place_id": ["FAO:2", "FAO:1"], "name": ["East", "West"],
                                       "_geoms": [square(10, 0, 10.0), square(0, 0, 10.0)]},
              {"id": "fao_major_areas", "gazetteer:authority": "FAO"})


def test_region_is_the_area_holding_the_places_representative_point(tmp_path):
  st = tmp_path / "st"
  regions_layer(st)
  c_shape = Polygon([(1, 1), (9, 1), (9, 2), (2, 2), (2, 8), (9, 8), (9, 9), (1, 9)])   # its centroid is not on it
  write_layer(st / "acme", {
    "place_id": ["A:in_west", "A:in_east", "A:c", "A:edge", "A:near", "A:far", "A:ocean", "A:line"],
    "_geoms": [square(2, 2), square(14, 4), c_shape, shapely.Point(10, 5), shapely.Point(20.5, 5),
               shapely.Point(25, 5), Polygon([(-170, -5), (175, -5), (175, 5), (-170, 5)]), LineString([(11, 1), (12, 2)])],
  }, {"id": "acme", "gazetteer:authority": "A"})
  _, _, rows, _ = run(st, tmp_path / "out")
  got = {r["place_id"]: r["region"] for r in rows if r["collection"] == "acme"}
  assert got == {
    "A:in_west": "West", "A:in_east": "East",
    "A:c": "West",          # the representative point is on the place; the C's centroid lies outside it (5.1, 5)
    "A:edge": "West",       # a point on the shared edge: the first area by place_id (FAO:1), every time
    "A:near": "East",       # on land by the areas' coastline, half a degree out: the nearest area within 1 degree
    "A:far": None,          # 5 degrees from every area
    "A:ocean": None,        # 345 degrees wide: ocean-scale, no one region
    "A:line": "East",
  }
  # the regions' own places have their own area as region
  assert {r["place_id"]: r["region"] for r in rows if r["collection"] == "fao_major_areas"} == {"FAO:2": "East", "FAO:1": "West"}


def test_without_the_region_layer_region_stays_null_with_a_warning(staging, tmp_path, capsys):
  _, _, rows, _ = run(staging, tmp_path / "out")
  assert {r["region"] for r in rows} == {None}
  assert "fao_major_areas is not among the sources: region stays null" in capsys.readouterr().err


def test_parent_from_a_template_of_the_places_own_columns(tmp_path):
  st = tmp_path / "st"
  write_layer(st / "mr_territorial_seas", {
    "place_id": ["MRGID:1", "MRGID:2", "MRGID:3"], "mrgid_eez": [8439.0, None, 5668.0], "_geoms": [square(0, 0)] * 3,
  }, {"id": "mr_territorial_seas"})
  write_layer(st / "plain", {"place_id": ["P:1"], "_geoms": [square(0, 0)]}, {"id": "plain"})
  srcs = bi.with_config(bi.merge_sources([], bi.local_sources(st)), {"mr_territorial_seas": {"parent": "MRGID:{mrgid_eez}"}})
  bi.build(srcs, tmp_path / "out")
  got = {r["place_id"]: r["parent"] for r in pq.read_table(tmp_path / "out" / "places_index.parquet").to_pylist()}
  # 8439.0 is the integer MRGID 8439; an empty field gives no parent rather than "MRGID:"; no rule, no parent
  assert got == {"MRGID:1": "MRGID:8439", "MRGID:2": None, "MRGID:3": "MRGID:5668", "P:1": None}


def test_parent_within_another_collection(tmp_path, capsys):
  st = tmp_path / "st"
  write_layer(st / "boem_ocs_planning", {"place_id": ["BOEM:PA:B", "BOEM:PA:A"], "_geoms": [square(10, 0, 10.0), square(0, 0, 10.0)]},
              {"id": "boem_ocs_planning"})
  write_layer(st / "leases", {"place_id": ["L:1", "L:2", "L:3"], "_geoms": [square(1, 1), square(12, 3), square(40, 40)]},
              {"id": "leases"})
  write_layer(st / "orphans", {"place_id": ["O:1"], "_geoms": [square(1, 1)]}, {"id": "orphans"})
  cfgs = {"leases": {"parent": {"within": "boem_ocs_planning"}}, "orphans": {"parent": {"within": "not_built"}}}
  bi.build(bi.with_config(bi.merge_sources([], bi.local_sources(st)), cfgs), tmp_path / "out")
  got = {r["place_id"]: r["parent"] for r in pq.read_table(tmp_path / "out" / "places_index.parquet").to_pylist()}
  assert (got["L:1"], got["L:2"], got["L:3"], got["O:1"]) == ("BOEM:PA:A", "BOEM:PA:B", None, None)
  assert got["BOEM:PA:A"] is None
  assert "not_built is not among the sources: parent of the places within not_built stays null" in capsys.readouterr().err


def test_each_collection_has_its_own_index_with_the_whole_indexs_rows(staging, tmp_path):
  out = tmp_path / "out"
  (out / "collections").mkdir(parents=True)
  (out / "collections" / "retired.parquet").write_bytes(b"old")      # a collection no longer indexed
  _, stats, rows, _ = run(staging, out)
  assert stats["collections"] == {"mr_eez": 3, "noaa_mpa_inventory": 3}
  assert sorted(p.name for p in (out / "collections").iterdir()) == ["mr_eez.parquet", "noaa_mpa_inventory.parquet"]
  whole = pq.read_table(out / "places_index.parquet")
  for slug in ("mr_eez", "noaa_mpa_inventory"):
    part = pq.read_table(out / "collections" / f"{slug}.parquet")
    assert part.schema == whole.schema
    assert part.to_pylist() == [r for r in rows if r["collection"] == slug]

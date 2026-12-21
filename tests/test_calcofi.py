"""CalCOFI stations and lines: parsing of the published tables, the core-75 rule, ids, line geometry, config, staged output."""
import json

import pyarrow.parquet as pq
import pytest
import shapely
from shapely.geometry import LineString, Point

from conftest import ROOT, STAGING
from gazetteer import calcofi
from gazetteer.config import load_all, validate_config
from gazetteer.fetch import SourceResult
from gazetteer.ids import build_place_ids, check_place_ids
from gazetteer.stac import style_json
from gazetteer.table import build_rows, geo_metadata, to_table
from gazetteer.validate import check_parquet, check_pmtiles

CFGS = load_all(ROOT / "sources")
ST, LN = CFGS["calcofi_stations"], CFGS["calcofi_lines"]

# real rows of CalCOFIStationOrder.csv (calcofi.org, last modified 2022-02-06); lines 93.3 and 91.7 plus one extended-pattern row
CSV = """Order Occ,Line,Sta,Lat (dec),Lat (deg),Lat (min),Lat (deg min),Lon (dec),Lon (deg),Lon (min),Lon (deg min),Est Depth,Sta Type
1,93.3,26.7,32.95637,32,57.4,32 57.38,-117.30538,117,18.3,117 18.32,63,ROS
3,91.7,26.4,33.2435,33,14.6,33 14.61,-117.46542,117,27.9,117 27.93,20,SCCOOS
5,93.3,30,32.84637,32,50.8,32 50.78,-117.53122,117,31.9,117 31.87,846,ROS
4,93.3,28,32.91304,32,54.8,32 54.78,-117.39438,117,23.7,117 23.66,609,ROS
113,60,100,36.28077,36,16.8,36 16.85,-126.48559,126,29.1,126 29.14,,ROS
112,60,90,36.6141,36,36.8,36 36.85,-125.77099,125,46.3,125 46.26,4516,ROS
"""
# the 75-station KML: station placemarks named "LLL.L SSS.S", plus a facility placemark and a folder name that are not stations
KML = """<?xml version="1.0"?><kml><Document><name>CalCOFI 75 Standard Stations</name>
<Placemark><name>093.3 026.7</name><Point><coordinates>-117.3,32.9,0</coordinates></Point></Placemark>
<Placemark><name>093.3 028.0</name><Point><coordinates>-117.4,32.9,0</coordinates></Point></Placemark>
<Placemark><name>093.3 030.0</name><Point><coordinates>-117.5,32.8,0</coordinates></Point></Placemark>
<Placemark><name>091.7 026.4</name><Point><coordinates>-117.4,33.2,0</coordinates></Point></Placemark>
<Placemark><name>UCSD Nimitz Marine Facility</name><Point><coordinates>-117.2,32.7,0</coordinates></Point></Placemark>
</Document></kml>"""
ROWS = calcofi.parse_station_order(CSV)
CORE = calcofi.parse_core_keys(KML)


def result(product):
  feats, fields, notes = calcofi.build_features(product, ROWS, CORE)
  return SourceResult(features=feats, fields=fields, source_url="https://example.test/CalCOFIStationOrder.csv",
                      data_last_edit="2022-02-06T22:56:27Z", retrieved="2026-10-08T12:00:00Z",
                      record_count=len(feats), checksum="abc", extra={"dropped": notes})


# parsing ----------------------------------------------------------------------------------------------------------

def test_padded_keys_match_the_database_site_key_form():
  assert calcofi.pad(93.3) == "093.3" and calcofi.pad(30) == "030.0" and calcofi.pad(120) == "120.0"
  assert calcofi.station_key(93.3, 30) == "093.3 030.0" and calcofi.station_key(60, 100) == "060.0 100.0"


def test_station_order_csv_is_parsed_with_a_blank_depth_as_none():
  by = {(r["line"], r["station"]): r for r in ROWS}
  assert len(ROWS) == 6
  assert by[(93.3, 30.0)] == {"line": 93.3, "station": 30.0, "lat": 32.84637, "lon": -117.53122, "order_occ": 5,
                              "depth_est_m": 846, "sta_type": "ROS"}
  assert by[(60.0, 100.0)]["depth_est_m"] is None and by[(91.7, 26.4)]["sta_type"] == "SCCOOS"


def test_core_keys_are_the_station_placemarks_only():
  assert CORE == {"093.3 026.7", "093.3 028.0", "093.3 030.0", "091.7 026.4"}


def test_an_html_page_is_not_a_station_table():
  """regression (2026-12-21): calcofi.org answered the old /downloads/ URL with HTTP 404 and a Drupal page, read as a
  CSV without a Line column (KeyError: 'Line')."""
  html = '<!DOCTYPE html>\n<html lang="en" dir="ltr">\n<head><title>Page not found | CalCOFI</title></head></html>\n'
  with pytest.raises(ValueError, match=r"not a station table \(got HTML\?\): no column\(s\) Line, Sta, Lat \(dec\), "
                                       r"Lon \(dec\), Order Occ in its first line '<!DOCTYPE html>'"):
    calcofi.parse_station_order(html)


def test_a_table_without_the_station_columns_is_refused():
  """another CSV of the page (Navy_Stations.csv has no `Order Occ`) is not the station table either."""
  with pytest.raises(ValueError, match=r"no column\(s\) Order Occ in its first line 'Line,Sta,Lat \(dec\),Lon \(dec\)'"):
    calcofi.parse_station_order("Line,Sta,Lat (dec),Lon (dec)\n93.3,30,32.8,-117.5\n")
  assert calcofi.parse_station_order("\ufeff" + CSV.split("\n", 1)[0] + "\n") == []   # a header alone: no stations


# stations ---------------------------------------------------------------------------------------------------------

def test_known_station_coordinates_line_93_3_station_30():
  """the published position of 093.3 030.0 (calcofi.org Station Positions table): 32.84637 N, 117.53122 W."""
  feats, _, _ = calcofi.station_features(ROWS, CORE)
  f = next(x for x in feats if x["properties"]["station_key"] == "093.3 030.0")
  assert (f["geometry"].x, f["geometry"].y) == (-117.53122, 32.84637)
  g = next(x for x in feats if x["properties"]["station_key"] == "093.3 026.7")["geometry"]
  assert (g.x, g.y) == (-117.30538, 32.95637)


def test_core_75_flag_follows_the_75_station_kml_and_the_rest_are_extended():
  feats, _, notes = calcofi.station_features(ROWS, CORE)
  p = {f["properties"]["station_key"]: f["properties"] for f in feats}
  assert p["093.3 030.0"]["in_core_75"] is True and p["093.3 030.0"]["sampling_pattern"] == "core_75"
  assert p["091.7 026.4"]["in_core_75"] is True                      # the SCCOOS inshore stations are in the 75
  assert p["060.0 090.0"]["in_core_75"] is False and p["060.0 090.0"]["sampling_pattern"] == "extended"
  assert notes == []


def test_a_core_key_without_a_position_is_reported():
  _, _, notes = calcofi.station_features(ROWS, CORE | {"083.3 043.0"})
  assert notes == ["core-75 station 083.3 043.0 has no position in the station table"]


def test_station_place_ids_follow_the_pattern():
  feats, _, _ = calcofi.station_features(ROWS, CORE)
  ids = build_place_ids(ST["place_id"], [f["properties"] for f in feats])
  assert "CALCOFI:093.3_030.0" in ids and "CALCOFI:060.0_100.0" in ids and len(set(ids)) == len(ROWS)
  check_place_ids(ids, ST["place_id"]["pattern"])
  with pytest.raises(ValueError):
    check_place_ids(["CALCOFI:93.3_30.0"], ST["place_id"]["pattern"])


def test_station_rows_are_points_with_typed_columns():
  rows, fields, dropped = build_rows(ST, [result("stations")])
  t = to_table(rows, fields)
  assert set(t.column("geom_type").to_pylist()) == {"Point"} and set(t.column("place_type").to_pylist()) == {"station"}
  assert t.schema.field("in_core_75").type == "bool" or str(t.schema.field("in_core_75").type) == "bool"
  assert t.schema.field("line").type == "double" or str(t.schema.field("line").type) == "double"
  row = next(r for r in rows if r["place_id"] == "CALCOFI:093.3_030.0")
  assert row["name"] == "CalCOFI station 093.3 030.0" and row["license"] == "CC-BY-4.0" and row["status"] == "active"
  assert row["line"] == 93.3 and row["station"] == 30.0 and row["depth_est_m"] == 846
  assert json.loads(json.dumps(geo_metadata(t)))["columns"]["geometry"]["geometry_types"] == ["Point"]
  assert "orientation" not in geo_metadata(t)["columns"]["geometry"]


# lines ------------------------------------------------------------------------------------------------------------

def test_lines_run_nearshore_to_offshore_whatever_the_row_order():
  """regression: the CSV is in order of occupation, not station number (93.3 is listed 26.7, 30, 28 here)."""
  feats, _, _ = calcofi.line_features(ROWS, CORE)
  f = next(x for x in feats if x["properties"]["line_id"] == "093.3")
  assert list(f["geometry"].coords) == [(-117.30538, 32.95637), (-117.39438, 32.91304), (-117.53122, 32.84637)]
  p = f["properties"]
  assert (p["n_stations"], p["n_core_75"], p["in_core_75"], p["station_min"], p["station_max"]) == (3, 3, True, 26.7, 30.0)
  g = f["geometry"]
  d = [Point(c).distance(Point(g.coords[0])) for c in g.coords]
  assert d == sorted(d)


def test_line_length_is_geodesic_km():
  feats, _, _ = calcofi.line_features(ROWS, CORE)
  f = next(x for x in feats if x["properties"]["line_id"] == "093.3")
  assert 20 < f["properties"]["length_km"] < 40          # 26.7 -> 30.0 is 3.3 station units of 20 nmi on a 60 degree line


def test_single_station_lines_have_no_linestring_and_are_reported():
  feats, _, notes = calcofi.line_features(ROWS, CORE)
  assert {x["properties"]["line_id"] for x in feats} == {"093.3", "060.0"}
  assert notes == ["line 091.7 has one listed station (091.7 026.4, SCCOOS): no linestring"]


def test_extended_only_line_is_not_core():
  feats, _, _ = calcofi.line_features(ROWS, CORE)
  p = next(x for x in feats if x["properties"]["line_id"] == "060.0")["properties"]
  assert p["in_core_75"] is False and p["n_core_75"] == 0 and p["n_stations"] == 2


def test_line_place_ids_and_rows():
  rows, fields, dropped = build_rows(LN, [result("lines")])
  assert sorted(r["place_id"] for r in rows) == ["CALCOFI:line-060.0", "CALCOFI:line-093.3"]
  assert {r["geom_type"] for r in rows} == {"LineString"} and {r["place_type"] for r in rows} == {"transect"}
  assert dropped == ["line 091.7 has one listed station (091.7 026.4, SCCOOS): no linestring"]
  check_place_ids([r["place_id"] for r in rows], LN["place_id"]["pattern"])


# geometry guard and style -----------------------------------------------------------------------------------------

def test_simple_geometry_must_match_the_declared_type_and_range():
  assert calcofi.clean_simple_geometry(Point(-117.5, 32.8), "Point").equals(Point(-117.5, 32.8))
  assert calcofi.clean_simple_geometry(LineString([(0, 0), (1, 1)]), "Point") is None
  assert calcofi.clean_simple_geometry(Point(-200, 10), "Point") is None
  assert calcofi.clean_simple_geometry(None, "Point") is None
  assert calcofi.clean_simple_geometry(shapely.force_3d(Point(-117.5, 32.8, 5)), "Point").has_z is False


def test_default_styles_follow_the_geometry_type():
  assert [l["type"] for l in style_json("calcofi_stations", 10, "Point")["layers"]] == ["circle"]
  assert [l["type"] for l in style_json("calcofi_lines", 10, "LineString")["layers"]] == ["line"]
  assert [l["type"] for l in style_json("x", 5)["layers"]] == ["fill", "line"]


# the station page ---------------------------------------------------------------------------------------------------
# the Station Positions page as calcofi.org (Drupal) serves it: root-relative links into a dated folder
PAGE = "https://calcofi.example/cruises/station-positions"
PAGE_HTML = """<html><body><h1>Station Positions</h1>
<a href="/system/files/2026-06/CalCOFI_113StationMap.kml">113 stations (KML)</a>
<a href="/system/files/2026-06/CalCOFI_75StandardStations.kml">75 standard stations (KML)</a>
<a href="/system/files/2026-06/CalCOFIStationOrder.csv">Station order (CSV)</a>
<a href="/system/files/2026-06/Navy_Stations.csv">Navy stations</a>
<a href="https://sccoos.org/kml/calcofi_sccoos.kml">SCCOOS</a></body></html>"""
NAMES = ["CalCOFIStationOrder.csv", "CalCOFI_75StandardStations.kml"]
FALLBACK = {"url": "https://calcofi.example/system/files/2026-06/CalCOFIStationOrder.csv",
            "core_url": "https://calcofi.example/system/files/2026-06/CalCOFI_75StandardStations.kml"}


def page_src(**kw):
  return {"kind": "calcofi_positions", "page": PAGE, "file": NAMES[0], "core_file": NAMES[1], "product": "stations",
          **FALLBACK, **kw}


class R:
  def __init__(self, body=b"", status=200, headers=None):
    self.content, self.status_code, self.headers, self.history = body, status, headers or {}, []

  def raise_for_status(self):
    if self.status_code >= 400:
      import requests
      raise requests.HTTPError(f"HTTP {self.status_code}", response=self)

  def iter_content(self, n):
    yield self.content

  def close(self):
    pass

  def __enter__(self):
    return self

  def __exit__(self, *a):
    pass


class Calcofi:
  """a fake calcofi.org: the station page (or a 404 for it), and each file at its url with a Last-Modified."""
  def __init__(self, html=PAGE_HTML, files=None, page_status=200):
    self.html, self.page_status, self.urls = html, page_status, []
    self.files = files if files is not None else {
      "https://calcofi.example/system/files/2026-06/CalCOFIStationOrder.csv": CSV.encode(),
      "https://calcofi.example/system/files/2026-06/CalCOFI_75StandardStations.kml": KML.encode()}

  def get(self, url, **kw):
    self.urls.append(url)
    if url == PAGE:
      return R(self.html.encode(), self.page_status)
    if url not in self.files:
      return R(b"<!DOCTYPE html><html>Page not found</html>", 404)
    body = self.files[url]
    return R(body, headers={"Content-Length": str(len(body)), "Last-Modified": "Mon, 01 Jun 2026 22:46:06 GMT"})


@pytest.fixture
def no_wait(monkeypatch):
  monkeypatch.setattr("gazetteer.fetch.time.sleep", lambda s: None)


def test_the_files_are_found_on_the_page_by_name():
  assert calcofi.find_links(PAGE_HTML, PAGE, NAMES) == dict(zip(NAMES, FALLBACK.values())) and calcofi.find_links("<a href='x.pdf'>", PAGE, NAMES[:1]) == {
    NAMES[0]: None}


def test_a_new_dated_folder_and_drupals_renamed_copy_are_followed():
  html = PAGE_HTML.replace("2026-06/CalCOFIStationOrder.csv", "2027-03/CalCOFIStationOrder_0.csv")
  assert calcofi.find_links(html, PAGE, NAMES)[NAMES[0]] == "https://calcofi.example/system/files/2027-03/CalCOFIStationOrder_0.csv"
  assert calcofi.same_file("calcofistationorder.CSV", NAMES[0]) and not calcofi.same_file("CalCOFIStationOrder_old.csv", NAMES[0])


def test_two_links_to_one_file_are_an_error_not_a_guess():
  html = PAGE_HTML + '<a href="/system/files/2027-03/CalCOFIStationOrder.csv">new</a>'
  with pytest.raises(ValueError, match="2 links to CalCOFIStationOrder.csv .*2026-06.*2027-03"):
    calcofi.find_links(html, PAGE, NAMES)


def test_station_files_come_from_the_page():
  got = calcofi.station_files(page_src(url="https://old.example/a.csv", core_url="https://old.example/b.kml"), Calcofi())
  assert got == {**FALLBACK, "links": {NAMES[0]: "page", NAMES[1]: "page"}, "note": None}


def test_a_file_the_page_no_longer_links_comes_from_the_configured_url():
  html = PAGE_HTML.replace("CalCOFI_75StandardStations.kml", "CalCOFI_75Stations_2027.kml")
  got = calcofi.station_files(page_src(core_url="https://calcofi.example/kept.kml"), Calcofi(html))
  assert (got["core_url"], got["links"][NAMES[1]], got["links"][NAMES[0]]) == ("https://calcofi.example/kept.kml", "fallback", "page")
  assert got["note"] == "the station page links no CalCOFI_75StandardStations.kml: the configured url"


def test_an_unreadable_page_falls_back_to_both_configured_urls(no_wait):
  got = calcofi.station_files(page_src(), Calcofi(page_status=404))
  assert {k: got[k] for k in FALLBACK} == FALLBACK and set(got["links"].values()) == {"fallback"}
  assert got["note"].startswith("the station page was not read (GET https://calcofi.example/cruises/station-positions failed")


def test_a_source_without_a_page_reads_its_urls():
  s = Calcofi()
  got = calcofi.station_files({k: v for k, v in page_src().items() if k not in ("page", "file", "core_file")}, s)
  assert ({k: got[k] for k in FALLBACK}, got["note"], s.urls) == (FALLBACK, None, [])


def test_the_build_reads_the_files_the_page_links(tmp_path):
  s = Calcofi()
  res = calcofi.fetch_calcofi(page_src(url="https://gone.example/CalCOFIStationOrder.csv", expected_count=6), tmp_path, s=s)
  assert res.record_count == 6 and res.source_url == FALLBACK["url"] and res.data_last_edit == "2026-06-01T22:46:06Z"
  assert (res.extra["source_page"], res.extra["links"], res.extra["links_note"]) == (PAGE, {NAMES[0]: "page", NAMES[1]: "page"}, None)
  assert res.extra["core_75_source"] == FALLBACK["core_url"] and "https://gone.example/CalCOFIStationOrder.csv" not in s.urls


def test_the_build_stops_on_a_moved_file_instead_of_reading_its_404_page(tmp_path):
  s = Calcofi(html="<html>no links</html>", files={})
  with pytest.raises(Exception, match="404"):
    calcofi.fetch_calcofi(page_src(), tmp_path, s=s)


def test_detect_compares_the_bytes_of_both_files_where_the_page_links_them():
  """calcofi.org's new site (2026) serves the same bytes from new URLs with a new Last-Modified: unchanged. a changed
  KML is a change too."""
  import hashlib
  from gazetteer import pipeline
  p = calcofi.probe_calcofi(Calcofi(), page_src(url="https://gone.example/CalCOFIStationOrder.csv"))
  same = hashlib.sha256(CSV.encode() + KML.encode()).hexdigest()
  assert p == {"data_last_edit": None, "record_count": None, "checksum": same}
  old = {"sources": [{"checksum": same, "http": {"etag": '"21b0-5d76164d7a3de"', "content_length": 8624,
                                                 "last_modified": "Sun, 06 Feb 2022 22:56:27 GMT"}}]}
  assert pipeline.changed_sources({}, old, [p]) is None
  kml2 = KML.replace("093.3 030.0", "093.3 035.0")
  s = Calcofi(files={FALLBACK["url"]: CSV.encode(), FALLBACK["core_url"]: kml2.encode()})
  assert pipeline.changed_sources({}, old, [calcofi.probe_calcofi(s, page_src())]) == "payload checksum changed"


def test_the_checksum_of_the_probe_is_the_checksum_of_the_build(tmp_path):
  res = calcofi.fetch_calcofi(page_src(expected_count=6), tmp_path, s=Calcofi())
  assert calcofi.probe_calcofi(Calcofi(), page_src())["checksum"] == res.checksum


# config -----------------------------------------------------------------------------------------------------------

@pytest.mark.parametrize("cfg,gt,pt", [(ST, "Point", "station"), (LN, "LineString", "transect")])
def test_licence_attribution_and_types_are_recorded(cfg, gt, pt):
  assert cfg["license"] == "CC-BY-4.0" and cfg["license_url"].startswith("https://creativecommons.org/licenses/by/4.0")
  assert "calcofi.org" in cfg["attribution"] and "CalCOFI" in cfg["attribution"]
  assert "data-usage-policy" in cfg["license_note"]
  assert cfg["geometry_type"] == gt and cfg["place_type"] == pt and cfg["authority"] == "CALCOFI"
  assert cfg["sources"][0]["kind"] == "calcofi_positions" and cfg["sources"][0]["url"].startswith("https://calcofi.org/")


@pytest.mark.parametrize("cfg", [ST, LN])
def test_both_collections_find_their_files_on_the_station_page(cfg):
  src = cfg["sources"][0]
  assert (src["page"], src["file"], src["core_file"]) == ("https://calcofi.org/cruises/station-positions", *NAMES)
  assert cfg["source_page"] == src["page"] and "/downloads/" not in src["url"] + src["core_url"]


def test_config_checks_the_page_source():
  base = {k: v for k, v in ST.items() if not k.startswith("_")}
  src = base["sources"][0]
  for bad, msg in (({"file": ""}, "file must be the file name the page links"),
                   ({"url": "https://calcofi.org/x/Navy_Stations.csv"}, "is not a link to CalCOFIStationOrder.csv"),
                   ({"core_url": None}, "core_url missing")):
    with pytest.raises(ValueError, match=msg):
      validate_config({**base, "sources": [{**src, **bad}]}, "t")
  validate_config({**base, "sources": [{**src, "url": "https://calcofi.org/system/files/2027-03/CalCOFIStationOrder_0.csv"}]}, "t")


def test_config_rejects_an_unknown_geometry_type():
  bad = {k: v for k, v in ST.items() if not k.startswith("_")} | {"geometry_type": "Polygon"}
  with pytest.raises(ValueError, match="geometry_type"):
    validate_config(bad, "t")


# staged output (skipped until `uv run build.py build --slug calcofi_stations --slug calcofi_lines`) ---------------

def staged(slug):
  d = STAGING / slug
  if not (d / "places.parquet").exists():
    pytest.skip(f"{slug} not built")
  return d


def rows_of(slug):
  return pq.read_table(staged(slug) / "places.parquet").drop_columns(["geometry", "bbox"]).to_pylist()


def test_staged_collections_pass_every_check():
  for slug, cfg in (("calcofi_stations", ST), ("calcofi_lines", LN)):
    d = staged(slug)
    assert check_parquet(d / "places.parquet", cfg) == [] and check_pmtiles(d / "places.pmtiles", slug) == []
    coll = json.loads((d / "collection.json").read_text())
    assert coll["license"] == "CC-BY-4.0" and coll["gazetteer:attribution"]


def test_staged_stations_113_with_75_core_and_38_extended():
  rows = rows_of("calcofi_stations")
  assert len(rows) == 113 and sum(r["in_core_75"] for r in rows) == 75
  assert sum(r["sampling_pattern"] == "extended" for r in rows) == 38
  assert {r["sta_type"] for r in rows if r["sta_type"] == "SCCOOS" and not r["in_core_75"]} == set()  # all nine SCCOOS are core
  assert sum(r["sta_type"] == "SCCOOS" for r in rows) == 9


def test_staged_core_75_is_exactly_the_stations_on_lines_76_7_and_above():
  """how the flag was cross-checked: CalCOFI describes the 75 as lines 76.7 to 93.3 (66 stations) + 9 SCCOOS stations; in the
  published table that is every station with line >= 76.7 and none north of it (lines 60.0 to 73.3 are the extended grid)."""
  rows = rows_of("calcofi_stations")
  assert all(r["in_core_75"] == (r["line"] >= 76.7) for r in rows)
  assert sum(r["sta_type"] == "ROS" for r in rows if r["in_core_75"]) == 66


def test_staged_known_coordinates_line_93_3_station_30():
  d = staged("calcofi_stations")
  t = pq.read_table(d / "places.parquet", columns=["place_id", "geometry", "station_key", "line", "station"]).to_pylist()
  r = next(x for x in t if x["place_id"] == "CALCOFI:093.3_030.0")
  g = shapely.from_wkb(r["geometry"])
  assert (g.x, g.y) == (-117.53122, 32.84637) and (r["line"], r["station"], r["station_key"]) == (93.3, 30.0, "093.3 030.0")


def test_staged_lines_are_the_eleven_multi_station_lines():
  rows = rows_of("calcofi_lines")
  assert len(rows) == 11
  ids = sorted(r["place_id"] for r in rows)
  assert ids[0] == "CALCOFI:line-060.0" and ids[-1] == "CALCOFI:line-093.3"
  assert sum(r["in_core_75"] for r in rows) == 6
  prov = json.loads((staged("calcofi_lines") / "provenance.json").read_text())
  assert len(prov["dropped"]) == 7 and prov["sources"][0]["source_url"].endswith("CalCOFIStationOrder.csv")


def test_staged_every_station_lies_on_its_line_within_a_kilometre():
  """the polyline passes through every listed station (vertices), so each station is within 1 km of its line."""
  st = pq.read_table(staged("calcofi_stations") / "places.parquet", columns=["line_id", "geometry"]).to_pylist()
  ln = {r["line_id"]: shapely.from_wkb(r["geometry"]) for r in
        pq.read_table(staged("calcofi_lines") / "places.parquet", columns=["line_id", "geometry"]).to_pylist()}
  for r in st:
    if r["line_id"] in ln:
      assert ln[r["line_id"]].distance(shapely.from_wkb(r["geometry"])) < 0.01   # ~1 km in degrees


@pytest.mark.network
def test_live_station_table_still_has_the_known_row():
  import requests
  from gazetteer.fetch import session
  files = calcofi.station_files(ST["sources"][0], session())
  assert files["links"] == {NAMES[0]: "page", NAMES[1]: "page"}, files["note"]   # the page still links both files
  r = requests.get(files["url"], timeout=60)
  r.raise_for_status()
  by = {(r["line"], r["station"]): r for r in calcofi.parse_station_order(r.text)}
  assert len(by) == 113 and (by[(93.3, 30.0)]["lat"], by[(93.3, 30.0)]["lon"]) == (32.84637, -117.53122)

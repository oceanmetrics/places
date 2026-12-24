"""gazetteer/grid_extent.py and scripts/build_grid_extents.py: where each variable of an ERDDAP grid has data."""
import importlib.util
import json
import sys
from pathlib import Path

from urllib.parse import unquote

import pytest

from gazetteer import grid_extent as ge

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("build_grid_extents", ROOT / "scripts" / "build_grid_extents.py")
bge = importlib.util.module_from_spec(spec)
sys.modules["build_grid_extents"] = bge
spec.loader.exec_module(bge)

# a synthetic grid at 0.5 degrees with an ice variable and a temperature variable (no real data)
COLL = {
  "erddap:protocol": "griddap", "erddap:base_url": "https://erddap.test/erddap/", "erddap:dataset_id": "phys",
  "cube:dimensions": {"time": {"step": None}, "depth": {}, "latitude": {"step": 0.5}, "longitude": {"step": 0.5}},
  "cube:variables": {
    "siconc": {"type": "data", "dimensions": ["time", "depth", "latitude", "longitude"]},
    "thetao": {"type": "data", "dimensions": ["time", "depth", "latitude", "longitude"]},
    "lat_bnds": {"type": "auxiliary", "dimensions": ["latitude"]},
  },
}


def csv_answer(rows, when="2025-05-18T12:00:00Z"):
  """an ERDDAP CSV: header, units, then (lat, lon, siconc, thetao) rows"""
  out = ["time,depth,latitude,longitude,siconc,thetao", "UTC,m,degrees_north,degrees_east,1,degree_C"]
  out += [f"{when},0.5,{lat},{lon},{a},{b}" for lat, lon, a, b in rows]
  return "\n".join(out) + "\n"


def test_the_plan_reads_every_data_variable_every_two_degrees():
  p = ge.grid_plan(COLL)
  assert p["variables"] == ["siconc", "thetao"] and p["dims"] == ["time", "depth", "latitude", "longitude"]
  assert p["strides"] == {"latitude": 4, "longitude": 4} and p["deg"] == (2.0, 2.0)
  assert ge.grid_plan({**COLL, "erddap:protocol": "tabledap"}) is None
  assert ge.grid_plan({**COLL, "cube:dimensions": {**COLL["cube:dimensions"], "latitude": {}}}) is None   # no step


def test_the_request_is_strided_on_the_horizontal_axes_and_takes_the_surface():
  p = ge.grid_plan(COLL)
  url = ge.coverage_url(p["base_url"], p["dataset_id"], p["variables"], p["dims"], p["strides"], "(last-7862400)")
  sub = "%5B%28last-7862400%29%5D%5B0%5D%5B0%3A4%3Alast%5D%5B0%3A4%3Alast%5D"     # [(last-7862400)][0][0:4:last][0:4:last]
  assert url == f"https://erddap.test/erddap/griddap/phys.csv?siconc{sub},thetao{sub}"
  assert ge.time_selectors() == ["(last)", "(last-7862400)", "(last-15724800)", "(last-23587200)"]
  assert [ge.stride_of(s) for s in (0.01, 0.083333, 0.25, 5.0, None, 0)] == [200, 24, 8, 1, None, None]


def test_a_cell_counts_where_the_variable_has_a_value():
  text = csv_answer([(70.0, 10.0, "0.8", "-1.2"), (0.0, 10.0, "NaN", "27.5"), (-70.0, 10.0, "", "-1.0")])
  cells, when = ge.cells_with_data(text, ["siconc", "thetao"])
  assert when == "2025-05-18T12:00:00Z"
  assert cells == {"siconc": {(70.0, 10.0)}, "thetao": {(70.0, 10.0), (0.0, 10.0), (-70.0, 10.0)}}
  with pytest.raises(ValueError, match="names no column for \\['so'\\]"):
    ge.cells_with_data(text, ["so"])


def test_bands_split_at_gaps_and_pad_half_a_sample():
  cells = {(-78.0, -180.0), (-76.0, 170.0), (-74.0, 0.0), (68.0, -10.0), (70.0, 20.0), (88.0, 0.0)}
  # -78..-74 is one band; 68..70 another; 88 is 18 degrees on: a third
  assert ge.bands(cells, 2.0, 2.0) == [[-180.0, -79.0, 171.0, -73.0], [-11.0, 67.0, 21.0, 71.0], [-1.0, 87.0, 1.0, 89.0]]
  assert ge.bands(set(), 2.0, 2.0) == []
  # a full column of samples every 2 degrees is one band, clipped to the globe
  col = {(lat, 179.0) for lat in range(-89, 90, 2)}
  assert ge.bands(col, 2.0, 2.0) == [[178.0, -90.0, 180.0, 90.0]]
  # regression (live MUR, 2026-12-20): samples from -179.99 to 178.01 every 2 degrees wrap, so the band is the whole
  # circle, not one that stops at 179.01
  assert ge.bands({(0.01, -179.99), (0.01, 178.01)}, 2.0, 2.0) == [[-180.0, -0.99, 180.0, 1.01]]
  assert ge.bands({(0.0, -177.0), (0.0, 175.0)}, 2.0, 2.0) == [[-178.0, -1.0, 176.0, 1.0]]


def test_sea_ice_misses_a_tropical_place_and_temperature_does_not():
  """the case of audit PLC-11: the Florida Keys were offered sea ice speed and albedo"""
  ice = ge.bands({(-70.0, 0.0), (-68.0, 100.0), (66.0, -60.0), (80.0, 30.0)}, 2.0, 2.0)
  sst = ge.bands({(lat, lon) for lat in range(-70, 81, 2) for lon in (-90.0, 0.0, 90.0)}, 2.0, 2.0)
  keys = [-83.1, 24.3, -80.0, 25.8]                       # a box at the Florida Keys
  pmnm = [177.8, 19.2, 199.0, 31.8]                       # unwrapped across +/-180
  assert not ge.place_meets(ice, keys) and ge.place_meets(sst, keys)
  assert not ge.place_meets(ice, pmnm)
  assert ge.place_meets([[-180.0, -79.0, 180.0, -50.0], [-180.0, 60.0, 180.0, 90.0]], [170.0, 62.0, -170.0, 64.0])


def test_merge_is_the_union_of_the_times_read():
  assert ge.merge([{"a": {(1, 1)}}, {"a": {(2, 2)}, "b": set()}]) == {"a": {(1, 1), (2, 2)}, "b": set()}


# the builder ----
CATALOG = {"links": [{"rel": "child", "href": "./erddap/phys/collection.json", "title": "Physics"},
                     {"rel": "child", "href": "./erddap/bottle/collection.json", "title": "Bottles"},
                     {"rel": "child", "href": "./erddap/gone/collection.json", "title": "Gone"},
                     {"rel": "child", "href": "./acme/collection.json", "title": "acme"}]}
DOCS = {"https://g.test/catalog.json": CATALOG, "https://g.test/erddap/phys/collection.json": COLL,
        "https://g.test/erddap/bottle/collection.json": {"erddap:protocol": "tabledap"}}


def fetch(url):
  if url not in DOCS:
    raise FileNotFoundError(url)
  return DOCS[url]


def reader(down=()):
  def read(url):
    url = unquote(url)
    if any(f"({d})" in url for d in down) or "down" in down:
      raise ValueError("HTTP 404: Not Found: Currently unknown datasetID=phys")
    when = "(last)" if "(last)" in url else "earlier"
    rows = [(70.0, 0.0, "0.9", "-1.5"), (0.0, 0.0, "NaN", "28.0")] if when == "(last)" else [(-70.0, 0.0, "0.5", "-1.8")]
    return csv_answer(rows, "2025-05-18T12:00:00Z" if when == "(last)" else "2025-02-16T12:00:00Z")
  return read


def test_build_measures_each_grid_over_the_times_that_answer():
  doc = bge.build("https://g.test/", fetch, reader(), now="2026-12-21T07:43:00Z")
  assert list(doc["grids"]) == ["phys", "gone"]                     # tabledap is in no grid menu
  phys = doc["grids"]["phys"]
  assert phys["measured"] == "2026-12-21T07:43:00Z" and phys["stale"] is False and phys["error"] is None
  assert phys["times"] == ["2025-05-18T12:00:00Z"] + ["2025-02-16T12:00:00Z"] * 3
  assert phys["variables"]["siconc"] == {"bands": [[-1.0, -71.0, 1.0, -69.0], [-1.0, 69.0, 1.0, 71.0]]}
  assert phys["variables"]["thetao"] == {"bands": [[-1.0, -71.0, 1.0, -69.0], [-1.0, -1.0, 1.0, 1.0], [-1.0, 69.0, 1.0, 71.0]]}
  assert doc["grids"]["gone"]["variables"] == {} and doc["grids"]["gone"]["error"].startswith("collection.json:")
  assert (doc["target_deg"], doc["samples"]) == (2.0, 4)


def test_a_grid_that_does_not_answer_keeps_what_was_measured_before():
  before = bge.build("https://g.test/", fetch, reader(), now="2026-12-14T07:43:00Z")
  doc = bge.build("https://g.test/", fetch, reader(down=("down",)), previous=before, now="2026-12-21T07:43:00Z")
  phys = doc["grids"]["phys"]
  assert phys["stale"] is True and phys["measured"] == "2026-12-14T07:43:00Z"
  assert phys["variables"] == before["grids"]["phys"]["variables"]
  assert phys["error"] == "HTTP 404: Not Found: Currently unknown datasetID=phys"
  # never measured: listed with its error and no bands
  fresh = bge.build("https://g.test/", fetch, reader(down=("down",)), now="2026-12-21T07:43:00Z")
  assert fresh["grids"]["phys"]["variables"] == {} and fresh["grids"]["phys"]["stale"] is False
  # one time failing is noted; the others still make the bands
  part = bge.build("https://g.test/", fetch, reader(down=("last-7862400",)), now="2026-12-21T07:43:00Z")
  assert part["grids"]["phys"]["error"].startswith("(last-7862400): HTTP 404") and len(part["grids"]["phys"]["times"]) == 3


def test_the_published_file_is_read_from_the_store(fake_store):
  assert bge.published() is None                                    # not published yet
  fake_store.put("gazetteer/index/grid_extents.json", {"grids": {"phys": {"variables": {}}}})
  assert bge.published() == {"grids": {"phys": {"variables": {}}}}
  assert fake_store.reads() == ["gazetteer/index/grid_extents.json", "gazetteer/index/grid_extents.json"]


def test_main_writes_the_file(tmp_path):
  out = tmp_path / "index" / "grid_extents.json"
  assert bge.main(["--out", str(out), "--base", "https://g.test/", "--no-previous"], fetch=fetch, read=reader()) == 0
  assert set(json.loads(out.read_text())["grids"]) == {"phys", "gone"}


def test_the_weekly_sync_builds_the_file_into_index_before_it_uploads_index():
  import yaml
  steps = yaml.safe_load((ROOT / ".github" / "workflows" / "sync.yml").read_text())["jobs"]["sync"]["steps"]
  run = next(s["run"] for s in steps if s.get("name") == "refresh H3 membership, index/ and layers.json")
  build = run.index('scripts/build_grid_extents.py --out "$RUNNER_TEMP/index/grid_extents.json"')
  assert run.index("scripts/build_index.py") < build < run.index('"$RUNNER_TEMP/index" gazetteer/index')


def test_the_weekly_sync_trusts_certifi_before_anything_is_fetched():
  # regression 2026-12-21: the runner's /etc/ssl/cert.pem lacks SSL.com's 2022 ECC root, so dhw_5km (PacIOOS) failed
  # with "unable to get local issuer certificate" and its extent was never measured
  import yaml
  steps = yaml.safe_load((ROOT / ".github" / "workflows" / "sync.yml").read_text())["jobs"]["sync"]["steps"]
  names = [s.get("name") for s in steps]
  i = names.index("trust certifi's CA bundle")
  assert "certifi.where()" in steps[i]["run"] and 'SSL_CERT_FILE=$f" >> "$GITHUB_ENV"' in steps[i]["run"]
  assert i < names.index("which published collections changed upstream") < names.index("refresh H3 membership, index/ and layers.json")
  import certifi
  assert Path(certifi.where()).stat().st_size > 0

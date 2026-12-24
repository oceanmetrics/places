"""gazetteer/health.py, scripts/layer_health.py and .github/workflows/layer-health.yml: the layer health check."""
import importlib.util
import io
import json
import sys
import tarfile
from pathlib import Path

import pytest
import yaml

from gazetteer import health as h

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location("layer_health", ROOT / "scripts" / "layer_health.py")
lh = importlib.util.module_from_spec(spec)
sys.modules["layer_health"] = lh
spec.loader.exec_module(lh)

BASE = "https://store.test/gazetteer/"
PMTILES = b"PMTiles\x03" + b"\x00" * 119

MANIFEST = {"layers": [
  {"slug": "acme", "title": "Acme", "kind": "vector", "pmtiles": BASE + "acme/places.pmtiles", "access": "public"},
  {"slug": "hidden", "title": "Hidden", "kind": "vector", "pmtiles": BASE + "hidden/places.pmtiles", "access": "unlisted"},
  {"slug": "ref", "title": "Ref", "kind": "raster", "access": "public", "bbox": [170.0, -10.0, 200.0, 10.0],
   "raster": {"tiles": ["https://tiles.test/{z}/{x}/{y}.png"], "minzoom": 2}},
  {"slug": "pieces", "title": "Pieces", "kind": "derived", "access": "public", "display": {"via": "acme", "id_from": "x"}},
]}
CATALOG = {"links": [
  {"rel": "root", "href": "./catalog.json"},
  {"rel": "child", "href": "./acme/collection.json", "title": "acme"},
  {"rel": "child", "href": "./erddap/sst_day/collection.json", "title": "SST daily"},
  {"rel": "child", "href": "./erddap/bottle/collection.json", "title": "Bottles"},
  {"rel": "child", "href": "./erddap/salt/collection.json", "title": "Salinity (50 depths)"},
]}
SST = {"erddap:protocol": "griddap", "erddap:base_url": "https://erddap.test/erddap/", "erddap:dataset_id": "sstDay",
       "cube:dimensions": {"time": {}, "latitude": {}, "longitude": {}},
       "cube:variables": {"sst": {"type": "data", "dimensions": ["time", "latitude", "longitude"]},
                          "mask": {"type": "data", "dimensions": ["time", "latitude", "longitude"]},
                          "lat_bnds": {"type": "auxiliary"}}}
SALT = {"erddap:base_url": "https://erddap.test/erddap", "erddap:dataset_id": "salt",
        "cube:variables": {"so": {"dimensions": ["time", "depth", "latitude", "longitude"]}}}
BOTTLE = {"erddap:protocol": "tabledap", "erddap:base_url": "https://erddap.test/erddap"}
SST_URL = "https://erddap.test/erddap/griddap/sstDay.csv?sst%5Blast%5D%5B0%5D%5B0%5D,mask%5Blast%5D%5B0%5D%5B0%5D"
SALT_URL = "https://erddap.test/erddap/griddap/salt.csv?so%5Blast%5D%5B0%5D%5B0%5D%5B0%5D"


# the menus ----
def test_layers_json_rows_become_one_probe_each_and_unlisted_rows_are_skipped():
  probes, skipped = h.layer_probes(MANIFEST)
  by = {p.id: p for p in probes}
  assert list(by) == ["layer:acme", "layer:ref", "layer:pieces"]
  assert skipped == [{"id": "layer:hidden", "menu": "places layers", "why": "access unlisted: in no menu"}]
  assert (by["layer:acme"].check, by["layer:acme"].url, by["layer:acme"].headers) == \
    ("pmtiles", BASE + "acme/places.pmtiles", {"Range": "bytes=0-126"})
  # the bbox centre (185, 0) wraps to -175: at zoom 2 that is tile x 0, y 2
  assert (by["layer:ref"].check, by["layer:ref"].url) == ("tile", "https://tiles.test/2/0/2.png")
  assert (by["layer:pieces"].check, by["layer:pieces"].via) == ("via", "layer:acme")


def test_the_grids_are_the_catalogs_erddap_children_as_the_web_reads_them():
  assert h.grid_entries(CATALOG) == [("sst_day", "SST daily", "./erddap/sst_day/collection.json"),
                                     ("bottle", "Bottles", "./erddap/bottle/collection.json"),
                                     ("salt", "Salinity (50 depths)", "./erddap/salt/collection.json")]


def test_a_grid_asks_one_cell_of_every_data_variable_at_the_last_step():
  probes, skipped = h.grid_probes("sst_day", "SST daily", SST)
  assert skipped == [] and len(probes) == 1
  assert (probes[0].id, probes[0].url, probes[0].variables) == ("grid:sst_day", SST_URL, ["sst", "mask"])
  # a fourth axis (depth) is asked at its first index; no protocol is read as griddap
  assert h.grid_probes("salt", "S", SALT)[0][0].url == SALT_URL


def test_a_tabledap_collection_is_in_no_grid_menu():
  assert h.grid_probes("bottle", "Bottles", BOTTLE) == ([], [{"id": "grid:bottle", "menu": "layer under the map",
                                                              "why": "tabledap: not a grid, in no grid menu"}])


def test_variables_with_other_axes_are_asked_apart():
  coll = {**SST, "cube:variables": {"sst": SST["cube:variables"]["sst"], "so": SALT["cube:variables"]["so"]}}
  probes, _ = h.grid_probes("mix", "Mix", coll)
  assert [(p.id, p.variables) for p in probes] == [("grid:mix#1", ["sst"]), ("grid:mix#2", ["so"])]


# judging an answer ----
@pytest.mark.parametrize("status, body, want", [
  (206, PMTILES, (True, "PMTiles v3 header")),
  (200, PMTILES, (True, "PMTiles v3 header")),
  (206, b"<html>gone</html>", (False, "not a PMTiles file (no PMTiles magic in the first bytes)")),
  (206, b"PMTiles\x02", (False, "PMTiles version 2, not 3")),
  (404, b"", (False, "HTTP 404")),
])
def test_judge_pmtiles(status, body, want):
  assert h.judge(h.Probe("layer:a", "m", "vector", "A", "pmtiles", "u"), status, "application/octet-stream", body) == want


def test_judge_a_grid_answer():
  p = h.Probe("grid:sst_day", "m", "griddap", "SST", "csv", SST_URL, variables=["sst", "mask"])
  ok = b"time,latitude,longitude,sst,mask\nUTC,degrees_north,degrees_east,degree_C,1\n2026-12-19T12:00:00Z,89.9,-179.9,NaN,1\n"
  assert h.judge(p, 200, "text/csv", ok) == (True, "2 variable(s), last step 2026-12-19T12:00:00Z")
  assert h.judge(p, 200, "text/csv", b"time,latitude,longitude,sst\n") == (False, "the answer names no column for ['mask']")
  err = b'Error {\n    code=404;\n    message="Not Found: Currently unknown datasetID=sstDay";\n}\n'
  assert h.judge(p, 404, "text/plain", err) == (False, "HTTP 404: Not Found: Currently unknown datasetID=sstDay")


def test_judge_a_tile():
  p = h.Probe("layer:r", "m", "raster", "R", "tile", "u")
  assert h.judge(p, 200, "image/png", b"\x89PNG") == (True, "image/png, 4 bytes")
  assert h.judge(p, 200, "text/xml", b"<ServiceException/>") == (False, "not a tile (text/xml)")
  assert h.judge(p, 200, "image/png", b"") == (False, "empty tile")


# asking ----
class Fake:
  """answers by URL from a table of lists (one answer per call, the last repeats); an exception is raised"""
  def __init__(self, table):
    self.table, self.calls = table, []

  def __call__(self, url, headers, timeout):
    self.calls.append((url, headers))
    seq = self.table[url]
    got = seq.pop(0) if len(seq) > 1 else seq[0]
    if isinstance(got, Exception):
      raise got
    return got


def test_a_timeout_or_a_5xx_is_asked_once_more_and_a_404_is_not():
  p = h.Probe("layer:a", "m", "vector", "A", "pmtiles", "u1", {"Range": "bytes=0-126"})
  f = Fake({"u1": [(503, "", b""), (206, "", PMTILES)]})
  r = h.ask(p, f, pause=0)
  assert (r.ok, r.http, len(f.calls)) == (True, 206, 2)
  assert f.calls[0][1] == {"User-Agent": "oceanmetrics-places/layer-health", "Range": "bytes=0-126"}
  f = Fake({"u1": [TimeoutError("timed out")]})
  r = h.ask(p, f, pause=0)
  assert (r.ok, r.note, len(f.calls)) == (False, "no answer: timed out", 2)
  f = Fake({"u1": [(404, "", b"")]})
  assert (h.ask(p, f, pause=0).note, len(f.calls)) == ("HTTP 404", 1)
  assert h.ask(h.Probe("grid:x", "m", "griddap", "X", "csv", None), f).note.startswith("nothing to ask")


def test_a_derived_layer_answers_as_its_via():
  probes, _ = h.layer_probes(MANIFEST)
  f = Fake({BASE + "acme/places.pmtiles": [(206, "", b"nope")], "https://tiles.test/2/0/2.png": [(200, "image/png", b"x")]})
  got = {r.id: r for r in h.run(probes, f, pause=0)}
  assert (got["layer:pieces"].ok, got["layer:pieces"].note) == \
    (False, "drawn by layer:acme: not a PMTiles file (no PMTiles magic in the first bytes)")
  lone = h.Probe("layer:lone", "m", "derived", "L", "via", via="layer:gone")
  assert h.run([lone], f)[0].note == "drawn by layer:gone, which layers.json does not offer"


# the report and the script ----
def answers(cmems_down=True):
  return Fake({
    BASE + "acme/places.pmtiles": [(206, "application/octet-stream", PMTILES)],
    "https://tiles.test/2/0/2.png": [(200, "image/png", b"\x89PNG")],
    SST_URL: [(200, "text/csv", b"time,latitude,longitude,sst,mask\nUTC,,,,\n2026-12-19T12:00:00Z,0,0,1,1\n")],
    SALT_URL: [(404, "text/plain", b'Error {\n message="Not Found: Currently unknown datasetID=salt";\n}')] if cmems_down
    else [(200, "text/csv", b"time,depth,latitude,longitude,so\n")],
  })


NO_TABLE = lambda: ({}, None)   # no replaced grid (the script reads the real table from the npm registry)


def menus(extra=None):
  docs = {BASE + "index/layers.json": MANIFEST, BASE + "catalog.json": CATALOG,
          BASE + "erddap/sst_day/collection.json": SST, BASE + "erddap/bottle/collection.json": BOTTLE,
          BASE + "erddap/salt/collection.json": SALT, **(extra or {})}

  def read(url):
    if url not in docs:
      raise OSError(f"{url}: HTTP 404")
    return docs[url]
  return read


def test_the_script_writes_the_report_and_the_summary_and_fails_on_a_failed_layer(tmp_path):
  out, md = tmp_path / "health.json", tmp_path / "summary.md"
  args = ["--base", BASE, "--out", str(out), "--summary", str(md), "--pause", "0"]
  assert lh.main(args, fetch=answers(), read_json=menus(), now="2026-12-20T06:00:00Z", replaced=NO_TABLE) == 1
  rep = json.loads(out.read_text())
  assert rep["counts"] == {"layers": 5, "ok": 4, "failed": 1, "replaced": 0, "skipped": 2} and rep["ok"] is False
  assert rep["results"][0]["id"] == "grid:salt"                                    # failures first
  assert rep["results"][0]["note"] == "HTTP 404: Not Found: Currently unknown datasetID=salt"
  assert [s["id"] for s in rep["skipped"]] == ["layer:hidden", "grid:bottle"]
  text = md.read_text()
  assert text.startswith("## Layer health: 1 failed") and "### Failed" in text and "`grid:salt`" in text
  assert lh.main(args, fetch=answers(cmems_down=False), read_json=menus(), now="2026-12-20T06:00:00Z", replaced=NO_TABLE) == 0
  assert json.loads(out.read_text())["ok"] is True


def test_a_grid_whose_collection_cannot_be_read_fails_and_a_menu_that_cannot_be_read_stops_the_check(tmp_path):
  out = tmp_path / "health.json"
  read = menus()

  def no_salt(url):
    if url.endswith("erddap/salt/collection.json"):
      raise OSError("HTTP 404")
    return read(url)
  assert lh.main(["--base", BASE, "--out", str(out), "--pause", "0"], fetch=answers(cmems_down=False), read_json=no_salt, replaced=NO_TABLE) == 1
  bad = [r for r in json.loads(out.read_text())["results"] if not r["ok"]]
  assert [(r["id"], r["note"]) for r in bad] == [("grid:salt", "collection.json: HTTP 404")]

  def no_layers(url):
    if url.endswith("index/layers.json"):
      raise OSError("HTTP 503")
    return read(url)
  assert lh.main(["--base", BASE, "--out", str(out), "--pause", "0"], fetch=answers(cmems_down=False), read_json=no_layers, replaced=NO_TABLE) == 2
  assert json.loads(out.read_text())["errors"] == ["layers.json: HTTP 503"]


# the workflow ----
WF = ROOT / ".github" / "workflows" / "layer-health.yml"


def test_the_workflow_is_scheduled_read_only_and_holds_no_secret():
  text = WF.read_text()
  wf = yaml.safe_load(text)
  on = wf.get(True) or wf.get("on")            # yaml reads the key `on` as True
  assert on["schedule"] and set(on) <= {"schedule", "workflow_dispatch"}   # never on a push or a pull request
  assert wf["permissions"] == {"contents": "read"}
  assert "secrets." not in text and "vars." not in text


def test_the_workflow_runs_the_script_and_keeps_the_report_when_a_layer_fails():
  steps = yaml.safe_load(WF.read_text())["jobs"]["health"]["steps"]
  run = next(s for s in steps if "layer_health.py" in s.get("run", ""))
  assert "--summary \"$GITHUB_STEP_SUMMARY\"" in run["run"] and "--out layer_health.json" in run["run"]
  up = next(s for s in steps if str(s.get("uses", "")).startswith("actions/upload-artifact"))
  assert up["if"] == "always()" and up["with"]["path"] == "layer_health.json"


# a grid a tile layer replaces ----
def tarball(files: dict[str, str]) -> bytes:
  buf = io.BytesIO()
  with tarfile.open(fileobj=buf, mode="w:gz") as t:
    for name, text in files.items():
      data = text.encode()
      info = tarfile.TarInfo(name)
      info.size = len(data)
      t.addfile(info, io.BytesIO(data))
  return buf.getvalue()


CATALOG_JS = ('// never edit by hand; GRID_TO_CMEMS is generated\n'
              'export const CMEMS_PRODUCTS = [{ id: "P" }];\n'
              'export const GRID_TO_CMEMS = {\n  "grid:salt:so": "cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so",\n'
              '  "grid:cmems_biogeochem_carbon:dissic": "cmems:cmems_mod_glo_bgc-car_anfc_0.25deg_P1M-m:dissic",\n};\n')


def test_the_replaced_grids_are_read_from_the_map_package_the_site_is_built_with():
  assert h.grid_replacements(tarball({"package/dist/cmemsCatalog.js": CATALOG_JS})) == {
    "grid:salt:so": "cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so",
    "grid:cmems_biogeochem_carbon:dissic": "cmems:cmems_mod_glo_bgc-car_anfc_0.25deg_P1M-m:dissic"}
  assert h.grid_replacements(tarball({"package/dist/index.js": "export {}"})) == {}   # a package before 0.4.0
  lock = {"packages": {"node_modules/@oceanmetrics/map": {"resolved": "https://registry.npmjs.org/@oceanmetrics/map/-/map-0.4.0.tgz"}}}
  assert h.map_tarball(lock) == "https://registry.npmjs.org/@oceanmetrics/map/-/map-0.4.0.tgz"
  assert h.map_tarball({}) is None
  # the real lock names the package (the workflow checks the file out beside the script)
  assert h.map_tarball(json.loads((ROOT / "web" / "package-lock.json").read_text())).startswith("https://registry.npmjs.org/@oceanmetrics/map/")


def test_a_failed_grid_whose_every_variable_has_tiles_is_replaced_not_failed():
  table = {"grid:salt:so": "cmems:c_my:so", "grid:mix:a": "cmems:c_my:a"}
  base = dict(menu=h.MENU_GRIDS, kind="griddap", title="T", check="csv")
  rs = [h.Result(id="grid:salt", ok=False, note="HTTP 404: Not Found: Currently unknown datasetID=salt", variables=["so"], **base),
        h.Result(id="grid:mix#1", ok=False, note="HTTP 404", variables=["a", "b"], **base),        # b has no tiles
        h.Result(id="grid:sst", ok=False, note="HTTP 500", variables=["sst"], **base),
        h.Result(id="grid:salt2", ok=False, note="collection.json: HTTP 404", **base),             # nothing asked
        h.Result(id="grid:mix#2", ok=True, note="1 variable(s)", variables=["a"], **base)]       # it answered: as it is
  got = h.mark_replaced(rs, table)
  assert [(r.id, r.ok, r.replaced) for r in got] == [
    ("grid:salt", True, ["cmems:c_my:so"]), ("grid:mix#1", False, None), ("grid:sst", False, None), ("grid:salt2", False, None),
    ("grid:mix#2", True, None)]
  assert got[0].note == "replaced by Copernicus Marine tiles (cmems:c_my:so); its server: HTTP 404: Not Found: Currently unknown datasetID=salt"


def test_the_script_reports_a_replaced_grid_and_passes(tmp_path):
  out, md = tmp_path / "health.json", tmp_path / "summary.md"
  table = lambda: ({"grid:salt:so": "cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so"}, None)
  args = ["--base", BASE, "--out", str(out), "--summary", str(md), "--pause", "0"]
  assert lh.main(args, fetch=answers(), read_json=menus(), now="2026-12-21T06:00:00Z", replaced=table) == 0
  rep = json.loads(out.read_text())
  assert rep["counts"] == {"layers": 5, "ok": 4, "failed": 0, "replaced": 1, "skipped": 2} and rep["ok"] is True
  salt = next(r for r in rep["results"] if r["id"] == "grid:salt")
  assert salt["replaced"] == ["cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so"]
  text = md.read_text()
  assert text.startswith("## Layer health: all layers answered") and "1 grids replaced by Copernicus Marine tiles" in text
  assert "| replaced | layer under the map | `grid:salt` |" in text
  # a table that cannot be read leaves the grid failed, as before
  assert lh.main(args + ["--lock", str(tmp_path / "none.json")], fetch=answers(), read_json=menus(), now="2026-12-21T06:00:00Z") == 1


def test_the_workflow_checks_out_the_lock_the_table_is_read_by():
  steps = yaml.safe_load(WF.read_text())["jobs"]["health"]["steps"]
  co = next(s for s in steps if str(s.get("uses", "")).startswith("actions/checkout"))
  assert "web/package-lock.json" in co["with"]["sparse-checkout"].split()

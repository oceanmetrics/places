"""noaa_sanctuaries from NOAA ONMS's GIS data page (source kind `onms_gis_page`, gazetteer/onms.py): the page's zip
links against the config's site table, one unioned row per site with its own url and file date, the geometry of an
unchanged zip carried byte for byte (from the published rows, or from the lock before they record their zip), the
simplify rule, the change token, and checks on the staged collection (skipped when it was not built)."""
import datetime as dt
import hashlib
import json
import re
import shutil
import zipfile

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import pyogrio.raw
import pytest
import shapely

from conftest import ROOT, STAGING, square
from gazetteer import onms
from gazetteer.config import load_all, validate_config
from gazetteer.fetch import geographic_stem
from gazetteer.geom import clean_geometry
from gazetteer.pipeline import changed_files, changed_sources, fetch_source
from gazetteer.store import StoreError
from gazetteer.table import build_rows, geo_metadata, to_table
from gazetteer.validate import check_parquet, check_pmtiles

CFG = load_all(ROOT / "sources")["noaa_sanctuaries"]
PAGE = "https://example.test/library/imast_gis.html"
# the 18 sites: NOAA's code -> name, exactly as erddap-places' `places` collection had them (NMS:<CODE>)
SITES = {
  "CBNMS": "Cordell Bank National Marine Sanctuary", "CHNMS": "Chumash Heritage National Marine Sanctuary",
  "CINMS": "Channel Islands National Marine Sanctuary", "FGBNMS": "Flower Garden Banks National Marine Sanctuary",
  "FKNMS": "Florida Keys National Marine Sanctuary", "GFNMS": "Greater Farallones National Marine Sanctuary",
  "GRNMS": "Gray's Reef National Marine Sanctuary", "HIHWNMS": "Hawaiian Islands Humpback Whale National Marine Sanctuary",
  "LONMS": "Lake Ontario National Marine Sanctuary", "MBNMS": "Monterey Bay National Marine Sanctuary",
  "MBPR": "Mallows Bay-Potomac River National Marine Sanctuary", "MNMS": "Monitor National Marine Sanctuary",
  "NMSAS": "American Samoa National Marine Sanctuary", "OCNMS": "Olympic Coast National Marine Sanctuary",
  "PMNM": "Papahānaumokuākea Marine National Monument", "SBNMS": "Stellwagen Bank National Marine Sanctuary",
  "TBNMS": "Thunder Bay National Marine Sanctuary", "WSCNMS": "Wisconsin Shipwreck Coast National Marine Sanctuary",
}
# a page like NOAA's: one table row per site, a relative and a root-relative zip link, links that are not zips
HTML = """<table><tbody>
<tr><td><strong>Alpha Bank Boundary Polygon</strong></td><td><a href="imast/alpha_map_big.jpg">Alpha Bank Map</a></td>
    <td><a href="imast/alpha_py.html" >alpha_py.html</a></td><td><a href="imast/alpha_py2.zip">40 KB Zipped File</a></td></tr>
<tr><td><strong>Beta Keys Boundary Polygon</strong></td><td><a href="/media/gis/beta_map_big.jpg">Beta Keys Map</a></td>
    <td><a href="/media/gis/beta_py.pdf">beta_py.pdf</a></td><td><A HREF='/media/gis/beta_py.zip'>1.9 MB Zipped File</A></td></tr>
</tbody></table>"""
ALPHA, BETA = "https://example.test/library/imast/alpha_py2.zip", "https://example.test/media/gis/beta_py.zip"
TABLE = {"alpha_py2.zip": {"code": "ABNMS", "name": "Alpha Bank National Marine Sanctuary"},
         "beta_py.zip": {"code": "BKNMS", "name": "Beta Keys National Marine Sanctuary"}}


# fixtures: a zipped shapefile, a fake session ----
def shp_zip(tmp_path, name, stem, polys, crs="EPSG:4269", folder="", date=(2013, 7, 1, 0, 0, 0), extra=()):
  """<tmp_path>/<name>: a zip holding the shapefile <folder><stem>.* of `polys` (members dated `date`) plus `extra`
  ((member name, bytes) pairs)."""
  d = tmp_path / f"shp_{name}_{stem}"
  d.mkdir()
  pyogrio.raw.write(str(d / f"{stem}.shp"), geometry=shapely.to_wkb(np.array(polys, dtype=object)),
                    field_data=[np.arange(len(polys))], fields=["POLY_ID"], geometry_type="Polygon", crs=crs,
                    driver="ESRI Shapefile")
  with zipfile.ZipFile(tmp_path / name, "a") as z:
    for f in sorted(d.iterdir()):
      z.writestr(zipfile.ZipInfo(f"{folder}{f.name}", date_time=date), f.read_bytes())
    for member, data in extra:
      z.writestr(zipfile.ZipInfo(member, date_time=(2020, 1, 1, 0, 0, 0)), data)
  return tmp_path / name


class Resp:
  def __init__(self, body, headers=None, history=()):
    self.content, self.headers, self.history, self.status_code = body, headers or {}, list(history), 200

  def raise_for_status(self):
    pass

  def iter_content(self, n):
    yield self.content

  def close(self):
    pass

  def __enter__(self):
    return self

  def __exit__(self, *a):
    pass


class Site:
  """a fake session: the page at PAGE and each zip at its url, answered after a redirect with `headers`."""
  headers: dict = {}

  def __init__(self, html, zips):
    self.html, self.zips, self.urls = html, zips, []

  def get(self, url, **kw):
    self.urls.append(url)
    if url == PAGE:
      return Resp(self.html.encode())
    body, headers = self.zips[url]
    return Resp(body, {"Content-Length": str(len(body)), **headers}, history=["301"])


def site(tmp_path, html=HTML):
  """the fake session for HTML: alpha (two overlapping squares and one apart, in a folder, with resource forks) answers
  with a Last-Modified; beta (one square) with none, so its date is the shapefile's own."""
  a = shp_zip(tmp_path, "alpha_py2.zip", "alpha_py", [square(-124.0, 38.0), square(-123.5, 38.0), square(-120.0, 34.0)],
              folder="alpha_py/", extra=[("__MACOSX/alpha_py/._alpha_py.shp", b"x" * 244), ("alpha_py/alpha_py.kml", b"<kml/>")])
  b = shp_zip(tmp_path, "beta_py.zip", "BETA_py", [square(-82.0, 24.0)], date=(2026, 11, 9, 0, 0, 0))
  return Site(html, {ALPHA: (a.read_bytes(), {"ETag": '"0xA1"', "Last-Modified": "Fri, 28 Jul 2017 21:26:38 GMT"}),
                     BETA: (b.read_bytes(), {"ETag": '"0xB1"'})})


def src(**kw):
  return {"kind": "onms_gis_page", "url": PAGE, "expected_count": 2, "sites": TABLE, **kw}


def sha(data: bytes) -> str:
  return hashlib.sha256(data).hexdigest()


def earlier_wkb(x0=-82.0, y0=24.0):
  """a geometry "built before" for a 1-degree square: its shell winds clockwise, so building or cleaning it again
  would not give these bytes."""
  ring = [(x0, y0), (x0, y0 + 1), (x0 + 1, y0 + 1), (x0 + 1, y0), (x0, y0)]
  return shapely.to_wkb(shapely.MultiPolygon([shapely.Polygon(ring)]), output_dimension=2, byte_order=1)


def parquet(path, rows):
  pq.write_table(pa.Table.from_pylist(rows), path)
  return path


def catalog(files):
  """a reader of a published catalog: `files` maps a relative path to the parquet published there, to None (not
  published) or to an exception (the read fails). `read.calls` lists the paths asked for."""
  def read(rel, dest):
    read.calls.append(rel)
    got = files.get(rel)
    if isinstance(got, Exception):
      raise got
    if got is None:
      return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(got, dest)
    return dest
  read.calls = []
  return read


def published_row(code, zip_sha256, wkb, simplified_deg=None):
  """a row of the published collection as it is from 2.0.0 on (it records its zip)."""
  return {"place_id": f"ONMS:{code}", "code": code, "source_sha256": zip_sha256, "simplified_deg": simplified_deg,
          "version": "2.0.0", "geometry": wkb}


def lock_dir(tmp_path, sites):
  """a config folder holding toy.lock.json: the earlier geometry of `sites` is their row in `places` 2.0.0."""
  d = tmp_path / "conf"
  d.mkdir(exist_ok=True)
  (d / "toy.lock.json").write_text(json.dumps({
    "geometry_from": {"collection": "places", "version": "2.0.0", "file": "places/places.parquet"}, "sites": sites}))
  return d


def dense_square(x0, y0, n=400):
  """a 1-degree square with n vertices along each side (4n + 1 in all): all but the corners lie on a straight edge."""
  t = np.linspace(0, 1, n, endpoint=False)
  xy = np.concatenate([np.c_[x0 + t, np.full(n, y0)], np.c_[np.full(n, x0 + 1.0), y0 + t],
                       np.c_[x0 + 1 - t, np.full(n, y0 + 1.0)], np.c_[np.full(n, x0), y0 + 1 - t]])
  return shapely.Polygon(xy)


# the page ----
def test_zip_links_are_resolved_against_the_page_in_page_order_each_once():
  html = HTML + '<a href="imast/alpha_py2.zip#top">again</a> <a href="https://other.test/x/GAMMA_PY.ZIP?v=2">gamma</a>'
  assert onms.zip_links(html, PAGE) == [ALPHA, BETA, "https://other.test/x/GAMMA_PY.ZIP?v=2"]
  assert onms.file_name("https://other.test/x/GAMMA_PY.ZIP?v=2") == "GAMMA_PY.ZIP"


def test_a_file_named_in_ignore_is_left_out_of_the_links():
  assert onms.zip_links(HTML, PAGE, ignore=["beta_py.zip"]) == [ALPHA]


def test_every_site_is_matched_to_its_link_in_table_order():
  got = onms.match_sites([BETA, ALPHA], TABLE)
  assert got == [(ALPHA, "alpha_py2.zip", TABLE["alpha_py2.zip"]), (BETA, "beta_py.zip", TABLE["beta_py.zip"])]


def test_a_zip_on_the_page_that_the_table_does_not_list_fails_and_names_the_file():
  # a new sanctuary is added to `sites` by hand: never guessed from the page, never skipped
  new = "https://example.test/media/gis/gamma_py.zip"
  with pytest.raises(ValueError, match=r"does not list: gamma_py\.zip \(https://example\.test/media/gis/gamma_py\.zip\)"):
    onms.match_sites([ALPHA, BETA, new], TABLE)


def test_a_site_with_no_link_on_the_page_fails_and_names_it():
  # e.g. NOAA replaced fknms_py2.zip with fknms_py.zip: the old name is gone from the page
  with pytest.raises(ValueError, match=r"no longer links the zip of: BKNMS \(beta_py\.zip\)"):
    onms.match_sites([ALPHA], TABLE)


def test_a_replaced_file_name_reports_both_the_new_link_and_the_site_left_without_one():
  with pytest.raises(ValueError) as e:
    onms.match_sites([ALPHA, "https://example.test/media/gis/beta_py3.zip"], TABLE)
  assert "does not list: beta_py3.zip" in str(e.value) and "BKNMS (beta_py.zip)" in str(e.value)


def test_two_links_ending_in_one_file_name_fail():
  with pytest.raises(ValueError, match="two links end in alpha_py2.zip"):
    onms.match_sites([ALPHA, "https://example.test/old/alpha_py2.zip", BETA], TABLE)


def test_a_page_without_zip_links_is_an_error_not_an_empty_collection(tmp_path):
  with pytest.raises(RuntimeError, match="no .zip link on the page"):
    onms.page_links(Site("<html><body>moved</body></html>", {}), src())


# the shapefile in a zip ----
def test_geographic_stem_skips_resource_forks_and_the_projected_twin(tmp_path):
  # NOAA's pmnm_py.zip: PMNM_py_files/PMNM_py.shp (NAD83) beside PMNM_py_Albers_files/PMNM_py_Albers.shp
  z = shp_zip(tmp_path, "pmnm_py.zip", "PMNM_py_Albers", [shapely.box(-5000, -5000, 5000, 5000)], crs="EPSG:3310",
              folder="PMNM_py_Albers_files/")
  shp_zip(tmp_path, "pmnm_py.zip", "PMNM_py", [square(-162.0, 25.0)], folder="PMNM_py_files/",
          extra=[("__MACOSX/PMNM_py_files/._PMNM_py.shp", b"x" * 244), ("._stray.shp", b"x")])
  assert geographic_stem(z) == "PMNM_py"


def test_geographic_stem_refuses_none_or_two_geographic_shapefiles(tmp_path):
  with zipfile.ZipFile(tmp_path / "empty.zip", "w") as z:
    z.writestr("readme.txt", b"x")
  with pytest.raises(ValueError, match=r"empty\.zip: expected one geographic shapefile, found 0"):
    geographic_stem(tmp_path / "empty.zip")
  two = shp_zip(tmp_path, "two.zip", "east", [square(0, 0)])
  shp_zip(tmp_path, "two.zip", "west", [square(5, 5)])
  with pytest.raises(ValueError, match=r"two\.zip: expected one geographic shapefile, found 2"):
    geographic_stem(two)


def test_the_file_date_is_the_last_modified_else_the_shapefile_date_never_today():
  shp = dt.date(2013, 7, 1)
  assert onms.file_date("Fri, 28 Jul 2017 21:26:38 GMT", shp) == "2017-07-28T21:26:38Z"
  assert onms.file_date("Tue, 08 Dec 2026 23:30:00 -0500", shp) == "2026-12-09T04:30:00Z"   # to UTC
  assert onms.file_date(None, shp) == "2013-07-01T00:00:00Z"
  assert onms.file_date("not a date", shp) == "2013-07-01T00:00:00Z"


# the source ----
def test_one_feature_per_site_with_its_polygons_unioned_its_url_and_its_file_date(tmp_path):
  s = site(tmp_path)
  res = fetch_source(src(), tmp_path / "cache", s=s)
  assert [f["properties"] for f in res.features] == [
    {"code": "ABNMS", "name": "Alpha Bank National Marine Sanctuary", "source_file": "alpha_py2.zip",
     "source_sha256": sha(s.zips[ALPHA][0]), "source_polygons": 3, "source_vertices": 15, "simplified_deg": None},
    {"code": "BKNMS", "name": "Beta Keys National Marine Sanctuary", "source_file": "beta_py.zip",
     "source_sha256": sha(s.zips[BETA][0]), "source_polygons": 1, "source_vertices": 5, "simplified_deg": None}]
  alpha, beta = res.features
  # the two overlapping squares are one part, the third stays apart: 1.5 + 1 square degrees
  assert alpha["geometry"].geom_type == "MultiPolygon" and len(alpha["geometry"].geoms) == 2
  assert alpha["geometry"].is_valid and alpha["geometry"].area == pytest.approx(2.5, abs=1e-6)
  assert alpha["geometry"].bounds == pytest.approx((-124.0, 34.0, -119.0, 39.0), abs=1e-6)
  assert (alpha["source_url"], beta["source_url"]) == (ALPHA, BETA)                    # the zip as the page links it
  assert alpha["data_last_edit"] == "2017-07-28T21:26:38Z"                             # its Last-Modified
  assert beta["data_last_edit"] == "2026-11-09T00:00:00Z"                              # none served: the shapefile's date
  assert (res.source_url, res.record_count, res.data_last_edit) == (PAGE, 2, "2026-11-09T00:00:00Z")
  assert [(f["name"], f["type"]) for f in res.fields] == [
    ("code", "string"), ("source_file", "string"), ("source_sha256", "string"), ("source_polygons", "int"),
    ("source_vertices", "int"), ("simplified_deg", "float")]
  files = res.extra["files"]
  # nothing is on record for these sites, so both are built from their shapefile; the record names the row's bytes
  assert [(f["geometry"], f["geometry_why"]) for f in files] == [("rebuilt", "no earlier geometry on record")] * 2
  assert [(f["source_vertices"], f["vertices"], f["simplified_deg"]) for f in files] == [(15, 14, None), (5, 5, None)]
  assert [(f["wkb_sha256"], f["wkb_bytes"]) for f in files] == [(sha(x["wkb"]), len(x["wkb"])) for x in res.features]
  assert [f["sha256"] for f in files] == [sha(s.zips[ALPHA][0]), sha(s.zips[BETA][0])]
  # a 1-degree cell centred on 24.5 N on the WGS 84 spheroid: (M x 1 degree) x (N cos(lat) x 1 degree) = 110.767 x 101.354 km
  assert files[1]["area_km2"] == pytest.approx(11226.7, rel=1e-4)
  assert [(f["code"], f["file"], f["url"], f["etag"], f["date"][:10], f["shp_date"], f["polygons"]) for f in files] == [
    ("ABNMS", "alpha_py2.zip", ALPHA, '"0xA1"', "2017-07-28", "2013-07-01", 3),
    ("BKNMS", "beta_py.zip", BETA, '"0xB1"', "2026-11-09", "2026-11-09", 1)]
  assert all(re.fullmatch(r"[0-9a-f]{64}", f["sha256"]) and f["zip_bytes"] == f["content_length"] for f in files)
  # each zip in its own directory; only the shapefile's sidecars are extracted
  assert (tmp_path / "cache" / "zip" / "ABNMS" / "alpha_py2.zip").exists()
  assert sorted(p.suffix for p in (tmp_path / "cache" / "shp" / "ABNMS").iterdir()) == [".cpg", ".dbf", ".prj", ".shp", ".shx"]


def test_rows_are_onms_code_ids_with_the_sites_own_source_url_and_dates(tmp_path):
  cfg = {**CFG, "sources": [src()], "_sources_dir": str(tmp_path)}
  validate_config(cfg)
  res = fetch_source(cfg["sources"][0], tmp_path / "cache", s=site(tmp_path))
  rows, fields, dropped = build_rows(cfg, [res])
  t = to_table(rows, fields)
  assert not dropped and t.column("place_id").to_pylist() == ["ONMS:ABNMS", "ONMS:BKNMS"]
  assert t.column("name").to_pylist() == ["Alpha Bank National Marine Sanctuary", "Beta Keys National Marine Sanctuary"]
  assert t.column("source_id").to_pylist() == t.column("code").to_pylist() == ["ABNMS", "BKNMS"]
  assert t.column("source_url").to_pylist() == [ALPHA, BETA]
  assert [d.isoformat() for d in t.column("source_date").to_pylist()] == ["2017-07-28", "2026-11-09"]
  assert t.column("status_date").to_pylist() == ["2017-07-28", "2026-11-09"]      # the file's date, not the retrieval day
  assert set(t.column("status").to_pylist()) == {"designated"} and set(t.column("authority").to_pylist()) == {"ONMS"}
  assert set(t.column("geom_type").to_pylist()) == {"MultiPolygon"} and "name_src" not in t.column_names
  assert t.column("source_polygons").to_pylist() == [3, 1] and t.column("source_vertices").to_pylist() == [15, 5]
  assert t.column("source_sha256").to_pylist() == [f["sha256"] for f in res.extra["files"]]
  assert t.column("simplified_deg").to_pylist() == [None, None] and t.schema.field("simplified_deg").type == pa.float64()
  # the row's geometry is the feature's bytes: what the provenance hashes is what the file holds
  assert [sha(w) for w in t.column("geometry").to_pylist()] == [f["wkb_sha256"] for f in res.extra["files"]]
  assert geo_metadata(t)["columns"]["geometry"]["orientation"] == "counterclockwise"


def test_an_unlisted_zip_on_the_page_fails_the_fetch_before_any_download(tmp_path):
  s = site(tmp_path, HTML + '<a href="/media/gis/gamma_py.zip">a new sanctuary</a>')
  with pytest.raises(ValueError, match=r"gamma_py\.zip"):
    fetch_source(src(), tmp_path / "cache", s=s)
  assert s.urls == [PAGE]


def test_a_cached_zip_is_not_reused_for_another_file_of_the_same_size_regression(tmp_path):
  # fetch.download keeps a cached file whose size matches; the zip's checksum decides whether a place keeps its
  # geometry, so a replaced file of the same length must be downloaded again
  s = site(tmp_path)
  first = onms.fetch_onms_gis_page(src(), tmp_path / "cache", s=s)
  (tmp_path / "v2").mkdir()
  moved = shp_zip(tmp_path / "v2", "beta_py.zip", "BETA_py", [square(-83.0, 25.0)], date=(2026, 11, 9, 0, 0, 0)).read_bytes()
  assert len(moved) == len(s.zips[BETA][0]) and moved != s.zips[BETA][0]
  s.zips[BETA] = (moved, {"ETag": '"0xB2"'})
  again = onms.fetch_onms_gis_page(src(), tmp_path / "cache", s=s)
  assert again.features[1]["properties"]["source_sha256"] == sha(moved) != first.features[1]["properties"]["source_sha256"]
  assert again.features[1]["geometry"].bounds == pytest.approx((-83.0, 25.0, -82.0, 26.0), abs=1e-6)
  assert again.features[0]["properties"]["source_sha256"] == first.features[0]["properties"]["source_sha256"]


# the earlier geometry: carried for an unchanged zip, byte for byte ----
def test_a_site_is_carried_only_when_its_zip_and_its_simplify_rule_are_what_it_was_built_with():
  prev = {"sha256": "a" * 64, "simplified_deg": None, "origin": "places 2.0.0 NMS:X"}
  assert onms.geometry_plan("a" * 64, prev, None) == ("carried", "the zip is unchanged since places 2.0.0 NMS:X")
  how, why = onms.geometry_plan("b" * 64, prev, None)
  assert how == "rebuilt" and "the zip changed (sha256 aaaaaaaaaa... -> bbbbbbbbbb..., last built as places 2.0.0 NMS:X)" == why
  how, why = onms.geometry_plan("a" * 64, prev, 0.0001)
  assert how == "rebuilt" and why.startswith("the simplify rule changed (tolerance None -> 0.0001 degrees")
  assert onms.geometry_plan("a" * 64, {**prev, "simplified_deg": 0.0001}, 0.0001)[0] == "carried"
  assert onms.geometry_plan("a" * 64, None, None) == ("rebuilt", "no earlier geometry on record")
  assert onms.geometry_plan("a" * 64, prev, None, forced=True) == ("rebuilt", "asked for (--rebuild-geometry)")


def test_an_unchanged_zip_keeps_its_published_geometry_byte_for_byte(tmp_path):
  s = site(tmp_path)
  wkb = earlier_wkb()
  assert shapely.to_wkb(clean_geometry(shapely.from_wkb(wkb)), output_dimension=2, byte_order=1) != wkb
  pub = parquet(tmp_path / "pub.parquet", [published_row("ABNMS", "0" * 64, earlier_wkb(-124.0, 38.0)),
                                           published_row("BKNMS", sha(s.zips[BETA][0]), wkb)])
  read = catalog({"noaa_sanctuaries/places.parquet": pub})
  res = onms.fetch_onms_gis_page(src(), tmp_path / "cache", s=s, slug="noaa_sanctuaries", published=read)
  alpha, beta = res.features
  fa, fb = res.extra["files"]
  assert beta["wkb"] == wkb and beta["properties"]["source_sha256"] == sha(s.zips[BETA][0])
  assert (fb["geometry"], fb["geometry_from"], fb["wkb_sha256"]) == ("carried", "noaa_sanctuaries 2.0.0 ONMS:BKNMS", sha(wkb))
  assert fb["geometry_why"] == "the zip is unchanged since noaa_sanctuaries 2.0.0 ONMS:BKNMS"
  # alpha's zip is not the one its published row was built from: built from the shapefile
  assert fa["geometry"] == "rebuilt" and "the zip changed" in fa["geometry_why"] and "geometry_from" not in fa
  assert alpha["wkb"] != earlier_wkb(-124.0, 38.0) and len(alpha["geometry"].geoms) == 2
  # the bytes reach the table untouched; the file then no longer states that every ring winds counter-clockwise
  cfg = {**CFG, "sources": [src()], "_sources_dir": str(tmp_path)}
  rows, fields, _ = build_rows(cfg, [res])
  t = to_table(rows, fields)
  assert t.column("geometry").to_pylist() == [alpha["wkb"], wkb]
  assert "orientation" not in geo_metadata(t)["columns"]["geometry"]
  assert t.column("bbox").to_pylist()[1] == {"xmin": -82.0, "ymin": 24.0, "xmax": -81.0, "ymax": 25.0}
  assert read.calls == ["noaa_sanctuaries/places.parquet"]


def test_before_rows_record_their_zip_the_lock_names_the_geometry_each_zip_was_built_into(tmp_path):
  s = site(tmp_path)
  wkb = earlier_wkb()
  conf = lock_dir(tmp_path, {
    "ABNMS": {"zip_sha256": "0" * 64, "place_id": "NMS:ABNMS", "wkb_sha256": "1" * 64},
    "BKNMS": {"zip_sha256": sha(s.zips[BETA][0]), "place_id": "NMS:BKNMS", "wkb_sha256": sha(wkb)}})
  # the collection as published until 1.1.1: other ids, no source_sha256 column
  old = parquet(tmp_path / "old.parquet", [{"place_id": "ONMS:beta-keys-national-marine-sanctuary", "geometry": earlier_wkb(0, 0)}])
  places = parquet(tmp_path / "places.parquet", [{"place_id": "NMS:ABNMS", "geometry": earlier_wkb(-124.0, 38.0)},
                                                 {"place_id": "NMS:BKNMS", "geometry": wkb}])
  read = catalog({"noaa_sanctuaries/places.parquet": old, "places/places.parquet": places})
  res = onms.fetch_onms_gis_page(src(lock="toy.lock.json"), tmp_path / "cache", s=s, slug="noaa_sanctuaries",
                                 config_dir=conf, published=read)
  fa, fb = res.extra["files"]
  assert res.features[1]["wkb"] == wkb and (fb["geometry"], fb["geometry_from"]) == ("carried", "places 2.0.0 NMS:BKNMS")
  assert fa["geometry"] == "rebuilt" and "last built as places 2.0.0 NMS:ABNMS" in fa["geometry_why"]
  assert read.calls == ["noaa_sanctuaries/places.parquet", "places/places.parquet"]


def test_a_published_row_that_records_its_zip_comes_before_the_lock(tmp_path):
  s = site(tmp_path)
  now, from_places = sha(s.zips[BETA][0]), earlier_wkb()
  from_ours = shapely.to_wkb(shapely.MultiPolygon([square(-82.0, 24.0)]), output_dimension=2, byte_order=1)
  assert from_ours != from_places
  conf = lock_dir(tmp_path, {"BKNMS": {"zip_sha256": now, "place_id": "NMS:BKNMS", "wkb_sha256": sha(from_places)}})
  places = parquet(tmp_path / "places.parquet", [{"place_id": "NMS:BKNMS", "geometry": from_places}])
  kw = dict(s=s, slug="noaa_sanctuaries", config_dir=conf)
  # the row published by this collection was built from today's zip: its bytes, not the lock's
  pub = parquet(tmp_path / "pub.parquet", [published_row("BKNMS", now, from_ours)])
  read = catalog({"noaa_sanctuaries/places.parquet": pub, "places/places.parquet": places})
  res = onms.fetch_onms_gis_page(src(lock="toy.lock.json"), tmp_path / "cache", published=read, **kw)
  assert res.features[1]["wkb"] == from_ours and res.extra["files"][1]["geometry_from"] == "noaa_sanctuaries 2.0.0 ONMS:BKNMS"
  assert read.calls == ["noaa_sanctuaries/places.parquet"]
  # the published row was built from another zip (a later file, since replaced by the old one): the lock's older
  # geometry is not brought back, the site is built from its shapefile
  pub = parquet(tmp_path / "pub2.parquet", [published_row("BKNMS", "9" * 64, from_ours)])
  read = catalog({"noaa_sanctuaries/places.parquet": pub, "places/places.parquet": places})
  res = onms.fetch_onms_gis_page(src(lock="toy.lock.json"), tmp_path / "cache", published=read, **kw)
  assert res.extra["files"][1]["geometry"] == "rebuilt" and "last built as noaa_sanctuaries 2.0.0 ONMS:BKNMS" in res.extra["files"][1]["geometry_why"]


@pytest.mark.parametrize("how, why", [
  ("not_published", "places/places.parquet is not published"),
  ("no_row", "places/places.parquet has no row NMS:BKNMS"),
  ("other_bytes", "is not the geometry the lock names"),
  ("read_fails", "OSError: connection reset"),
  ("no_catalog", "no published catalog was given to read places/places.parquet from"),
])
def test_an_unchanged_zip_whose_earlier_geometry_cannot_be_read_stops_the_build(tmp_path, how, why):
  # never rebuilt quietly: the outline would change by a ring start or a vertex and every statistic of the place
  # would be computed again. the way out is asked for by name
  s = site(tmp_path)
  wkb = earlier_wkb()
  conf = lock_dir(tmp_path, {"BKNMS": {"zip_sha256": sha(s.zips[BETA][0]), "place_id": "NMS:BKNMS", "wkb_sha256": sha(wkb)}})
  places = {"not_published": None, "no_catalog": None, "read_fails": OSError("connection reset"),
            "no_row": parquet(tmp_path / "a.parquet", [{"place_id": "NMS:OTHER", "geometry": wkb}]),
            "other_bytes": parquet(tmp_path / "b.parquet", [{"place_id": "NMS:BKNMS", "geometry": earlier_wkb(-82.0, 24.5)}])}[how]
  read = None if how == "no_catalog" else catalog({"places/places.parquet": places})
  kw = dict(s=s, slug="noaa_sanctuaries", config_dir=conf, published=read)
  with pytest.raises(RuntimeError, match=r"BKNMS: beta_py\.zip is unchanged \(sha256 [0-9a-f]{16}\.\.\., as for places 2\.0\.0 NMS:BKNMS\)") as e:
    onms.fetch_onms_gis_page(src(lock="toy.lock.json"), tmp_path / "cache", **kw)
  assert why in str(e.value) and "`build --rebuild-geometry BKNMS`" in str(e.value)
  res = onms.fetch_onms_gis_page(src(lock="toy.lock.json"), tmp_path / "cache", rebuild=["BKNMS"], **kw)
  fb = res.extra["files"][1]
  assert (fb["geometry"], fb["geometry_why"]) == ("rebuilt", "asked for (--rebuild-geometry)") and res.features[1]["wkb"] != wkb


def test_a_published_collection_that_cannot_be_read_stops_the_build_unless_every_site_is_rebuilt(tmp_path):
  s = site(tmp_path)
  read = catalog({"noaa_sanctuaries/places.parquet": OSError("timed out")})
  kw = dict(s=s, slug="noaa_sanctuaries", published=read)
  with pytest.raises(RuntimeError, match=r"cannot read the published noaa_sanctuaries/places\.parquet: OSError: timed out.*`build --rebuild-geometry`"):
    onms.fetch_onms_gis_page(src(), tmp_path / "cache", **kw)
  res = onms.fetch_onms_gis_page(src(), tmp_path / "cache", rebuild=[onms.ALL], **kw)
  assert [f["geometry"] for f in res.extra["files"]] == ["rebuilt", "rebuilt"]
  assert read.calls == ["noaa_sanctuaries/places.parquet"]             # the failed read only: nothing published is read for ALL
  with pytest.raises(ValueError, match=r"names no site of the table: \['XX'\]"):
    onms.fetch_onms_gis_page(src(), tmp_path / "cache", rebuild=["XX"], **kw)


def test_a_store_that_cannot_be_read_stays_a_store_error(tmp_path):
  # gazetteer/store.py: a StoreError is none of the errors a builder skips a collection on; it is not wrapped here either
  read = catalog({"noaa_sanctuaries/places.parquet": StoreError("cannot read gazetteer/noaa_sanctuaries/places.parquet from the store")})
  with pytest.raises(StoreError):
    onms.fetch_onms_gis_page(src(), tmp_path / "cache", s=site(tmp_path), slug="noaa_sanctuaries", published=read)


def test_a_site_with_nothing_on_record_is_built_from_its_shapefile(tmp_path):
  # a new sanctuary: no published row, no lock entry. not a failure, there is nothing to keep
  s = site(tmp_path)
  pub = parquet(tmp_path / "pub.parquet", [published_row("BKNMS", sha(s.zips[BETA][0]), earlier_wkb())])
  res = onms.fetch_onms_gis_page(src(), tmp_path / "cache", s=s, slug="noaa_sanctuaries",
                                 published=catalog({"noaa_sanctuaries/places.parquet": pub}))
  assert [(f["geometry"], f["geometry_why"]) for f in res.extra["files"]] == [
    ("rebuilt", "no earlier geometry on record"), ("carried", "the zip is unchanged since noaa_sanctuaries 2.0.0 ONMS:BKNMS")]


def test_the_lock_must_be_complete_and_name_sites_of_the_table(tmp_path):
  d = tmp_path / "conf"
  d.mkdir()
  entry = {"zip_sha256": "a" * 64, "place_id": "NMS:BKNMS", "wkb_sha256": "b" * 64}
  gf = {"collection": "places", "version": "2.0.0", "file": "places/places.parquet"}
  assert onms.load_lock(src(), d) is None
  for lock, msg in [({"geometry_from": gf, "sites": {"BKNMS": {**entry, "zip_sha256": "abc"}}}, "sha-256 as 64 hex digits"),
                    ({"sites": {"BKNMS": entry}}, "needs geometry_from"),
                    ({"geometry_from": gf, "sites": {"ZZNMS": entry}}, r"the config does not list: \['ZZNMS'\]")]:
    (d / "toy.lock.json").write_text(json.dumps(lock))
    with pytest.raises(ValueError, match=msg):
      onms.load_lock(src(lock="toy.lock.json"), d)
  with pytest.raises(ValueError, match="the config's folder is not known"):
    onms.load_lock(src(lock="toy.lock.json"), None)


# the simplify rule ----
def dense_site(tmp_path, alpha):
  a = shp_zip(tmp_path, "alpha_py2.zip", "alpha_py", [alpha])
  b = shp_zip(tmp_path, "beta_py.zip", "BETA_py", [square(-82.0, 24.0)])
  return Site(HTML, {ALPHA: (a.read_bytes(), {"ETag": '"0xA1"'}), BETA: (b.read_bytes(), {"ETag": '"0xB1"'})})


def test_the_simplify_rule_applies_above_the_threshold_only():
  rule = {"over_vertices": 250000, "tolerance_deg": 0.0001}
  assert onms.simplify_tolerance(rule, 2293210) == 0.0001
  assert onms.simplify_tolerance(rule, 250000) is None and onms.simplify_tolerance(rule, 105387) is None
  assert onms.simplify_tolerance(None, 2293210) is None


def test_only_a_file_over_the_vertex_threshold_is_simplified_and_its_row_says_by_how_much(tmp_path):
  s = dense_site(tmp_path, dense_square(-124.0, 38.0))
  res = onms.fetch_onms_gis_page(src(simplify={"over_vertices": 1000, "tolerance_deg": 0.001}), tmp_path / "cache", s=s)
  alpha, beta = res.features
  assert (alpha["properties"]["source_vertices"], alpha["properties"]["simplified_deg"]) == (1601, 0.001)
  assert shapely.get_num_coordinates(alpha["geometry"]) == 5 and alpha["geometry"].is_valid
  assert alpha["geometry"].bounds == pytest.approx((-124.0, 38.0, -123.0, 39.0), abs=1e-9)
  assert (beta["properties"]["source_vertices"], beta["properties"]["simplified_deg"]) == (5, None)
  fa, fb = res.extra["files"]
  assert (fa["source_vertices"], fa["vertices"], fa["simplified_deg"]) == (1601, 5, 0.001)
  # the same square: its area on the spheroid moves only by the long edges now being single geodesics (4e-6)
  assert fa["area_km2"] == pytest.approx(fa["source_area_km2"], rel=1e-5) and fa["source_area_km2"] > 9000
  assert (fb["vertices"], fb["simplified_deg"]) == (5, None) and "source_area_km2" not in fb
  cfg = {**CFG, "sources": [src()], "_sources_dir": str(tmp_path)}
  rows, fields, _ = build_rows(cfg, [res])
  t = to_table(rows, fields)
  assert t.column("source_vertices").to_pylist() == [1601, 5] and t.column("simplified_deg").to_pylist() == [0.001, None]


def test_a_tolerance_that_reshapes_the_place_fails_the_build_and_names_the_file(tmp_path):
  # a 1-degree square with a bump on one side worth 2.4 % of its area: a tolerance of 0.1 degrees flattens it
  bump = shapely.Polygon([(-124, 38), (-123, 38), (-123, 39), (-123.5, 39.05), (-124, 39)])
  s = dense_site(tmp_path, bump)
  with pytest.raises(ValueError, match=r"alpha_py2\.zip \(ABNMS\): simplifying by 0\.1 degrees changes the area by 2\.\d+%.*more than the 0\.2% allowed"):
    onms.fetch_onms_gis_page(src(simplify={"over_vertices": 4, "tolerance_deg": 0.1}), tmp_path / "cache", s=s)


def test_a_carried_geometry_is_rebuilt_when_the_rule_gives_its_file_another_tolerance(tmp_path):
  s = dense_site(tmp_path, dense_square(-124.0, 38.0))
  full = shapely.to_wkb(shapely.MultiPolygon([dense_square(-124.0, 38.0)]), output_dimension=2, byte_order=1)
  rule = {"over_vertices": 1000, "tolerance_deg": 0.001}
  kw = dict(s=s, slug="noaa_sanctuaries")
  # published with the file's own vertices (no rule then): the rule now simplifies this file, so the row is rebuilt
  pub = parquet(tmp_path / "pub.parquet", [published_row("ABNMS", sha(s.zips[ALPHA][0]), full)])
  res = onms.fetch_onms_gis_page(src(simplify=rule), tmp_path / "cache", published=catalog({"noaa_sanctuaries/places.parquet": pub}), **kw)
  fa = res.extra["files"][0]
  assert fa["geometry"] == "rebuilt" and fa["geometry_why"].startswith("the simplify rule changed") and fa["vertices"] == 5
  # published as this rule made it: carried, with the tolerance still on the row
  small = res.features[0]["wkb"]
  pub = parquet(tmp_path / "pub2.parquet", [published_row("ABNMS", sha(s.zips[ALPHA][0]), small, simplified_deg=0.001)])
  res = onms.fetch_onms_gis_page(src(simplify=rule), tmp_path / "cache", published=catalog({"noaa_sanctuaries/places.parquet": pub}), **kw)
  assert res.extra["files"][0]["geometry"] == "carried" and res.features[0]["wkb"] == small
  assert res.features[0]["properties"]["simplified_deg"] == 0.001 and res.extra["files"][0]["source_vertices"] == 1601


# change detection ----
def test_the_probe_lists_every_link_with_its_validators_after_redirects(tmp_path):
  s = site(tmp_path, HTML + '<a href="/media/gis/gamma_py.zip">a new sanctuary</a>')
  s.zips["https://example.test/media/gis/gamma_py.zip"] = (b"zip", {"ETag": '"0xC1"'})
  p = onms.probe_onms_gis_page(s, src())
  assert p["data_last_edit"] is None and [f["file"] for f in p["files"]] == ["alpha_py2.zip", "beta_py.zip", "gamma_py.zip"]
  assert p["files"][0] == {"file": "alpha_py2.zip", "url": ALPHA, "etag": '"0xA1"',
                           "last_modified": "Fri, 28 Jul 2017 21:26:38 GMT", "content_length": len(s.zips[ALPHA][0])}


def test_a_replaced_file_a_new_link_or_a_dropped_link_reads_as_changed():
  old = [{"file": "a.zip", "url": "https://x/a.zip", "etag": "e1", "last_modified": "L1", "content_length": 5, "sha256": "s"},
         {"file": "b.zip", "url": "https://x/b.zip", "etag": "e2", "last_modified": "L2", "content_length": 7, "sha256": "t"}]
  now = [{k: v for k, v in f.items() if k != "sha256"} for f in old]
  assert changed_files(old, now) is None
  assert changed_files(old, now[::-1]) is None                                           # page order is not a change
  assert changed_files(old, [now[0], {**now[1], "etag": "e9"}]) == "b.zip etag e2 -> e9"   # the file was replaced
  assert changed_files(old, [now[0], {**now[1], "url": "https://x/gis/b.zip"}]) == "b.zip url https://x/b.zip -> https://x/gis/b.zip"
  assert changed_files(old, now + [{"file": "c.zip", "url": "https://x/c.zip"}]) == "file list changed: +c.zip"
  assert changed_files(old, [now[0], {"file": "b2.zip", "url": "https://x/b2.zip"}]) == "file list changed: +b2.zip, -b.zip"
  assert changed_files(old, [now[0], {**now[1], "etag": None}]) is None                  # a validator no longer sent
  assert "lists no files" in changed_files(None, now)


def test_detect_compares_the_probe_files_with_the_published_provenance():
  files = [{"file": "a.zip", "url": "https://x/a.zip", "etag": "e1", "last_modified": "L1", "content_length": 5}]
  pub = {"sources": [{"data_last_edit": "2017-07-28T21:26:38Z", "record_count": 1, "checksum": "c", "files": files}]}
  probe = {"data_last_edit": None, "record_count": None, "files": files}
  assert changed_sources({}, pub, [probe]) is None
  assert changed_sources({}, pub, [{**probe, "files": [{**files[0], "content_length": 6}]}]) == "a.zip content_length 5 -> 6"
  # the collection as published before 2.0.0 (one ArcGIS layer): rebuilt from the page
  arcgis = {"sources": [{"data_last_edit": None, "record_count": 47, "checksum": "c"}]}
  assert "lists no files" in changed_sources({}, arcgis, [probe])


# the config ----
def test_the_config_lists_the_18_sites_by_noaa_code_with_the_legacy_names():
  s = CFG["sources"]
  assert len(s) == 1 and s[0]["kind"] == "onms_gis_page" and s[0]["expected_count"] == 18
  assert s[0]["url"] == CFG["source_page"] == "https://sanctuaries.noaa.gov/library/imast_gis.html"
  assert {v["code"]: v["name"] for v in s[0]["sites"].values()} == SITES
  assert (CFG["slug"], CFG["authority"], CFG["place_type"], CFG["cadence"]) == ("noaa_sanctuaries", "ONMS", "protected_area", "monthly")
  assert CFG["version"] == "2.0.0" and "2.0.0" in CFG["changes"]


def test_ids_are_onms_and_the_site_code_only():
  pid = CFG["place_id"]
  assert pid["template"] == "ONMS:{code}"
  for code in SITES:
    assert re.fullmatch(pid["pattern"], f"ONMS:{code}")
  # the ids of the 47-polygon MarineCadastre build (until 1.1.1) and the legacy `places` prefix do not match
  for bad in ("ONMS:florida-keys-national-marine-sanctuary", "ONMS:channel-islands-national-marine-sanctuary:santa-barbara-section",
              "NMS:FKNMS", "ONMS:fknms", "ONMS:FKNMS:1"):
    assert not re.fullmatch(pid["pattern"], bad)


def test_licence_and_credit_name_noaa_onms_only():
  assert CFG["license"] == "CC-PDDC" and CFG["license_url"].startswith("https://") and len(CFG["license_note"].split()) > 5
  assert "Office of National Marine Sanctuaries" in CFG["attribution"]
  assert "Public domain" in CFG["attribution"] and "Processed by Ocean Metrics" in CFG["attribution"]
  assert [p["url"] for p in CFG["providers"]] == ["https://sanctuaries.noaa.gov"]
  text = json.dumps({k: CFG[k] for k in ("attribution", "providers", "license_note", "source_page", "status")}).lower()
  assert "marinecadastre" not in text and "arcgis" not in text


def test_site_table_rules_are_checked_by_the_config():
  ok = {**CFG, "sources": [src()]}
  validate_config(ok)
  bad = [({"sites": {}}, "sites must map each zip file name"),
         ({"sites": {"a.zip": {"code": "A"}}}, "sites must map each zip file name"),
         ({"sites": {"imast/a.zip": {"code": "A", "name": "A"}}}, "sites must map each zip file name"),
         ({"sites": {"a.zip": {"code": "A", "name": "A"}, "b.zip": {"code": "A", "name": "B"}}}, r"code\(s\) listed twice: \['A'\]"),
         ({"expected_count": 3}, "expected_count is 3 but sites lists 2"),
         ({"ignore": "x.zip"}, "ignore must be a list"),
         ({"ignore": ["beta_py.zip"]}, r"ignore names file\(s\) that sites lists"),
         ({"simplify": {"over_vertices": 0, "tolerance_deg": 0.1}}, "simplify must be"),
         ({"simplify": {"over_vertices": 1000}}, "simplify must be"),
         ({"simplify": {"over_vertices": 1000, "tolerance_deg": -1}}, "simplify must be"),
         ({"lock": "noaa/x.lock.json"}, "lock must be the name of a .json file"),
         ({"lock": "x.lock.yml"}, "lock must be the name of a .json file")]
  for change, msg in bad:
    with pytest.raises(ValueError, match=msg):
      validate_config({**CFG, "sources": [src(**change)]})
  validate_config({**CFG, "sources": [src(simplify={"over_vertices": 1000, "tolerance_deg": 0.001}, lock="toy.lock.json")]})


def test_the_config_simplifies_a_file_over_250000_vertices_and_writes_one_row_per_row_group():
  assert CFG["sources"][0]["simplify"] == {"over_vertices": 250000, "tolerance_deg": 0.0001}
  assert CFG["row_group_size"] == 1
  docs = CFG["column_docs"]
  assert all(c in docs for c in ("source_sha256", "source_vertices", "simplified_deg"))


def test_the_lock_names_the_places_row_each_zip_was_built_into_and_holds_no_geometry():
  path = ROOT / "sources" / "noaa" / CFG["sources"][0]["lock"]
  lock = onms.load_lock(CFG["sources"][0], path.parent)
  assert {k: lock["geometry_from"][k] for k in ("collection", "version", "file")} == {
    "collection": "places", "version": "2.0.0", "file": "places/places.parquet"}
  assert set(lock["sites"]) == set(SITES)
  for code, e in lock["sites"].items():
    assert e["place_id"] == f"NMS:{code}" and set(e) == {"zip_sha256", "place_id", "wkb_sha256", "wkb_bytes"}
  assert path.stat().st_size < 8_000, "hashes only"


# the staged collection ----
def staged():
  d = STAGING / "noaa_sanctuaries"
  if not (d / "places.parquet").exists():
    pytest.skip("noaa_sanctuaries not built")
  if pq.ParquetFile(d / "places.parquet").metadata.num_rows != 18:
    pytest.skip("the staged noaa_sanctuaries is an earlier build (not one row per sanctuary)")
  return d


def test_staged_collection_is_the_18_sites_and_passes_every_check():
  d = staged()
  assert check_parquet(d / "places.parquet", CFG) == []
  assert check_pmtiles(d / "places.pmtiles", "noaa_sanctuaries") == []
  t = pq.read_table(d / "places.parquet", columns=["place_id", "name", "code", "authority", "license", "geom_type"]).to_pylist()
  assert {r["place_id"]: r["name"] for r in t} == {f"ONMS:{c}": n for c, n in SITES.items()}
  assert [r["place_id"] for r in t] == sorted(r["place_id"] for r in t)
  assert {(r["authority"], r["license"], r["geom_type"]) for r in t} == {("ONMS", "CC-PDDC", "MultiPolygon")}
  md = pq.ParquetFile(d / "places.parquet").metadata
  assert md.num_row_groups == 18 and all(md.row_group(i).num_rows == 1 for i in range(18))    # config row_group_size: 1
  coll = json.loads((d / "collection.json").read_text())
  assert coll["geoparquet:feature_count"] == 18 and coll["license"] == "CC-PDDC" and coll["id"] == "noaa_sanctuaries"
  assert [p["name"] for p in coll["providers"]] == ["NOAA Office of National Marine Sanctuaries (ONMS)", "Ocean Metrics LLC"]


def test_staged_rows_carry_their_own_zip_and_its_date_never_the_retrieval_day():
  # until 1.1.1 the source served no edit date and status_date stayed empty; now each row has its file's date
  d = staged()
  prov = json.loads((d / "provenance.json").read_text())
  files = {f["code"]: f for f in prov["sources"][0]["files"]}
  assert len(files) == 18 and prov["sources"][0]["source_url"] == CFG["source_page"]
  rows = pq.read_table(d / "places.parquet", columns=["code", "status", "status_date", "source_date", "source_url",
                                                      "source_file", "retrieved"]).to_pylist()
  for r in rows:
    f = files[r["code"]]
    assert (r["source_url"], r["source_file"]) == (f["url"], f["file"])
    assert r["status"] == "designated" and r["status_date"] == r["source_date"].isoformat() == f["date"][:10]
    assert f["date"] == onms.file_date(f["last_modified"], dt.date.fromisoformat(f["shp_date"]))
  assert prov["sources"][0]["data_last_edit"] == max(f["date"] for f in files.values())


def test_staged_rows_hold_the_bytes_their_provenance_names_and_a_carried_row_the_bytes_it_was_carried_from():
  d = staged()
  files = {f["code"]: f for f in json.loads((d / "provenance.json").read_text())["sources"][0]["files"]}
  lock = onms.load_lock(CFG["sources"][0], ROOT / "sources" / "noaa")["sites"]
  rows = pq.read_table(d / "places.parquet", columns=["code", "source_sha256", "source_vertices", "simplified_deg", "geometry"]).to_pylist()
  for r in rows:
    f = files[r["code"]]
    assert r["source_sha256"] == f["sha256"] and (sha(r["geometry"]), len(r["geometry"])) == (f["wkb_sha256"], f["wkb_bytes"])
    assert (r["source_vertices"], r["simplified_deg"]) == (f["source_vertices"], f["simplified_deg"])
    assert f["geometry"] in ("carried", "rebuilt") and (f["geometry"] == "carried") == ("geometry_from" in f)
    # a row carried for the zip the lock names is, however many builds later, the `places` 2.0.0 geometry byte for byte
    if f["geometry"] == "carried" and f["sha256"] == lock[r["code"]]["zip_sha256"]:
      assert sha(r["geometry"]) == lock[r["code"]]["wkb_sha256"], r["code"]
  # the first build from the page (geometry carried from `places`): every site but the replaced Florida Keys file
  from_places = sorted(c for c, f in files.items() if (f.get("geometry_from") or "").startswith("places 2.0.0 "))
  if from_places:
    assert from_places == sorted(set(SITES) - {"FKNMS"}) and files["FKNMS"]["geometry"] == "rebuilt"


def test_staged_rows_over_the_vertex_threshold_are_simplified_and_no_place_is_a_large_read():
  d = staged()
  rule = CFG["sources"][0]["simplify"]
  rows = pq.read_table(d / "places.parquet", columns=["place_id", "source_vertices", "simplified_deg", "geometry"]).to_pylist()
  for r in rows:
    over = r["source_vertices"] > rule["over_vertices"]
    assert r["simplified_deg"] == (rule["tolerance_deg"] if over else None), r["place_id"]
    if over:
      assert int(shapely.get_num_coordinates(shapely.from_wkb(r["geometry"]))) < r["source_vertices"] / 10, r["place_id"]
  md = pq.ParquetFile(d / "places.parquet").metadata
  sizes = [sum(md.row_group(i).column(j).total_compressed_size for j in range(md.num_columns)) for i in range(md.num_row_groups)]
  assert max(sizes) < 2_000_000, "one place is one row group: none may be a multi-megabyte read in a browser"
  files = {f["code"]: f for f in json.loads((d / "provenance.json").read_text())["sources"][0]["files"]}
  fk = files["FKNMS"]
  if fk["geometry"] == "rebuilt":         # the area check the build made, on record
    assert abs(fk["area_km2"] - fk["source_area_km2"]) < 0.002 * fk["source_area_km2"]


def test_staged_papahanaumokuakea_is_cut_at_180_and_the_extent_crosses_it():
  d = staged()
  by = {r["place_id"]: r["bbox"] for r in pq.read_table(d / "places.parquet", columns=["place_id", "bbox"]).to_pylist()}
  assert (by["ONMS:PMNM"]["xmin"], by["ONMS:PMNM"]["xmax"]) == (-180.0, 180.0)        # the row bbox stays plain min/max
  assert all(b["xmin"] > -180 and b["xmax"] < 0 for pid, b in by.items() if pid != "ONMS:PMNM")
  w, s, e, n = json.loads((d / "collection.json").read_text())["extent"]["spatial"]["bbox"][0]
  assert w > e and 177 < w < 178 and -71 < e < -69 and -16 < s < -15 and 48 < n < 49   # RFC 7946: west > east

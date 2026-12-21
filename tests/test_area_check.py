"""gazetteer/area_check.py: the monthly area check of noaa_sanctuaries (NOAA's page against the published collection):
one test per branch of the rule (hash, then area over 1 %), the page and the table, the outcome and the issue, and the
check end to end on a fake page with synthetic zipped shapefiles."""
import json

import pytest

from conftest import ROOT
from gazetteer import area_check as ac
from gazetteer.config import load_all
from test_onms import ALPHA, BETA, HTML, PAGE, TABLE, Resp, Site, sha, site, src

OLD, NEW = "a" * 64, "b" * 64
REC = {"code": "BKNMS", "file": "beta_py.zip", "sha256": OLD, "area_km2": 1000.0}


# the rule: byte hash first, then the area ----
def test_the_same_zip_is_unchanged_and_its_area_is_not_read():
  r = ac.classify("BKNMS", REC, OLD)
  assert (r["verdict"], r["new_area_km2"], r["change_pct"], r["old_area_km2"]) == ("unchanged", None, None, 1000.0)


def test_a_changed_zip_within_1_percent_is_a_note():
  r = ac.classify("BKNMS", REC, NEW, 1005.0)
  assert (r["verdict"], r["change_pct"], r["old_sha256"], r["new_sha256"]) == ("minor", 0.5, OLD, NEW)


def test_a_change_of_exactly_1_percent_is_not_over_it():
  assert ac.classify("BKNMS", REC, NEW, 1010.0)["verdict"] == "minor"
  assert ac.classify("BKNMS", REC, NEW, 990.0)["verdict"] == "minor"


def test_a_changed_zip_more_than_1_percent_larger_is_a_boundary_change():
  """Florida Keys, 2025: 9,875 km² on the old outline, 11,761.8 km² in NOAA's new file."""
  r = ac.classify("FKNMS", {**REC, "area_km2": 9875.0}, NEW, 11761.785)
  assert (r["verdict"], r["change_pct"]) == ("boundary", 19.107)


def test_a_changed_zip_more_than_1_percent_smaller_is_a_boundary_change():
  r = ac.classify("BKNMS", REC, NEW, 985.0)
  assert (r["verdict"], r["change_pct"]) == ("boundary", -1.5)


def test_a_simplified_row_is_compared_with_the_area_of_its_file_not_its_own():
  """FKNMS 2.0.0: the row's area (simplified) is 11,764.418 km², its file's 11,761.785 km²."""
  rec = {**REC, "area_km2": 11764.418, "source_area_km2": 11761.785}
  assert ac.published_area(rec) == 11761.785 and ac.published_area(REC) == 1000.0
  assert ac.classify("FKNMS", rec, NEW, 11761.785)["change_pct"] == 0.0


def test_a_site_the_published_collection_lacks_needs_a_rebuild():
  r = ac.classify("NEWNMS", None, NEW, 50.0)
  assert (r["verdict"], r["old_area_km2"], r["new_area_km2"]) == ("unpublished", None, 50.0)


def test_a_changed_zip_without_its_area_is_an_error_not_a_verdict():
  with pytest.raises(ValueError, match="BKNMS: the zip changed"):
    ac.classify("BKNMS", REC, NEW)


# the page and the table ----
def test_page_and_table_that_agree_have_no_changes():
  assert ac.page_changes([ALPHA, BETA], TABLE) == []


def test_a_zip_the_table_does_not_list_and_a_site_without_a_link_are_both_named():
  new = "https://example.test/media/gis/gamma_py.zip"
  assert ac.page_changes([ALPHA, new], TABLE) == [
    {"code": None, "file": "gamma_py.zip", "url": new, "verdict": "unlisted"},
    {"code": "BKNMS", "file": "beta_py.zip", "url": None, "verdict": "missing"}]


# the outcome ----
@pytest.mark.parametrize("verdicts,want", [
  (["unchanged", "unchanged"], "unchanged"),
  (["unchanged", "minor"], "note"),
  (["minor", "boundary"], "issue"),
  (["unchanged", "unlisted"], "issue"),
  (["missing"], "issue"),
  (["unpublished"], "issue"),
])
def test_status_is_the_most_a_site_asks_for(verdicts, want):
  assert ac.status([{"verdict": v} for v in verdicts]) == want


def test_no_issue_without_a_site_that_needs_one():
  assert ac.issue_text([{"code": "X", "verdict": "unchanged"}, {"code": "Y", "verdict": "minor"}]) is None


def test_the_issue_names_the_site_its_old_and_new_area_and_the_rebuild():
  r = {**ac.classify("FKNMS", {**REC, "area_km2": 9875.0}, NEW, 11761.785), "file": "fknms_py.zip",
       "url": "https://sanctuaries.noaa.gov/media/gis/fknms_py.zip"}
  title, body = ac.issue_text([r, {"code": "MNMS", "verdict": "minor"}], page=PAGE)
  assert title == "Area check: noaa_sanctuaries boundary change on NOAA's page (FKNMS)"
  assert ("**FKNMS** (`fknms_py.zip`): boundary changed: 9,875.000 km² published, 11,761.785 km² now (+19.11 %) "
          "<https://sanctuaries.noaa.gov/media/gis/fknms_py.zip>") in body
  assert "gh workflow run sync.yml -f slug=noaa_sanctuaries" in body and "MNMS" not in body
  assert f"({PAGE})" in body


def test_the_report_says_the_outcome_first_and_one_row_per_site():
  rows = [{**ac.classify("ABNMS", REC, OLD), "file": "alpha_py2.zip"},
          {**ac.classify("BKNMS", REC, NEW, 1002.0), "file": "beta_py.zip"}]
  md = ac.report_markdown(rows)
  assert md.splitlines()[2].startswith("Some zips on NOAA's page changed, each within 1 % of the published area")
  assert "| ABNMS | alpha_py2.zip | unchanged | 1,000.000 |  |  |" in md
  assert "| BKNMS | beta_py.zip | file changed, area within 1 % | 1,000.000 | 1,002.000 | +0.200 % |" in md
  assert ac.report_markdown(rows[:1]).splitlines()[2].startswith("Every zip on NOAA's page is the file")


# end to end on a fake page ----
BASE = "https://pub.example.test/gazetteer"


class Published(Site):
  """the fake page and zips of test_onms, plus the published provenance of `x_sanctuaries` (None: not published)."""

  def __init__(self, inner, prov):
    super().__init__(inner.html, inner.zips)
    self.prov = prov

  def get(self, url, **kw):
    if url == f"{BASE}/x_sanctuaries/provenance.json":
      self.urls.append(url)
      r = Resp(json.dumps(self.prov).encode())
      r.status_code = 404 if self.prov is None else 200
      r.json = lambda: self.prov
      return r
    return super().get(url, **kw)


def prov(files):
  return {"version": "2.0.0", "sources": [{"files": files}]}


def test_check_reads_only_the_shapefiles_of_the_zips_that_changed(tmp_path):
  s0 = site(tmp_path)
  alpha_sha = sha(s0.zips[ALPHA][0])
  # beta (a 1-degree square at 24-25 N, 11,226.7 km²) was published from another file, 20 % larger
  s = Published(s0, prov([{"code": "ABNMS", "sha256": alpha_sha, "area_km2": 26000.0},
                          {"code": "BKNMS", "sha256": OLD, "area_km2": 13472.0}]))
  res = ac.check({"slug": "x_sanctuaries", "sources": [src()]}, BASE, tmp_path / "cache", s=s)
  a, b = res["results"]
  assert (res["page"], res["published_version"]) == (PAGE, "2.0.0")
  assert (a["code"], a["verdict"], a["new_area_km2"], a["url"]) == ("ABNMS", "unchanged", None, ALPHA)
  assert (b["code"], b["verdict"], b["new_sha256"], b["file"]) == ("BKNMS", "boundary", sha(s0.zips[BETA][0]), "beta_py.zip")
  assert b["new_area_km2"] == pytest.approx(11226.7, rel=1e-4) and b["change_pct"] == pytest.approx(-16.67, abs=0.01)
  assert not (tmp_path / "cache" / "shp" / "ABNMS").exists() and (tmp_path / "cache" / "shp" / "BKNMS").exists()
  assert ac.status(res["results"]) == "issue"


def test_check_of_an_unpublished_collection_and_a_page_with_a_new_zip(tmp_path):
  s0 = site(tmp_path, html=HTML + '<a href="/media/gis/gamma_py.zip">gamma</a>')
  s = Published(s0, None)
  res = ac.check({"slug": "x_sanctuaries", "sources": [src()]}, BASE, tmp_path / "cache", s=s)
  assert [(r["code"], r["file"], r["verdict"]) for r in res["results"]] == [
    ("ABNMS", "alpha_py2.zip", "unpublished"), ("BKNMS", "beta_py.zip", "unpublished"),
    (None, "gamma_py.zip", "unlisted")]
  assert "https://example.test/media/gis/gamma_py.zip" not in s.urls     # a zip the table does not list is not fetched


def test_the_command_line_writes_the_report_the_issue_and_the_output(tmp_path, monkeypatch):
  res = {"slug": "noaa_sanctuaries", "page": PAGE, "published_version": "2.0.0",
         "results": [{**ac.classify("FKNMS", REC, NEW, 1200.0), "file": "fknms_py.zip", "url": None}]}
  monkeypatch.setattr(ac, "check", lambda cfg, base, cache, s=None: res)
  out, summary, gh = tmp_path / "r.json", tmp_path / "summary.md", tmp_path / "gh.txt"
  assert ac.main(["--json-out", str(out), "--summary", str(summary), "--issue", str(tmp_path / "issue"),
                  "--github-output", str(gh), "--cache", str(tmp_path / "c")]) == 0
  assert json.loads(out.read_text())["status"] == "issue" and gh.read_text() == "status=issue\n"
  assert "| FKNMS | fknms_py.zip | boundary changed | 1,000.000 | 1,200.000 | +20.000 % |" in summary.read_text()
  assert (tmp_path / "issue" / "title.txt").read_text().startswith("Area check: noaa_sanctuaries boundary change")


def test_only_the_sanctuaries_wait_for_the_area_check():
  """`rebuild: on_request` is noaa_sanctuaries' alone: every other collection is rebuilt by the weekly sync."""
  cfgs = load_all(ROOT / "sources")
  assert sorted(s for s, c in cfgs.items() if c.get("rebuild") == "on_request") == ["noaa_sanctuaries"]
  assert cfgs["noaa_sanctuaries"]["sources"][0]["kind"] == "onms_gis_page"

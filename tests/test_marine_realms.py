"""marine biogeographic realms of Costello et al. 2017 (costello_marine_realms): the licence on record (Tier 1, from
the dataset record), the shapefile source, ids from the realm number, names from the paper's Figure 1, and the
antimeridian cut the source leaves 0.00001 degree short of +/-180. synthetic geometry only; the staged-output check
skips when the collection was not built."""
import re

import pyarrow.parquet as pq
import pytest
import shapely
from shapely.geometry import MultiPolygon, Polygon, box

from conftest import ROOT, STAGING, square
from gazetteer.config import PLACE_TYPES, load_all
from gazetteer.fetch import SourceResult
from gazetteer.geom import clean_geometry, max_edge_span
from gazetteer.table import build_rows, to_table, write_geoparquet
from gazetteer.validate import check_parquet

CFGS = load_all(ROOT / "sources")
REALMS = CFGS["costello_marine_realms"]
SHORT = 180 - 1.146e-5        # where the source's Web Mercator cut lands: 179.99998854


def result(feats) -> SourceResult:
  """a SourceResult as fetch_shapefile_zip returns it for MarineRealms.shp: one int attribute, `Realm`."""
  return SourceResult(features=[{"properties": {"Realm": n}, "geometry": g} for n, g in feats],
                      fields=[{"name": "Realm", "type": "int"}], source_url=REALMS["sources"][0]["url"],
                      item_id="10.17608/k6.auckland.5596840.v1", data_last_edit="2017-11-13T00:00:00Z",
                      retrieved="2026-12-03T12:00:00Z", record_count=len(feats), checksum="abc")


# config ----

def test_realms_are_cc_by_from_the_dataset_record_with_the_evidence_on_file():
  assert REALMS["license"] == "CC-BY-4.0" and REALMS["license_url"] == "https://creativecommons.org/licenses/by/4.0/"
  note = " ".join(REALMS["license_note"].split())
  assert note.startswith("CC BY 4.0 on the dataset record itself, not only on the paper")
  assert "https://api.figshare.com/v2/articles/5596840 on 2026-12-03" in note and 'license "CC BY 4.0"' in note
  assert "api.datacite.org/dois/10.17608/k6.auckland.5596840.v1" in note and "Creative Commons Attribution 4.0 International" in note
  assert "61402e9aa9c58d0c1a4afcc4146bb094" in note                      # the download the licence was read for
  att = " ".join(REALMS["attribution"].split())
  assert att.startswith("Costello, Mark (2017). GIS shape files of realm maps. The University of Auckland. Dataset. "
                        "https://doi.org/10.17608/k6.auckland.5596840.v1. CC BY 4.0.")
  assert "Nature Communications 8, 1057. https://doi.org/10.1038/s41467-017-01121-2" in att and att.endswith("Processed by Ocean Metrics.")
  assert "reference" not in REALMS and "display" not in REALMS and REALMS.get("access", "public") == "public"   # Tier 1: redistributed


def test_realms_read_the_one_shapefile_of_the_figshare_zip():
  (src,) = REALMS["sources"]
  assert (src["kind"], src["url"], src["member_stem"]) == ("shapefile_zip", "https://ndownloader.figshare.com/files/9737926", "MarineRealms")
  assert src["expected_count"] == 30 and src["item_id"] == "10.17608/k6.auckland.5596840.v1"
  assert REALMS["place_type"] == "biogeographic_realm" and "biogeographic_realm" in PLACE_TYPES
  assert REALMS["authority"] == "COSTELLO2017" and REALMS["status"]["value"] == "current"


@pytest.mark.parametrize("pid,ok", [("COSTELLO2017:1", True), ("COSTELLO2017:9", True), ("COSTELLO2017:10", True),
                                    ("COSTELLO2017:30", True), ("COSTELLO2017:0", False), ("COSTELLO2017:31", False),
                                    ("COSTELLO2017:07", False), ("COSTELLO2017:7:part", False), ("COSTELLO:7", False),
                                    ("marine_realms:7", False)])
def test_realm_place_id_is_the_realm_number_1_to_30(pid, ok):
  assert bool(re.fullmatch(REALMS["place_id"]["pattern"], pid)) is ok


def test_every_realm_number_has_one_name_from_figure_1():
  names = REALMS["maps"]["realm_names"]
  assert list(names) == [str(n) for n in range(1, 31)]                   # string keys: the template renders the int as text
  assert len(set(names.values())) == 30 and all(v == v.strip() and v for v in names.values())
  assert (names["1"], names["2"], names["14"], names["25"], names["30"]) == ("Inner Baltic Sea", "Black Sea", "Red Sea", "Chile", "Southern Ocean")
  assert names["8"] == "N Atlantic boreal & sub-Arctic from Canada to Greenland Sea"
  assert names["13"] == "Tropical Indo-Pacific (East Indies) & coastal Indian Ocean"


# rows ----

def test_realm_ids_names_and_dates_from_synthetic_realms():
  rows, fields, dropped = build_rows(REALMS, [result([(13, square(60, 0)), (7, MultiPolygon([square(150, 40)]))])])
  assert not dropped and fields == [{"name": "Realm", "type": "int", "native": "Realm"}]
  got = [(r["place_id"], r["source_id"], r["name"], r["Realm"]) for r in rows]
  assert got == [("COSTELLO2017:13", "13", "Tropical Indo-Pacific (East Indies) & coastal Indian Ocean", 13),
                 ("COSTELLO2017:7", "7", "North Pacific", 7)]
  r = rows[0]
  assert (r["authority"], r["place_type"], r["geom_type"], r["license"]) == ("COSTELLO2017", "biogeographic_realm", "MultiPolygon", "CC-BY-4.0")
  assert (r["status"], r["status_date"], r["status_source"]) == ("current", "2017-11-13", "https://doi.org/10.17608/k6.auckland.5596840.v1")
  assert r["source_url"] == "https://ndownloader.figshare.com/files/9737926" and r["attribution"].startswith("Costello, Mark (2017).")


def test_a_realm_number_outside_1_to_30_or_a_repeated_one_is_refused():
  with pytest.raises(ValueError, match="do not match"):
    build_rows(REALMS, [result([(31, square(0, 0))])])
  with pytest.raises(ValueError, match="duplicate place_id"):
    build_rows(REALMS, [result([(5, square(0, 0)), (5, square(5, 0))])])


# antimeridian ----

def test_the_source_cut_just_short_of_180_is_closed_and_its_zero_width_sliver_dropped():
  """the shapefile was cut at the dateline in Web Mercator: both halves stop at +/-179.99998854, and it carries
  slivers narrower than that gap (realm 15: a part from -179.99999 to -179.99998). the halves must meet at exactly
  +/-180, and a sliver that collapses onto the meridian must not survive as a degenerate part."""
  west = Polygon([(170, -30), (SHORT, -30), (SHORT, -20), (170, -20)])
  east = Polygon([(-SHORT, -30), (-170, -30), (-170, -20), (-SHORT, -20)])
  sliver = Polygon([(-SHORT, -40), (-SHORT + 5e-6, -40), (-SHORT + 5e-6, -39), (-SHORT, -39)])
  out = clean_geometry(MultiPolygon([sliver, east, west]))
  assert out.is_valid and out.geom_type == "MultiPolygon" and len(out.geoms) == 2
  assert sorted(p.bounds for p in out.geoms) == [(-180.0, -30.0, -170.0, -20.0), (170.0, -30.0, 180.0, -20.0)]
  assert max_edge_span(out) <= 180 and all(p.exterior.is_ccw for p in out.geoms)


def test_a_realm_cut_at_180_gets_a_crossing_file_bbox_and_passes_the_parquet_check(tmp_path):
  cut = MultiPolygon([Polygon([(170, -30), (SHORT, -30), (SHORT, -20), (170, -20)]),
                      Polygon([(-SHORT, -30), (-170, -30), (-170, -20), (-SHORT, -20)])])
  rows, fields, _ = build_rows(REALMS, [result([(15, cut), (26, box(113, -45, 155, -31))])])
  geo = write_geoparquet(to_table(rows, fields), tmp_path / "places.parquet", {"sources": [], "slug": REALMS["slug"]})
  assert geo["columns"]["geometry"]["bbox"] == [113.0, -45.0, -170.0, -20.0]       # west > east: across +/-180, not round the globe
  t = pq.read_table(tmp_path / "places.parquet")
  assert t.column("bbox").to_pylist()[0] == {"xmin": -180.0, "ymin": -30.0, "xmax": 180.0, "ymax": -20.0}   # per-row: plain min/max
  assert check_parquet(tmp_path / "places.parquet", REALMS) == []


def test_a_self_touching_realm_ring_is_made_valid_without_losing_area():
  """regression: realm 27 (S Africa) is an invalid polygon in the source; it is repaired, not dropped."""
  bowtie = Polygon([(10, -40), (20, -30), (20, -40), (10, -30), (10, -40)])
  assert not bowtie.is_valid
  rows, _, dropped = build_rows(REALMS, [result([(27, bowtie)])])
  g = rows[0]["_geom"]
  assert not dropped and g.is_valid and g.geom_type == "MultiPolygon" and g.area == pytest.approx(50.0)


# staged output (skipped unless built) ----

@pytest.mark.skipif(not (STAGING / "costello_marine_realms" / "places.parquet").exists(), reason="costello_marine_realms not built")
def test_staged_marine_realms():
  path = STAGING / "costello_marine_realms" / "places.parquet"
  t = pq.read_table(path)
  ids = t.column("place_id").to_pylist()
  assert sorted(ids, key=lambda i: int(i.split(":")[1])) == [f"COSTELLO2017:{n}" for n in range(1, 31)]
  by = dict(zip(ids, t.column("name").to_pylist()))
  assert by["COSTELLO2017:5"] == "Mediterranean" and by["COSTELLO2017:30"] == "Southern Ocean"
  assert set(t.column("license").to_pylist()) == {"CC-BY-4.0"}
  x = {i: (b["xmin"], b["xmax"]) for i, b in zip(ids, t.column("bbox").to_pylist())}
  cut = {i for i, (lo, hi) in x.items() if lo == -180.0 and hi == 180.0}            # exactly on the meridian, both sides
  assert cut == {f"COSTELLO2017:{n}" for n in (6, 7, 9, 15, 17, 28, 30)}
  assert all(-180.0 < lo and hi < 180.0 for i, (lo, hi) in x.items() if i not in cut)
  geoms = shapely.from_wkb(t.column("geometry").to_pylist())
  assert shapely.is_valid(geoms).all()
  assert check_parquet(path, REALMS) == []

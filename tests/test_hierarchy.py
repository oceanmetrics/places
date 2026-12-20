"""gazetteer/hierarchy.py: the rules of the index's `region` and `parent`, and the YAML `parent` check."""
import numpy as np
import pyarrow as pa
import pytest
import shapely
from shapely.geometry import Polygon

from gazetteer.config import load_all, validate_config
from gazetteer.hierarchy import Areas, parent_problems, parent_rule, parents_from_template, regions_of
from tests.conftest import ROOT, lease_cfg


def sq(x0, y0, size=10.0):
  return Polygon([(x0, y0), (x0 + size, y0), (x0 + size, y0 + size), (x0, y0 + size)])


def test_areas_sort_by_place_id_and_skip_rows_without_a_polygon():
  a = Areas(["Z:1", "A:1"], ["Zed", "Ay"], np.asarray([sq(10, 0), sq(0, 0)], dtype=object))
  assert a.ids == ["A:1", "Z:1"] and a.names == ["Ay", "Zed"]
  assert a.holding([shapely.Point(10, 5), None, shapely.Point(50, 50)]) == [0, None, None]
  assert a.holding([shapely.Point(20.4, 5)], nearest_deg=1.0) == [1]
  assert a.holding([shapely.Point(22, 5)], nearest_deg=1.0) == [None]


def test_region_rules():
  a = Areas(["FAO:1"], ["West"], np.asarray([sq(0, 0)], dtype=object))
  pts = [shapely.Point(5, 5), shapely.Point(5, 5), None]
  assert regions_of(pts, [2.0, 181.0, None], a) == ["West", None, None]
  assert regions_of(pts, [1.0, 1.0, 1.0], None) == [None, None, None]


@pytest.mark.parametrize("rule, want", [
  ("{fao_id}", ("template", "{fao_id}")), ({"within": "boem_ocs_planning"}, ("within", "boem_ocs_planning")),
  (None, None), ("", None), ({"near": "x"}, None),
])
def test_parent_rule_kinds(rule, want):
  assert parent_rule(rule) == want


@pytest.mark.parametrize("rule, problem", [
  ("MRGID:", "parent must be a template with at least one {FIELD}"),
  ({"within": "Bad Slug"}, "parent must be a template with at least one {FIELD} or {within: <collection slug>}"),
  ({"within": "t_leases"}, "parent.within cannot be the collection itself"),
  ({"within": "x", "also": 1}, "parent must be a template"),
  (["x"], "parent must be a template"),
])
def test_parent_config_rules(rule, problem, tmp_path):
  cfg = {**lease_cfg(tmp_path), "parent": rule}
  assert any(problem in e for e in parent_problems(cfg)), parent_problems(cfg)
  with pytest.raises(ValueError, match="parent"):
    validate_config(cfg)


def test_a_good_parent_rule_passes(tmp_path):
  for rule in ("MRGID:{mrgid_eez}", {"within": "boem_ocs_planning"}):
    validate_config({**lease_cfg(tmp_path), "parent": rule})


def test_parents_from_template_need_every_field():
  b = pa.record_batch({"Code": [21, None, 7], "Sub": ["a", "b", " "]})
  cols = {"code": "Code", "sub": "Sub"}
  assert parents_from_template("FAO:{Code}", b, cols) == ["FAO:21", None, "FAO:7"]
  assert parents_from_template("X:{Code}.{Sub}", b, cols) == ["X:21.a", None, None]
  assert parents_from_template("X:{missing}", b, cols) == [None, None, None]


def test_the_repo_parent_rules_name_built_collections_or_their_own_columns():
  cfgs = load_all(ROOT / "sources")
  rules = {s: parent_rule(c.get("parent")) for s, c in cfgs.items() if c.get("parent")}
  assert rules["fao_high_seas"] == ("template", "{fao_id}")
  assert rules["mr_territorial_seas"] == ("template", "MRGID:{mrgid_eez}")
  assert rules["boem_wind_leases"] == ("within", "boem_ocs_planning")
  for slug, (kind, arg) in rules.items():
    if kind == "within":
      assert arg in cfgs and arg != slug, slug

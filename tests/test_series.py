"""gazetteer/series.py and sources/series.yml: the place series and sets layers.json describes."""
from pathlib import Path

import pytest

from gazetteer.config import load_all
from gazetteer.series import load_series, manifest_series, manifest_sets, series_of, series_problems

ROOT = Path(__file__).resolve().parent.parent


def test_the_repo_series_file_is_valid_and_names_only_configured_collections():
  doc = load_series(ROOT / "sources" / "series.yml")
  assert series_problems(doc, set(load_all(ROOT / "sources"))) == []
  of = series_of(doc)
  # the defaults apps asked for (Ben, 2026-12-19): sanctuaries (Indicators, the Atlas), planning areas (MarineSensitivity)
  assert of["noaa_sanctuaries"] == "sanctuaries" and of["boem_ocs_planning"] == "planning_areas"
  # the indicators viewer's place set, same shape (config/place_sets.yml there)
  assert [(s["id"], s["groups"]) for s in doc["sets"]] == [("political", ["mr_eez", "fao_high_seas"])]


def test_an_absent_file_is_no_series_and_no_sets(tmp_path):
  assert load_series(tmp_path / "none.yml") == {"series": [], "sets": []}


@pytest.mark.parametrize("doc, problem", [
  ({"series": [{"id": "A", "title": "t", "layers": ["x"]}]}, "id must be snake_case"),
  ({"series": [{"id": "a", "title": " ", "layers": ["x"]}]}, "title missing"),
  ({"series": [{"id": "a", "title": "t", "layers": []}]}, "layers must be a non-empty list"),
  ({"series": [{"id": "a", "title": "t", "layers": ["x", "x"]}]}, "lists a collection twice"),
  ({"series": [{"id": "a", "title": "t", "layers": ["x"]}, {"id": "b", "title": "t", "layers": ["x"]}]},
   "x is already in series 'a'"),
  ({"series": [{"id": "a", "title": "t", "layers": ["x"]}], "sets": [{"id": "a", "title": "t", "groups": ["x"]}]},
   "id 'a' is used twice"),
  ({"sets": [{"id": "s", "title": "t", "layers": ["x"]}]}, "unknown key(s) ['layers']"),
  ({"sets": [{"id": "s", "title": "t", "groups": ["x"], "note": 3}]}, "note must be text"),
  ({"groups": []}, "unknown top-level key 'groups'"),
])
def test_series_file_rules(doc, problem):
  errs = series_problems(doc)
  assert any(problem in e for e in errs), errs


def test_unknown_collections_are_named():
  doc = {"series": [{"id": "a", "title": "t", "layers": ["x", "y"]}], "sets": [{"id": "s", "title": "t", "groups": ["z"]}]}
  assert series_problems(doc, {"x"}) == ["series[0]: y is not a configured collection", "sets[0]: z is not a configured collection"]


def test_a_bad_file_does_not_load(tmp_path):
  f = tmp_path / "series.yml"
  f.write_text("series:\n  - {id: Bad, title: t, layers: [x]}\n")
  with pytest.raises(ValueError, match="series.yml: series\\[0\\]: id must be snake_case"):
    load_series(f)


def test_series_keep_their_order_and_the_layers_present():
  doc = {"series": [{"id": "b", "title": "B", "layers": ["y", "x"]}, {"id": "a", "title": "A", "layers": ["z"]}],
         "sets": [{"id": "s", "title": "S", "groups": ["x", "y"], "note": "n"}]}
  assert manifest_series(doc, ["x", "z"]) == [{"id": "b", "title": "B", "layers": ["x"], "note": None},
                                              {"id": "a", "title": "A", "layers": ["z"], "note": None}]
  assert manifest_sets(doc, ["x", "y"]) == [{"id": "s", "title": "S", "groups": ["x", "y"], "note": "n"}]
  assert manifest_sets(doc, ["x"]) == []

"""the layers.json that scripts/build_layers_json.py produces validates against the platform contract
(`@oceanmetrics/catalog` schemas/places-layers.schema.json, from oceanmetrics/platform packages/catalog): keys, types, the h3 rule, `access`."""
import copy
import json
import os
from pathlib import Path

import pytest

from test_layers_json import COLL, REF, RESCINDED, LEDGER, SHA_NEW, bl

jsonschema = pytest.importorskip("jsonschema")

NAME = "places-layers.schema.json"
ROOT = Path(__file__).resolve().parent.parent
# first hit wins: $OM_SCHEMAS_DIR, the npm package the web install brings (web/package.json devDependency), then a sibling
# checkout of oceanmetrics/platform
SCHEMAS_CANDIDATES = [
  *([Path(os.environ["OM_SCHEMAS_DIR"])] if os.environ.get("OM_SCHEMAS_DIR") else []),
  ROOT / "web/node_modules/@oceanmetrics/catalog/schemas",
  ROOT.parent / "platform/packages/catalog/schemas",
]
SCHEMAS_DIR = next((d for d in SCHEMAS_CANDIDATES if (d / NAME).exists()), SCHEMAS_CANDIDATES[0])
# the keys layers.json gained on 2026-12-20 (`series`, `sets`, row `series`), as the platform schema v1.2.0 should list them
ADDITIONS = json.loads((ROOT / "tests" / "fixtures" / "places-layers.v1.2.additions.json").read_text())


def installed_schema() -> dict:
  f = SCHEMAS_DIR / NAME
  if not f.exists():
    pytest.skip(f"{f} not found: set OM_SCHEMAS_DIR or run `npm install` in web/")
  return json.loads(f.read_text())


def with_additions(schema: dict) -> dict:
  """the installed schema plus the 2026-12-20 keys it does not list yet (its own definition wins where it has one)."""
  s = copy.deepcopy(schema)
  for k, v in ADDITIONS["properties"].items():
    s["properties"].setdefault(k, v)
  for k, v in ADDITIONS["layer"].items():
    s["$defs"]["layer"]["properties"].setdefault(k, v)
  return s


@pytest.fixture(scope="module")
def validator():
  schema = with_additions(installed_schema())
  jsonschema.Draft202012Validator.check_schema(schema)
  return jsonschema.Draft202012Validator(schema)


def built_manifest():
  """the builder's own rows for a polygon layer (with a current membership), a public point, a line, an unlisted
  polygon (membership current too), a raster reference row and a derived one."""
  line = {**COLL, "id": "acme_lines", "geoparquet:geometry_type": "MultiLineString"}
  point = {**COLL, "id": "acme_points", "geoparquet:geometry_type": "Point"}
  hidden = {**RESCINDED, "id": "acme_hidden", "gazetteer:access": "unlisted"}
  derived = {**REF, "id": "acme_high_seas", "gazetteer:raster": None, "gazetteer:reference": True,
             "gazetteer:display": {"via": "acme_leases", "id_from": "fao_id"}}
  rows = [bl.layer_row(RESCINDED, ledger=LEDGER), bl.layer_row(line), bl.layer_row(point), bl.layer_row(hidden, ledger=LEDGER),
          bl.layer_row(REF), bl.layer_row(derived)]
  mans = {s: {"places_sha256": SHA_NEW} for s in ("boem_wind_planning_rescinded", "acme_hidden")}
  rows = bl.attach_h3(rows, mans)
  groups = {"series": [{"id": "planning", "title": "Planning areas", "layers": ["boem_wind_planning_rescinded"]}],
            "sets": [{"id": "cover", "title": "Cover", "groups": ["mr_eez", "acme_high_seas"], "note": "together"}]}
  return bl.manifest(bl.attach_series(rows, groups), generated="2026-10-22T12:00:00Z", groups=groups)


def test_the_builders_layers_json_validates(validator):
  doc = built_manifest()
  assert {r["kind"] for r in doc["layers"]} == {"vector", "raster", "derived"}
  assert len(doc["series"]) == 1 and len(doc["sets"]) == 1 and doc["layers"][0]["series"] == "planning"
  assert [r["access"] for r in doc["layers"]].count("unlisted") == 1
  errors = sorted(validator.iter_errors(doc), key=lambda e: list(e.path))
  assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]


def test_a_polygon_vector_row_without_h3_is_rejected_regression(validator):
  # the invariant of the H3 job (--missing): a polygon vector layer always has its membership
  doc = built_manifest()
  doc["layers"][0]["h3"] = None
  assert not validator.is_valid(doc)


def test_missing_access_and_unknown_keys_are_rejected(validator):
  doc = built_manifest()
  no_access = copy.deepcopy(doc)
  del no_access["layers"][1]["access"]
  assert not validator.is_valid(no_access)
  extra = copy.deepcopy(doc)
  extra["layers"][1]["visibility"] = "public"
  assert not validator.is_valid(extra)
  bad = copy.deepcopy(doc)
  bad["layers"][1]["access"] = "private"
  assert not validator.is_valid(bad)


def test_a_download_false_row_validates_once_the_platform_schema_knows_the_key(validator):
  """layers.json `download: false` (the Marine Regions mr_*, 2026-12-20). the row schema is oceanmetrics/platform's
  (`additionalProperties: false`): until its release lists `download`, a row carrying it fails here, and the builder test
  (test_layers_json.py) is the guard. no other key of the row may be the cause."""
  from test_layers_json import MR_DL
  row = bl.attach_h3([bl.layer_row(MR_DL)], {"mr_archipelagic_waters": {"places_sha256": "c" * 64}})[0]
  doc = built_manifest()
  doc["layers"].append(row)
  errors = [e for e in validator.iter_errors(doc)]
  known = "download" in json.dumps(json.loads((SCHEMAS_DIR / NAME).read_text()).get("$defs") or json.loads((SCHEMAS_DIR / NAME).read_text()))
  if known:
    assert errors == [], [f"{list(e.path)}: {e.message}" for e in errors]
  else:
    assert errors, "the installed schema already accepts the row: drop this branch"
    assert all("download" in e.message for e in errors), [e.message for e in errors]
    pytest.xfail("platform packages/catalog places-layers.schema.json does not list `download` yet (needs a catalog release)")


def test_series_and_sets_follow_the_additions_strictly(validator):
  doc = built_manifest()
  bad_row = copy.deepcopy(doc)
  bad_row["layers"][0]["series"] = "Planning Areas"
  assert not validator.is_valid(bad_row)
  bad_set = copy.deepcopy(doc)
  bad_set["sets"][0]["layers"] = bad_set["sets"][0].pop("groups")
  assert not validator.is_valid(bad_set)
  no_note = copy.deepcopy(doc)
  del no_note["series"][0]["note"]
  assert not validator.is_valid(no_note)
  # a v1.1 manifest (no series, no sets, rows without `series`) stays valid: the keys are optional
  old = copy.deepcopy(doc)
  for k in ("series", "sets"):
    del old[k]
  for r in old["layers"]:
    del r["series"]
  assert validator.is_valid(old)


def test_the_installed_platform_schema_lists_series_and_sets():
  """the row schema is oceanmetrics/platform's (`additionalProperties: false`): until its catalog release lists the
  2026-12-20 keys, the tests above check them against tests/fixtures/places-layers.v1.2.additions.json."""
  schema = installed_schema()
  missing = [k for k in ADDITIONS["properties"] if k not in schema["properties"]]
  missing += [f"layer.{k}" for k in ADDITIONS["layer"] if k not in schema["$defs"]["layer"]["properties"]]
  if missing:
    pytest.xfail(f"platform packages/catalog places-layers.schema.json does not list {missing} yet (needs a catalog release)")

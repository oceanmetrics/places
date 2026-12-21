"""the generated README of a collection (gazetteer/stac.py): the "Changes" notes from the config, the refresh rule by
source kind and the per-file table of a source made of one download per place."""
import pytest

from conftest import lease_cfg, lease_result, square
from gazetteer import stac
from gazetteer.config import validate_config
from gazetteer.table import build_rows, to_table

NOTES = {"2.0.0": "One row per sanctuary;\n  ids are site codes.", "1.1.0": "Layer status."}


def test_a_config_without_changes_keeps_the_first_release_line():
  assert stac.changes_text({}, "1.0.3") == "- **1.0.3**: first release."


def test_changes_list_the_notes_up_to_the_built_version_newest_first():
  cfg = {"changes": {**NOTES, "10.0.0": "Later."}}
  assert stac.changes_text(cfg, "2.0.0") == ("- **2.0.0**: One row per sanctuary; ids are site codes.\n"
                                             "- **1.1.0**: Layer status.")
  assert stac.changes_text(cfg, "10.0.0").splitlines()[0] == "- **10.0.0**: Later."      # semver order, not text order
  assert stac.changes_text(cfg, "1.1.0") == "- **1.1.0**: Layer status."


def test_a_patch_rebuild_without_a_note_leads_with_a_rebuild_line():
  # the sync builds 2.0.1 when a file changes upstream: the 2.0.0 note stays, under a line for the rebuild
  assert stac.changes_text({"changes": NOTES}, "2.0.1").splitlines() == [
    "- **2.0.1**: rebuilt from the source (see Sources and provenance).",
    "- **2.0.0**: One row per sanctuary; ids are site codes.", "- **1.1.0**: Layer status."]


def test_changes_must_map_quoted_versions_to_notes(cfg):
  validate_config({**cfg, "changes": NOTES})
  for bad in ({}, {"2.0": "x"}, {2.0: "x"}, {"2.0.0": ""}, ["2.0.0"], "2.0.0: x"):
    with pytest.raises(ValueError, match="changes must map a version"):
      validate_config({**cfg, "changes": bad})


def test_the_refresh_rule_names_what_the_sync_compares_for_the_source_kind():
  assert "dataLastEditDate" in stac.refresh_rule({"sources": [{"kind": "arcgis"}]})
  rule = stac.refresh_rule({"sources": [{"kind": "onms_gis_page"}]})
  assert "list of zip links" in rule and "dataLastEditDate" not in rule
  held = stac.refresh_rule({"rebuild": "on_request", "sources": [{"kind": "onms_gis_page"}]})
  assert held.startswith(rule) and "area-check.yml" in held and "1 %" in held and "area-check" not in rule


def test_the_readme_lists_the_files_of_a_source_made_of_one_download_per_place(tmp_path):
  cfg = {**lease_cfg(tmp_path, event_rows=[]), "changes": NOTES}
  res = lease_result([(1, "OCS-A 0001", "Commercial", "X", square(0, 0))])
  rows, fields, _ = build_rows(cfg, [res])
  src = {"source_url": "https://example.test/gis.html", "retrieved": "2026-12-19T00:00:00Z", "record_count": 1, "checksum": "c" * 64}
  files = [{"code": "ABNMS", "file": "alpha_py2.zip", "url": "https://example.test/imast/alpha_py2.zip",
            "date": "2017-07-28T21:26:38Z", "shp_date": "2013-07-01", "polygons": 3, "sha256": "ab" * 32,
            "geometry": "carried", "geometry_from": "places 2.0.0 NMS:ABNMS", "source_vertices": 2831, "vertices": 2831,
            "simplified_deg": None, "area_km2": 35123.81, "wkb_sha256": "cd" * 32},
           {"code": "BKNMS", "file": "beta_py.zip", "url": "https://example.test/gis/beta_py.zip",
            "date": "2026-12-08T14:37:20Z", "shp_date": "2026-11-09", "polygons": 1, "sha256": "ef" * 32,
            "geometry": "rebuilt", "source_vertices": 2293210, "vertices": 105418, "simplified_deg": 0.0001,
            "source_area_km2": 11761.79, "area_km2": 11764.42, "wkb_sha256": "01" * 32}]
  coll = {"table:columns": [], "assets": {}}
  text = stac.readme(cfg, to_table(rows, fields), {"sources": [{**src, "files": files}]}, coll, "2.0.0")
  # each file with how its row's geometry was made, the vertices of the file and of the row, and both checksums
  assert ("| ABNMS | [alpha_py2.zip](https://example.test/imast/alpha_py2.zip) | 2017-07-28 | 2013-07-01 | 3 | 2,831 | 2,831 | "
          "carried from places 2.0.0 NMS:ABNMS | `abababababababab...` | `cdcdcdcdcdcdcdcd...` |") in text
  assert ("| BKNMS | [beta_py.zip](https://example.test/gis/beta_py.zip) | 2026-12-08 | 2026-11-09 | 1 | 2,293,210 | 105,418 | "
          "rebuilt | `efefefefefefefef...` | `0101010101010101...` |") in text
  # the simplified rows, by how much: tolerance, vertices and area before and after
  assert ("- **BKNMS**: tolerance 0.0001 degrees (about 11 m), 2,293,210 vertices in NOAA's file -> 105,418 in the row, "
          "area 11,761.79 -> 11,764.42 km2 on the spheroid (+0.022%).") in text
  assert "- **ABNMS**" not in text
  assert text.rstrip().endswith("- **2.0.0**: One row per sanctuary; ids are site codes.\n- **1.1.0**: Layer status.")
  plain = stac.readme(cfg, to_table(rows, fields), {"sources": [src]}, coll, "2.0.0")
  assert "One file per place" not in plain and stac.files_text({"sources": [src]}) == ""
  assert "`cccccccccccccccc...` |\n\nMachine-readable copy" in plain                    # the layout without files is unchanged

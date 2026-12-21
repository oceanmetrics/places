"""gazetteer/retire.py: unlink a published collection from the root catalog.json and versions.json."""
import pytest

from gazetteer.retire import unlink_collection

CAT = {"type": "Catalog", "links": [{"rel": "root", "href": "./catalog.json"},
                                   {"rel": "child", "href": "./a/collection.json"},
                                   {"rel": "child", "href": "./protectedseas_navigator/collection.json"}]}
VER = {"schema_version": "1", "collections": {"a": {"current_version": "1.0.0"},
                                              "protectedseas_navigator": {"current_version": "1.0.0"}}}


def test_unlink_drops_the_child_link_and_the_versions_entry_only():
  """retiring protectedseas_navigator (split into six layers, 2026-10-20) takes it out of what the index and
  layers.json read; nothing else changes."""
  cat, ver = unlink_collection(CAT, VER, "protectedseas_navigator")
  assert [l["href"] for l in cat["links"]] == ["./catalog.json", "./a/collection.json"]
  assert ver == {"schema_version": "1", "collections": {"a": {"current_version": "1.0.0"}}}
  assert len(CAT["links"]) == 3 and "protectedseas_navigator" in VER["collections"]      # inputs untouched


def test_an_unknown_slug_raises():
  with pytest.raises(KeyError, match="no child link"):
    unlink_collection(CAT, VER, "protectedseas_navigatr")


# superseded collections (sources/retired.yml) ----
import datetime as dt  # noqa: E402
import json  # noqa: E402
from pathlib import Path  # noqa: E402

import yaml  # noqa: E402

from conftest import ROOT  # noqa: E402
from gazetteer import retire  # noqa: E402

INFO = {"successor": "noaa_sanctuaries", "retired": "2026-12-21", "note": "The same 18 sanctuaries as ONMS:<CODE>."}
PLACES = {"type": "Collection", "id": "places", "stac_version": "1.1.0",
          "stac_extensions": ["https://stac-extensions.github.io/table/v1.2.0/schema.json"],
          "links": [{"rel": "root", "href": "../catalog.json"}, {"rel": "describedby", "href": "./README.md"}],
          "assets": {"places": {"href": "./places.parquet"}}}


def test_places_is_retired_for_noaa_sanctuaries():
  """the one sanctuary collection (2026-12-19): `places` (NMS:<CODE>) is superseded by noaa_sanctuaries (ONMS:<CODE>)."""
  got = retire.load_retired()
  assert set(got) == {"places"}
  assert (got["places"]["successor"], got["places"]["retired"]) == ("noaa_sanctuaries", "2026-12-21")
  assert "noaa_sanctuaries" in yaml.safe_load((ROOT / "sources" / "noaa" / "sanctuaries.yml").read_text())["slug"]


def test_an_absent_list_retires_nothing(tmp_path):
  assert retire.load_retired(tmp_path / "retired.yml") == {}


def test_every_problem_of_the_list_is_named():
  day = dt.date(2026, 12, 21)
  doc = {"places": {"successor": "noaa_sanctuaries", "retired": "2026-12-21", "note": "x", "alias_of": "y"},
         "old_a": {"successor": "old_b", "retired": day, "note": "x"}, "old_b": {"successor": "live", "retired": day},
         "Bad-Slug": {}, "self": {"successor": "self", "retired": day, "note": "x"}}
  assert retire.retired_problems(doc) == [
    "places: unknown key 'alias_of' (note, retired, successor)",
    "places: retired must be the date it was retired (YYYY-MM-DD, unquoted)",
    "old_a: successor old_b is retired itself (or is old_a)",
    "old_b: note must say what replaced it, in a sentence",
    "'Bad-Slug': not a collection slug",
    "self: successor self is retired itself (or is self)"]
  assert retire.retired_problems(["places"]) == ["the file must map each retired slug to {successor, retired, note}"]


def test_a_bad_list_stops_the_builders(tmp_path):
  f = tmp_path / "retired.yml"
  f.write_text("places: {successor: places, retired: 2026-12-21, note: x}\n")
  with pytest.raises(ValueError, match="retired.yml: places: successor places is retired itself"):
    retire.load_retired(f)


def test_drop_retired_leaves_out_the_retired_collections_only():
  rows = [{"slug": "places"}, {"slug": "noaa_sanctuaries"}, {"slug": "mr_eez"}]
  assert retire.drop_retired(rows, lambda r: r["slug"], {"places": INFO}) == rows[1:]
  assert retire.drop_retired(rows, lambda r: r["slug"], {}) == rows


def test_a_retired_collection_json_is_deprecated_with_one_successor_link():
  got = retire.mark_retired(PLACES, "places", INFO)
  assert got["deprecated"] is True
  assert got["stac_extensions"] == [PLACES["stac_extensions"][0], retire.VERSION_EXT]
  assert got["links"] == PLACES["links"] + [{"rel": "successor-version", "href": "../noaa_sanctuaries/collection.json",
                                             "type": "application/json",
                                             "title": "noaa_sanctuaries: the collection that replaces places"}]
  assert got["gazetteer:retired"] == {"date": "2026-12-21", "successor": "noaa_sanctuaries", "note": INFO["note"]}
  assert got["assets"] == PLACES["assets"] and "deprecated" not in PLACES          # the input is untouched
  assert retire.mark_retired(got, "places", INFO) == got                           # marking twice changes nothing


def test_a_retired_readme_opens_with_a_notice_once():
  text = "# places\n\nThe 18 NOAA National Marine Sanctuaries.\n"
  got = retire.readme_notice(text, "places", INFO)
  assert got.startswith("> **Retired on 2026-12-21.** `places` is superseded by [`noaa_sanctuaries`]"
                        "(../noaa_sanctuaries/README.md): The same 18 sanctuaries as ONMS:<CODE>.")
  assert got.endswith("\n\n" + text) and retire.readme_notice(got, "places", INFO) == got


def test_only_the_files_not_marked_yet_are_written():
  coll, readme = retire.mark_retired(PLACES, "places", INFO), retire.readme_notice("# places\n", "places", INFO)
  both = retire.marked_files("places", INFO, PLACES, "# places\n")
  assert sorted(both) == ["README.md", "collection.json"] and json.loads(both["collection.json"]) == coll
  assert retire.marked_files("places", INFO, coll, "# places\n") == {"README.md": readme}
  assert retire.marked_files("places", INFO, coll, readme) == {}
  assert retire.marked_files("places", INFO, None, None) == {}                    # not published: nothing to mark


def test_mark_writes_the_files_to_upload_and_nothing_once_marked(tmp_path, capsys, monkeypatch):
  pub = tmp_path / "pub"
  (pub / "places").mkdir(parents=True)
  (pub / "places" / "collection.json").write_text(json.dumps(PLACES))
  (pub / "places" / "README.md").write_text("# places\n")
  lst = tmp_path / "retired.yml"
  lst.write_text("places: {successor: noaa_sanctuaries, retired: 2026-12-21, note: The same 18.}\n")
  # the published catalog as the store answers it: the text of a file, None when it is not published
  monkeypatch.setattr(retire, "_read_published", lambda base, rel, dest: (
    (Path(base) / rel).read_text() if (Path(base) / rel).exists() else None))
  out = tmp_path / "out"
  assert retire.main(["mark", "--published-base", str(pub), "--out", str(out), "--retired", str(lst)]) == 0
  assert sorted(p.name for p in (out / "places").iterdir()) == ["README.md", "collection.json"]
  assert json.loads((out / "places" / "collection.json").read_text())["deprecated"] is True
  for f in ("collection.json", "README.md"):                                      # as if uploaded
    (pub / "places" / f).write_text((out / "places" / f).read_text())
  out2 = tmp_path / "out2"
  assert retire.main(["mark", "--published-base", str(pub), "--out", str(out2), "--retired", str(lst)]) == 0
  assert not (out2 / "places").exists()
  assert capsys.readouterr().out.splitlines() == [
    "retired places (successor noaa_sanctuaries, 2026-12-21): README.md, collection.json to upload",
    "retired places (successor noaa_sanctuaries, 2026-12-21): marked already"]


def test_the_earlier_command_line_form_still_unlinks(tmp_path):
  (tmp_path / "catalog.json").write_text(json.dumps(CAT))
  (tmp_path / "versions.json").write_text(json.dumps(VER))
  assert retire.main([str(tmp_path), "protectedseas_navigator"]) == 0
  assert json.loads((tmp_path / "versions.json").read_text())["collections"] == {"a": {"current_version": "1.0.0"}}

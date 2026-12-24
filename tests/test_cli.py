"""the CLI degrades gracefully on a bare checkout (no catalog/staging)."""
import pytest

from gazetteer.cli import main


def test_check_without_staging_is_ok(tmp_path, capsys):
  """regression: `build.py check` on a fresh clone reports 'not built' and exits 0."""
  rc = main(["check", "--staging", str(tmp_path / "nope")])
  assert rc == 0
  assert "not built" in capsys.readouterr().out


def test_check_named_slug_without_staging_fails(tmp_path, capsys):
  """asking for one collection by name that was never built is an error."""
  rc = main(["check", "--slug", "boem_wind_leases", "--staging", str(tmp_path / "nope")])
  assert rc == 1
  assert "not built" in capsys.readouterr().out


def test_check_unknown_slug_exits(tmp_path):
  with pytest.raises(SystemExit):
    main(["check", "--slug", "no_such_layer", "--staging", str(tmp_path)])


def test_build_passes_the_published_catalog_and_the_places_to_rebuild(monkeypatch, tmp_path):
  """`--rebuild-geometry` alone means every place; with codes, those; without it nothing is rebuilt by force."""
  from gazetteer import cli
  calls = []
  monkeypatch.setattr(cli, "build_layer", lambda cfg, staging, cache, version, delay, base, rebuild: calls.append(
    (cfg["slug"], version, base, rebuild)) or {"slug": cfg["slug"]})
  common = ["build", "--slug", "noaa_sanctuaries", "--staging", str(tmp_path), "--cache", str(tmp_path)]
  assert main(common + ["--version", "2.0.0"]) == 0
  assert main(common + ["--rebuild-geometry", "FKNMS", "PMNM", "--published-base", "store:gazetteer"]) == 0
  assert main(common + ["--rebuild-geometry"]) == 0
  assert calls == [("noaa_sanctuaries", "2.0.0", "https://storage.oceanmetrics.io/gazetteer", None),
                   ("noaa_sanctuaries", None, "store:gazetteer", ["FKNMS", "PMNM"]),
                   ("noaa_sanctuaries", None, "https://storage.oceanmetrics.io/gazetteer", ["*"])]


def test_detect_holds_a_changed_collection_rebuilt_on_request_unless_named(monkeypatch, tmp_path):
  """noaa_sanctuaries (`rebuild: on_request`): the weekly sync reports a changed zip and leaves it to the monthly area
  check; a run that names the slug rebuilds it."""
  import json
  from gazetteer import cli
  monkeypatch.setattr(cli, "detect_all", lambda cfgs, base: [
    {"slug": c["slug"], "changed": True, "reason": "fknms_py.zip etag 1 -> 2"} for c in cfgs])
  out = tmp_path / "changed.json"
  assert main(["detect", "--slug", "noaa_sanctuaries", "--slug", "boem_wind_leases", "--json-out", str(out)]) == 0
  assert [(r["slug"], r["changed"], r.get("held")) for r in json.loads(out.read_text())] == [
    ("noaa_sanctuaries", True, None), ("boem_wind_leases", True, None)]
  assert main(["detect", "--json-out", str(out)]) == 0
  rows = {r["slug"]: r for r in json.loads(out.read_text())}
  assert (rows["noaa_sanctuaries"]["changed"], rows["noaa_sanctuaries"]["held"]) == (False, True)
  assert rows["noaa_sanctuaries"]["reason"].startswith("fknms_py.zip etag 1 -> 2 (held: rebuilt on request")
  assert rows["boem_wind_leases"]["changed"] is True and not any(r.get("held") for s, r in rows.items() if s != "noaa_sanctuaries")


def test_held_applies_to_a_changed_on_request_collection_only():
  from gazetteer.pipeline import held
  cfg = {"slug": "s", "rebuild": "on_request"}
  row = {"slug": "s", "changed": True, "reason": "r"}
  assert held(row, cfg, named=False) == {"slug": "s", "changed": False, "held": True,
                                         "reason": "r (held: rebuilt on request, after the monthly area check; run sync.yml with slug s)"}
  assert held(row, cfg, named=True) == row
  assert held({**row, "changed": False, "reason": "unchanged"}, cfg, named=False)["changed"] is False
  assert held(row, {"slug": "s"}, named=False) == row
  assert held(row, {"slug": "s", "rebuild": "auto"}, named=False) == row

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

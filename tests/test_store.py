"""gazetteer/store.py, the published bucket read straight from the store, against a fake om-publish on PATH
(tests/conftest.py `fake_store`: platform scripts/om-publish.sh `get` and `ls`): an object that is there, one that is
not published yet (exit 4), a store that cannot be read (any other exit), and the rule of each caller: detect and
next-version, the pull of the metadata tree, the command line the scripts and the workflow run."""
import json
import subprocess
import sys
from pathlib import Path

import pytest

from gazetteer import pipeline, store

ROOT = Path(__file__).resolve().parent.parent


# get ----
def test_get_returns_the_stored_bytes_and_asks_the_publisher_for_that_key_alone(fake_store):
  fake_store.put("gazetteer/versions.json", {"collections": {}})
  assert json.loads(store.get("gazetteer/versions.json")) == {"collections": {}}
  assert store.get_json("gazetteer/versions.json") == {"collections": {}}
  (c, _) = fake_store.log()
  assert c[:2] == ["get", "gazetteer/versions.json"] and len(c) == 3, "one `get <key> <dest>`, no store option"


def test_get_to_a_file_writes_it_whole_and_returns_the_path(fake_store, tmp_path):
  fake_store.put("gazetteer/toy/places.parquet", b"PAR1\x00x")
  dest = tmp_path / "cache" / "toy" / "places.parquet"
  assert store.get("gazetteer/toy/places.parquet", dest) == dest
  assert dest.read_bytes() == b"PAR1\x00x" and [p.name for p in dest.parent.iterdir()] == ["places.parquet"]


def test_a_key_the_store_does_not_hold_is_not_published_and_writes_nothing(fake_store, tmp_path):
  dest = tmp_path / "versions.json"
  with pytest.raises(store.NotPublished, match="not published: gazetteer/versions.json"):
    store.get("gazetteer/versions.json", dest)
  assert not dest.exists()
  # the builders that took a 403/404 as "not there" catch OSError: not published stays one of those
  assert issubclass(store.NotPublished, FileNotFoundError)


def test_any_other_failure_is_a_store_error_that_no_builder_swallows(fake_store, tmp_path, monkeypatch):
  fake_store.put("gazetteer/versions.json", {"collections": {}})
  monkeypatch.setenv("FAKE_FAIL", "1")
  dest = tmp_path / "versions.json"
  with pytest.raises(store.StoreError, match=r"get exited 1: om-publish get: could not read r2:bucket/gazetteer/versions.json"):
    store.get("gazetteer/versions.json", dest)
  assert not dest.exists()
  # regression guard: the builders skip a collection on (URLError, OSError, ValueError, KeyError) and detect_all reports
  # a probe on (RequestException, OSError, RuntimeError, ValueError, KeyError); a store that cannot be read is none of
  # them, so it is never read as "nothing published"
  assert not issubclass(store.StoreError, (OSError, RuntimeError, ValueError, KeyError, LookupError))


def test_a_missing_publisher_is_a_store_error(monkeypatch, tmp_path):
  monkeypatch.setenv("OM_PUBLISH", str(tmp_path / "no-such-om-publish.sh"))
  with pytest.raises(store.StoreError, match="om-publish.sh not found"):
    store.get("gazetteer/versions.json")


def test_a_publisher_that_exits_0_without_the_file_is_a_store_error():
  ok = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, "", "")
  with pytest.raises(store.StoreError, match="get exited 0"):
    store.get("gazetteer/versions.json", run=ok, publisher="om-publish.sh")


# which locations are the store's ----
def test_a_storage_host_url_and_a_store_location_name_a_key_and_nothing_else_does():
  assert store.key_of("https://storage.oceanmetrics.io/gazetteer/versions.json") == "gazetteer/versions.json"
  assert store.key_of("https://storage.oceanmetrics.io/gazetteer/places/places.parquet?v=1#x") == "gazetteer/places/places.parquet"
  assert store.key_of("https://storage.oceanmetrics.io/gazetteer/stats/dhw_5km/CRW_SST/NMS%3AFKNMS.parquet") \
    == "gazetteer/stats/dhw_5km/CRW_SST/NMS:FKNMS.parquet"
  assert store.key_of("store:gazetteer") == "gazetteer" and store.key_of("store:gazetteer/versions.json") == "gazetteer/versions.json"
  for other in ("https://example.org/gazetteer/versions.json", "file:///tmp/layers.json", "catalog/pub/versions.json",
                "https://storage.oceanmetrics.io.evil.test/x", "http://storage.oceanmetrics.io/gazetteer/x",
                "https://storage.oceanmetrics.io/", "store:"):
    assert store.key_of(other) is None, other


# ls ----
def test_ls_lists_one_level_with_folders_and_recursive_lists_every_object(fake_store):
  fake_store.put("gazetteer/catalog.json", "{}")
  fake_store.put("gazetteer/toy/collection.json", "{..}")
  fake_store.put("gazetteer/toy/h3/res=1/membership.parquet", b"12345")
  assert store.ls("gazetteer") == [store.Entry("gazetteer/catalog.json", 2, "2026-12-01T00:00:00Z"),
                                   store.Entry("gazetteer/toy/", None, None)]
  assert [(e.key, e.size) for e in store.ls("gazetteer", recursive=True)] == [
    ("gazetteer/catalog.json", 2), ("gazetteer/toy/collection.json", 4), ("gazetteer/toy/h3/res=1/membership.parquet", 5)]
  assert fake_store.log() == [["ls", "gazetteer"], ["ls", "--recursive", "gazetteer"]]
  assert store.ls("gazetteer/none") == []


def test_a_listing_that_fails_or_cannot_be_parsed_is_a_store_error(fake_store, monkeypatch):
  with pytest.raises(store.StoreError, match="not an om-publish ls line"):
    store.parse_ls("gazetteer/a.json 12 2026-12-01\n")
  with pytest.raises(store.StoreError, match="size"):
    store.parse_ls("gazetteer/a.json\t\t\n")
  monkeypatch.setenv("FAKE_FAIL", "1")
  with pytest.raises(store.StoreError, match="cannot list gazetteer: .* ls exited 1: om-publish ls: could not list"):
    store.ls("gazetteer", recursive=True)


# pull: the published metadata tree a republish starts from ----
SYNC_EXCLUDES = ["*.parquet", "*.pmtiles", "*.tif", "*.nc", "*/h3/*", "stats/*", "rasters/*", "climatology/*", "series/*",
                 "_history/*"]


def published_tree(fs) -> None:
  for key, data in {
    "gazetteer/catalog.json": {"links": []}, "gazetteer/versions.json": {"collections": {}}, "gazetteer/README.md": "# g\n",
    "gazetteer/toy/collection.json": {"id": "toy"}, "gazetteer/toy/versions.json": {"versions": []},
    "gazetteer/toy/styles/default.json": {}, "gazetteer/toy/places.parquet": b"PAR1", "gazetteer/toy/places.pmtiles": b"PM",
    "gazetteer/toy/h3/membership.json": {}, "gazetteer/toy/h3/res=1/membership.parquet": b"PAR1",
    "gazetteer/stats/collection.json": {}, "gazetteer/stats/items/a.json": {}, "gazetteer/rasters/x/collection.json": {},
    "gazetteer/climatology/c.json": {}, "gazetteer/series/s.json": {}, "gazetteer/erddap/ds/collection.json": {"id": "ds"},
    "gazetteer/index/layers.json": {"layers": []}, "gazetteer/index/places_index.parquet": b"PAR1",
    "gazetteer/_history/2026-12-01/versions.json": {"old": True}, "gazetteer/_history/2026-12-01/toy/collection.json": {},
  }.items():
    fs.put(key, data)


def test_pull_fetches_the_metadata_tree_and_leaves_out_the_excluded_objects(fake_store, tmp_path):
  published_tree(fake_store)
  dest = tmp_path / "pub"
  keys = store.pull("gazetteer", dest, SYNC_EXCLUDES)
  assert keys == ["gazetteer/README.md", "gazetteer/catalog.json", "gazetteer/erddap/ds/collection.json",
                  "gazetteer/index/layers.json", "gazetteer/toy/collection.json", "gazetteer/toy/styles/default.json",
                  "gazetteer/toy/versions.json", "gazetteer/versions.json"]
  got = sorted(p.relative_to(dest).as_posix() for p in dest.rglob("*") if p.is_file())
  assert got == [k[len("gazetteer/"):] for k in keys], "each object at its path below the prefix, nothing else"
  assert json.loads((dest / "toy" / "collection.json").read_text()) == {"id": "toy"}
  # one recursive listing, then one get per object kept: never a get of an excluded object
  log = fake_store.log()
  assert log[0] == ["ls", "--recursive", "gazetteer"] and sorted(fake_store.reads()) == keys and len(log) == 1 + len(keys)


def test_the_store_s_own_history_copies_are_no_part_of_the_pulled_tree(fake_store, tmp_path):
  # regression guard: R2 keeps replaced files under gazetteer/_history/<date>/ (the S3 bucket had versions instead); a
  # pull without the exclude would put old collection.json and versions.json copies into the tree a republish reads
  published_tree(fake_store)
  with_history = store.pull("gazetteer", tmp_path / "a", [p for p in SYNC_EXCLUDES if p != "_history/*"])
  assert "gazetteer/_history/2026-12-01/versions.json" in with_history
  assert not any("_history" in k for k in store.pull("gazetteer", tmp_path / "b", SYNC_EXCLUDES))
  wf = (ROOT / ".github" / "workflows" / "sync.yml").read_text()
  assert "--exclude '_history/*'" in wf


def test_exclude_globs_cross_folders_as_the_aws_sync_ones_did():
  assert store.excluded("toy/places.parquet", ["*.parquet"]) and store.excluded("a/b/c/x.tif", ["*.tif"])
  assert store.excluded("toy/h3/res=1/membership.parquet", ["*/h3/*"]) and store.excluded("toy/h3/membership.json", ["*/h3/*"])
  assert store.excluded("stats/items/a.json", ["stats/*"]) and not store.excluded("toy/stats/a.json", ["stats/*"])
  assert not store.excluded("toy/collection.json", SYNC_EXCLUDES) and not store.excluded("h3.json", ["*/h3/*"])


def test_pull_stops_on_an_empty_listing_a_failed_read_or_a_short_file(fake_store, tmp_path, monkeypatch):
  with pytest.raises(store.StoreError, match="lists nothing to fetch"):
    store.pull("gazetteer", tmp_path / "empty", SYNC_EXCLUDES)
  published_tree(fake_store)
  monkeypatch.setenv("FAKE_FAIL_KEY", "gazetteer/toy/versions.json")
  with pytest.raises(store.StoreError, match="cannot read gazetteer/toy/versions.json from the store"):
    store.pull("gazetteer", tmp_path / "failed", SYNC_EXCLUDES)
  monkeypatch.delenv("FAKE_FAIL_KEY")

  def short(cmd, **kw):              # a listing that says 99 B for an object the store then returns shorter
    r = subprocess.run(cmd, **kw)
    if cmd[1] == "ls":
      r.stdout = r.stdout.replace("gazetteer/README.md\t4\t", "gazetteer/README.md\t99\t")
    return r
  with pytest.raises(store.StoreError, match="gazetteer/README.md is 4 B, listed as 99 B"):
    store.pull("gazetteer", tmp_path / "short", SYNC_EXCLUDES, run=short)


def test_pull_refuses_a_key_that_would_leave_the_folder():
  listing = "gazetteer/../../etc/x.json\t2\t2026-12-01T00:00:00Z\n"
  run = lambda cmd, **kw: subprocess.CompletedProcess(cmd, 0, listing if cmd[1] == "ls" else "", "")
  with pytest.raises(store.StoreError, match="unsafe key"):
    store.pull("gazetteer", "/tmp/never-written", run=run, publisher="om-publish.sh")


# detect and next-version: the sync workflow's --published-base store:gazetteer ----
def test_published_json_reads_the_store_for_a_store_base(fake_store):
  fake_store.put("gazetteer/toy/provenance.json", {"sources": [{"record_count": 3}]})
  assert pipeline.published_provenance("store:gazetteer", "toy") == {"sources": [{"record_count": 3}]}
  assert pipeline.published_provenance("store:gazetteer/", "toy") == {"sources": [{"record_count": 3}]}
  assert pipeline.published_provenance("store:gazetteer", "never_published") is None      # "not published yet"
  assert fake_store.reads() == ["gazetteer/toy/provenance.json"] * 2 + ["gazetteer/never_published/provenance.json"]


def test_next_version_bumps_the_version_the_store_holds(fake_store):
  cfg = {"slug": "toy", "version": "1.0.0"}
  assert pipeline.next_version(cfg, "store:gazetteer") == "1.0.0"                      # no versions.json yet
  fake_store.put("gazetteer/versions.json", {"collections": {"toy": {"current_version": "1.0.3"}}})
  assert pipeline.next_version(cfg, "store:gazetteer") == "1.0.4"
  assert pipeline.next_version({"slug": "other", "version": "2.0.0"}, "store:gazetteer") == "2.0.0"


def test_detect_all_stops_when_the_store_cannot_be_read_instead_of_calling_every_collection_unchanged(fake_store, monkeypatch):
  # a failed probe of one upstream is reported and the others go on; a store that cannot be read is not such a probe:
  # reported that way, every collection would read "not checked this run" and the weekly job would pass having done nothing
  monkeypatch.setenv("FAKE_FAIL", "1")
  one = lambda cfg, base: {"slug": cfg["slug"], "changed": pipeline.published_provenance(base, cfg["slug"]) is None}
  with pytest.raises(store.StoreError):
    pipeline.detect_all([{"slug": "a"}, {"slug": "b"}], "store:gazetteer", detect_one=one)
  with pytest.raises(store.StoreError):
    pipeline.next_version({"slug": "a", "version": "1.0.0"}, "store:gazetteer")


def test_a_published_file_is_read_from_the_store_or_over_https_and_none_when_not_published(fake_store, tmp_path, monkeypatch):
  # what a build reads the geometry it carries from (noaa_sanctuaries: its own published rows, gazetteer/onms.py)
  fake_store.put("gazetteer/toy/places.parquet", b"PAR1\x00x")
  dest = tmp_path / "previous" / "toy.parquet"
  assert pipeline.published_file("store:gazetteer", "toy/places.parquet", dest) == dest and dest.read_bytes() == b"PAR1\x00x"
  assert pipeline.published_file("store:gazetteer", "none/places.parquet", tmp_path / "none.parquet") is None
  assert not (tmp_path / "none.parquet").exists()
  assert fake_store.reads() == ["gazetteer/toy/places.parquet", "gazetteer/none/places.parquet"]

  class R:
    def __init__(self, code, body=b""):
      self.status_code, self.content = code, body

    def raise_for_status(self):
      if self.status_code >= 400:
        raise OSError(f"HTTP {self.status_code}")

  class S:
    def __init__(self, r):
      self.r, self.urls = r, []

    def get(self, url, timeout=None):
      self.urls.append(url)
      return self.r

  s = S(R(200, b"PAR1https"))
  over = tmp_path / "https" / "toy.parquet"
  assert pipeline.published_file("https://example.test/gazetteer/", "toy/places.parquet", over, s) == over
  assert over.read_bytes() == b"PAR1https" and s.urls == ["https://example.test/gazetteer/toy/places.parquet"]
  assert [f.name for f in over.parent.iterdir()] == ["toy.parquet"]
  for code in (403, 404):
    assert pipeline.published_file("https://example.test/gazetteer", "toy/places.parquet", tmp_path / "x.parquet", S(R(code))) is None
  with pytest.raises(OSError, match="HTTP 500"):                      # any other failure is not "not published"
    pipeline.published_file("https://example.test/gazetteer", "toy/places.parquet", tmp_path / "x.parquet", S(R(500)))
  assert not (tmp_path / "x.parquet").exists()
  # the store failing is a StoreError here too
  monkeypatch.setenv("FAKE_FAIL", "1")
  with pytest.raises(store.StoreError):
    pipeline.published_file("store:gazetteer", "toy/places.parquet", tmp_path / "y.parquet")
  assert not (tmp_path / "y.parquet").exists()


def test_the_sync_workflow_names_the_store_as_the_published_base_and_nothing_about_aws():
  import yaml
  wf = yaml.safe_load((ROOT / ".github" / "workflows" / "sync.yml").read_text())
  job = wf["jobs"]["sync"]
  assert job["env"]["ORIGIN"] == "store:gazetteer"
  assert job["env"]["OM_PUBLISH"] == "${{ github.workspace }}/.om-platform/scripts/om-publish.sh"
  co = [s for s in job["steps"] if s.get("with", {}).get("repository") == "oceanmetrics/platform"]
  assert len(co) == 1 and "ref" not in co[0]["with"], "platform main, where om-publish.sh has `get` and `ls`"
  envs = [job["env"]] + [s.get("env") or {} for s in job["steps"]]
  # the store is the runner's OM_STORE (set on the host by the owner); the workflow names neither it nor AWS
  assert not {k for e in envs for k in e if k.startswith("AWS_") or k.startswith("OM_STORE") or k == "OM_S3_RETIRED"}
  runs = "\n".join(s.get("run", "") for s in job["steps"])
  assert "aws " not in runs and "OM_STORE" not in runs and "--only-r2" not in runs and "--only-s3" not in runs
  # detect, next-version, build (noaa_sanctuaries reads the geometry it carries from the published rows), and the mark of
  # the retired collections (their published collection.json and README)
  assert runs.count('--published-base "$ORIGIN"') == 4
  mark = next(s for s in job["steps"] if s.get("name") == "mark the retired collections")
  assert "gazetteer.retire mark" in mark["run"] and "--keep-history" in mark["run"] and "rm " not in mark["run"]
  names = [s.get("name") for s in job["steps"]]
  assert names.index("mark the retired collections") < names.index("refresh H3 membership, index/ and layers.json")
  pull = next(s["run"] for s in job["steps"] if s.get("name") == "publish the rebuilt collections")
  flat = " ".join(pull.replace("\\\n", " ").split())
  assert flat.startswith("uv run python -m gazetteer.store pull gazetteer catalog/pub " + " ".join(f"--exclude '{p}'" for p in SYNC_EXCLUDES))
  assert flat.index("gazetteer.store pull") < flat.index("scripts/publish_collections.sh --republish")


def test_the_area_check_reads_the_store_and_writes_nothing_but_an_issue():
  """area-check.yml: on the mini, the published record read from the store; permissions read and issues alone; no
  upload, no aws."""
  import yaml
  wf = yaml.safe_load((ROOT / ".github" / "workflows" / "area-check.yml").read_text())
  job = wf["jobs"]["check"]
  assert job["runs-on"] == ["self-hosted", "macmini"] and job["env"]["ORIGIN"] == "store:gazetteer"
  assert wf["permissions"] == {"contents": "read", "issues": "write"}
  assert set(wf[True]) == {"schedule", "workflow_dispatch"}              # yaml reads the key `on` as True
  runs = "\n".join(s.get("run", "") for s in job["steps"])
  assert "--really" not in runs and "aws " not in runs and "OM_STORE" not in runs
  assert 'gazetteer.area_check --slug noaa_sanctuaries --published-base "$ORIGIN"' in runs
  issue = next(s for s in job["steps"] if s.get("uses", "").startswith("actions/github-script"))
  assert issue["if"] == "${{ steps.check.outputs.status == 'issue' }}"


# the command line ----
def cli(*args: str) -> subprocess.CompletedProcess:
  return subprocess.run([sys.executable, "-m", "gazetteer.store", *args], cwd=ROOT, capture_output=True)


def test_cli_get_exits_0_with_the_file_4_when_not_published_and_1_on_an_error(fake_store, tmp_path, monkeypatch):
  fake_store.put("gazetteer/versions.json", "{}")
  dest = tmp_path / "v.json"
  r = cli("get", "gazetteer/versions.json", str(dest))
  assert r.returncode == 0 and dest.read_text() == "{}" and r.stdout == b""
  assert cli("get", "gazetteer/versions.json").stdout == b"{}"
  gone = tmp_path / "gone.json"
  r = cli("get", "gazetteer/catalog.json", str(gone))
  assert r.returncode == 4 and b"not published: gazetteer/catalog.json" in r.stderr and not gone.exists()
  monkeypatch.setenv("FAKE_FAIL", "1")
  r = cli("get", "gazetteer/versions.json", str(gone))
  assert r.returncode == 1 and b"error: cannot read gazetteer/versions.json from the store" in r.stderr and not gone.exists()


def test_cli_ls_prints_om_publish_s_lines_and_pull_says_what_it_fetched(fake_store, tmp_path, monkeypatch):
  published_tree(fake_store)
  r = cli("ls", "gazetteer/toy")
  assert r.returncode == 0 and r.stdout.decode().splitlines()[0] == "gazetteer/toy/collection.json\t13\t2026-12-01T00:00:00Z"
  assert "gazetteer/toy/h3/\t\t" in r.stdout.decode().splitlines()
  args = [a for p in SYNC_EXCLUDES for a in ("--exclude", p)]
  r = cli("pull", "gazetteer", str(tmp_path / "pub"), *args)
  assert r.returncode == 0 and r.stdout.decode().strip() == f"pulled 8 objects of gazetteer/ from the store into {tmp_path / 'pub'}"
  monkeypatch.setenv("FAKE_FAIL", "1")
  r = cli("pull", "gazetteer", str(tmp_path / "pub2"), *args)
  assert r.returncode == 1 and b"error: cannot list gazetteer" in r.stderr and not (tmp_path / "pub2").exists()

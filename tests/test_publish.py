"""the uploads go through oceanmetrics/platform scripts/om-publish.sh (never deletes), with the prefixes, order and
headers the aws calls had, and the live root files are read through it too (`get`, gazetteer/store.py), never with the
aws cli: scripts/publish_collections.sh run end to end against fakes (portolan, rashid, curl, an om-publish that
records each call and answers `get` for the two live root files, and an aws that must never be called), and
build_h3_membership.py's upload() and upload_layers() with a recording runner."""
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "build_h3_membership.py"
spec = importlib.util.spec_from_file_location("build_h3_membership_pub", SCRIPT)
bh = importlib.util.module_from_spec(spec)
sys.modules["build_h3_membership_pub"] = bh
spec.loader.exec_module(bh)

FAKES = {
  # portolan add <slug>/ ...: the fresh 1.0.0 ledger a first publish gets; portolan version bump: nothing
  "portolan": """import json, os, sys
if sys.argv[1] == "add":
    for a in sys.argv[2:]:
        if a.endswith("/") and not a.startswith("-"):
            json.dump({"current_version": "1.0.0", "versions": [{"version": "1.0.0", "assets": {}}]},
                      open(os.path.join(a, "versions.json"), "w"))
""",
  "rashid": "",
  # aws: never called (the S3 bucket is retired); every call is logged and fails the test
  "aws": """import json, os, sys
open(os.environ["AWS_CALLS"], "a").write(json.dumps(sys.argv[1:]) + "\\n")
""",
  "curl": "print('200', end='')",
  # om-publish: every call is recorded. `get <key> <dest>` answers the two live root files as the store holds them
  # (exit 4 for a key in LIVE_MISSING, exit 1 for a key in LIVE_BROKEN: a store that cannot be read)
  "om-publish": """import json, os, sys
a = sys.argv[1:]
open(os.environ["OM_PUBLISH_LOG"], "a").write(json.dumps(a) + "\\n")
if a[:1] == ["get"]:
    live = {"gazetteer/versions.json": {"collections": {"other": {"current_version": "2.0.0"}}, "updated": "2026-01-01"},
            "gazetteer/catalog.json": {"links": [{"rel": "child", "href": "./other/collection.json"}]}}
    if a[1] in os.environ.get("LIVE_BROKEN", "").split():
        sys.exit("om-publish get: could not read r2:bucket/" + a[1])
    if a[1] in os.environ.get("LIVE_MISSING", "").split() or a[1] not in live:
        print("om-publish get: no object " + a[1], file=sys.stderr)
        sys.exit(4)
    json.dump(live[a[1]], open(a[2], "w"))
""",
}


def fakes(d: Path) -> Path:
  d.mkdir()
  for name, body in FAKES.items():
    (d / name).write_text(f"#!{sys.executable}\n{body}")
    (d / name).chmod(0o755)
  return d


def tree(tmp_path: Path, slug: str) -> tuple[Path, Path]:
  pub, staging = tmp_path / "pub", tmp_path / "staging"
  (pub / ".portolan").mkdir(parents=True)
  (pub / "catalog.json").write_text(json.dumps({"links": []}))
  (pub / "versions.json").write_text(json.dumps({"collections": {}}))
  (staging / slug).mkdir(parents=True)
  (staging / slug / "collection.json").write_text(json.dumps({"id": slug, "assets": {"readme": {"href": "./README.md"}}}))
  (staging / slug / "README.md").write_text("# x\n")
  return pub, staging


def test_publish_collections_uploads_each_slug_then_the_merged_root_files_through_om_publish(tmp_path):
  bin_ = fakes(tmp_path / "bin")
  pub, staging = tree(tmp_path, "toy")
  log, aws = tmp_path / "calls.jsonl", tmp_path / "aws_calls.jsonl"
  r = subprocess.run(["bash", str(ROOT / "scripts" / "publish_collections.sh"), "toy"], env=publish_env(tmp_path, bin_, pub, staging),
                     capture_output=True, text=True)
  assert r.returncode == 0, r.stderr + r.stdout
  calls = [json.loads(l) for l in log.read_text().splitlines()]
  assert calls[0] == ["--really", "--exclude", ".portolan/*", "--last", "collection.json", str(pub / "toy"), "gazetteer/toy"]
  # the live root files straight from the store, after the collection's upload and before the merged ones go up
  assert [c[:2] for c in calls[1:3]] == [["get", "gazetteer/versions.json"], ["get", "gazetteer/catalog.json"]]
  assert [(c[:2], c[-3:]) for c in calls[3:]] == [(["--really", "--keep-history"], ["gazetteer", "--as", "versions.json"]),
                                                  (["--really", "--keep-history"], ["gazetteer", "--as", "catalog.json"])]
  assert not aws.exists(), "the aws cli is never called: the S3 bucket is retired"
  # the merged root files kept in the pub tree: the live entries plus this slug's
  root_v = json.loads((pub / "versions.json").read_text())
  assert set(root_v["collections"]) == {"other", "toy"} and root_v["collections"]["toy"]["current_version"] == "1.0.0"
  hrefs = [l["href"] for l in json.loads((pub / "catalog.json").read_text())["links"]]
  assert hrefs == ["./other/collection.json", "./toy/collection.json"]


@pytest.mark.parametrize("how, code", [("LIVE_BROKEN", 1), ("LIVE_MISSING", 4)])
@pytest.mark.parametrize("key", ["gazetteer/versions.json", "gazetteer/catalog.json"])
def test_a_live_root_file_that_cannot_be_read_stops_before_any_root_file_is_uploaded(tmp_path, how, code, key):
  # regression guard: a root file merged into an empty or stale copy would drop every other collection from the
  # catalog (2026-10-16: an upload of the pulled ones put places back to 1.2.0). a store error (exit 1) and a root
  # file the store does not hold (exit 4) both stop the publish; neither is read as "start from nothing"
  bin_ = fakes(tmp_path / "bin")
  pub, staging = tree(tmp_path, "toy")
  log = tmp_path / "calls.jsonl"
  before = (pub / "versions.json").read_text(), (pub / "catalog.json").read_text()
  r = subprocess.run(["bash", str(ROOT / "scripts" / "publish_collections.sh"), "toy"],
                     env={**publish_env(tmp_path, bin_, pub, staging), how: key}, capture_output=True, text=True)
  assert r.returncode == code, r.stderr + r.stdout
  assert ("not published: " + key if code == 4 else "error: cannot read " + key + " from the store") in r.stderr
  calls = [json.loads(l) for l in log.read_text().splitlines()]
  assert not [c for c in calls if c[-3:-1] == ["gazetteer", "--as"]], "no root file was uploaded"
  assert "root files: updated" not in r.stdout
  assert not (tmp_path / "aws_calls.jsonl").exists()


def publish_env(tmp_path: Path, bin_: Path, pub: Path, staging: Path) -> dict:
  return {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "OM_PUBLISH": str(bin_ / "om-publish"),
          "OM_PUBLISH_LOG": str(tmp_path / "calls.jsonl"), "AWS_CALLS": str(tmp_path / "aws_calls.jsonl"),
          "PLACES_PUB": str(pub), "PLACES_STAGING": str(staging), "PLACES_INTERNAL": str(tmp_path / "internal")}


def test_no_upload_runs_no_publisher(tmp_path):
  bin_ = fakes(tmp_path / "bin")
  pub, staging = tree(tmp_path, "toy")
  log = tmp_path / "calls.jsonl"
  env = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "OM_PUBLISH": str(tmp_path / "missing"),
         "OM_PUBLISH_LOG": str(log), "AWS_CALLS": str(tmp_path / "w"), "PLACES_PUB": str(pub),
         "PLACES_STAGING": str(staging)}
  r = subprocess.run(["bash", str(ROOT / "scripts" / "publish_collections.sh"), "--no-upload", "toy"], env=env,
                     capture_output=True, text=True)
  assert r.returncode == 0, r.stderr
  assert not log.exists()


def test_the_script_has_no_aws_call_and_no_delete():
  sh = (ROOT / "scripts" / "publish_collections.sh").read_text()
  code = [l for l in sh.splitlines() if not l.lstrip().startswith("#")]
  assert not [l for l in code if "aws " in l or "s3://" in l]
  assert "--delete" not in "\n".join(code)


def test_membership_upload_is_one_om_publish_call_with_membership_json_last(tmp_path):
  calls = []
  bh.upload("noaa_sanctuaries", tmp_path, run=lambda cmd, check: calls.append(cmd), publisher="om-publish.sh")
  assert calls == [["om-publish.sh", "--really", "--last", "membership.json", str(tmp_path / "noaa_sanctuaries" / "h3"),
                    "gazetteer/noaa_sanctuaries/h3"]]


def test_layers_json_goes_to_index_with_history_then_to_the_root_both_no_cache(tmp_path):
  calls = []
  bh.upload_layers(tmp_path / "layers.json", run=lambda cmd, check: calls.append(cmd), publisher="om-publish.sh")
  assert [c[-3:] for c in calls] == [["gazetteer/index", "--as", "layers.json"], ["gazetteer", "--as", "layers.json"]]
  assert "--keep-history" in calls[0] and "--keep-history" not in calls[1]
  assert all(c[c.index("--cache-control") + 1] == "no-cache" for c in calls)


def test_a_missing_publisher_stops(monkeypatch, tmp_path):
  monkeypatch.setenv("OM_PUBLISH", str(tmp_path / "missing"))
  with pytest.raises(SystemExit, match="om-publish.sh not found"):
    bh.om_publish_path()


# the two distribution tiers at the publish step (2026-12-20): `download: false` goes up with its data files, a reference
# collection never does ----
def staged_with_data(staging: Path, slug: str, collection: dict) -> None:
  d = staging / slug
  d.mkdir(parents=True, exist_ok=True)
  assets = {"places": {"href": "./places.parquet", "type": "application/vnd.apache.parquet", "roles": ["data"]},
            "places-tiles": {"href": "./places.pmtiles", "type": "application/vnd.pmtiles", "roles": ["visual"]},
            "documentation": {"href": "./README.md", "type": "text/markdown", "roles": ["documentation"]}}
  (d / "collection.json").write_text(json.dumps({"id": slug, "assets": assets, **collection}))
  (d / "README.md").write_text("# x\n")
  (d / "places.parquet").write_bytes(b"PAR1 test")
  (d / "places.pmtiles").write_bytes(b"PMTiles test")


def run_publish(tmp_path: Path, slug: str, collection: dict, *args: str):
  bin_ = fakes(tmp_path / "bin")
  (bin_ / "uv").write_text(f"#!{sys.executable}\n")          # the bbox / ledger helpers need a real parquet: not under test here
  (bin_ / "uv").chmod(0o755)
  pub, staging = tree(tmp_path, slug)
  staged_with_data(staging, slug, collection)
  # a reference collection has no versions.json from portolan add (the ledger helper writes it): the fake uv does not
  (pub / slug).mkdir(exist_ok=True)
  r = subprocess.run(["bash", str(ROOT / "scripts" / "publish_collections.sh"), *args, slug],
                     env=publish_env(tmp_path, bin_, pub, staging), capture_output=True, text=True)
  return r, pub, tmp_path / "internal"


def test_a_download_false_collection_is_published_with_its_parquet_and_pmtiles(tmp_path):
  r, pub, internal = run_publish(tmp_path, "mr_toy", {"gazetteer:download": False})
  assert r.returncode == 0, r.stderr + r.stdout
  assert "REFUSED" not in r.stderr and "reference" not in r.stdout.split("fixups")[0]
  assert (pub / "mr_toy" / "places.parquet").exists() and (pub / "mr_toy" / "places.pmtiles").exists()
  assert not (internal / "mr_toy").exists(), "kept in the internal store only for a reference collection"
  calls = [json.loads(l) for l in (tmp_path / "calls.jsonl").read_text().splitlines()]
  assert calls[0][-2:] == [str(pub / "mr_toy"), "gazetteer/mr_toy"]
  coll = json.loads((pub / "mr_toy" / "collection.json").read_text())
  assert coll["assets"]["places"]["gazetteer:download"] is False and coll["assets"]["places-tiles"]["gazetteer:download"] is False
  assert "gazetteer:download" not in coll["assets"]["documentation"]


def test_a_reference_collection_keeps_its_data_out_of_the_pub_tree_and_the_upload(tmp_path):
  r, pub, internal = run_publish(tmp_path, "ref_toy", {"gazetteer:reference": True, "gazetteer:raster": {"tiles": ["https://t/{z}/{x}/{y}.png"]}}, "--no-upload")
  assert "metadata only to the catalog" in r.stdout, r.stderr + r.stdout
  assert not (pub / "ref_toy" / "places.parquet").exists() and not (pub / "ref_toy" / "places.pmtiles").exists()
  assert (internal / "ref_toy" / "places.parquet").exists()


def test_the_upload_step_still_refuses_a_reference_collection_that_has_data_in_the_pub_tree():
  sh = (ROOT / "scripts" / "publish_collections.sh").read_text()
  assert 'REFUSED: reference collection $s has data files in the pub tree; nothing uploaded' in sh
  # the refusal keys on the reference mark alone: no slug list, so mr_* is never refused by name
  assert "mr_" not in "\n".join(l for l in sh.splitlines() if not l.lstrip().startswith("#"))

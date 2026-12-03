"""no executed code reads or writes the old S3 bucket (the bucket is frozen, then deleted: R2 is the only store).

every tracked file that is not a test, a doc, a runbook's command list or a lock file is scanned for the S3 hosts, the
bucket's name, an `s3://` url and the aws cli's S3 commands. the bucket is reached through oceanmetrics/platform
scripts/om-publish.sh alone (writes, and the reads of gazetteer/store.py) and read publicly at
https://storage.oceanmetrics.io/. a reference that must remain is in ALLOWED with its reason and the exact number of
lines it may take, so a new one in the same file still fails; a folder that is not this check's to judge is in SKIPPED
with its reason."""
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# what names S3: a host of the bucket (path-style or virtual-hosted), the bucket itself, an s3:// url, `aws s3 ...` and
# `aws s3api ...` however the command is spelled (a shell line, an argument list). the cli is matched in lower case, as
# a command is typed: the words "AWS" and "S3" in a comment are not a call
S3 = re.compile(r"(?i:amazonaws\.com|oceanmetrics\.io-public|s3://)|\baws\b.{0,40}?\bs3(api)?\b|\bs3api\b")

# path -> (matching lines allowed, why the reference remains)
ALLOWED = {
  "scripts/build_browse_pages.py": (
    1, "the heading of the bucket's root browse page, `oceanmetrics.io-public`: a label on a page, no read or write "
       "(the listing is om-publish ls, the links are the storage host's). renaming the page is the owner's call"),
}

# folder -> why its files are not scanned
SKIPPED = {
  "worker": "the om-gazetteer Worker (the R2 front of the storage host): its own npm package with its own tests, changed "
            "on its own branches, and no part of the build or the sync. its code names no S3 host today (2026-12-03)",
}

DOCS = (".md", ".diff")
LOCKS = {"package-lock.json", "uv.lock"}


def is_executed(path: str) -> bool:
  """tracked files that run or configure a run: not tests (tests/, *.test.*, fixtures), not docs (*.md, docs/, a diff
  kept as a record), not locks, not a SKIPPED folder"""
  p = Path(path)
  if p.name in LOCKS or p.suffix in DOCS or p.parts[0] in ("tests", "docs", *SKIPPED) or "docs" in p.parts:
    return False
  return ".test." not in p.name and "fixtures" not in p.parts


def tracked() -> list[str]:
  out = subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
  return [f for f in out.split("\0") if f]


def hits() -> dict[str, list[str]]:
  found: dict[str, list[str]] = {}
  for f in tracked():
    if not is_executed(f) or not (ROOT / f).is_file():
      continue
    try:
      text = (ROOT / f).read_text(encoding="utf-8")
    except UnicodeDecodeError:
      continue                     # an image, a parquet fixture
    lines = [f"{i}: {l.strip()[:160]}" for i, l in enumerate(text.splitlines(), 1) if S3.search(l)]
    if lines:
      found[f] = lines
  return found


def test_the_pattern_names_every_way_the_bucket_was_reached():
  for line in ("https://s3.us-east-1.amazonaws.com/oceanmetrics.io-public/gazetteer/versions.json",
               "https://oceanmetrics.io-public.s3.amazonaws.com/x", 'BUCKET = "oceanmetrics.io-public"',
               'aws s3 cp "$s3_dest/versions.json" "$root_v" --only-show-errors', "aws s3 sync s3://b/gazetteer/ catalog/pub/",
               "aws --region us-east-1 s3 ls", '["aws", "s3api", "list-objects-v2", "--bucket", bucket]', "s3://bucket/x"):
    assert S3.search(line), line
  for line in ("https://storage.oceanmetrics.io/gazetteer/versions.json", "the S3 bucket's own host, which is retired",
               '"$P" get gazetteer/versions.json', "uv run python -m gazetteer.store pull gazetteer catalog/pub",
               "the host's AWS profile writes S3", "rows3 = draws3(x)"):
    assert not S3.search(line), line


def test_tests_docs_and_skipped_folders_are_not_scanned_and_code_is():
  for f in ("tests/test_store.py", "README.md", "catalog/staging/RUNBOOK_PUBLISH.md", "docs/vhost_gazetteer_browse.diff",
            "uv.lock", "web/package-lock.json", "web/src/lib/map/basemap.test.ts", "worker/src/index.ts", "web/docs/x.md"):
    assert not is_executed(f), f
  for f in (".github/workflows/sync.yml", "scripts/publish_collections.sh", "scripts/build_index.py", "gazetteer/pipeline.py",
            "build.py", "web/scripts/prerender-shells.mjs", "web/src/lib/storage.ts", "web/package.json", "R/build_places.R",
            "sources/boem/wind_leases.yml"):
    assert is_executed(f), f
  assert all(len(why) > 40 for why in SKIPPED.values())


def test_no_executed_code_names_the_s3_bucket_or_calls_aws_s3():
  found = hits()
  new = {f: ls for f, ls in found.items() if f not in ALLOWED}
  assert not new, "S3 is retired: read the store with gazetteer/store.py or the storage host over https\n" + \
    "\n".join(f"{f}:{l}" for f, ls in new.items() for l in ls)


def test_an_allowed_file_keeps_exactly_the_references_its_reason_covers():
  found = hits()
  for f, (n, why) in ALLOWED.items():
    assert len(why) > 40, f"{f}: an allowed reference states its reason"
    assert len(found.get(f, [])) == n, f"{f}: {len(found.get(f, []))} matching lines, {n} allowed ({why})\n" + \
      "\n".join(found.get(f, []))

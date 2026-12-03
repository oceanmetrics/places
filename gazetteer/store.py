"""the published bucket read straight from the store, through the one publisher (stdlib only).

a build that diffs or merges against what is published (detect and next-version against the published provenance and
ledgers, the index and layers.json rebuilt from the published collections, the root versions.json / catalog.json merged
into the live ones, the metadata tree a republish starts from) reads the store itself, not a host in front of it:
oceanmetrics/platform `scripts/om-publish.sh get <key>` and `ls <prefix>` (the publisher's own credentials, no cache; R2
unless OM_STORE says s3: nothing here chooses the store). until 2026-12 these reads went to the S3 bucket's own host for
the same reason; that bucket is frozen, then deleted. a public file that is not diffed is read over https from the
storage host instead.

  key_of(loc)            the key of a storage-host URL or of `store:<key>`, None for anything else (another host, a path)
  get(key[, dest])       the stored bytes of one object, or the file written at `dest`
  get_json(key)          the object parsed as JSON
  ls(prefix, recursive)  the entries under a prefix: [Entry(key, size, modified)]; a folder is Entry("<key>/", None, None)
  pull(prefix, dest, exclude)   every object under a prefix whose path below it matches no exclude glob, into `dest`
  NotPublished           the store holds no such object (om-publish exit 4): not published yet. a FileNotFoundError, so
                         the callers that took a 403/404 as "not there" still do
  StoreError             anything else (no publisher, no credentials, the network): the build stops. deliberately not an
                         OSError, RuntimeError or ValueError, which the builders catch to skip one collection with a
                         warning: a store that cannot be read is never read as "nothing published", and never a
                         reason to read an older copy from somewhere else

  python -m gazetteer.store get <key> [<dest>]          exit 0, 4 (not published yet) or 1; without <dest> to stdout
  python -m gazetteer.store ls [--recursive] <prefix>   "<key><TAB><size><TAB><modified>" lines, as om-publish prints
  python -m gazetteer.store pull <prefix> <dest> [--exclude GLOB ...] [--workers N]
"""
from __future__ import annotations

import argparse
import fnmatch
import json
import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable, NamedTuple
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parent.parent
#: the public host of the bucket (the om-gazetteer Worker over R2): a URL under it names a key of the store
HOST = "https://storage.oceanmetrics.io/"
#: a location that names an object by its key, e.g. `store:gazetteer` as detect's --published-base
SCHEME = "store:"
#: om-publish.sh's exit code for `get` of a key the store does not hold
NOT_PUBLISHED = 4


class NotPublished(FileNotFoundError):
  """the store holds no object at this key: it is not published (yet)"""


class StoreError(Exception):
  """the store could not be read (not the same as an absent object)"""


class Entry(NamedTuple):
  key: str
  size: int | None
  modified: str | None


def om_publish_path() -> str:
  """the one publisher of the bucket, oceanmetrics/platform scripts/om-publish.sh: OM_PUBLISH (the workflow checks
  platform out and sets it), else a platform checkout beside this repo, else ~/Github/oceanmetrics/platform
  (scripts/om_publish_path.sh is the shell twin)"""
  env = os.environ.get("OM_PUBLISH")
  cands = [Path(env)] if env else [ROOT.parent / "platform" / "scripts" / "om-publish.sh",
                                   Path.home() / "Github" / "oceanmetrics" / "platform" / "scripts" / "om-publish.sh"]
  for c in cands:
    if c.is_file() and os.access(c, os.X_OK):
      return str(c)
  raise StoreError("om-publish.sh not found (set OM_PUBLISH to oceanmetrics/platform scripts/om-publish.sh)")


def key_of(loc: str) -> str | None:
  """the bucket key a location names: a URL on the storage host (`https://storage.oceanmetrics.io/<key>`, query and
  fragment dropped) or `store:<key>`; None for another host, a file:// URL or a path. a trailing slash is kept."""
  loc = str(loc)
  if loc.startswith(SCHEME):
    key = loc[len(SCHEME):]
  elif loc.startswith(HOST):
    key = unquote(loc[len(HOST):].split("#", 1)[0].split("?", 1)[0])
  else:
    return None
  key = key.lstrip("/")
  return key or None


def _run(args: list[str], what: str, run: Callable, publisher: str | None):
  p = publisher or om_publish_path()
  try:
    return p, run([p, *args], capture_output=True, text=True)
  except OSError as e:
    raise StoreError(f"cannot {what}: {p}: {e}") from e


def _why(r) -> str:
  lines = (r.stderr or "").strip().splitlines()[-3:]
  return ": " + " | ".join(lines) if lines else ""


def get(key: str, dest: Path | str | None = None, run: Callable = subprocess.run, publisher: str | None = None):
  """the object `key` as the store holds it now: its bytes, or with `dest` the file written there (returned as a Path).
  raises NotPublished when the store has no such object and StoreError on any other failure."""
  with tempfile.TemporaryDirectory(prefix="om-store-") as tmp:
    # always to a file of our own first: a failed read leaves nothing at `dest`
    got = Path(tmp) / "object"
    p, r = _run(["get", key, str(got)], f"read {key} from the store", run, publisher)
    if r.returncode == NOT_PUBLISHED:
      raise NotPublished(f"not published: {key} ({p} get: exit {NOT_PUBLISHED})")
    if r.returncode != 0 or not got.is_file():
      raise StoreError(f"cannot read {key} from the store: {p} get exited {r.returncode}{_why(r)}")
    if dest is None:
      return got.read_bytes()
    dest = Path(dest)
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    part.write_bytes(got.read_bytes())
    part.replace(dest)
    return dest


def get_json(key: str, **kw):
  return json.loads(get(key, **kw))


def parse_ls(text: str) -> list[Entry]:
  """om-publish `ls` lines: "<key><TAB><size><TAB><modified>", a folder "<key>/<TAB><TAB>"; anything else is an error"""
  out = []
  for line in text.splitlines():
    if not line:
      continue
    f = line.split("\t")
    if len(f) != 3 or not f[0]:
      raise StoreError(f"not an om-publish ls line: {line!r}")
    if f[0].endswith("/"):
      out.append(Entry(f[0], None, None))
    else:
      if not f[1].isdigit():
        raise StoreError(f"not an om-publish ls line (size): {line!r}")
      out.append(Entry(f[0], int(f[1]), f[2] or None))
  return out


def ls(prefix: str, recursive: bool = False, run: Callable = subprocess.run, publisher: str | None = None) -> list[Entry]:
  """the entries directly under `prefix`, or with `recursive` every object under it at any depth; [] when nothing is
  there. raises StoreError when the listing fails."""
  args = ["ls"] + (["--recursive"] if recursive else []) + [prefix]
  p, r = _run(args, f"list {prefix}", run, publisher)
  if r.returncode != 0:
    raise StoreError(f"cannot list {prefix}: {p} ls exited {r.returncode}{_why(r)}")
  return parse_ls(r.stdout or "")


def excluded(rel: str, patterns) -> bool:
  """whether a path below the prefix matches an exclude glob, as the sync of the old bucket's client read its `--exclude`: `*` crosses `/`
  (`stats/*` is everything under stats/, `*/h3/*` every h3 folder at any depth, `*.parquet` every parquet)"""
  return any(fnmatch.fnmatchcase(rel, p) for p in patterns)


def pull(prefix: str, dest: Path | str, exclude=(), workers: int = 8, run: Callable = subprocess.run,
         publisher: str | None = None) -> list[str]:
  """the published tree under `prefix` into `dest`, each object at its path below the prefix, but for those matching an
  `exclude` glob (the data files of a metadata pull). one recursive listing, then one `get` per object. returns the
  keys fetched, sorted. an empty listing is an error (a metadata tree to republish from is never empty), and so is an
  object that is listed and then cannot be read, or whose size is not the listed one."""
  base = prefix.strip("/") + "/"
  dest = Path(dest)
  want = []
  for e in ls(prefix.strip("/"), recursive=True, run=run, publisher=publisher):
    if e.size is None or not e.key.startswith(base):
      raise StoreError(f"cannot pull {prefix}: the listing holds {e.key!r}, not an object under {base}")
    rel = e.key[len(base):]
    if not rel or rel.startswith("/") or ".." in rel.split("/"):
      raise StoreError(f"cannot pull {prefix}: unsafe key {e.key!r}")
    if not excluded(rel, exclude):
      want.append((e, rel))
  if not want:
    raise StoreError(f"cannot pull {prefix}: the store lists nothing to fetch under it")

  def one(item) -> str:
    e, rel = item
    try:
      f = get(e.key, dest / rel, run=run, publisher=publisher)
    except NotPublished as x:
      raise StoreError(f"cannot pull {prefix}: {e.key} is listed but not there ({x})") from x
    if f.stat().st_size != e.size:
      raise StoreError(f"cannot pull {prefix}: {e.key} is {f.stat().st_size} B, listed as {e.size} B")
    return e.key

  with ThreadPoolExecutor(max(1, workers)) as ex:
    return sorted(ex.map(one, want))


def main(argv: list[str] | None = None) -> int:
  ap = argparse.ArgumentParser(prog="python -m gazetteer.store", description="read the published bucket straight from the store")
  sub = ap.add_subparsers(dest="cmd", required=True)
  g = sub.add_parser("get", help="one object to a file, or to stdout; exit 4 when it is not published yet")
  g.add_argument("key", help="the object's key from the bucket root, like gazetteer/versions.json")
  g.add_argument("dest", nargs="?", type=Path, help="the file to write (default: stdout)")
  l = sub.add_parser("ls", help="the entries under a prefix")
  l.add_argument("--recursive", "-r", action="store_true")
  l.add_argument("prefix")
  p = sub.add_parser("pull", help="the objects under a prefix into a folder, but for the excluded ones")
  p.add_argument("prefix", help="like gazetteer")
  p.add_argument("dest", type=Path, help="the local folder, like catalog/pub")
  p.add_argument("--exclude", action="append", default=[], metavar="GLOB",
                 help="leave out the objects whose path below the prefix matches (repeatable; `*` crosses `/`)")
  p.add_argument("--workers", type=int, default=8)
  a = ap.parse_args(argv)
  try:
    if a.cmd == "get":
      out = get(a.key, a.dest)
      if a.dest is None:
        sys.stdout.buffer.write(out)
      else:
        print(f"{a.key} -> {out} ({out.stat().st_size} B, from the store)", file=sys.stderr)
    elif a.cmd == "ls":
      for e in ls(a.prefix, a.recursive):
        print(f"{e.key}\t{'' if e.size is None else e.size}\t{e.modified or ''}")
    else:
      keys = pull(a.prefix, a.dest, a.exclude, a.workers)
      print(f"pulled {len(keys)} objects of {a.prefix.strip('/')}/ from the store into {a.dest}")
  except NotPublished as e:
    print(e, file=sys.stderr)
    return NOT_PUBLISHED
  except StoreError as e:
    print(f"error: {e}", file=sys.stderr)
    return 1
  return 0


if __name__ == "__main__":
  sys.exit(main())

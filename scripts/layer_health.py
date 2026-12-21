#!/usr/bin/env python3
"""ask every layer the apps offer in their layer menus for one small request; write a report; fail when one fails.

the menus are the published index/layers.json (public rows) and the gazetteer catalog's ERDDAP grids; the rules are
gazetteer/health.py. read-only HTTP over the public host, as the apps read it (this is a check of what they see, not a
build: nothing here diffs against or merges into the store, so gazetteer/store.py is not used). stdlib only, so the
workflow runs it with a plain python3.

  python3 scripts/layer_health.py [--base URL] [--out layer_health.json] [--summary FILE] [--timeout 60] [--lock web/package-lock.json]

a grid that a Copernicus Marine tile layer replaces is reported `replaced`, not failed (gazetteer/health.py): the table is
read from the `@oceanmetrics/map` tarball that `--lock` resolves; when it cannot be read the grid fails as before.

exit 0 when every layer answered (or was replaced), 1 when one failed, 2 when a menu could not be read.
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from gazetteer import health  # noqa: E402

MAX_BODY = 1 << 16   # a probe's answer is small; never read more than 64 kB of it
MAX_TARBALL = 8 << 20  # the map package's tarball, read whole (about 0.3 MB)
LOCK = ROOT / "web" / "package-lock.json"


def http_fetch(url: str, headers: dict, timeout: float) -> tuple[int, str, bytes]:
  """(status, content type, at most MAX_BODY bytes of the body); an HTTP error status is returned, not raised."""
  req = urllib.request.Request(url, headers=headers)
  try:
    with urllib.request.urlopen(req, timeout=timeout) as r:
      return r.status, r.headers.get("Content-Type", ""), r.read(MAX_BODY)
  except urllib.error.HTTPError as e:
    return e.code, e.headers.get("Content-Type", "") if e.headers else "", e.read(MAX_BODY)


def get_json(url: str, timeout: float = 60):
  """a menu file (layers.json is about 140 kB, a collection.json a few), read whole; an HTTP error raises (an OSError)."""
  with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": health.UA}), timeout=timeout) as r:
    return json.loads(r.read().decode("utf-8"))


def replacements(lock: Path, timeout: float = 60) -> tuple[dict, str | None]:
  """(the package's GRID_TO_CMEMS, None) or ({}, why it could not be read)."""
  try:
    url = health.map_tarball(json.loads(lock.read_text()))
    if not url:
      return {}, f"{lock.name} names no {health.MAP_PACKAGE}"
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": health.UA}), timeout=timeout) as r:
      return health.grid_replacements(r.read(MAX_TARBALL)), None
  except (OSError, ValueError) as e:
    return {}, f"the replaced grids could not be read: {e}"


def collect(base: str, read_json=None, timeout: float = 60) -> tuple[list, list, list, list]:
  """(probes, skipped, failed results, menu errors): the menus read and turned into probes; an ERDDAP collection.json
  that cannot be read is a failed grid."""
  read_json = read_json or (lambda u: get_json(u, timeout))
  layers_url, catalog_url = health.menu_urls(base)
  probes, skipped, failed, errors = [], [], [], []
  try:
    p, s = health.layer_probes(read_json(layers_url))
    probes += p
    skipped += s
  except (OSError, ValueError) as e:
    errors.append(f"layers.json: {e}")
  try:
    entries = health.grid_entries(read_json(catalog_url))
  except (OSError, ValueError) as e:
    errors.append(f"catalog.json: {e}")
    entries = []

  def one(entry):
    folder, title, href = entry
    try:
      return health.grid_probes(folder, title, read_json(urljoin(catalog_url, href))), None
    except (OSError, ValueError) as e:
      return None, health.Result(id=f"grid:{folder}", menu=health.MENU_GRIDS, kind="griddap", title=title, check="csv",
                                 ok=False, note=f"collection.json: {e}", url=urljoin(catalog_url, href))

  with ThreadPoolExecutor(8) as ex:
    for got, bad in ex.map(one, entries):
      if bad:
        failed.append(bad)
      else:
        probes += got[0]
        skipped += got[1]
  return probes, skipped, failed, errors


def main(argv=None, fetch=http_fetch, read_json=None, now=None, replaced=None) -> int:
  ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--base", default=health.BASE, help="the gazetteer's public root")
  ap.add_argument("--out", default="layer_health.json", help="the report (JSON)")
  ap.add_argument("--summary", help="append the Markdown summary here (the workflow passes $GITHUB_STEP_SUMMARY)")
  ap.add_argument("--timeout", type=float, default=60.0)
  ap.add_argument("--pause", type=float, default=5.0, help="seconds before the one retry")
  ap.add_argument("--lock", type=Path, default=LOCK, help="the places site's package-lock.json (which @oceanmetrics/map it is built with)")
  a = ap.parse_args(argv)
  probes, skipped, failed, errors = collect(a.base, read_json, a.timeout)
  table, why = replaced() if replaced else replacements(a.lock, a.timeout)
  if why:
    print(f"WARNING {why}: a replaced grid is judged as any other", file=sys.stderr)
  results = health.mark_replaced(health.run(probes, fetch, timeout=a.timeout, pause=a.pause) + failed, table)
  generated = now or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
  rep = health.report(results, skipped, generated, a.base, errors)
  Path(a.out).write_text(json.dumps(rep, indent=2, ensure_ascii=False) + "\n")
  md = health.summary_markdown(rep)
  if a.summary:
    with open(a.summary, "a", encoding="utf-8") as f:
      f.write(md)
  c = rep["counts"]
  print(f"{c['ok']} of {c['layers']} layers answered, {c['failed']} failed, {c['replaced']} replaced, {c['skipped']} skipped; wrote {a.out}")
  for r in rep["results"]:
    if not r["ok"]:
      print(f"FAILED {r['id']}: {r['note']}", file=sys.stderr)
  for e in errors:
    print(f"ERROR {e}", file=sys.stderr)
  return 2 if errors else 0 if rep["ok"] else 1


if __name__ == "__main__":
  sys.exit(main())

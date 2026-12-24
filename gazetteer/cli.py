"""command line: build | restac | repack | detect | check."""
from __future__ import annotations

import argparse
import json
import logging
import sys
from pathlib import Path

from .config import load_all
from .pipeline import build_layer, detect_all, held, next_version, repack_layer, restac_layer
from .validate import check_parquet, check_pmtiles

ROOT = Path(__file__).resolve().parent.parent  # the repo root
PUBLISHED = "https://storage.oceanmetrics.io/gazetteer"


def main(argv: list[str] | None = None) -> int:
  ap = argparse.ArgumentParser(prog="build_gazetteer", description=__doc__)
  sub = ap.add_subparsers(dest="cmd", required=True)
  for name in ("build", "restac", "repack", "detect", "check", "next-version"):
    p = sub.add_parser(name)
    p.add_argument("--slug", action="append", help="only this collection (repeatable); default every one")
    p.add_argument("--sources", type=Path, default=ROOT / "sources")
    p.add_argument("--staging", type=Path, default=ROOT / "catalog" / "staging")
    if name == "restac":
      p.add_argument("--version", help="a new collection version for a metadata-only republish (rows unchanged)")
    if name == "build":
      p.add_argument("--cache", type=Path, default=ROOT / "cache")
      p.add_argument("--version", help="release version written into every row (default: the config's)")
      p.add_argument("--delay", type=float, default=0.5, help="seconds between page requests")
      p.add_argument("--rebuild-geometry", nargs="*", metavar="CODE",
                     help="for a collection that carries the geometry of an unchanged source file byte for byte "
                          "(noaa_sanctuaries): build these places from their file anyway, e.g. FKNMS; with no code, "
                          "every place. statistics cached for a rebuilt place are computed again")
    if name in ("build", "detect", "next-version"):
      p.add_argument("--published-base", default=PUBLISHED,
                     help="the published catalog: its URL (read over https), or store:gazetteer for the store itself "
                          "through om-publish.sh (what the sync workflow passes: the read it diffs against, and where "
                          "a build reads the geometry it carries)")
    if name == "detect":
      p.add_argument("--json-out", type=Path, help="write [{slug, changed, reason}] here (`held` on a collection with "
                                                   "`rebuild: on_request` that changed and that --slug does not name)")
  a = ap.parse_args(argv)
  logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
  cfgs = load_all(a.sources)
  slugs = a.slug or list(cfgs)
  unknown = [s for s in slugs if s not in cfgs]
  if unknown:
    ap.error(f"unknown slug(s) {unknown}; have {list(cfgs)}")
  if a.cmd == "build":
    rebuild = None if a.rebuild_geometry is None else (a.rebuild_geometry or ["*"])
    for slug in slugs:
      print(json.dumps(build_layer(cfgs[slug], a.staging, a.cache, a.version, a.delay, a.published_base, rebuild)))
    return 0
  if a.cmd == "restac":
    for slug in slugs:
      print(json.dumps(restac_layer(cfgs[slug], a.staging, a.version)))
    return 0
  if a.cmd == "repack":
    for slug in slugs:
      print(json.dumps(repack_layer(cfgs[slug], a.staging)))
    return 0
  if a.cmd == "detect":
    named = set(a.slug or [])
    res = [held(r, cfgs[r["slug"]], r["slug"] in named) for r in detect_all([cfgs[s] for s in slugs], a.published_base)]
    for r in res:
      print(json.dumps(r))
    if a.json_out:
      a.json_out.write_text(json.dumps(res, indent=2))
    return 0
  if a.cmd == "next-version":
    for slug in slugs:
      print(next_version(cfgs[slug], a.published_base))
    return 0
  bad = 0
  for slug in slugs:
    d = a.staging / slug
    if not (d / "places.parquet").exists() and not (d / "places.pmtiles").exists():
      # nothing staged for this collection: fine for a bare checkout, an error when it was asked for by name
      print(slug, f"not built (no {d}); run `uv run build.py build --slug {slug}`")
      bad += bool(a.slug)
      continue
    tiles_problems = [] if cfgs[slug].get("display") else check_pmtiles(d / "places.pmtiles", slug)   # `display`: no PMTiles of its own
    problems = check_parquet(d / "places.parquet", cfgs[slug]) + tiles_problems
    print(slug, "OK" if not problems else problems)
    bad += bool(problems)
  return 1 if bad else 0


if __name__ == "__main__":
  sys.exit(main())

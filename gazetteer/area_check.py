"""the monthly area check of a collection built from a page of zips (`onms_gis_page`: noaa_sanctuaries), run by
.github/workflows/area-check.yml: NOAA ONMS's GIS data page as it is now, against the published collection, site by site.

  - **the page and the table** (`page_changes`): a zip the page links that the config's `sites` does not list (a new
    sanctuary, a replaced file name), or a site whose zip the page no longer links, needs a person: an issue.
  - **byte hash first** (`classify`): a zip whose sha-256 is the one its published row records (provenance.json
    `files[].sha256`) is unchanged, and nothing else of it is read.
  - **then the area**: a zip that changed is read as the build reads it (its geographic shapefile, every polygon unioned:
    `onms.zip_boundary`) and its area on the WGS 84 spheroid (`geom.area_km2`) compared with the area of the file the
    published row was built from (`source_area_km2` for a simplified row, else `area_km2`). more than 1 % apart
    (`THRESHOLD`) is a change of the boundary: an issue naming the site, the old and the new area. 1 % or less is a note
    (NOAA exported the file again, a vertex moved): nothing is rebuilt, so the place keeps its geometry and its statistics.
  - a site of the table that the published collection does not have yet (added by hand) needs a rebuild: an issue.

nothing is written to the store or to the repository. the collection's YAML says `rebuild: on_request`, so the weekly
sync does not rebuild it by itself either (it reports the change as held): a boundary change is rebuilt by a run of
sync.yml that names the slug, after a person has read the issue.

  python -m gazetteer.area_check [--slug noaa_sanctuaries] [--published-base store:gazetteer] [--json-out r.json]
         [--summary FILE] [--issue DIR] [--github-output FILE]
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
THRESHOLD = 0.01                 # a change of area of more than 1 % is a change of the boundary
PCT = f"{100 * THRESHOLD:g} %"   # the threshold in words
SLUG = "noaa_sanctuaries"
#: what each verdict asks of a person: nothing, a note, an issue
NEEDS = {"unchanged": "nothing", "minor": "note", "boundary": "issue", "unpublished": "issue", "unlisted": "issue",
         "missing": "issue"}
WORDS = {"unchanged": "unchanged", "minor": "file changed, area within 1 %", "boundary": "boundary changed",
         "unpublished": "not in the published collection", "unlisted": "a zip the table does not list",
         "missing": "the page no longer links its zip"}


# the rules ----
def published_area(rec: dict) -> float:
  """the area of the file a published row was built from: `source_area_km2` when the row was simplified (its own area is
  the simplified one), else `area_km2`."""
  return float(rec["source_area_km2"] if rec.get("source_area_km2") is not None else rec["area_km2"])


def classify(code: str, prev: dict | None, sha256: str, area_km2: float | None = None,
             threshold: float = THRESHOLD) -> dict:
  """the verdict for one site whose zip on the page has `sha256` (and, when that differs from the published one,
  `area_km2`, read from it). `prev` is the site's published file record (provenance `files[]`), None when the published
  collection has no such site. a change of more than `threshold` of the published area is `boundary`; exactly
  `threshold` is not."""
  out = {"code": code, "old_sha256": prev and prev.get("sha256"), "new_sha256": sha256,
         "old_area_km2": None if prev is None else published_area(prev), "new_area_km2": area_km2, "change_pct": None}
  if prev is None:
    return {**out, "verdict": "unpublished"}
  if prev.get("sha256") == sha256:
    return {**out, "verdict": "unchanged", "new_area_km2": None}
  if area_km2 is None:
    raise ValueError(f"{code}: the zip changed (sha256 {sha256[:12]}...), so its area is needed")
  old = out["old_area_km2"]
  change = (area_km2 - old) / old
  return {**out, "change_pct": round(100 * change, 3), "verdict": "boundary" if abs(change) > threshold else "minor"}


def page_changes(links: list[str], sites: dict) -> list[dict]:
  """what the page and the table disagree on, as verdicts: a zip linked that `sites` does not list (`unlisted`), a site
  whose zip is not linked (`missing`). [] when they agree (onms.match_sites would pass)."""
  from .onms import file_name
  linked = {file_name(u): u for u in links}
  out = [{"code": None, "file": f, "url": u, "verdict": "unlisted"} for f, u in linked.items() if f not in sites]
  out += [{"code": s["code"], "file": f, "url": None, "verdict": "missing"} for f, s in sites.items() if f not in linked]
  return out


def status(results: list[dict]) -> str:
  """the run's outcome: `issue` when any site needs one, else `note` when any changed within the threshold, else
  `unchanged`."""
  needs = {NEEDS[r["verdict"]] for r in results}
  return "issue" if "issue" in needs else "note" if "note" in needs else "unchanged"


def _km2(v) -> str:
  return "" if v is None else f"{v:,.3f}"


def report_markdown(results: list[dict], slug: str = SLUG, page: str = "", base: str = "") -> str:
  """the job summary: one line of outcome, then one row per site (and per disagreement of the page and the table)."""
  st = status(results)
  head = {"unchanged": f"Every zip on NOAA's page is the file the published `{slug}` was built from: nothing to do.",
          "note": f"Some zips on NOAA's page changed, each within {PCT} of the published area: noted, nothing "
                  f"rebuilt.",
          "issue": f"A boundary on NOAA's page changed (more than {PCT} of its area) or the page and the table "
                   f"disagree: `{slug}` needs a person."}[st]
  lines = [f"## Area check: `{slug}`", "", head, ""]
  if page:
    lines += [f"Page: {page}  ", f"Published: {base}", ""]
  lines += ["| site | file | verdict | published km² | now km² | change |", "|---|---|---|---:|---:|---:|"]
  for r in results:
    pct = "" if r.get("change_pct") is None else f"{r['change_pct']:+.3f} %"
    lines.append(f"| {r.get('code') or ''} | {r.get('file') or ''} | {WORDS[r['verdict']]} | {_km2(r.get('old_area_km2'))} "
                 f"| {_km2(r.get('new_area_km2'))} | {pct} |")
  return "\n".join(lines) + "\n"


def issue_text(results: list[dict], slug: str = SLUG, page: str = "") -> tuple[str, str] | None:
  """(title, body) of the issue for the sites that need one; None when none does. the title names the sites, so a later
  run with the same finding finds the open issue and comments instead of opening another."""
  hits = [r for r in results if NEEDS[r["verdict"]] == "issue"]
  if not hits:
    return None
  names = ", ".join(sorted({r.get("code") or r.get("file") for r in hits}))
  title = f"Area check: {slug} boundary change on NOAA's page ({names})"
  rows = []
  for r in hits:
    what = WORDS[r["verdict"]]
    if r["verdict"] == "boundary":
      what += f": {_km2(r['old_area_km2'])} km² published, {_km2(r['new_area_km2'])} km² now ({r['change_pct']:+.2f} %)"
    rows.append(f"- **{r.get('code') or r.get('file')}** (`{r.get('file') or ''}`): {what}" + (f" <{r['url']}>" if r.get("url") else ""))
  body = "\n".join([
    f"The monthly area check (`.github/workflows/area-check.yml`, `gazetteer/area_check.py`) found on NOAA ONMS's GIS data "
    f"page{f' ({page})' if page else ''}:", "", *rows, "",
    "What to do:",
    f"- a boundary change: look at the file, then rebuild the collection through the gazetteer build path: run "
    f"`sync.yml` with `slug: {slug}` (`gh workflow run sync.yml -f slug={slug}`). only the changed sites are built "
    f"from their files; the others keep their geometry byte for byte. the statistics of a rebuilt place are computed "
    f"again on its new outline.",
    f"- a zip the table does not list, or a site with no link: edit `sites` in `sources/noaa/sanctuaries.yml` (a new "
    f"sanctuary with `expected_count`, a replaced file name), then rebuild as above.",
    "", "Nothing was written to the store or to this repository by the check."])
  return title, body + "\n"


# reading the page and the zips ----
def check(cfg: dict, published_base: str, cache_dir: Path, s=None) -> dict:
  """the check of one `onms_gis_page` collection: {slug, page, published_version, results}. downloads every zip the
  page links for a site of the table (the sha-256 is of the bytes), reads the shapefile of the ones that changed."""
  from . import fetch
  from .geom import area_km2
  from .onms import file_name, fresh_zip, page_links, sha256_file, zip_boundary
  from .pipeline import published_json
  src = next(x for x in cfg["sources"] if x["kind"] == "onms_gis_page")
  s = s or fetch.session()
  prov = published_json(published_base, f"{cfg['slug']}/provenance.json", s)
  files = (prov or {}).get("sources", [{}])[0].get("files") or []
  by_code = {f["code"]: f for f in files}
  links = page_links(s, src)
  linked = {file_name(u): u for u in links}
  results = []
  for fname, site in src["sites"].items():
    url = linked.get(fname)
    if url is None:
      continue                                   # page_changes says it
    code = site["code"]
    zip_path = fresh_zip(url, cache_dir / "zip" / code, fetch.head_info(url, s), s)
    sha = sha256_file(zip_path)
    prev = by_code.get(code)
    area = None
    if prev is None or prev.get("sha256") != sha:
      geom, _ = zip_boundary(zip_path, cache_dir / "shp" / code)
      area = round(area_km2(geom), 3)
    results.append({**classify(code, prev, sha, area), "file": fname, "url": url})
  results += page_changes(links, src["sites"])
  return {"slug": cfg["slug"], "page": src["url"], "published_version": (prov or {}).get("version"), "results": results}


def main(argv: list[str] | None = None) -> int:
  from .config import load_all
  ap = argparse.ArgumentParser(prog="python -m gazetteer.area_check", description=__doc__,
                               formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--slug", default=SLUG)
  ap.add_argument("--sources", type=Path, default=ROOT / "sources")
  ap.add_argument("--published-base", default="https://storage.oceanmetrics.io/gazetteer",
                  help="the published catalog: its URL, or store:gazetteer for the store itself (the workflow)")
  ap.add_argument("--cache", type=Path, default=ROOT / "cache" / "area_check")
  ap.add_argument("--json-out", type=Path, help="the full result as JSON")
  ap.add_argument("--summary", type=Path, help="append the markdown report here (e.g. $GITHUB_STEP_SUMMARY)")
  ap.add_argument("--issue", type=Path, help="DIR: write title.txt and body.md here when the result needs an issue")
  ap.add_argument("--github-output", type=Path, help="append status=<unchanged|note|issue> here ($GITHUB_OUTPUT)")
  a = ap.parse_args(argv)
  cfg = load_all(a.sources)[a.slug]
  res = check(cfg, a.published_base, a.cache)
  st = status(res["results"])
  md = report_markdown(res["results"], a.slug, res["page"], f"{a.published_base} ({res['published_version']})")
  print(md)
  for r in res["results"]:
    if r["verdict"] == "minor":
      print(f"::notice::{r['code']}: {r['file']} changed, area {r['old_area_km2']} -> {r['new_area_km2']} km² "
            f"({r['change_pct']:+.3f} %, within {PCT}): not rebuilt")
  if a.json_out:
    a.json_out.write_text(json.dumps({**res, "status": st}, indent=2) + "\n")
  if a.summary:
    with open(a.summary, "a", encoding="utf-8") as fh:
      fh.write(md)
  issue = issue_text(res["results"], a.slug, res["page"])
  if a.issue and issue:
    a.issue.mkdir(parents=True, exist_ok=True)
    (a.issue / "title.txt").write_text(issue[0] + "\n")
    (a.issue / "body.md").write_text(issue[1])
  if a.github_output:
    with open(a.github_output, "a", encoding="utf-8") as fh:
      fh.write(f"status={st}\n")
  return 0


if __name__ == "__main__":
  sys.exit(main())

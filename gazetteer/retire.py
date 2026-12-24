"""retire a collection of the gazetteer: its places leave every list a person sees, its files stay in the store.

two ways, by what is retired:

  - **superseded** (`sources/retired.yml`: places, 2026-12-21, superseded by noaa_sanctuaries): the collection is left out
    of the place index (search, "also in", the one-series files) and of layers.json (layer menus, pickers, collection
    lists) by their builders (`drop_retired`), so the apps read an old id or slug as its successor's
    (`@oceanmetrics/places/alias`: a slug the manifest no longer lists, an id the index no longer holds). the root
    catalog.json keeps its child link, since every file stays published: its collection.json is marked `deprecated: true`
    with a `successor-version` link (STAC versioning indicators) and its README opens with a notice naming the successor
    (`mark_retired`, `readme_notice`). `python -m gazetteer.retire mark` writes the two marked files for the sync to
    upload, and nothing once they are marked.
  - **unlinked** (`unlink_collection`, by hand): the child link leaves the root catalog.json and the entry versions.json,
    e.g. protectedseas_navigator, split into six layers (2026-10-20). its files stay in the bucket too.

no file of a retired collection is ever deleted here (the `NMS:` statistics Items of the sanctuaries are read for the
units that have no `ONMS:` twin yet).

  python -m gazetteer.retire mark --published-base store:gazetteer --out DIR    # DIR/<slug>/{collection.json,README.md}
  python -m gazetteer.retire unlink <pub_dir> <slug> [<slug> ...]              # edits <pub_dir>/catalog.json, versions.json
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sys
from pathlib import Path
from typing import Callable, Iterable, TypeVar

import yaml

ROOT = Path(__file__).resolve().parent.parent
RETIRED_FILE = ROOT / "sources" / "retired.yml"
VERSION_EXT = "https://stac-extensions.github.io/version/v1.2.0/schema.json"
KEYS = {"successor", "retired", "note"}
SLUG = re.compile(r"^[a-z][a-z0-9_]*$")
#: the first line of the notice `readme_notice` puts at the top of a retired collection's README (how a marked one is known)
NOTICE_LEAD = "> **Retired"

T = TypeVar("T")


# the list ----
def retired_problems(doc) -> list[str]:
  """every problem of sources/retired.yml: a mapping slug -> {successor, retired (an ISO date), note}; a successor that is
  itself retired, or the slug itself, is a problem too (an old link must land on a live collection in one step)."""
  if not isinstance(doc, dict):
    return ["the file must map each retired slug to {successor, retired, note}"]
  errs = []
  for slug, info in doc.items():
    if not isinstance(slug, str) or not SLUG.fullmatch(slug):
      errs.append(f"{slug!r}: not a collection slug")
      continue
    if not isinstance(info, dict):
      errs.append(f"{slug}: needs {{successor, retired, note}}")
      continue
    errs += [f"{slug}: unknown key {k!r} ({', '.join(sorted(KEYS))})" for k in info if k not in KEYS]
    succ = info.get("successor")
    if not (isinstance(succ, str) and SLUG.fullmatch(succ)):
      errs.append(f"{slug}: successor must be the slug of the collection that replaces it")
    elif succ == slug or succ in doc:
      errs.append(f"{slug}: successor {succ} is retired itself (or is {slug})")
    if not isinstance(info.get("retired"), dt.date) or isinstance(info.get("retired"), dt.datetime):
      errs.append(f"{slug}: retired must be the date it was retired (YYYY-MM-DD, unquoted)")
    if not (isinstance(info.get("note"), str) and info["note"].strip()):
      errs.append(f"{slug}: note must say what replaced it, in a sentence")
  return errs


def load_retired(path: str | Path = RETIRED_FILE) -> dict[str, dict]:
  """sources/retired.yml as {slug: {successor, retired (ISO date string), note}}; {} when the file is absent; raises on a
  bad file, naming every problem."""
  p = Path(path)
  if not p.exists():
    return {}
  doc = yaml.safe_load(p.read_text(encoding="utf-8")) or {}
  errs = retired_problems(doc)
  if errs:
    raise ValueError(f"{p.name}: " + "; ".join(errs))
  return {s: {"successor": i["successor"], "retired": i["retired"].isoformat(), "note": " ".join(i["note"].split())}
          for s, i in doc.items()}


def drop_retired(items: Iterable[T], slug_of: Callable[[T], str], retired: dict | set) -> list[T]:
  """the items whose collection is not retired (`slug_of` names it): a layers.json row, an index source."""
  return [x for x in items if slug_of(x) not in retired]


# marking a superseded collection ----
def mark_retired(coll: dict, slug: str, info: dict) -> dict:
  """the collection.json of a retired collection: `deprecated: true` (STAC versioning indicators extension), one
  `successor-version` link to the successor's collection.json, and `gazetteer:retired` {date, successor, note}; every
  other key and link as it was. marking a marked document gives the same document."""
  succ = info["successor"]
  ext = list(coll.get("stac_extensions") or [])
  if VERSION_EXT not in ext:
    ext.append(VERSION_EXT)
  link = {"rel": "successor-version", "href": f"../{succ}/collection.json", "type": "application/json",
          "title": f"{succ}: the collection that replaces {slug}"}
  links = [l for l in coll.get("links") or [] if l.get("rel") != "successor-version"] + [link]
  return {**coll, "stac_extensions": ext, "deprecated": True, "links": links,
          "gazetteer:retired": {"date": info["retired"], "successor": succ, "note": info["note"]}}


def readme_notice(text: str, slug: str, info: dict) -> str:
  """the README of a retired collection: a notice naming its successor on top, the README as it was below. a README
  that has the notice already is returned as it is."""
  if text.startswith(NOTICE_LEAD):
    return text
  succ = info["successor"]
  notice = (f"{NOTICE_LEAD} on {info['retired']}.** `{slug}` is superseded by "
            f"[`{succ}`](../{succ}/README.md): {info['note']} Its places are no longer in the place index or in "
            f"layers.json; its files stay here, so links to them keep working, and the apps read an old id or slug as "
            f"the place it always meant.\n\n")
  return notice + text


def marked_files(slug: str, info: dict, coll: dict | None, readme: str | None) -> dict[str, str]:
  """{file name: new text} of what must change for `slug` to be marked: collection.json and README.md, each only when
  it is published and not marked yet. {} once both are."""
  out = {}
  if coll is not None:
    new = mark_retired(coll, slug, info)
    if new != coll:
      out["collection.json"] = json.dumps(new, indent=2, ensure_ascii=False) + "\n"
  if readme is not None:
    new = readme_notice(readme, slug, info)
    if new != readme:
      out["README.md"] = new
  return out


# unlinking (by hand) ----
def unlink_collection(catalog: dict, versions: dict, slug: str) -> tuple[dict, dict]:
  """(catalog, versions) without `slug`: its rel=child link (href ./<slug>/collection.json) and its versions entry.
  raises KeyError when the catalog has no such child (a typo must not pass silently)."""
  href = f"./{slug}/collection.json"
  links = [l for l in catalog.get("links", []) if not (l.get("rel") == "child" and l.get("href") == href)]
  if len(links) == len(catalog.get("links", [])):
    raise KeyError(f"{slug}: no child link {href} in the catalog")
  cols = {k: v for k, v in (versions.get("collections") or {}).items() if k != slug}
  return {**catalog, "links": links}, {**versions, "collections": cols}


# command line ----
def _read_published(base: str, rel: str, dest: Path) -> str | None:
  from .pipeline import published_file      # the store (store:gazetteer) or the catalog's URL; None = not published
  path = published_file(base, rel, dest)
  return None if path is None else Path(path).read_text(encoding="utf-8")


def mark_main(a) -> int:
  retired = load_retired(a.retired)
  out = Path(a.out)
  for slug, info in retired.items():
    tmp = out / ".published" / slug
    tmp.mkdir(parents=True, exist_ok=True)
    coll_text = _read_published(a.published_base, f"{slug}/collection.json", tmp / "collection.json")
    readme = _read_published(a.published_base, f"{slug}/README.md", tmp / "README.md")
    files = marked_files(slug, info, json.loads(coll_text) if coll_text else None, readme)
    for name, text in files.items():
      (out / slug).mkdir(parents=True, exist_ok=True)
      (out / slug / name).write_text(text, encoding="utf-8")
    state = "not published" if coll_text is None else (", ".join(sorted(files)) + " to upload") if files else "marked already"
    print(f"retired {slug} (successor {info['successor']}, {info['retired']}): {state}")
  return 0


def unlink_main(pub: Path, slugs: list[str]) -> int:
  cat = json.loads((pub / "catalog.json").read_text())
  ver = json.loads((pub / "versions.json").read_text())
  for s in slugs:
    cat, ver = unlink_collection(cat, ver, s)
    print(f"retired {s} from catalog.json and versions.json (files left in place)")
  (pub / "catalog.json").write_text(json.dumps(cat, indent=2) + "\n")
  (pub / "versions.json").write_text(json.dumps(ver, indent=2) + "\n")
  return 0


def main(argv: list[str]) -> int:
  if argv and argv[0] not in ("mark", "unlink", "-h", "--help"):
    argv = ["unlink", *argv]                  # the earlier form: <pub_dir> <slug> ...
  ap = argparse.ArgumentParser(prog="python -m gazetteer.retire", description=__doc__,
                               formatter_class=argparse.RawDescriptionHelpFormatter)
  sub = ap.add_subparsers(dest="cmd", required=True)
  m = sub.add_parser("mark", help="write the marked collection.json and README.md of each retired collection")
  m.add_argument("--published-base", default="https://storage.oceanmetrics.io/gazetteer",
                 help="the published catalog: its URL, or store:gazetteer for the store itself (the sync)")
  m.add_argument("--out", required=True, help="DIR: DIR/<slug>/ gets the files to upload, nothing when marked already")
  m.add_argument("--retired", default=str(RETIRED_FILE))
  u = sub.add_parser("unlink", help="drop collections from <pub_dir>/catalog.json and versions.json")
  u.add_argument("pub", type=Path)
  u.add_argument("slugs", nargs="+")
  a = ap.parse_args(argv)
  return mark_main(a) if a.cmd == "mark" else unlink_main(a.pub, a.slugs)


if __name__ == "__main__":
  sys.exit(main(sys.argv[1:]))

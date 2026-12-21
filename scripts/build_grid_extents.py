#!/usr/bin/env python3
"""measure where each variable of the gazetteer's ERDDAP grids has data: index/grid_extents.json (rules in
gazetteer/grid_extent.py), so an app can leave out of a place's "Layer under the map" a variable with no data there (sea
ice for a tropical place).

the grids are the catalog's `erddap/<id>/collection.json` children (the list the apps offer), read like the other
builders read the published catalog (from the store, gazetteer/store.py); each grid is read on its own ERDDAP
(`erddap:base_url`, public HTTP). a grid that does not answer keeps its entry of the published grid_extents.json (from
the store), marked `stale` with the error; a grid never measured is listed with its error and no variables.

  uv run scripts/build_grid_extents.py [--out catalog/staging/index/grid_extents.json] [--base URL] [--no-previous]

file: {generated, method, target_deg, samples, grids: {<collection folder id>: {title, dataset_id, measured, times,
variables: {<variable>: {bands: [[west, south, east, north], ...]}}, stale, error}}}
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urljoin

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from gazetteer import grid_extent as ge  # noqa: E402
from gazetteer import store  # noqa: E402
from gazetteer.health import grid_entries  # noqa: E402

BASE = "https://storage.oceanmetrics.io/gazetteer/"
KEY = "gazetteer/index/grid_extents.json"
UA = "oceanmetrics-places/grid-extents"
METHOD = ("each variable's cells with a value, read every ~{deg} degrees at {n} times a quarter-year apart back from the "
          "grid's last step, cut into latitude bands; a place box meeting no band has no data of that variable "
          "(gazetteer/grid_extent.py)")


def get_json(url: str, timeout: int = 60):
  """a published JSON file: from the store for a storage-host URL (as build_layers_json.py reads), else over https."""
  key = store.key_of(url)
  if key is not None:
    return store.get_json(key)
  with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
    return json.load(r)


def erddap_text(url: str, timeout: int = 300) -> str:
  """an ERDDAP answer as text; an HTTP error raises ValueError with ERDDAP's message."""
  try:
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
      return r.read().decode("utf-8", "replace")
  except urllib.error.HTTPError as e:
    body = e.read().decode("utf-8", "replace")
    msg = next((ln.split('"')[1] for ln in body.splitlines() if 'message="' in ln), "")
    raise ValueError(f"HTTP {e.code}" + (f": {msg}" if msg else "")) from None


def measure(folder: str, title: str, coll: dict, read=erddap_text, now: str = "") -> dict:
  """one grid's entry: the bands of every variable over the times that answered; `error` when none did."""
  plan = ge.grid_plan(coll)
  entry = {"title": title, "dataset_id": (coll.get("erddap:dataset_id") or folder), "measured": None, "times": [],
           "variables": {}, "stale": False, "error": None}
  if plan is None:
    return {**entry, "error": "not a grid with a server, latitude and longitude steps to read"}
  got, errs = [], []
  for when in ge.time_selectors():
    url = ge.coverage_url(plan["base_url"], plan["dataset_id"] or folder, plan["variables"], plan["dims"], plan["strides"], when)
    try:
      cells, t = ge.cells_with_data(read(url), plan["variables"])
    except (OSError, ValueError) as e:
      errs.append(f"{when}: {e}")
      continue
    got.append(cells)
    entry["times"].append(t)
  if not got:
    return {**entry, "error": "; ".join(dict.fromkeys(e.split(": ", 1)[1] for e in errs))}
  return {**entry, "measured": now, "variables": ge.variable_bands(ge.merge(got), plan["deg"]),
          "error": "; ".join(errs) or None}


def carry(entry: dict, previous: dict | None) -> dict:
  """a grid that did not answer keeps what was measured before (`stale`, with today's error)."""
  if entry["variables"] or not previous or not previous.get("variables"):
    return entry
  return {**previous, "stale": True, "error": entry["error"]}


def build(base: str = BASE, fetch=get_json, read=erddap_text, previous: dict | None = None, now: str | None = None,
          workers: int = 4) -> dict:
  """the file: every grid of the catalog measured (`workers` grids at a time, each grid's times one after another, so
  no one ERDDAP is asked for more than `workers` reads at once), in the catalog's order."""
  now = now or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
  cat_url = urljoin(base, "catalog.json")

  def one(entry):
    folder, title, href = entry
    t0 = time.monotonic()
    try:
      coll = fetch(urljoin(cat_url, href))
    except (OSError, ValueError) as e:            # store.NotPublished is a FileNotFoundError: listed, not published
      got = {"title": title, "dataset_id": folder, "measured": None, "times": [], "variables": {}, "stale": False,
             "error": f"collection.json: {e}"}
    else:
      if (coll.get("erddap:protocol") or "griddap") != "griddap":
        return folder, None                       # a tabledap collection is in no grid menu
      got = measure(folder, title, coll, read, now)
    print(f"{folder}: {len(got['times'])} time(s) in {time.monotonic() - t0:.0f} s"
          + (f"; {got['error']}" if got["error"] else ""), file=sys.stderr)
    return folder, carry(got, ((previous or {}).get("grids") or {}).get(folder))

  with ThreadPoolExecutor(workers) as ex:
    grids = {k: v for k, v in ex.map(one, grid_entries(fetch(cat_url))) if v is not None}
  return {"generated": now, "method": METHOD.format(deg=ge.TARGET_DEG, n=ge.SAMPLES), "target_deg": ge.TARGET_DEG,
          "samples": ge.SAMPLES, "grids": grids}


def published(key: str = KEY) -> dict | None:
  try:
    return store.get_json(key)
  except store.NotPublished:
    return None


def main(argv=None, fetch=None, read=None) -> int:
  ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--out", default=str(ROOT / "catalog" / "staging" / "index" / "grid_extents.json"))
  ap.add_argument("--base", default=BASE, help="the gazetteer's root (its catalog.json lists the grids)")
  ap.add_argument("--no-previous", action="store_true", help="do not keep the published entries of grids that fail")
  a = ap.parse_args(argv)
  doc = build(a.base, fetch or get_json, read or erddap_text, previous=None if a.no_previous else published())
  out = Path(a.out)
  out.parent.mkdir(parents=True, exist_ok=True)
  out.write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")
  g = doc["grids"].values()
  print(f"wrote {out}: {len(doc['grids'])} grids, {sum(1 for e in g if e['variables'] and not e['stale'])} measured, "
        f"{sum(1 for e in g if e['stale'])} kept from before, {sum(1 for e in g if not e['variables'])} without bands")
  for k, e in doc["grids"].items():
    if e["error"]:
      print(f"warning: {k}: {e['error']}", file=sys.stderr)
  return 0


if __name__ == "__main__":
  sys.exit(main())

"""layer health: one small request to every layer the apps offer in their layer menus, and a report of what answered.

the menus are read from what the apps read, never from a list typed here:

- **the places layers** (the places site's Layers list, the atlas's gazetteer layers): the rows of the published
  `index/layers.json` with `access: public` (an unlisted row is in no menu). a `vector` row is asked for the 127-byte
  header of its PMTiles (a Range request; it must say `PMTiles` version 3); a `raster` row for one tile of its publisher's
  tile source (the tile at its minzoom holding its bbox centre; an image must come back); a `derived` row is drawn by its
  `display.via` layer's PMTiles, so it answers as that layer does.
- **the grids under the map** (the places site's "Layer under the map", the indicators Map's layer): the gazetteer
  catalog's `erddap/<id>/collection.json` children (web/src/lib/map/gridLayer.ts `erddapEntries`), griddap only (a tabledap
  collection is in no grid menu). each is asked, on its own ERDDAP (`erddap:base_url`, `erddap:dataset_id`), for one cell
  of every data variable at the last time step (`var[last][0][0]`, `[last]` on the time axis and `[0]` on every other,
  in the variable's own dimension order) as CSV; the header must name every variable. a collection.json that cannot be
  read fails the grid.

a request that times out, or answers 429 or 5xx, is tried once more after a pause. read-only HTTP, no credentials.
scripts/layer_health.py runs it (.github/workflows/layer-health.yml, daily); a failed layer fails the job.

**a replaced grid is not a failure.** the apps open a grid that a Copernicus Marine tile layer replaces as that layer
(`@oceanmetrics/map` `GRID_TO_CMEMS`, 0.4.0: the ten `cmems_*` grids USF IMaRS's ERDDAP re-served until it removed them).
the table is read from the package the places site is built with (the tarball `web/package-lock.json` resolves, its
`dist/cmemsCatalog.js`), never typed here; a grid that fails and whose every variable is in it is reported `replaced`
(ok, counted apart) with the tile keys, and its server's answer kept in the note.
"""
from __future__ import annotations

import io
import math
import re
import tarfile
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict, dataclass, field
from typing import Callable
from urllib.parse import quote, urljoin

BASE = "https://storage.oceanmetrics.io/gazetteer/"
UA = "oceanmetrics-places/layer-health"
PMTILES_HEADER = 127                 # bytes of a PMTiles v3 header
MENU_LAYERS = "places layers"        # layers.json
MENU_GRIDS = "layer under the map"   # the gazetteer's ERDDAP grids
ERDDAP_CHILD = re.compile(r"^(?:\./)?erddap/([^/]+)/collection\.json$")
MAP_PACKAGE = "node_modules/@oceanmetrics/map"   # in web/package-lock.json
GRID_TO_CMEMS = re.compile(r'"(grid:[\w.-]+:[\w.-]+)"\s*:\s*"(cmems:[\w.-]+:[\w.-]+)"')
GRID_TABLE = re.compile(r"GRID_TO_CMEMS\b[^=\n]*=\s*\{([^}]*)\}")   # the table's object literal
RETRY_STATUS = {429, 500, 502, 503, 504}

# fetch(url, headers, timeout) -> (status, content_type, body). raises OSError (urllib's errors are OSErrors) when no
# answer came; an HTTP error status is an answer, not a raise
Fetch = Callable[[str, dict, float], tuple[int, str, bytes]]


@dataclass
class Probe:
  """one request standing for one menu entry."""
  id: str                      # layer:<slug> | grid:<collection folder id>
  menu: str
  kind: str                    # vector | raster | derived | griddap
  title: str
  check: str                   # pmtiles | tile | csv | via
  url: str | None = None
  headers: dict = field(default_factory=dict)
  via: str | None = None       # derived: the probe it answers as
  variables: list[str] = field(default_factory=list)


@dataclass
class Result:
  id: str
  menu: str
  kind: str
  title: str
  check: str
  ok: bool
  note: str
  url: str | None = None
  http: int | None = None
  ms: int | None = None
  variables: list[str] = field(default_factory=list)
  replaced: list[str] | None = None   # the tile keys that draw a replaced grid's variables


# the menus ----
def layer_probes(manifest: dict) -> tuple[list[Probe], list[dict]]:
  """(probes, skipped) for the rows of layers.json: an unlisted row is skipped (no menu lists it)."""
  probes, skipped = [], []
  for r in manifest.get("layers") or []:
    slug, title, kind = r.get("slug"), r.get("title") or r.get("slug"), r.get("kind") or "vector"
    pid = f"layer:{slug}"
    if (r.get("access") or "public") != "public":
      skipped.append({"id": pid, "menu": MENU_LAYERS, "why": f"access {r.get('access')}: in no menu"})
      continue
    if kind == "raster":
      ras = r.get("raster") or {}
      tiles = ras.get("tiles") or []
      url = tile_url(tiles[0], ras.get("minzoom") or 0, r.get("bbox")) if tiles else None
      probes.append(Probe(pid, MENU_LAYERS, kind, title, "tile", url))
    elif kind == "derived":
      via = (r.get("display") or {}).get("via")
      probes.append(Probe(pid, MENU_LAYERS, kind, title, "via", via=f"layer:{via}" if via else None))
    else:
      probes.append(Probe(pid, MENU_LAYERS, kind, title, "pmtiles", r.get("pmtiles"),
                          {"Range": f"bytes=0-{PMTILES_HEADER - 1}"}))
  return probes, skipped


def grid_entries(catalog: dict) -> list[tuple[str, str, str]]:
  """(folder id, title, href) of the catalog's ERDDAP children, in the catalog's order (the web's `erddapEntries`)."""
  out = []
  for l in catalog.get("links") or []:
    m = ERDDAP_CHILD.match(l.get("href") or "") if l.get("rel") == "child" else None
    if m:
      out.append((m.group(1), l.get("title") or m.group(1), l["href"]))
  return out


def grid_probes(folder: str, title: str, coll: dict) -> tuple[list[Probe], list[dict]]:
  """(probes, skipped) for one ERDDAP collection: one probe per set of variables sharing their dimensions (in a griddap
  dataset that is all of them); a tabledap collection is skipped (no grid menu lists it)."""
  pid = f"grid:{folder}"
  protocol = coll.get("erddap:protocol") or "griddap"
  if protocol != "griddap":
    return [], [{"id": pid, "menu": MENU_GRIDS, "why": f"{protocol}: not a grid, in no grid menu"}]
  base = str(coll.get("erddap:base_url") or "").rstrip("/")
  dataset = coll.get("erddap:dataset_id") or folder
  dims_order = list((coll.get("cube:dimensions") or {}).keys())
  groups: dict[tuple, list[str]] = {}
  for name, v in (coll.get("cube:variables") or {}).items():
    if (v.get("type") or "data") == "data":
      groups.setdefault(tuple(v.get("dimensions") or dims_order), []).append(name)
  if not base or not groups:
    return [Probe(pid, MENU_GRIDS, "griddap", title, "csv", None)], []    # judged as a failure: nothing to ask
  many = len(groups) > 1
  return [Probe(f"{pid}#{i + 1}" if many else pid, MENU_GRIDS, "griddap", title, "csv",
                griddap_url(base, dataset, names, list(dims)), variables=names)
          for i, (dims, names) in enumerate(groups.items())], []


def griddap_url(base_url: str, dataset_id: str, variables: list[str], dims: list[str]) -> str:
  """one cell of each variable at the last time step: `v[last][0][0]` in the given dimension order, as CSV."""
  sub = "".join("[last]" if d.lower() == "time" else "[0]" for d in dims)
  return f"{base_url.rstrip('/')}/griddap/{dataset_id}.csv?" + quote(",".join(f"{v}{sub}" for v in variables), safe=",")


def tile_url(template: str, z: int, bbox: list | None) -> str:
  """the tile at zoom `z` holding the bbox centre (longitude wrapped), as the template spells {z} {x} {y}."""
  lon, lat = 0.0, 0.0
  if bbox and len(bbox) == 4:
    lon, lat = ((bbox[0] + bbox[2]) / 2 + 540) % 360 - 180, (bbox[1] + bbox[3]) / 2
  lat = max(-85.0511, min(85.0511, lat))
  n = 2 ** z
  x = min(n - 1, int((lon + 180) / 360 * n))
  y = min(n - 1, int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n))
  return template.replace("{z}", str(z)).replace("{x}", str(x)).replace("{y}", str(y))


# judging one answer ----
def judge(p: Probe, status: int, ctype: str, body: bytes) -> tuple[bool, str]:
  """(ok, note) for the answer to a probe's request."""
  if p.check == "pmtiles":
    if status not in (200, 206):
      return False, f"HTTP {status}"
    if body[:7] != b"PMTiles":
      return False, "not a PMTiles file (no PMTiles magic in the first bytes)"
    if len(body) < 8 or body[7] != 3:
      return False, f"PMTiles version {body[7] if len(body) > 7 else '?'}, not 3"
    return True, "PMTiles v3 header"
  if p.check == "tile":
    if status != 200:
      return False, f"HTTP {status}"
    if not (ctype.startswith("image/") or ctype.startswith("application/x-protobuf") or ctype.startswith("application/vnd.mapbox")):
      return False, f"not a tile ({ctype or 'no content type'})"
    return (True, f"{ctype}, {len(body)} bytes") if body else (False, "empty tile")
  if p.check == "csv":
    text = body.decode("utf-8", "replace")
    if status != 200:
      msg = re.search(r'message="([^"]+)"', text)
      return False, f"HTTP {status}" + (f": {msg.group(1)}" if msg else "")
    head = text.splitlines()[0].split(",") if text else []
    missing = [v for v in p.variables if v not in head]
    if missing:
      return False, f"the answer names no column for {missing}"
    rows = text.splitlines()
    return True, f"{len(p.variables)} variable(s), last step {rows[2].split(',')[0] if len(rows) > 2 else '?'}"
  return False, f"unknown check {p.check}"


# running ----
def ask(p: Probe, fetch: Fetch, timeout: float = 60, retries: int = 1, pause: float = 5.0) -> Result:
  """one probe's request, tried again `retries` times after a timeout, a 429 or a 5xx."""
  base = dict(id=p.id, menu=p.menu, kind=p.kind, title=p.title, check=p.check, url=p.url, variables=p.variables)
  if not p.url:
    return Result(**base, ok=False, note="nothing to ask: the entry names no URL (or no ERDDAP server or variable)")
  note, status = "", None
  for attempt in range(retries + 1):
    t0 = time.monotonic()
    try:
      status, ctype, body = fetch(p.url, {"User-Agent": UA, **p.headers}, timeout)
    except OSError as e:
      note, status = f"no answer: {e}", None
    else:
      ms = int((time.monotonic() - t0) * 1000)
      if status not in RETRY_STATUS or attempt == retries:
        ok, note = judge(p, status, ctype, body)
        return Result(**base, ok=ok, note=note, http=status, ms=ms)
      note = f"HTTP {status}"
    if attempt < retries:
      time.sleep(pause)
  return Result(**base, ok=False, note=note, http=status)


def follow(p: Probe, results: dict[str, Result]) -> Result:
  """a derived layer answers as the layer whose PMTiles draw it."""
  base = dict(id=p.id, menu=p.menu, kind=p.kind, title=p.title, check=p.check)
  r = results.get(p.via or "")
  if r is None:
    return Result(**base, ok=False, note=f"drawn by {p.via or 'no layer'}, which layers.json does not offer")
  return Result(**base, ok=r.ok, note=f"drawn by {p.via}: {r.note}", url=r.url, http=r.http)


def run(probes: list[Probe], fetch: Fetch, workers: int = 8, **kw) -> list[Result]:
  """every probe, the derived ones last (they answer as their `via`); results in the probes' order."""
  direct = [p for p in probes if p.check != "via"]
  with ThreadPoolExecutor(workers) as ex:
    got = dict(zip((p.id for p in direct), ex.map(lambda p: ask(p, fetch, **kw), direct)))
  got.update({p.id: follow(p, got) for p in probes if p.check == "via"})
  return [got[p.id] for p in probes]


# a grid a tile layer replaces ----
def map_tarball(lock: dict) -> str | None:
  """the tarball of `@oceanmetrics/map` the places site is built with (its package-lock.json), or None."""
  return ((lock.get("packages") or {}).get(MAP_PACKAGE) or {}).get("resolved")


def grid_replacements(tgz: bytes) -> dict[str, str]:
  """`GRID_TO_CMEMS` of the package's tarball (`grid:<dataset>:<variable>` -> `cmems:<dataset>:<variable>`), read from
  its generated catalog; {} when the package has none (before 0.4.0)."""
  with tarfile.open(fileobj=io.BytesIO(tgz), mode="r:gz") as t:
    for name in ("package/dist/cmemsCatalog.js", "package/src/cmemsCatalog.ts"):
      try:
        f = t.extractfile(name)
      except KeyError:
        continue
      if f:
        table = GRID_TABLE.search(f.read().decode("utf-8"))
        return dict(GRID_TO_CMEMS.findall(table.group(1))) if table else {}
  return {}


def mark_replaced(results: list[Result], table: dict[str, str]) -> list[Result]:
  """a failed grid whose every variable has a tile equivalent is `replaced`: ok, with the tile keys and its server's answer."""
  out = []
  for r in results:
    folder = r.id.split("#")[0].removeprefix("grid:")
    keys = [table.get(f"grid:{folder}:{v}") for v in r.variables]
    if not r.ok and r.menu == MENU_GRIDS and keys and all(keys):
      tiles = sorted(set(keys))
      r = Result(**{**asdict(r), "ok": True, "replaced": tiles,
                    "note": f"replaced by Copernicus Marine tiles ({', '.join(tiles)}); its server: {r.note}"})
    out.append(r)
  return out


# the report ----
def report(results: list[Result], skipped: list[dict], generated: str, base: str = BASE, errors: list[str] = ()) -> dict:
  """the artifact JSON: counts, every result (failures first), what was skipped and why, any menu that could not be read."""
  failed = [r for r in results if not r.ok]
  replaced = [r for r in results if r.replaced]
  return {
    "generated": generated, "base": base, "ok": not failed and not errors,
    "counts": {"layers": len(results), "ok": len(results) - len(failed) - len(replaced), "failed": len(failed),
               "replaced": len(replaced), "skipped": len(skipped)},
    "errors": list(errors),
    "results": [asdict(r) for r in failed + [r for r in results if r.ok]],
    "skipped": skipped,
  }


def summary_markdown(rep: dict) -> str:
  """the job summary: one line, the failures as a table, then every layer."""
  c = rep["counts"]
  head = "## Layer health: " + ("all layers answered" if rep["ok"] else f"{c['failed']} failed") + "\n\n"
  head += (f"{c['ok']} of {c['layers']} layers answered on {rep['generated']} ({c['skipped']} skipped: in no menu"
           + (f"; {c['replaced']} grids replaced by Copernicus Marine tiles" if c.get("replaced") else "") + "). "
           f"Menus read from {rep['base']}index/layers.json and the catalog's ERDDAP grids.\n\n")
  for e in rep["errors"]:
    head += f"**Could not read a menu:** {e}\n\n"
  row = lambda r: f"| {'replaced' if r.get('replaced') else 'ok' if r['ok'] else '**failed**'} | {r['menu']} | `{r['id']}` | {r['title']} | {r['http'] or ''} | " \
                  f"{r['ms'] if r['ms'] is not None else ''} | {r['note'].replace('|', '/')} |"
  table = "| | menu | layer | title | HTTP | ms | note |\n|---|---|---|---|---|---|---|\n"
  fails = [r for r in rep["results"] if not r["ok"]]
  out = head
  if fails:
    out += "### Failed\n\n" + table + "\n".join(row(r) for r in fails) + "\n\n"
  out += "<details><summary>Every layer</summary>\n\n" + table + "\n".join(row(r) for r in rep["results"]) + "\n\n</details>\n"
  if rep["skipped"]:
    out += "\nSkipped: " + "; ".join(f"`{s['id']}` ({s['why']})" for s in rep["skipped"]) + "\n"
  return out


def menu_urls(base: str = BASE) -> tuple[str, str]:
  """where the menus are read: layers.json (the client's default) and the catalog."""
  return urljoin(base, "index/layers.json"), urljoin(base, "catalog.json")

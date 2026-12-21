"""where each variable of a gridded layer has data: the latitude bands of `index/grid_extents.json`.

an ERDDAP grid's own metadata gives one box for the whole dataset (`extent.spatial.bbox` of `erddap/<id>/collection.json`,
ERDDAP's geospatial_lat/lon bounds), and for the global grids the apps offer that box is the whole ocean: it cannot tell
a sea-ice variable (data near the poles only) from sea surface temperature, so "Layer under the map" offered sea ice for
the Florida Keys (audit PLC-11). no metadata states where one variable has values, so it is measured:

- each grid is read at `TARGET_DEG` degrees (a stride of the grid's own step on both axes, `[0:stride:last]`; other
  non-time axes at their first index, the surface) at four times a quarter-year apart, counted back from its last step
  (`(last)`, `(last-91 days)` ... in seconds, the unit of ERDDAP's time axis), so seasonal ice in both hemispheres is seen;
- a cell counts for a variable when the variable has a value there (not NaN, not empty). a variable stored as 0 where it
  is absent (not as missing) therefore covers its whole grid: the bands only ever narrow what the dataset box says;
- the latitudes with data are cut into bands where two of them are more than one and a half strides apart; each band is a
  box [west, south, east, north] from its data cells, padded by half a stride and kept within -180..180 and -90..90.

a place box that meets no band of a variable has no data of it (at this resolution and these times): an app may leave the
variable out of that place's choices. scripts/build_grid_extents.py writes the file; the weekly sync publishes it.
"""
from __future__ import annotations

import csv
import io
from urllib.parse import quote

TARGET_DEG = 2.0                         # the sampling resolution, degrees on both axes
QUARTER_S = 91 * 86400                   # 91 days in seconds
SAMPLES = 4                              # (last), (last-91 d), (last-182 d), (last-273 d)
MISSING = {"", "nan", "NaN", "NAN", "null"}
LAT_NAMES = ("latitude", "lat")
LON_NAMES = ("longitude", "lon")


def stride_of(step: float | None, target: float = TARGET_DEG) -> int | None:
  """index stride giving about `target` degrees on an axis of `step` degrees; None when the step is not known."""
  try:
    s = float(step)
  except (TypeError, ValueError):
    return None
  return max(1, round(target / s)) if s > 0 else None


def time_selectors(samples: int = SAMPLES) -> list[str]:
  """`(last)`, `(last-7862400)` ...: the last step and the steps a quarter-year apart before it."""
  return ["(last)"] + [f"(last-{k * QUARTER_S})" for k in range(1, samples)]


def coverage_url(base_url: str, dataset_id: str, variables: list[str], dims: list[str], strides: dict[str, int],
                 when: str) -> str:
  """the strided read of `variables` at time `when` (a selector of time_selectors) as CSV."""
  def sel(d: str) -> str:
    low = d.lower()
    if low == "time":
      return f"[{when}]"
    if low in LAT_NAMES or low in LON_NAMES:
      return f"[0:{strides[d]}:last]"
    return "[0]"
  sub = "".join(sel(d) for d in dims)
  return f"{base_url.rstrip('/')}/griddap/{dataset_id}.csv?" + quote(",".join(f"{v}{sub}" for v in variables), safe=",")


def cells_with_data(text: str, variables: list[str]) -> tuple[dict[str, set], str | None]:
  """({variable: {(lat, lon), ...}}, the time read) from one ERDDAP CSV answer (a header row, a units row, the data)."""
  rows = csv.reader(io.StringIO(text))
  head = next(rows, [])
  next(rows, None)                                  # units
  idx = {c: i for i, c in enumerate(head)}
  ilat = next((idx[c] for c in LAT_NAMES if c in idx), None)
  ilon = next((idx[c] for c in LON_NAMES if c in idx), None)
  if ilat is None or ilon is None:
    raise ValueError(f"no latitude/longitude column in {head}")
  missing = [v for v in variables if v not in idx]
  if missing:
    raise ValueError(f"the answer names no column for {missing}")
  out: dict[str, set] = {v: set() for v in variables}
  when = None
  for r in rows:
    if not r:
      continue
    when = when or (r[idx["time"]] if "time" in idx else None)
    lat, lon = float(r[ilat]), float(r[ilon])
    for v in variables:
      if r[idx[v]].strip() not in MISSING:
        out[v].add((lat, lon))
  return out, when


def bands(cells: set, lat_deg: float, lon_deg: float) -> list[list[float]]:
  """the [west, south, east, north] boxes of the latitude bands holding `cells` (lat, lon), sampled every `lat_deg` x
  `lon_deg` degrees: a gap of more than one and a half samples between two data latitudes starts a new band; each box
  is padded by half a sample and clipped to the globe, and a west or east edge less than one sample from the antimeridian
  reaches it (the samples wrap: MUR's last column read every 2 degrees is 178.01, and a place at 179.5 has its data)."""
  if not cells:
    return []
  by_lat: dict[float, list[float]] = {}
  for lat, lon in cells:
    by_lat.setdefault(lat, []).append(lon)
  lats = sorted(by_lat)
  groups, cur = [], [lats[0]]
  for a, b in zip(lats, lats[1:]):
    if b - a > 1.5 * lat_deg:
      groups.append(cur)
      cur = []
    cur.append(b)
  groups.append(cur)
  out = []
  for g in groups:
    lons = [x for lat in g for x in by_lat[lat]]
    w, e = min(lons) - lon_deg / 2, max(lons) + lon_deg / 2
    w, e = (-180.0 if w < -180.0 + lon_deg else w), (180.0 if e > 180.0 - lon_deg else e)
    s, n = max(-90.0, g[0] - lat_deg / 2), min(90.0, g[-1] + lat_deg / 2)
    out.append([_r(w), _r(s), _r(e), _r(n)])
  return out


def _r(x: float) -> float:
  return round(x, 2) + 0.0                          # no -0.0


def grid_plan(coll: dict, target: float = TARGET_DEG) -> dict | None:
  """what to read of one ERDDAP collection: {base_url, dataset_id, dims, variables, strides, deg: (lat, lon)}; None for
  a collection that is not a grid or does not state its server, axes or steps."""
  if (coll.get("erddap:protocol") or "griddap") != "griddap" or not coll.get("erddap:base_url"):
    return None
  cube = coll.get("cube:dimensions") or {}
  names = [v for v, d in (coll.get("cube:variables") or {}).items() if (d.get("type") or "data") == "data"]
  dims = None
  for v in names:
    dims = dims or list((coll["cube:variables"][v].get("dimensions") or cube.keys()))
  names = [v for v in names if list(coll["cube:variables"][v].get("dimensions") or cube.keys()) == dims]
  lat = next((d for d in (dims or []) if d.lower() in LAT_NAMES), None)
  lon = next((d for d in (dims or []) if d.lower() in LON_NAMES), None)
  if not names or not lat or not lon:
    return None
  st = {d: stride_of((cube.get(d) or {}).get("step"), target) for d in (lat, lon)}
  if None in st.values():
    return None
  deg = tuple(st[d] * abs(float(cube[d]["step"])) for d in (lat, lon))
  return {"base_url": coll["erddap:base_url"], "dataset_id": coll.get("erddap:dataset_id"), "dims": dims,
          "variables": names, "strides": st, "deg": deg}


def merge(per_time: list[dict[str, set]]) -> dict[str, set]:
  """the union of the cells with data over the times read, per variable."""
  out: dict[str, set] = {}
  for got in per_time:
    for v, cells in got.items():
      out.setdefault(v, set()).update(cells)
  return out


def variable_bands(cells: dict[str, set], deg: tuple[float, float]) -> dict[str, dict]:
  """{variable: {"bands": [...]}} in the variables' order."""
  return {v: {"bands": bands(c, deg[0], deg[1])} for v, c in cells.items()}


def place_meets(bands_: list[list[float]], box: list[float]) -> bool:
  """does a place box [w, s, e, n] (east may exceed 180, or west > east across +/-180) meet any band? (the rule an app
  applies; here so the file's tests state it)"""
  def span(b):
    return (b[0], b[2]) if b[0] <= b[2] else (b[0], b[2] + 360)
  p0, p1 = span(box)
  for b in bands_:
    if box[1] > b[3] or b[1] > box[3]:
      continue
    b0, b1 = span(b)
    if any(p0 <= b1 + k and b0 + k <= p1 for k in (-360, 0, 360)):
      return True
  return False


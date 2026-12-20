"""where a place sits: the index's `region` and `parent` columns (scripts/build_index.py).

both are read from collections the gazetteer already publishes, never from a list typed here:

- **region**: the name of the FAO Major Fishing Area (`fao_major_areas`, FAO, CC BY 4.0; e.g. "Atlantic, Northwest") that
  holds the place's representative point (shapely `point_on_surface`: always on the place itself). FAO's areas are
  coastline-erased, so a point on land by FAO's coastline (an estuary, a harbour) takes the nearest area within
  `NEAREST_DEG` degrees. null for a place with no geometry, a point farther than that from every area, or an ocean-scale
  place whose unwrapped bbox is wider than `OCEAN_SCALE_DEG` (the high seas, an ocean: no one region holds it).
- **parent**: the place_id of the place this one belongs to, by the collection's YAML `parent` rule:
  - a template (`"{fao_id}"`, `"MRGID:{mrgid_eez}"`): rendered from the place's own native columns (the source names its
    parent, e.g. Marine Regions' territorial seas name their EEZ); null when a field it names is empty;
  - `{within: <slug>}`: the place of that collection that holds the place's representative point (e.g. the BOEM OCS
    planning area of a lease); null when none does.
  null for a collection without a rule.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

import numpy as np
import pyarrow as pa
import pyarrow.parquet as pq
import shapely

from .fmt import render

REGION_LAYER = "fao_major_areas"   # the collection whose places are the regions
NEAREST_DEG = 1.0                  # a point on land by the region layer's coastline takes the nearest area this close
OCEAN_SCALE_DEG = 180.0            # a place wider than this (unwrapped bbox) is ocean-scale: no region
TEMPLATE_FIELD = re.compile(r"\{([^{}|]+)")


# areas: a collection's places as point-in-polygon lookups ----
@dataclass
class Areas:
  """the places of one collection: place_id, name and geometry, with a tree for point lookups (rows sorted by place_id,
  so a point on a shared edge always gets the same one)."""
  ids: list[str]
  names: list[str | None]
  geoms: np.ndarray
  tree: shapely.STRtree = field(init=False)

  def __post_init__(self):
    order = sorted(range(len(self.ids)), key=lambda i: self.ids[i])
    self.ids = [self.ids[i] for i in order]
    self.names = [self.names[i] for i in order]
    self.geoms = np.asarray(self.geoms, dtype=object)[order] if len(order) else np.asarray([], dtype=object)
    self.tree = shapely.STRtree(self.geoms)

  @classmethod
  def from_parquet(cls, path) -> "Areas":
    """the place_id, name and polygonal geometry of a collection's places.parquet (rows without one are left out)."""
    pf = pq.ParquetFile(path)
    low = {c.lower(): c for c in pf.schema_arrow.names}
    cols = [low[c] for c in ("place_id", "name", "geometry") if c in low]
    t = pf.read(columns=cols)
    ids = t.column(low["place_id"]).to_pylist()
    names = t.column(low["name"]).to_pylist() if "name" in low else [None] * t.num_rows
    geoms = shapely.from_wkb(t.column(low["geometry"]).to_pylist(), on_invalid="ignore") if "geometry" in low else []
    keep = [i for i in range(len(ids)) if ids[i] and geoms[i] is not None and not shapely.is_empty(geoms[i])
            and shapely.get_type_id(geoms[i]) in (3, 6)]
    return cls([ids[i] for i in keep], [names[i] for i in keep], np.asarray([geoms[i] for i in keep], dtype=object))

  def holding(self, points, nearest_deg: float | None = None) -> list[int | None]:
    """per point, the index of the first area (by place_id) that holds it; with `nearest_deg`, a point in none takes the
    nearest area within that many degrees. None for a missing point or no area."""
    pts = np.asarray(points, dtype=object)
    out: list[int | None] = [None] * len(pts)
    ok = np.array([p is not None for p in pts], dtype=bool)
    if not len(self.ids) or not ok.any():
      return out
    idx = np.flatnonzero(ok)
    pairs = self.tree.query(pts[idx], predicate="intersects")
    for k, a in sorted(zip(pairs[0].tolist(), pairs[1].tolist())):
      i = int(idx[k])
      if out[i] is None:
        out[i] = int(a)
    if nearest_deg:
      miss = np.asarray([i for i in idx if out[i] is None], dtype=int)
      if len(miss):
        near = self.tree.query_nearest(pts[miss], max_distance=nearest_deg)
        for k, a in sorted(zip(near[0].tolist(), near[1].tolist())):
          i = int(miss[k])
          if out[i] is None:
            out[i] = int(a)
    return out


# representative points ----
def representative_points(geoms, ok) -> list:
  """a point on each place (shapely point_on_surface: inside a polygon, on a line, the point itself); None where the
  geometry is missing or empty. a place stored split at +/-180 gets a point on one of its stored parts."""
  out = [None] * len(geoms)
  for i, g in enumerate(geoms):
    if ok[i]:
      out[i] = shapely.point_on_surface(g)
  return out


# region ----
def regions_of(points: list, widths: list[float | None], areas: Areas | None) -> list[str | None]:
  """the region (the area's name) per place: see the module docstring. `widths` are the unwrapped bbox widths."""
  if areas is None:
    return [None] * len(points)
  pts = [None if p is None or (w is not None and w > OCEAN_SCALE_DEG) else p for p, w in zip(points, widths)]
  return [None if a is None else areas.names[a] for a in areas.holding(pts, NEAREST_DEG)]


# parent ----
def parent_rule(rule) -> tuple[str, str] | None:
  """('template', '<template>') | ('within', '<slug>') | None, from a collection's YAML `parent`."""
  if isinstance(rule, str) and rule.strip():
    return ("template", rule)
  if isinstance(rule, dict) and isinstance(rule.get("within"), str):
    return ("within", rule["within"])
  return None


def parent_problems(cfg: dict) -> list[str]:
  """checks of the YAML `parent`: a template naming at least one native {FIELD}, or {within: <another collection's slug>}."""
  rule = cfg.get("parent")
  if rule is None:
    return []
  if isinstance(rule, str):
    return [] if TEMPLATE_FIELD.search(rule) else ["parent must be a template with at least one {FIELD} or {within: <slug>}"]
  if isinstance(rule, dict) and set(rule) == {"within"} and isinstance(rule["within"], str) \
      and re.fullmatch(r"[a-z][a-z0-9_]*", rule["within"]):
    return ["parent.within cannot be the collection itself"] if rule["within"] == cfg.get("slug") else []
  return ["parent must be a template with at least one {FIELD} or {within: <collection slug>}"]


def parents_from_template(template: str, batch: pa.RecordBatch, cols: dict[str, str]) -> list[str | None]:
  """the parent place_id per row, rendered from the row's native columns; None when a field it names is empty or absent."""
  n = batch.num_rows
  names = list(dict.fromkeys(TEMPLATE_FIELD.findall(template)))
  vals = {f: batch.column(cols[f.lower()]).to_pylist() if f.lower() in cols else [None] * n for f in names}
  out = []
  for i in range(n):
    row = {f: _clean(vals[f][i]) for f in names}
    out.append(None if any(v is None for v in row.values()) else render(template, row) or None)
  return out


def parents_within(points: list, areas: Areas | None) -> list[str | None]:
  """the place_id of the area holding each representative point; None when none does (or the collection is absent)."""
  if areas is None:
    return [None] * len(points)
  return [None if a is None else areas.ids[a] for a in areas.holding(points)]


def _clean(v):
  """a native value as template input: 21.0 -> '21', blanks -> None."""
  if v is None or (isinstance(v, float) and v != v):
    return None
  if isinstance(v, float) and v == int(v):
    v = int(v)
  s = str(v).strip()
  return s or None


# the whole context of one index build ----
@dataclass
class Hierarchy:
  """the lookups an index build needs: the region areas and the `within` parents' areas, by slug."""
  regions: Areas | None = None
  within: dict[str, Areas] = field(default_factory=dict)

  def rows(self, rule, batch: pa.RecordBatch, cols: dict[str, str], points: list, widths: list) -> tuple[list, list]:
    """(region, parent) per row of one batch."""
    region = regions_of(points, widths, self.regions)
    r = parent_rule(rule)
    if r is None:
      parent = [None] * batch.num_rows
    elif r[0] == "template":
      parent = parents_from_template(r[1], batch, cols)
    else:
      parent = parents_within(points, self.within.get(r[1]))
    return region, parent

"""geometry rules: valid multipolygons in EPSG:4326 split at the +/-180 antimeridian."""
from __future__ import annotations

import numpy as np
import pyproj
import shapely
from shapely import affinity
from shapely.geometry import MultiPolygon, Polygon, box

WORLD = box(-180, -90, 180, 90)
GEOD = pyproj.Geod(ellps="WGS84")
MAX_AREA_CHANGE = 0.002   # simplify_checked: the simplified area may differ from the source's by at most 0.2 %


def _unwrap_ring(coords: np.ndarray) -> np.ndarray:
  """make a ring's longitudes continuous: a step of more than 180 degrees is a dateline jump.

  returns an (n, 2) array whose longitudes may leave [-180, 180]. a ring that does not close after
  unwrapping encircles a pole, which this builder does not support (no source layer has one).
  """
  xy = np.array(coords, dtype=float)[:, :2]
  dx = np.diff(xy[:, 0])
  steps = np.where(dx > 180, -360.0, np.where(dx < -180, 360.0, 0.0))
  # a -180 -> 180 edge along a pole (y = +/-90) is a real edge of the planar polygon (the cap around the pole), not a
  # dateline jump: keep it, so the ring stays closed (Marine Regions High Seas / Arctic Ocean are drawn this way)
  at_pole = (np.abs(xy[:-1, 1]) >= 90 - 1e-9) & (np.abs(xy[1:, 1]) >= 90 - 1e-9)
  steps = np.where(at_pole, 0.0, steps)
  xy[1:, 0] += np.cumsum(steps)
  if abs(xy[-1, 0] - xy[0, 0]) > 1e-9:
    raise NotImplementedError("ring encircles a pole; antimeridian split is not supported for it")
  return xy


def unwrap_polygon(poly: Polygon) -> Polygon:
  """continuous-longitude copy of a polygon (shell and holes unwrapped; holes aligned to the shell)."""
  shell = _unwrap_ring(poly.exterior.coords)
  mid = (shell[:, 0].min() + shell[:, 0].max()) / 2
  holes = []
  for ring in poly.interiors:
    h = _unwrap_ring(ring.coords)
    hmid = (h[:, 0].min() + h[:, 0].max()) / 2
    h[:, 0] += 360.0 * round((mid - hmid) / 360.0)
    holes.append(h)
  return Polygon(shell, holes)


def _polygons(geom) -> list[Polygon]:
  """the polygonal parts of any geometry (drops points, lines and empties)."""
  if geom is None or geom.is_empty:
    return []
  if geom.geom_type == "Polygon":
    return [geom]
  if geom.geom_type == "MultiPolygon":
    return list(geom.geoms)
  if geom.geom_type == "GeometryCollection":
    return [p for g in geom.geoms for p in _polygons(g)]
  return []


def split_antimeridian(geom):
  """polygon(s) whose edges may cross or leave +/-180 -> MultiPolygon with every longitude in [-180, 180].

  rings that jump across the dateline (179 -> -179) and rings already unwrapped past 180 are both
  accepted; geometry that stays inside [-180, 180] without jumps comes back unchanged. the split
  halves meet the meridian at exactly +/-180.
  """
  parts: list[Polygon] = []
  for poly in _polygons(geom):
    u = unwrap_polygon(poly)
    if not u.is_valid:
      u = shapely.make_valid(u)
    minx, _, maxx, _ = u.bounds
    if minx >= -180 and maxx <= 180:
      parts += _polygons(u)
      continue
    for k in (-1, 0, 1):
      piece = shapely.intersection(u, box(-180 + 360 * k, -90, 180 + 360 * k, 90))
      for p in _polygons(piece):
        parts.append(affinity.translate(p, xoff=-360.0 * k) if k else p)
  return MultiPolygon(parts) if parts else MultiPolygon()


def snap_to_antimeridian(geom, tol: float = 1e-4):
  """vertices within `tol` degrees of +/-180 move onto the meridian. some servers cut at the dateline in Web Mercator
  and land about 1e-5 degrees short of +/-180 (BOEM's Alaska planning areas do), which leaves a visible gap in tiles.
  latitudes a hair past a pole (90.00000000000006 in Navigator's NEAFC and NASCO areas) move onto it."""
  def snap(c):
    x, y = c[:, 0], c[:, 1]
    c = c.copy()
    c[np.abs(x - 180.0) <= tol, 0] = 180.0
    c[np.abs(x + 180.0) <= tol, 0] = -180.0
    c[(y > 90.0) & (y <= 90.0 + tol), 1] = 90.0
    c[(y < -90.0) & (y >= -90.0 - tol), 1] = -90.0
    return c
  return shapely.transform(geom, snap)


def clean_geometry(geom):
  """-> valid, counter-clockwise-shelled MultiPolygon in [-180, 180]; None when nothing polygonal is left."""
  if geom is None or geom.is_empty:
    return None
  geom = shapely.force_2d(geom)
  if not geom.is_valid:
    geom = shapely.make_valid(geom)
  out = snap_to_antimeridian(split_antimeridian(geom))
  if not out.is_valid:
    out = shapely.make_valid(out)
  polys = _polygons(out)
  if not polys:
    return None
  out = MultiPolygon(polys)
  return shapely.orient_polygons(out, exterior_cw=False)


def union_polygons(geoms):
  """the polygon features of one place (zones, islands, units) -> one clean MultiPolygon; None when nothing polygonal
  is left. each feature is cleaned first (valid, split at +/-180), so a ring that jumps the dateline is cut before the
  union instead of being merged as a band round the globe; parts that overlap or share an edge become one part."""
  parts = [g for g in (clean_geometry(x) for x in geoms) if g is not None]
  if not parts:
    return None
  return clean_geometry(shapely.union_all(parts))


def area_km2(geom) -> float:
  """area on the WGS 84 spheroid in km2 (edges as geodesics): every shell minus its holes, whichever way the rings wind
  (a boundary carried from another build may have clockwise shells)."""
  def ring(r) -> float:
    xy = np.asarray(r.coords)
    return abs(GEOD.polygon_area_perimeter(xy[:, 0], xy[:, 1])[0])
  return sum(ring(p.exterior) - sum(ring(h) for h in p.interiors) for p in _polygons(geom)) / 1e6


def rings_counterclockwise(geoms) -> bool:
  """True when every polygon's shell winds counter-clockwise and every hole clockwise: what GeoParquet's
  `orientation: counterclockwise` states of a file. geometries that are not polygons are not looked at."""
  polys = shapely.get_parts(np.asarray(geoms, dtype=object))
  polys = polys[shapely.get_type_id(polys) == 3]
  if not len(polys):
    return True
  rings, idx = shapely.get_rings(polys, return_index=True)
  shell = np.r_[True, idx[1:] != idx[:-1]]          # the first ring of each polygon is its shell
  return bool((shapely.is_ccw(rings) == shell).all())


def simplify_checked(geom, tolerance_deg: float, max_area_change: float = MAX_AREA_CHANGE):
  """a clean MultiPolygon simplified with its topology preserved (Douglas-Peucker, `tolerance_deg` degrees; no part
  or hole is lost and no ring crosses itself). raises ValueError when the result is not valid or when its area on the
  spheroid differs from the source's by more than `max_area_change` (a fraction): a tolerance too coarse for the place
  must stop the build, not quietly reshape it. area_km2 takes edges as geodesics, so the vertices dropped along a long
  straight edge move the figure a little too (Florida Keys at 0.0001 degrees: +2.6 km2 of 11,762, of which about 1 km2
  is the shape); the limit is far above that."""
  out = shapely.simplify(geom, tolerance_deg, preserve_topology=True)
  if out.is_empty or not out.is_valid:
    raise ValueError(f"simplifying by {tolerance_deg} degrees gave {'an empty' if out.is_empty else 'an invalid'} geometry"
                     + ("" if out.is_empty else f" ({shapely.is_valid_reason(out)})"))
  out = clean_geometry(out)
  before, after = area_km2(geom), area_km2(out)
  if abs(after - before) > max_area_change * before:
    raise ValueError(f"simplifying by {tolerance_deg} degrees changes the area by {abs(after - before) / before:.2%} "
                     f"({before:.2f} -> {after:.2f} km2), more than the {max_area_change:.1%} allowed")
  return out


def max_edge_span(geom) -> float:
  """largest longitude step along any ring edge (> 180 means a ring still jumps the dateline)."""
  span = 0.0
  for poly in _polygons(geom):
    for ring in [poly.exterior, *poly.interiors]:
      xy = np.asarray(ring.coords)
      if len(xy) > 1:
        dx = np.abs(np.diff(xy[:, 0]))
        at_pole = (np.abs(xy[:-1, 1]) >= 90 - 1e-9) & (np.abs(xy[1:, 1]) >= 90 - 1e-9)  # pole edges are real edges
        span = max(span, float(np.where(at_pole, 0.0, dx).max()))
  return span


def esri_json_to_geojson(geometry: dict | None):
  """Esri JSON polygon ({"rings": [...]}) -> GeoJSON-like dict (Polygon or MultiPolygon).

  Esri rings: clockwise = outer ring, counter-clockwise = hole. each hole goes to the outer ring that
  contains it. returns None for a missing or ring-less geometry.
  """
  if not geometry or not geometry.get("rings"):
    return None
  outers, holes = [], []
  for ring in geometry["rings"]:
    if len(ring) < 4:
      continue
    poly = Polygon(ring)
    (holes if poly.exterior.is_ccw else outers).append(ring)
  polys = []
  for ring in outers:
    shell = Polygon(ring)
    inner = [h for h in holes if shell.contains(Polygon(h).representative_point())]
    polys.append(Polygon(ring, inner))
  if not polys:
    return None
  geom = polys[0] if len(polys) == 1 else MultiPolygon(polys)
  return shapely.geometry.mapping(geom)

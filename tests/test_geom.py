import pytest
import shapely
from shapely.geometry import MultiPolygon, Polygon

from conftest import square
from gazetteer.geom import clean_geometry, esri_json_to_geojson, max_edge_span, split_antimeridian


def lon_range(g):
  b = g.bounds
  return b[0], b[2]


def test_polygon_inside_the_world_is_unchanged():
  g = square(10, 10)
  out = split_antimeridian(g)
  assert out.geom_type == "MultiPolygon" and len(out.geoms) == 1
  assert out.equals(g)


def test_unwrapped_polygon_past_180_is_split_in_two_halves():
  g = Polygon([(170, 50), (190, 50), (190, 60), (170, 60), (170, 50)])   # lon 190 = -170
  out = split_antimeridian(g)
  assert lon_range(out) == (-180.0, 180.0)
  assert len(out.geoms) == 2
  assert out.area == pytest.approx(g.area)
  east = [p for p in out.geoms if p.bounds[0] >= 0][0]
  west = [p for p in out.geoms if p.bounds[2] <= 0][0]
  assert east.bounds == (170.0, 50.0, 180.0, 60.0)
  assert west.bounds == (-180.0, 50.0, -170.0, 60.0)


def test_wrapped_ring_that_jumps_the_dateline_is_split():
  # the same box written the way a lon/lat dataset does: 170 -> -170 in one edge (a 340 degree step)
  g = Polygon([(170, 50), (-170, 50), (-170, 60), (170, 60), (170, 50)])
  assert max_edge_span(g) == 340
  out = clean_geometry(g)
  assert out.is_valid and len(out.geoms) == 2
  assert lon_range(out) == (-180.0, 180.0)
  assert out.area == pytest.approx(20 * 10)
  assert max_edge_span(out) <= 180


def test_vertices_a_hair_short_of_the_meridian_snap_onto_it():
  east = Polygon([(170, 0), (179.99999, 0), (179.99999, 10), (170, 10), (170, 0)])
  west = Polygon([(-179.99999, 0), (-170, 0), (-170, 10), (-179.99999, 10), (-179.99999, 0)])
  out = clean_geometry(MultiPolygon([east, west]))
  assert out.is_valid and lon_range(out) == (-180.0, 180.0)
  assert clean_geometry(square(179.0, 0, 0.5)).bounds == (179.0, 0.0, 179.5, 0.5)    # far from 180: untouched


def test_latitudes_a_hair_past_the_pole_snap_onto_it():
  # regression: Navigator's NEAFC / NASCO areas reach 90.00000000000006, which check_parquet rejects
  g = Polygon([(-40, 36), (50, 36), (50, 90.00000000000006), (-40, 90.00000000000006), (-40, 36)])
  assert clean_geometry(g).bounds == (-40.0, 36.0, 50.0, 90.0)
  south = Polygon([(0, -90.00000000000006), (10, -90.00000000000006), (10, -80), (0, -80), (0, -90.00000000000006)])
  assert clean_geometry(south).bounds[1] == -90.0


def test_polygon_west_of_minus_180_is_split():
  g = Polygon([(-190, 0), (-170, 0), (-170, 5), (-190, 5), (-190, 0)])
  out = split_antimeridian(g)
  assert lon_range(out) == (-180.0, 180.0) and out.area == pytest.approx(g.area)


def test_hole_stays_with_its_half():
  shell = [(170, 0), (190, 0), (190, 10), (170, 10), (170, 0)]
  hole = [(172, 2), (176, 2), (176, 4), (172, 4), (172, 2)]
  out = split_antimeridian(Polygon(shell, [hole]))
  assert out.area == pytest.approx(200 - 8)
  assert len(out.geoms) == 2


def test_already_split_input_is_idempotent():
  east = Polygon([(170, 0), (180, 0), (180, 10), (170, 10), (170, 0)])
  west = Polygon([(-180, 0), (-170, 0), (-170, 10), (-180, 10), (-180, 0)])
  out = clean_geometry(MultiPolygon([east, west]))
  assert out.area == pytest.approx(200) and lon_range(out) == (-180.0, 180.0)


def test_ring_that_encircles_a_pole_is_refused():
  wrap = [(170, 80), (-100, 80), (-10, 80), (80, 80), (170, 80)]   # four 90 degree steps: a full turn that does not close
  with pytest.raises(NotImplementedError):
    split_antimeridian(Polygon(wrap))


def test_invalid_bowtie_is_made_valid():
  bow = Polygon([(0, 0), (2, 2), (2, 0), (0, 2), (0, 0)])
  assert not bow.is_valid
  out = clean_geometry(bow)
  assert out.is_valid and out.geom_type == "MultiPolygon" and out.area == pytest.approx(2.0)


def test_empty_or_non_polygon_gives_none():
  assert clean_geometry(None) is None
  assert clean_geometry(shapely.geometry.Point(1, 1)) is None
  assert clean_geometry(Polygon()) is None


def test_exterior_is_counter_clockwise():
  cw = Polygon([(0, 0), (0, 1), (1, 1), (1, 0), (0, 0)])
  assert not cw.exterior.is_ccw
  out = clean_geometry(cw)
  assert out.geoms[0].exterior.is_ccw


def test_esri_rings_clockwise_outer_ccw_hole():
  outer = [[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]]            # clockwise
  hole = [[2, 2], [8, 2], [8, 8], [2, 8], [2, 2]]                  # counter-clockwise
  other = [[20, 0], [20, 5], [25, 5], [25, 0], [20, 0]]            # a second outer
  gj = esri_json_to_geojson({"rings": [outer, hole, other]})
  assert gj["type"] == "MultiPolygon"
  g = shapely.geometry.shape(gj)
  assert g.area == pytest.approx(100 - 36 + 25)
  assert esri_json_to_geojson({"rings": []}) is None and esri_json_to_geojson(None) is None


def test_union_merges_the_overlapping_parts_of_one_place_and_keeps_the_others_apart():
  from gazetteer.geom import union_polygons
  out = union_polygons([square(0, 0), square(0.5, 0), square(1.5, 0), square(10, 10), None, Polygon()])
  assert out.geom_type == "MultiPolygon" and len(out.geoms) == 2 and out.is_valid
  assert out.area == pytest.approx(3.5) and out.bounds == (0.0, 0.0, 11.0, 11.0)       # 0..2.5 x 0..1, and the square apart
  assert all(p.exterior.is_ccw for p in out.geoms)
  assert union_polygons([]) is None and union_polygons([None, Polygon()]) is None


def test_union_cuts_a_part_that_jumps_the_dateline_before_merging():
  from gazetteer.geom import union_polygons
  jump = Polygon([(179, 0), (-179, 0), (-179, 1), (179, 1), (179, 0)])     # 2 degrees wide, across +/-180
  out = union_polygons([jump, square(178.5, 0)])                           # the square overlaps its eastern half
  assert lon_range(out) == (-180.0, 180.0) and max_edge_span(out) < 180
  assert out.area == pytest.approx(2.5)                                    # 178.5..180 and -180..-179, never the globe
  assert sorted(p.bounds for p in out.geoms) == [(-180.0, 0.0, -179.0, 1.0), (178.5, 0.0, 180.0, 1.0)]


def test_area_on_the_spheroid_is_shell_minus_holes_whichever_way_the_rings_wind():
  from gazetteer.geom import area_km2
  cell = square(-82.0, 24.0)                                                # a 1-degree cell centred on 24.5 N
  assert area_km2(cell) == pytest.approx(11226.7, rel=1e-4)                 # 110.767 km x 101.354 km (M, N cos(lat))
  clockwise = Polygon(list(cell.exterior.coords)[::-1])
  assert area_km2(clockwise) == pytest.approx(area_km2(cell), rel=1e-12)    # places 2.0.0's PMNM row has clockwise shells
  hole = square(-81.75, 24.25, 0.5)
  holed = Polygon(cell.exterior.coords, [list(hole.exterior.coords)])       # the hole winds the same way as the shell
  assert area_km2(holed) == pytest.approx(area_km2(cell) - area_km2(hole), rel=1e-12)
  assert area_km2(MultiPolygon([cell, square(-80.0, 24.0)])) == pytest.approx(2 * area_km2(cell), rel=1e-9)
  assert area_km2(None) == 0 and area_km2(Polygon()) == 0


def test_rings_counterclockwise_is_true_only_when_every_shell_and_hole_winds_as_geoparquet_states():
  from gazetteer.geom import rings_counterclockwise
  ccw = square(0, 0)
  hole_cw = [(0.25, 0.25), (0.25, 0.75), (0.75, 0.75), (0.75, 0.25), (0.25, 0.25)]
  good = MultiPolygon([Polygon(ccw.exterior.coords, [hole_cw]), square(5, 5)])
  assert rings_counterclockwise([good]) and rings_counterclockwise([clean_geometry(good), clean_geometry(square(9, 9))])
  cw_shell = MultiPolygon([Polygon(list(ccw.exterior.coords)[::-1])])
  ccw_hole = MultiPolygon([Polygon(ccw.exterior.coords, [hole_cw[::-1]])])
  assert not rings_counterclockwise([good, cw_shell]) and not rings_counterclockwise([ccw_hole])
  assert rings_counterclockwise([]) and rings_counterclockwise([shapely.Point(0, 0)])


def test_simplify_keeps_every_part_and_hole_and_drops_the_vertices_within_the_tolerance():
  import numpy as np
  from gazetteer.geom import simplify_checked
  t = np.linspace(0, 1, 100, endpoint=False)
  wavy = np.c_[t, 0.0005 * np.sin(t * 60)]                                  # a bottom edge that wanders by 0.0005 degrees
  shell = np.concatenate([wavy, [(1, 0), (1, 1), (0, 1), (0, 0)]])
  islet = [(0.4, 0.4), (0.4, 0.4004), (0.4004, 0.4004), (0.4004, 0.4), (0.4, 0.4)]      # a hole smaller than the tolerance
  g = clean_geometry(MultiPolygon([Polygon(shell, [islet]), square(5, 5, 0.0005)]))    # and a part smaller than it
  out = simplify_checked(g, 0.001)
  assert out.geom_type == "MultiPolygon" and out.is_valid and len(out.geoms) == 2
  assert [len(p.interiors) for p in out.geoms] == [1, 0]                    # topology preserved: nothing is lost
  # the shell is its 4 corners again; a ring smaller than the tolerance is kept as the least a ring can be, a triangle
  assert [shapely.get_num_coordinates(r) for p in out.geoms for r in (p.exterior, *p.interiors)] == [5, 4, 4]
  assert shapely.get_num_coordinates(g) == 114
  assert all(p.exterior.is_ccw for p in out.geoms)


def test_simplify_fails_when_the_area_changes_by_more_than_the_allowed_share():
  from gazetteer.geom import simplify_checked
  bump = clean_geometry(Polygon([(0, 0), (1, 0), (1, 1), (0.5, 1.05), (0, 1)]))        # the bump is 2.4 % of the area
  with pytest.raises(ValueError, match=r"simplifying by 0\.1 degrees changes the area by 2\.\d+% .* more than the 0\.2% allowed"):
    simplify_checked(bump, 0.1)
  assert shapely.get_num_coordinates(simplify_checked(bump, 0.1, max_area_change=0.05)) == 5
  assert shapely.get_num_coordinates(simplify_checked(bump, 0.01)) == 6     # within the tolerance nothing moves

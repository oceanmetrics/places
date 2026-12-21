"""gazetteer/stats_rekey.py: a unit of place statistics copied from NMS:<CODE> to ONMS:<CODE> when the outline is the
same, one test per rule, on synthetic files shaped like the published ones (cmems_salinity/so/NMS:CINMS, 2026-11-01)."""
import datetime as dt
import io
import json

import pyarrow as pa
import pyarrow.parquet as pq
import pytest
import shapely

from conftest import square
from gazetteer import stats_rekey as sr

NOW = "2026-12-21T15:00:00Z"
DS, VAR, NEW, OLD = "cmems_salinity", "so", "ONMS:CINMS", "NMS:CINMS"
WKB = shapely.to_wkb(square(-120.6, 33.4), output_dimension=2)
CARRIED = {"carried": True, "why": "the WKB of NMS:CINMS, byte for byte", "geometry_sha256": "ab" * 32}


def table(place=OLD, rows=3):
  return pa.table({
    "date": pa.array([dt.date(2022, 6, 16) + dt.timedelta(days=30 * i) for i in range(rows)], pa.date32()),
    "n": pa.array([77] * rows, pa.int64()), "mean": pa.array([33.7 + i / 10 for i in range(rows)], pa.float64()),
    "min": pa.array([33.5] * rows, pa.float32()), "place_id": pa.array([place] * rows, pa.string()),
    "dataset_id": pa.array([DS] * rows, pa.string()), "variable": pa.array([VAR] * rows, pa.string())})


def parquet(t):
  buf = io.BytesIO()
  pq.write_table(t, buf, compression="zstd")
  return buf.getvalue()


def prov(place=OLD):
  return {"place_id": place, "dataset_id": DS, "variable": VAR, "categorical": False, "start_date": "2022-06-16",
          "lobes": 1, "mask_cells": 89, "axes": [{"bbox": [-120.64208, 33.36241, -118.90712, 34.20707], "lon": [-120.5, -119]}],
          "griddap_requests": 1, "rows": 3, "bytes": 3521, "generated": "2026-11-01T16:35:13Z", "sql": "SELECT 1"}


def item(place=OLD, data=b"d", provenance=b"p", coll="places", coll_href="../../places/collection.json",
         coll_title="National Marine Sanctuaries (NMS codes)"):
  return {
    "type": "Feature", "stac_version": "1.1.0", "id": sr.item_id(DS, VAR, place), "collection": "stats",
    "geometry": {"type": "MultiPolygon", "coordinates": [[[[-120.64208, 33.36241], [-118.90712, 33.36241],
                                                           [-118.90712, 34.20707], [-120.64208, 34.20707], [-120.64208, 33.36241]]]]},
    "bbox": [-120.64208, 33.36241, -118.90712, 34.20707],
    "properties": {
      "title": "Channel Islands National Marine Sanctuary — so (cmems_salinity)",
      "description": f"Precomputed daily statistics of so from CMEMS salinity over Channel Islands National Marine Sanctuary ({place}), "
                     "2022-06-16 to 2025-02-15.",
      "datetime": None, "start_datetime": "2022-06-16T00:00:00Z", "end_datetime": "2025-02-15T00:00:00Z",
      "created": "2026-11-01T16:35:13Z", "table:row_count": 3, "gazetteer:collection": coll,
      "erddap-places:place_id": place, "erddap-places:dataset_id": DS, "erddap-places:variable": VAR,
      "erddap-places:status": "complete", "erddap-places:mask_cells": 89},
    "assets": {
      "data": {"href": f"../{DS}/{VAR}/{place}.parquet", "type": "application/vnd.apache.parquet", "roles": ["data"],
               "table:columns": [{"name": "date", "type": "date", "description": "UTC day of the time step"},
                                 {"name": "place_id", "type": "string", "description": "gazetteer place id, e.g. "
                                  + ("ONMS:HIHWNMS" if place.startswith("ONMS:") else "NMS:HIHWNMS")}],
               "file:size": len(data), "file:checksum": sr.multihash(data)},
      "provenance": {"href": f"../{DS}/{VAR}/{place}.provenance.json", "type": "application/json", "roles": ["metadata"],
                     "file:size": len(provenance), "file:checksum": sr.multihash(provenance)}},
    "links": [{"rel": "root", "href": "../../catalog.json", "type": "application/json"},
              {"rel": "related", "href": f"../../erddap/{DS}/collection.json", "type": "application/json", "title": "CMEMS salinity"},
              {"rel": "related", "href": coll_href, "type": "application/json", "title": coll_title}]}


def published(place=OLD, **over):
  """the store with the three files of the unit of `place` (and anything in `over`, rel -> bytes or None)"""
  data, p = parquet(table(place)), sr.js_text(prov(place)).encode()
  rels = sr.unit_rels(DS, VAR, place)
  files = {rels["data"]: data, rels["provenance"]: p, rels["item"]: sr.js_text(item(place, data, p)).encode()}
  files.update(over)
  return lambda rel: files.get(rel)


# names ----
def test_the_new_id_names_its_old_twin_and_the_unit_files():
  assert sr.old_id("ONMS:CINMS") == "NMS:CINMS"
  with pytest.raises(ValueError, match="NMS:CINMS: not an ONMS: id"):
    sr.old_id("NMS:CINMS")
  assert sr.unit_rels(DS, VAR, NEW) == {"data": "stats/cmems_salinity/so/ONMS:CINMS.parquet",
                                        "provenance": "stats/cmems_salinity/so/ONMS:CINMS.provenance.json",
                                        "item": "stats/items/cmems_salinity_so_ONMS-CINMS.json"}


# the outlines ----
def test_only_an_outline_carried_byte_for_byte_is_carried():
  new = [{"place_id": "ONMS:CINMS", "geometry": WKB}, {"place_id": "ONMS:FKNMS", "geometry": shapely.to_wkb(square(-82, 24))},
         {"place_id": "ONMS:NEW", "geometry": WKB}]
  old = [{"place_id": "NMS:CINMS", "geometry": WKB}, {"place_id": "NMS:FKNMS", "geometry": shapely.to_wkb(square(-82, 24.5))}]
  got = sr.carried_outlines(new, old)
  assert got["ONMS:CINMS"]["carried"] is True and len(got["ONMS:CINMS"]["geometry_sha256"]) == 64
  assert got["ONMS:FKNMS"] == {"carried": False, "why": "its outline is not the outline of NMS:FKNMS (rebuilt)"}
  assert got["ONMS:NEW"] == {"carried": False, "why": "places has no NMS:NEW"}


def test_the_same_shape_in_other_bytes_is_not_the_same_outline():
  """a geometry written again (another ring start, here) would mask the same cells only by chance: bytes decide"""
  ring = list(square(-120.6, 33.4).exterior.coords)[:-1]
  other = shapely.to_wkb(shapely.Polygon(ring[1:] + ring[:1]), output_dimension=2)
  assert other != WKB and shapely.from_wkb(other).equals(shapely.from_wkb(WKB))
  got = sr.carried_outlines([{"place_id": NEW, "geometry": other}], [{"place_id": OLD, "geometry": WKB}])
  assert got[NEW]["carried"] is False


# the three files ----
def test_the_rows_keep_every_value_and_take_the_new_id():
  got = sr.rekey_table(table(), OLD, NEW)
  assert got.schema.equals(table().schema) and set(got["place_id"].to_pylist()) == {NEW}
  assert got.drop_columns(["place_id"]).equals(table().drop_columns(["place_id"]))


def test_a_file_with_rows_of_another_place_is_refused():
  mixed = pa.concat_tables([table(), table("NMS:MBNMS", 1)])
  with pytest.raises(ValueError, match=r"place_id holds \['NMS:MBNMS'\], not only NMS:CINMS"):
    sr.rekey_table(mixed, OLD, NEW)
  with pytest.raises(ValueError, match="no place_id column"):
    sr.rekey_table(table().drop_columns(["place_id"]), OLD, NEW)


def test_the_file_is_written_as_the_engine_writes_its_files():
  data = sr.parquet_bytes(sr.rekey_table(table().replace_schema_metadata({"x": "y"}), OLD, NEW))
  meta = pq.ParquetFile(io.BytesIO(data)).metadata
  assert meta.num_row_groups == 1 and {meta.row_group(0).column(j).compression for j in range(meta.num_columns)} == {"ZSTD"}
  assert pq.read_table(io.BytesIO(data)).schema.metadata is None


def test_the_provenance_says_it_is_the_old_computation_carried_over():
  got = sr.rekey_provenance(prov(), OLD, NEW, 5421, CARRIED, NOW)
  assert {k: v for k, v in got.items() if k not in ("place_id", "bytes", "carried_from")} == {
    k: v for k, v in prov().items() if k not in ("place_id", "bytes")}
  assert (got["place_id"], got["bytes"], got["generated"]) == (NEW, 5421, "2026-11-01T16:35:13Z")
  c = got["carried_from"]
  assert (c["place_id"], c["collection"], c["data"], c["item"], c["rekeyed"]) == (
    OLD, "places", "NMS:CINMS.parquet", "../../items/cmems_salinity_so_NMS-CINMS.json", NOW)
  assert c["note"].startswith("the same computation as NMS:CINMS: the outline of ONMS:CINMS in noaa_sanctuaries is byte for byte")
  with pytest.raises(ValueError, match="the provenance is of NMS:MBNMS, not NMS:CINMS"):
    sr.rekey_provenance(prov("NMS:MBNMS"), OLD, NEW, 1, CARRIED, NOW)


def test_the_item_is_the_engines_item_of_the_new_id_plus_where_it_came_from():
  """an Item the engine wrote for ONMS:CINMS (2026-12-20) differs from its NMS:CINMS twin in the id, the place id, the
  collection, the description, the hrefs, sizes and checksums, the column example and the place collection's link"""
  files = {"data": b"new data", "provenance": b"new provenance"}
  got = sr.rekey_item(item(), OLD, NEW, files, CARRIED, NOW)
  engine = item(NEW, files["data"], files["provenance"], "noaa_sanctuaries", "../../noaa_sanctuaries/collection.json",
                "NOAA National Marine Sanctuaries")
  extra_props = {"updated", "gazetteer:carried_from"}
  assert {k: v for k, v in got.items() if k not in ("properties", "links")} == {
    k: v for k, v in engine.items() if k not in ("properties", "links")}
  assert {k: v for k, v in got["properties"].items() if k not in extra_props} == engine["properties"]
  assert got["links"][:-1] == engine["links"]
  assert got["links"][-1] == {"rel": "derived_from", "href": "./cmems_salinity_so_NMS-CINMS.json", "type": "application/geo+json",
                              "title": "the same statistics under the place's earlier id NMS:CINMS (the same outline)"}
  assert got["properties"]["updated"] == NOW and got["properties"]["gazetteer:carried_from"]["item"] == "./cmems_salinity_so_NMS-CINMS.json"
  assert sr.check_item(got) == [] and item()["id"] == "cmems_salinity_so_NMS-CINMS"            # the input is untouched


def test_an_item_of_another_unit_is_refused():
  with pytest.raises(ValueError, match="is not the unit of NMS:MBNMS"):
    sr.rekey_item(item(), "NMS:MBNMS", "ONMS:MBNMS", {"data": b"", "provenance": b""}, CARRIED, NOW)


def test_the_json_is_written_as_the_engine_writes_it():
  text = sr.js_text(item())
  assert sr.reproduces(text) and text.endswith("}\n") and "—" in text and '"datetime": null' in text
  assert not sr.reproduces('{\n  "x": 1e-07\n}\n'.replace("1e-07", "1e-7"))    # JavaScript's form of a number Python prints otherwise


def test_an_item_the_collection_could_not_list_is_named():
  bad = {**item(), "id": "cmems_salinity_so_ONMS-CINMS"}
  assert sr.check_item(bad) == ["the id is not its dataset, variable and place's"]
  assert sr.check_item({**item(), "geometry": None}) == ["no lobe boxes"]


# one unit ----
def test_a_unit_is_written_whole(tmp_path):
  got = sr.rekey_unit(published(), DS, VAR, NEW, CARRIED, tmp_path, NOW)
  assert (got["verdict"], got["why"]) == ("written", "NMS:CINMS's rows, 3 of them")
  files = sorted(str(p.relative_to(tmp_path)) for p in tmp_path.rglob("*") if p.is_file())
  assert files == ["stats/cmems_salinity/so/ONMS:CINMS.parquet", "stats/cmems_salinity/so/ONMS:CINMS.provenance.json",
                   "stats/items/cmems_salinity_so_ONMS-CINMS.json"]
  it = json.loads((tmp_path / files[2]).read_text())
  data, pv = (tmp_path / files[0]).read_bytes(), (tmp_path / files[1]).read_bytes()
  assert it["assets"]["data"]["file:checksum"] == sr.multihash(data) and it["assets"]["provenance"]["file:size"] == len(pv)
  assert json.loads(pv)["bytes"] == len(data) and set(pq.read_table(io.BytesIO(data))["place_id"].to_pylist()) == {NEW}
  assert got["files"]["item"]["key"] == "gazetteer/stats/items/cmems_salinity_so_ONMS-CINMS.json"


@pytest.mark.parametrize("over,carried,verdict,why", [
  ({}, {"carried": False, "why": "its outline is not the outline of NMS:CINMS (rebuilt)"}, "outline differs",
   "its outline is not the outline of NMS:CINMS (rebuilt)"),
  ({"stats/items/cmems_salinity_so_ONMS-CINMS.json": b"{}"}, CARRIED, "published already",
   "stats/items/cmems_salinity_so_ONMS-CINMS.json is in the store"),
  ({"stats/cmems_salinity/so/ONMS:CINMS.parquet": b"x"}, CARRIED, "published in part already",
   "stats/cmems_salinity/so/ONMS:CINMS.parquet is in the store without its Item"),
  ({"stats/cmems_salinity/so/NMS:CINMS.provenance.json": None}, CARRIED, "no NMS: unit",
   "stats/cmems_salinity/so/NMS:CINMS.provenance.json not published"),
  ({"stats/cmems_salinity/so/NMS:CINMS.parquet": b"other bytes"}, CARRIED, "the NMS: files do not match their Item",
   "data differ from the checksum the Item records"),
])
def test_a_unit_that_cannot_be_copied_is_left_and_named(tmp_path, over, carried, verdict, why):
  got = sr.rekey_unit(published(**over), DS, VAR, NEW, carried, tmp_path, NOW)
  assert (got["verdict"], got["why"]) == (verdict, why) and not any(tmp_path.iterdir())


def test_a_unit_whose_json_cannot_be_written_again_the_same_is_left(tmp_path):
  rels = sr.unit_rels(DS, VAR, OLD)
  p = json.dumps(prov()).encode()                                   # compact: not the engine's form
  data = parquet(table())
  read = published(**{rels["provenance"]: p, rels["item"]: sr.js_text(item(OLD, data, p)).encode()})
  got = sr.rekey_unit(read, DS, VAR, NEW, CARRIED, tmp_path, NOW)
  assert got["verdict"] == "the NMS: files do not match their Item" and "copy it by hand" in got["why"]


# the units and the run ----
def test_the_units_are_the_onms_entries_of_the_pending_list():
  coll = {"erddap-places:pending": [{"id": "a", "dataset_id": DS, "variable": VAR, "place_id": NEW},
                                    {"id": "b", "dataset_id": DS, "variable": VAR, "place_id": "PSGID:1"}]}
  assert sr.pending_units(coll) == [(DS, VAR, NEW)] and sr.pending_units({}) == []
  assert sr.parse_unit("cmems_salinity/so/ONMS:CINMS") == (DS, VAR, NEW)
  with pytest.raises(Exception, match="a unit is DATASET/VARIABLE/ONMS:CODE"):
    sr.parse_unit("cmems_salinity/so/NMS:CINMS")


def test_the_upload_sends_the_items_last_keeps_history_and_deletes_nothing(tmp_path):
  cmd = sr.publish_command(tmp_path)
  assert cmd == ('"$OM_PUBLISH" --really --keep-history --include \'*.parquet\' --include \'*.provenance.json\' '
                 f"--include 'items/*.json' --last '*.provenance.json' --last 'items/*' {tmp_path}/stats gazetteer/stats")
  assert "delete" not in cmd and "rm " not in cmd


def test_the_command_line_writes_the_folder_the_report_and_the_command(tmp_path, monkeypatch, capsys):
  store = {"stats/collection.json": json.dumps({"erddap-places:pending": [
    {"dataset_id": DS, "variable": VAR, "place_id": NEW}, {"dataset_id": DS, "variable": VAR, "place_id": "ONMS:FKNMS"}]}).encode()}
  for slug, rows in (("noaa_sanctuaries", [(NEW, WKB), ("ONMS:FKNMS", shapely.to_wkb(square(-82, 24)))]),
                     ("places", [(OLD, WKB), ("NMS:FKNMS", shapely.to_wkb(square(-82, 24.5)))])):
    store[f"{slug}/places.parquet"] = parquet(pa.table({"place_id": [r[0] for r in rows], "geometry": [r[1] for r in rows]}))
  unit = published()
  monkeypatch.setattr(sr, "reader", lambda base: lambda rel: store.get(rel, unit(rel)))
  out = tmp_path / "out"
  assert sr.main(["--published-base", "store:gazetteer", "--out", str(out)]) == 0
  rep = json.loads((out / "rekey.json").read_text())
  assert [(r["place_id"], r["verdict"]) for r in rep["results"]] == [(NEW, "written"), ("ONMS:FKNMS", "outline differs")]
  text = capsys.readouterr().out
  assert text.startswith("2 unit(s): 1 written, 1 outline differs\n  cmems_salinity/so/ONMS:FKNMS: outline differs")
  assert f"--last 'items/*' {out}/stats gazetteer/stats" in text and (out / "rekey.txt").read_text() == text

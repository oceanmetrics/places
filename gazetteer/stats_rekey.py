"""Re-key published place statistics from a sanctuary's earlier id `NMS:<CODE>` to its id `ONMS:<CODE>`.

The one sanctuary collection (2026-12-19, plan item B2): `noaa_sanctuaries` (`ONMS:<CODE>`) replaced `places`
(`NMS:<CODE>`), and 17 of its 18 rows carry the geometry of the `places` row byte for byte (`sources/noaa/
sanctuaries.lock.json`); only Florida Keys was rebuilt on its 2025 outline. A unit's statistics (one dataset, one
variable, one place: a parquet, its provenance and its STAC Item under `gazetteer/stats/`) depend on the place only
through its outline, so for those 17 the `NMS:` unit is already the `ONMS:` unit's computation. The engine cannot
compute the Copernicus Marine units again for now (the ERDDAP that serves `cmems_*` answers 404), so they stay
`pending` in `stats/collection.json`, read from their `NMS:` Items by the Dashboards adapters.

This copies such a unit to its `ONMS:` id, into a folder to upload (`--out`), never in the store itself:

- **only a carried outline**: the `ONMS:` row of the published `noaa_sanctuaries/places.parquet` must hold the WKB of
  the `NMS:` row of `places/places.parquet` byte for byte (`carried_outlines()`); Florida Keys does not and stays pending.
- **the data**: the `NMS:` parquet's rows with `place_id` rewritten and nothing else (`rekey_table()`), its schema and
  ZSTD kept; the `NMS:` file must match the checksum its Item records, and every row must be the `NMS:` place's.
- **the provenance**: the `NMS:` provenance with `place_id` and `bytes` the new file's, and `carried_from` saying it is
  the same computation, read from the `NMS:` files, because the outline is the same (`rekey_provenance()`).
- **the Item**: what the engine writes for an `ONMS:` unit (an engine-written one differs from its `NMS:` twin only in
  these): the id, `erddap-places:place_id`, `gazetteer:collection`, the id in the description, the assets' hrefs, sizes
  and checksums, the place_id column's example and the `related` link to the place's collection; plus `updated`,
  `gazetteer:carried_from` and a `derived_from` link to the `NMS:` Item (`rekey_item()`). The JSON is written as the
  engine writes it (`JSON.stringify(x, null, 2)`); a unit whose files this cannot reproduce is not copied.
- **never over anything published**: a unit whose `ONMS:` Item or data file is in the store already is left alone.

Nothing is deleted: the `NMS:` files stay where they are (the old links, and the Dashboards values that cite them).
Upload the folder with platform's om-publish.sh (parquet and provenance first, the Items last; the command is printed),
and the next daily stats job of oceanmetrics/indicators (`stats_unit.sh collection`) lists the new Items, so the units
leave `erddap-places:pending`. By default the units are the `ONMS:` entries of that pending list.

  python -m gazetteer.stats_rekey --published-base store:gazetteer --out DIR [--unit DATASET/VARIABLE/ONMS:CODE ...]
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import io
import json
import shlex
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Callable

import pyarrow as pa
import pyarrow.parquet as pq

OLD_PREFIX, NEW_PREFIX = "NMS:", "ONMS:"
OLD_COLL, NEW_COLL = "places", "noaa_sanctuaries"
# the place collection's title in an Item's `related` link, as the engine writes it (om_extract.stac.collection_title)
NEW_COLL_TITLE = "NOAA National Marine Sanctuaries"
STORAGE = "https://storage.oceanmetrics.io/gazetteer"
CARRIED = ("the same computation as {old}: the outline of {new} in noaa_sanctuaries is byte for byte the outline of {old} "
           "in places, so the place's mask on the grid, and so every row, are the same; the rows are those of the {old} "
           "file with place_id rewritten, copied because the dataset cannot be computed again for now")
WRITTEN, PUBLISHED, PARTIAL, NO_OLD, OUTLINE, MISMATCH = (
  "written", "published already", "published in part already", f"no {OLD_PREFIX} unit", "outline differs",
  f"the {OLD_PREFIX} files do not match their Item")

#: a read of the published catalog: the bytes of `rel` (e.g. `stats/items/x.json`), None when it is not published
Read = Callable[[str], "bytes | None"]


# names ----
def old_id(place_id: str) -> str:
  """`ONMS:CINMS` -> `NMS:CINMS` (the 18 codes are the same in both collections)."""
  if not place_id.startswith(NEW_PREFIX):
    raise ValueError(f"{place_id}: not an {NEW_PREFIX} id")
  return OLD_PREFIX + place_id[len(NEW_PREFIX):]


def item_id(dataset_id: str, variable: str, place_id: str) -> str:
  """the Item id the engine gives a unit (om_extract.stac.item_id): every ':' of the place as '-'."""
  return f"{dataset_id}_{variable}_{place_id.replace(':', '-')}"


def unit_rels(dataset_id: str, variable: str, place_id: str) -> dict[str, str]:
  """the unit's three files under the gazetteer: {data, provenance, item} (the colon kept in the file names)."""
  return {"data": f"stats/{dataset_id}/{variable}/{place_id}.parquet",
          "provenance": f"stats/{dataset_id}/{variable}/{place_id}.provenance.json",
          "item": f"stats/items/{item_id(dataset_id, variable, place_id)}.json"}


def multihash(data: bytes) -> str:
  """`file:checksum`: the sha2-256 multihash (`1220` + the hex digest)."""
  return "1220" + hashlib.sha256(data).hexdigest()


def js_text(obj) -> str:
  """the JSON text the engine writes (`JSON.stringify(x, null, 2)` + a newline) for what it holds: Python writes the same
  for these files (checked per file by `reproduces()`)."""
  return json.dumps(obj, indent=2, ensure_ascii=False) + "\n"


def reproduces(text: str) -> bool:
  """whether `js_text()` gives back this file's bytes from its own parse (a number JavaScript and Python print
  differently, `1e-7` and `1e-07`, would not), so a rewritten file differs from it only in what was rewritten."""
  return js_text(json.loads(text)) == text


# the outlines ----
def carried_outlines(new_rows: list[dict], old_rows: list[dict]) -> dict[str, dict]:
  """{ONMS id: {carried, why, geometry_sha256}} for every `ONMS:` row of noaa_sanctuaries: carried when the `NMS:` row
  of places with the same code holds the same WKB, byte for byte."""
  old = {r["place_id"]: r["geometry"] for r in old_rows}
  out = {}
  for r in new_rows:
    pid = r["place_id"]
    if not pid.startswith(NEW_PREFIX):
      continue
    o = old.get(old_id(pid))
    if o is None:
      out[pid] = {"carried": False, "why": f"places has no {old_id(pid)}"}
    elif bytes(o) != bytes(r["geometry"]):
      out[pid] = {"carried": False, "why": f"its outline is not the outline of {old_id(pid)} (rebuilt)"}
    else:
      out[pid] = {"carried": True, "why": f"the WKB of {old_id(pid)}, byte for byte",
                  "geometry_sha256": hashlib.sha256(bytes(o)).hexdigest()}
  return out


# the three files ----
def rekey_table(table: pa.Table, old: str, new: str) -> pa.Table:
  """the rows of a stats file with `place_id` `old` -> `new`, every other column and the schema untouched. a row of
  another place is an error."""
  i = table.schema.get_field_index("place_id")
  if i < 0:
    raise ValueError("no place_id column")
  ids = set(table.column(i).to_pylist())
  if ids - {old}:
    raise ValueError(f"place_id holds {sorted(map(str, ids - {old}))}, not only {old}")
  col = pa.array([new] * table.num_rows, type=table.schema.field(i).type)
  return table.set_column(i, table.schema.field(i), col)


def parquet_bytes(table: pa.Table) -> bytes:
  """the file as the engine's are: ZSTD, one row group (the engine's files are a few thousand rows), no key-value
  metadata."""
  buf = io.BytesIO()
  pq.write_table(table.replace_schema_metadata(None), buf, compression="zstd", row_group_size=max(table.num_rows, 1))
  return buf.getvalue()


def rekey_provenance(prov: dict, old: str, new: str, data_bytes: int, carried: dict, now: str) -> dict:
  """the `NMS:` provenance as the `ONMS:` file's: `place_id`, `bytes` (the new file's size) and `carried_from`; the
  computation's own keys (`generated`, the griddap URLs, the mask, the SQL) as they were."""
  if prov.get("place_id") != old:
    raise ValueError(f"the provenance is of {prov.get('place_id')}, not {old}")
  ds, var = prov["dataset_id"], prov["variable"]
  out = {**prov, "place_id": new, "bytes": data_bytes}
  out["carried_from"] = {
    "place_id": old, "collection": OLD_COLL, "data": f"{old}.parquet", "provenance": f"{old}.provenance.json",
    "item": f"../../items/{item_id(ds, var, old)}.json", "geometry_sha256": carried["geometry_sha256"],
    "note": CARRIED.format(old=old, new=new), "rekeyed": now}
  return out


def rekey_item(item: dict, old: str, new: str, files: dict[str, bytes], carried: dict, now: str) -> dict:
  """the `NMS:` Item as the engine writes the `ONMS:` unit's, with `files` the new data and provenance bytes."""
  p = item["properties"]
  ds, var = p["erddap-places:dataset_id"], p["erddap-places:variable"]
  if item.get("id") != item_id(ds, var, old) or p.get("erddap-places:place_id") != old:
    raise ValueError(f"the Item {item.get('id')} is not the unit of {old}")
  if p.get("description", "").count(f"({old})") != 1:
    raise ValueError(f"the Item's description does not name ({old}) once")
  out = json.loads(json.dumps(item))
  out["id"] = item_id(ds, var, new)
  q = out["properties"]
  q["description"] = q["description"].replace(f"({old})", f"({new})")
  q["updated"] = now
  q["gazetteer:collection"] = NEW_COLL
  q["erddap-places:place_id"] = new
  q["gazetteer:carried_from"] = {"place_id": old, "collection": OLD_COLL, "item": f"./{item['id']}.json",
                                 "geometry_sha256": carried["geometry_sha256"], "note": CARRIED.format(old=old, new=new)}
  rels = unit_rels(ds, var, new)
  for key in ("data", "provenance"):
    a = out["assets"][key]
    a["href"] = "../" + rels[key].removeprefix("stats/")
    a["file:size"], a["file:checksum"] = len(files[key]), multihash(files[key])
  for c in out["assets"]["data"].get("table:columns") or []:
    if c.get("name") == "place_id":
      c["description"] = c["description"].replace(f"e.g. {OLD_PREFIX}", f"e.g. {NEW_PREFIX}")
  links = []
  for lk in out["links"]:
    if lk.get("rel") == "related" and lk.get("href") == f"../../{OLD_COLL}/collection.json":
      lk = {**lk, "href": f"../../{NEW_COLL}/collection.json", "title": NEW_COLL_TITLE}
    links.append(lk)
  links.append({"rel": "derived_from", "href": f"./{item['id']}.json", "type": "application/geo+json",
                "title": f"the same statistics under the place's earlier id {old} (the same outline)"})
  out["links"] = links
  return out


def check_item(item: dict) -> list[str]:
  """what the stats collection's rebuild (om_extract.stats_collection.item_ref) requires of an Item, as problems."""
  p = item.get("properties") or {}
  errs = [f"no {k}" for k in ("start_datetime", "end_datetime", "erddap-places:dataset_id", "erddap-places:variable",
                              "erddap-places:place_id") if not p.get(k)]
  if not errs and item.get("id") != item_id(p["erddap-places:dataset_id"], p["erddap-places:variable"],
                                            p["erddap-places:place_id"]):
    errs.append("the id is not its dataset, variable and place's")
  if (item.get("geometry") or {}).get("type") != "MultiPolygon" or not item.get("bbox"):
    errs.append("no lobe boxes")
  return errs


# one unit ----
def rekey_unit(read: Read, dataset_id: str, variable: str, new: str, carried: dict, out: Path, now: str) -> dict:
  """copy one unit to its `ONMS:` id under `out` (`out/stats/...`): {unit, verdict, why, files}; nothing is written
  unless all three files are."""
  old = old_id(new)
  res = {"unit": f"{dataset_id}/{variable}/{new}", "dataset_id": dataset_id, "variable": variable, "place_id": new,
         "from": old, "verdict": None, "why": None, "files": {}}
  if not carried.get("carried"):
    return {**res, "verdict": OUTLINE, "why": carried.get("why") or "not a row of noaa_sanctuaries"}
  nr, orl = unit_rels(dataset_id, variable, new), unit_rels(dataset_id, variable, old)
  if read(nr["item"]) is not None:
    return {**res, "verdict": PUBLISHED, "why": f"{nr['item']} is in the store"}
  if read(nr["data"]) is not None:
    return {**res, "verdict": PARTIAL, "why": f"{nr['data']} is in the store without its Item"}
  raw = {k: read(orl[k]) for k in ("item", "data", "provenance")}
  if any(v is None for v in raw.values()):
    return {**res, "verdict": NO_OLD, "why": ", ".join(orl[k] for k, v in raw.items() if v is None) + " not published"}
  item_text, prov_text = raw["item"].decode("utf-8"), raw["provenance"].decode("utf-8")
  item, prov = json.loads(item_text), json.loads(prov_text)
  a = item.get("assets") or {}
  bad = [k for k in ("data", "provenance") if (a.get(k) or {}).get("file:checksum") != multihash(raw[k])]
  if bad:
    return {**res, "verdict": MISMATCH, "why": f"{', '.join(bad)} differ from the checksum the Item records"}
  if not (reproduces(item_text) and reproduces(prov_text)):
    return {**res, "verdict": MISMATCH, "why": "its JSON is not written as js_text() writes it; copy it by hand"}
  table = rekey_table(pq.read_table(io.BytesIO(raw["data"])), old, new)
  data = parquet_bytes(table)
  again = pq.read_table(io.BytesIO(data))
  if not (again.schema.equals(table.schema) and again.equals(table)):
    raise RuntimeError(f"{res['unit']}: the written parquet does not read back as the rewritten rows")
  prov_new = js_text(rekey_provenance(prov, old, new, len(data), carried, now)).encode("utf-8")
  item_new = rekey_item(item, old, new, {"data": data, "provenance": prov_new}, carried, now)
  errs = check_item(item_new)
  if errs:
    raise RuntimeError(f"{res['unit']}: the new Item would not be listed: {'; '.join(errs)}")
  body = {"data": data, "provenance": prov_new, "item": js_text(item_new).encode("utf-8")}
  for k in ("data", "provenance", "item"):                   # the Item last: a reader never follows it to nothing
    dest = out / nr[k]
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    part.write_bytes(body[k])
    part.replace(dest)
    res["files"][k] = {"key": f"gazetteer/{nr[k]}", "bytes": len(body[k]), "checksum": multihash(body[k])}
  return {**res, "verdict": WRITTEN, "why": f"{old}'s rows, {table.num_rows} of them"}


# the units ----
def pending_units(collection: dict) -> list[tuple[str, str, str]]:
  """(dataset, variable, place) of the `ONMS:` entries of `erddap-places:pending` in the stats collection."""
  return [(p["dataset_id"], p["variable"], p["place_id"]) for p in collection.get("erddap-places:pending") or []
          if str(p.get("place_id", "")).startswith(NEW_PREFIX)]


def parse_unit(text: str) -> tuple[str, str, str]:
  """`cmems_salinity/so/ONMS:CINMS` -> (dataset, variable, place)."""
  parts = text.split("/")
  if len(parts) != 3 or not all(parts) or not parts[2].startswith(NEW_PREFIX):
    raise argparse.ArgumentTypeError(f"{text}: a unit is DATASET/VARIABLE/{NEW_PREFIX}CODE")
  return parts[0], parts[1], parts[2]


def publish_command(out: Path) -> str:
  """the upload of `out/stats` with platform's om-publish.sh, run on the Mac mini (the store's credentials): the
  parquet and provenance files, then the Items, the way oceanmetrics/indicators `stats_unit.sh publish` sends a unit;
  `--keep-history` keeps a copy of anything it would overwrite (nothing, by `rekey_unit()`'s check)."""
  src = shlex.quote(str(out / "stats"))
  return ('"$OM_PUBLISH" --really --keep-history --include \'*.parquet\' --include \'*.provenance.json\' '
          f"--include 'items/*.json' --last '*.provenance.json' --last 'items/*' {src} gazetteer/stats")


def reader(base: str) -> Read:
  """a `Read` of the published catalog at `base` (`store:gazetteer`, or its https URL), one session per thread."""
  from . import fetch, pipeline
  local = threading.local()
  tmp = Path(tempfile.mkdtemp(prefix="stats_rekey_"))

  def read(rel: str) -> bytes | None:
    if not hasattr(local, "s"):
      local.s = None if base.startswith("store:") else fetch.session()
    dest = tmp / f"{threading.get_ident()}_{rel.replace('/', '_')}"
    got = pipeline.published_file(base, rel, dest, local.s)
    if got is None:
      return None
    data = got.read_bytes()
    got.unlink()
    return data
  return read


def outlines(read: Read) -> dict[str, dict]:
  """`carried_outlines()` of the published noaa_sanctuaries and places."""
  rows = {}
  for slug in (NEW_COLL, OLD_COLL):
    body = read(f"{slug}/places.parquet")
    if body is None:
      raise RuntimeError(f"{slug}/places.parquet is not published")
    rows[slug] = pq.read_table(io.BytesIO(body), columns=["place_id", "geometry"]).to_pylist()
  return carried_outlines(rows[NEW_COLL], rows[OLD_COLL])


def summary(results: list[dict], out: Path) -> str:
  """the counts by verdict, one line per unit not written, and the upload command."""
  by: dict[str, int] = {}
  for r in results:
    by[r["verdict"]] = by.get(r["verdict"], 0) + 1
  lines = [f"{len(results)} unit(s): " + ", ".join(f"{n} {v}" for v, n in sorted(by.items(), key=lambda x: -x[1]))]
  lines += [f"  {r['unit']}: {r['verdict']} ({r['why']})" for r in results if r["verdict"] != WRITTEN]
  if by.get(WRITTEN):
    lines += ["", "upload (on the mini, OM_PUBLISH = platform's scripts/om-publish.sh):", "  " + publish_command(out)]
  return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
  ap = argparse.ArgumentParser(prog="python -m gazetteer.stats_rekey", description=__doc__.split("\n\n")[0],
                               formatter_class=argparse.RawDescriptionHelpFormatter)
  ap.add_argument("--published-base", default=STORAGE,
                  help="the published gazetteer: store:gazetteer on the mini (authoritative), else its https URL")
  ap.add_argument("--out", type=Path, required=True, help="the folder to write (OUT/stats/... is what is uploaded)")
  ap.add_argument("--unit", type=parse_unit, action="append", default=[],
                  help="DATASET/VARIABLE/ONMS:CODE (repeatable); default: the ONMS: units of the pending list")
  ap.add_argument("--workers", type=int, default=8)
  a = ap.parse_args(argv)
  read = reader(a.published_base)
  units = a.unit
  if not units:
    body = read("stats/collection.json")
    if body is None:
      raise RuntimeError("stats/collection.json is not published")
    units = pending_units(json.loads(body))
  carried = outlines(read)
  now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
  a.out.mkdir(parents=True, exist_ok=True)
  with ThreadPoolExecutor(max_workers=a.workers) as ex:
    results = list(ex.map(lambda u: rekey_unit(read, u[0], u[1], u[2], carried.get(u[2], {}), a.out, now), units))
  report = {"published_base": a.published_base, "rekeyed": now, "units": len(units),
            "outlines": carried, "results": results}
  (a.out / "rekey.json").write_text(json.dumps(report, indent=2) + "\n")
  text = summary(results, a.out)
  (a.out / "rekey.txt").write_text(text + "\n")
  print(text)
  return 0


if __name__ == "__main__":
  sys.exit(main())

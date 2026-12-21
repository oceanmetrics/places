"""CalCOFI station positions -> point (stations) and linestring (lines) features.

source: the two files CalCOFI publishes on its Station Positions page, https://calcofi.org/cruises/station-positions
  - CalCOFIStationOrder.csv           the 113 stations of the extended pattern (line, station, lat, lon, depth, type)
  - CalCOFI_75StandardStations.kml    the 75-station standard pattern (placemark names are "LLL.L SSS.S")
the files are found on the page by name (`station_files`): calcofi.org (Drupal since 2026) serves an upload from a
dated folder, /system/files/<yyyy-mm>/, and a file uploaded again under a name its folder holds becomes <name>_0.csv;
the old /downloads/ URLs answer 404 since late 2026. the source's `url` / `core_url` (the links found last) are the
fallback when the page cannot be read or no longer links a file.
a station is `in_core_75` when its key is a placemark of the 75-station KML; the other 38 form the extended grid.
a line is the polyline through its stations in nearshore -> offshore order; a line with a single listed position
(the SCCOOS inshore stations that sit on their own line numbers) cannot form a linestring and is reported as dropped.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
from pathlib import Path
from urllib.parse import urljoin

import pyproj
import requests
import shapely
from shapely.geometry import LineString, Point

from .fetch import SourceResult, download, get, head_info, now_iso, session

GEOD = pyproj.Geod(ellps="WGS84")
STATION_COLUMNS = ("Line", "Sta", "Lat (dec)", "Lon (dec)", "Order Occ")   # the columns parse_station_order reads

STATION_FIELDS = [
  {"name": "line_id", "type": "string"}, {"name": "station_id", "type": "string"},
  {"name": "station_key", "type": "string"}, {"name": "line", "type": "float"}, {"name": "station", "type": "float"},
  {"name": "order_occ", "type": "int"}, {"name": "depth_est_m", "type": "int"}, {"name": "sta_type", "type": "string"},
  {"name": "in_core_75", "type": "bool"}, {"name": "sampling_pattern", "type": "string"},
]
LINE_FIELDS = [
  {"name": "line_id", "type": "string"}, {"name": "line", "type": "float"}, {"name": "n_stations", "type": "int"},
  {"name": "n_core_75", "type": "int"}, {"name": "in_core_75", "type": "bool"},
  {"name": "station_min", "type": "float"}, {"name": "station_max", "type": "float"}, {"name": "length_km", "type": "float"},
]


def pad(value: float) -> str:
  """CalCOFI's fixed-width number: 93.3 -> '093.3', 30 -> '030.0', 120 -> '120.0'."""
  return f"{float(value):05.1f}"


def station_key(line: float, station: float) -> str:
  """'093.3 030.0', the form of the CalCOFI database's site_key."""
  return f"{pad(line)} {pad(station)}"


def parse_station_order(text: str) -> list[dict]:
  """CalCOFIStationOrder.csv -> one dict per station (line, station, lat, lon, order_occ, depth_est_m, sta_type).

  a text whose first line lacks a column it reads is refused (ValueError), naming the columns and the line: a server
  that answers a moved file with an HTML page (calcofi.org's 404, 2026) is not a table of no stations."""
  reader = csv.DictReader(io.StringIO(text.lstrip("﻿")))
  missing = [c for c in STATION_COLUMNS if c not in (reader.fieldnames or [])]
  if missing:
    first = text.lstrip("﻿").lstrip().split("\n", 1)[0][:80]
    raise ValueError(f"not a station table (got HTML?): no column(s) {', '.join(missing)} in its first line {first!r}")
  out = []
  for r in reader:
    line, sta = float(r["Line"]), float(r["Sta"])
    depth = (r.get("Est Depth") or "").strip()
    out.append({"line": line, "station": sta, "lat": float(r["Lat (dec)"]), "lon": float(r["Lon (dec)"]),
                "order_occ": int(r["Order Occ"]), "depth_est_m": int(float(depth)) if depth else None,
                "sta_type": (r.get("Sta Type") or "").strip()})
  return out


def parse_core_keys(kml: str) -> set[str]:
  """the station keys ('093.3 026.7') among the placemark names of the 75-station KML (folders and facilities ignored)."""
  names = re.findall(r"<Placemark>\s*<name>([^<]*)</name>", kml)
  return {n.strip() for n in names if re.fullmatch(r"\d{3}\.\d \d{3}\.\d", n.strip())}


def station_features(rows: list[dict], core_keys: set[str]) -> tuple[list[dict], list[dict], list[str]]:
  """station rows -> (features, fields, notes); notes list core keys with no position in the table."""
  feats = []
  for r in rows:
    key = station_key(r["line"], r["station"])
    core = key in core_keys
    feats.append({"properties": {
      "line_id": pad(r["line"]), "station_id": pad(r["station"]), "station_key": key, "line": r["line"],
      "station": r["station"], "order_occ": r["order_occ"], "depth_est_m": r["depth_est_m"], "sta_type": r["sta_type"],
      "in_core_75": core, "sampling_pattern": "core_75" if core else "extended"},
      "geometry": Point(r["lon"], r["lat"])})
  missing = sorted(core_keys - {f["properties"]["station_key"] for f in feats})
  notes = [f"core-75 station {k} has no position in the station table" for k in missing]
  return feats, STATION_FIELDS, notes


def line_features(rows: list[dict], core_keys: set[str]) -> tuple[list[dict], list[dict], list[str]]:
  """station rows -> (features, fields, notes): one LineString per line with two or more stations, vertices in
  station-number order (nearshore -> offshore); single-station lines are dropped and reported."""
  by_line: dict[float, list[dict]] = {}
  for r in rows:
    by_line.setdefault(r["line"], []).append(r)
  feats, notes = [], []
  for line in sorted(by_line):
    sts = sorted(by_line[line], key=lambda r: r["station"])
    if len(sts) < 2:
      notes.append(f"line {pad(line)} has one listed station ({station_key(line, sts[0]['station'])}, "
                   f"{sts[0]['sta_type']}): no linestring")
      continue
    geom = LineString([(r["lon"], r["lat"]) for r in sts])
    n_core = sum(station_key(line, r["station"]) in core_keys for r in sts)
    length_km = GEOD.geometry_length(geom) / 1000
    feats.append({"properties": {
      "line_id": pad(line), "line": line, "n_stations": len(sts), "n_core_75": n_core, "in_core_75": n_core > 0,
      "station_min": sts[0]["station"], "station_max": sts[-1]["station"], "length_km": round(length_km, 1)},
      "geometry": geom})
  return feats, LINE_FIELDS, notes


def build_features(product: str, rows: list[dict], core_keys: set[str]):
  if product == "stations":
    return station_features(rows, core_keys)
  if product == "lines":
    return line_features(rows, core_keys)
  raise ValueError(f"unknown calcofi product {product!r} (stations | lines)")


def clean_simple_geometry(geom, geom_type: str):
  """a valid 2-D Point or LineString (the collection's `geometry_type`), or None; no antimeridian handling is
  needed (CalCOFI is at 117-127 W) but longitudes outside [-180, 180] are rejected."""
  if geom is None or geom.is_empty:
    return None
  geom = shapely.force_2d(geom)
  if geom.geom_type != geom_type or not geom.is_valid:
    return None
  x0, y0, x1, y1 = geom.bounds
  if x0 < -180 or x1 > 180 or y0 < -90 or y1 > 90:
    return None
  return geom


# the page ----
def same_file(found: str, name: str) -> bool:
  """the file name of a link is `name`, or Drupal's copy of it (`name_0.csv`: uploaded again into a folder that holds
  the name already); case is ignored."""
  stem, dot, ext = name.rpartition(".")
  return re.fullmatch(re.escape(stem) + r"(?:_\d+)?" + re.escape(dot + ext), found, flags=re.I) is not None


def find_links(html: str, page_url: str, names: list[str]) -> dict[str, str | None]:
  """{name: the absolute URL of the page's link to that file, or None}. links are resolved against the page (a
  root-relative /system/files/... href); two different links to one file are an error, named, not a guess."""
  from .onms import _Links, file_name   # the one <a href> reader (onms_gis_page reads its page with it)
  p = _Links()
  p.feed(html)
  urls = list(dict.fromkeys(urljoin(page_url, h).split("#", 1)[0] for h in p.hrefs))
  out: dict[str, str | None] = {}
  for name in names:
    hits = [u for u in urls if same_file(file_name(u), name)]
    if len(hits) > 1:
      raise ValueError(f"{page_url}: {len(hits)} links to {name} ({', '.join(hits)}): set `url` / `core_url` by hand")
    out[name] = hits[0] if hits else None
  return out


def station_files(src: dict, s: requests.Session) -> dict:
  """where the two files are now: {'url', 'core_url', 'links': {name: 'page' | 'fallback'}, 'note'}.

  the source's `page` is read and each file (`file`, `core_file`) found on it by name; a file the page does not link,
  or both when the page cannot be read, comes from the source's `url` / `core_url` (the links found last), and `note`
  says why. a source without `page` reads `url` / `core_url` as before."""
  want = {"url": src.get("file"), "core_url": src.get("core_file")}
  found: dict[str, str | None] = {}
  note = None
  if src.get("page"):
    try:
      html = get(s, src["page"], tries=2).content.decode("utf-8", errors="replace")
      found = find_links(html, src["page"], [n for n in want.values() if n])
    except RuntimeError as e:
      note = f"the station page was not read ({str(e)[:160]}): the configured url and core_url"
  out = {"links": {}, "note": note}
  for key, name in want.items():
    url = found.get(name) if name else None
    out[key] = url or src[key]
    out["links"][name or key] = "page" if url else "fallback"
  gone = [n for n, how in out["links"].items() if how == "fallback"]
  if src.get("page") and gone and not note:
    out["note"] = f"the station page links no {' or '.join(gone)}: the configured url"
  return out


def probe_calcofi(s: requests.Session, src: dict) -> dict:
  """change token: the checksum of the two files where the page links them now, as the build computes it (the table,
  then the KML; about 83 kB together). not their HTTP validators: calcofi.org's move to its new site (2026) changed the
  URL and Last-Modified of both files and not one byte, and the KML alone can change too."""
  files = station_files(src, s)
  h = hashlib.sha256()
  for url in (files["url"], files["core_url"]):
    h.update(get(s, url).content)
  return {"data_last_edit": None, "record_count": None, "checksum": h.hexdigest()}


def fetch_calcofi(src: dict, cache_dir: Path, s: requests.Session | None = None) -> SourceResult:
  """download the station-order CSV and the 75-station KML (own cache directory), found on the station page
  (`station_files`), and build the product's features.

  `data_last_edit` is the CSV's Last-Modified date; the checksum covers both downloads.
  """
  s = s or session()
  files = station_files(src, s)
  if files["note"]:
    print(f"warning: calcofi {src['product']}: {files['note']}")
  csv_path = download(files["url"], cache_dir / "calcofi", s)
  kml_path = download(files["core_url"], cache_dir / "calcofi", s)
  head = head_info(files["url"], s)
  rows = parse_station_order(csv_path.read_text(encoding="utf-8", errors="replace"))
  core = parse_core_keys(kml_path.read_text(encoding="utf-8", errors="replace"))
  feats, fields, notes = build_features(src["product"], rows, core)
  expected = src.get("expected_count")
  if expected and expected != len(feats):
    raise RuntimeError(f"{files['url']}: expected {expected} {src['product']}, built {len(feats)}")
  if src.get("expected_core") and len(core & {station_key(r["line"], r["station"]) for r in rows}) != src["expected_core"]:
    raise RuntimeError(f"the 75-station KML matches {len(core)} keys, expected {src['expected_core']} core stations")
  h = hashlib.sha256()
  for p in (csv_path, kml_path):
    h.update(p.read_bytes())
  edit = None
  if head.get("last_modified"):
    from email.utils import parsedate_to_datetime
    edit = parsedate_to_datetime(head["last_modified"]).strftime("%Y-%m-%dT%H:%M:%SZ")
  return SourceResult(
    features=feats, fields=fields, source_url=files["url"], item_id=src.get("item_id", ""), component=src.get("component"),
    data_last_edit=edit, retrieved=now_iso(), record_count=len(feats), checksum=h.hexdigest(),
    extra={"http": head, "core_75_source": files["core_url"], "core_75_stations": len(core), "dropped": notes,
           "source_page": src.get("page"), "links": files["links"] if src.get("page") else None,
           "links_note": files["note"]})

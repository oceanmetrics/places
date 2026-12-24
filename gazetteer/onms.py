"""NOAA Office of National Marine Sanctuaries (ONMS): the GIS data page -> one boundary per sanctuary (source kind
`onms_gis_page`).

the page (https://sanctuaries.noaa.gov/library/imast_gis.html) is ONMS's own list of boundary downloads: one table row
per site, each with one zipped shapefile. the source config maps every zip file name on the page to a site
(`sites`: file name -> {code, name}), and the page and the table must agree exactly:

  - a zip on the page that the table does not list fails the build with a message that names the file (a new
    sanctuary is added by hand, never guessed and never skipped), unless the config names it under `ignore` (a
    download that is not a site boundary, also by hand);
  - a site of the table with no link on the page fails likewise.

each zip holds one geographic shapefile of the boundary (`fetch.geographic_stem`: resource forks and a projected twin
are skipped); all its polygons are unioned into one feature per site (`geom.union_polygons`). a feature carries its own
`source_url` (the zip as the page links it) and `data_last_edit` (`file_date`: the file's own date, never the retrieval
day), which `table.build_rows` writes on the row.

change token for `detect` (`probe_onms_gis_page`): the page's list of zip links and every zip's HTTP validators after
redirects, compared file by file with the `files` of the published provenance (`pipeline.changed_files`).

an unchanged file keeps its geometry byte for byte. statistics computed for a place are cached under a hash of the
cells its outline covers, so an outline derived again from the same shapefile (another ring start, a vertex more)
would have every number of that place computed again. each row therefore records the sha-256 of its zip
(`source_sha256`), and a build reads the geometry the site was last built with (`Previous`):

  - the published row of this collection with the same code, once rows record their zip (from 2.0.0 on);
  - before that, the `lock` file beside the config (`sanctuaries.lock.json`: per site the zip's sha-256 and the row of
    another published collection that was built from it, `places` 2.0.0 `NMS:<CODE>`, with the sha-256 of its WKB).

a zip with the recorded sha-256 carries those WKB bytes into the new row; a zip that changed (or a site with no
earlier geometry) is built from its shapefile (`geometry_plan`). an unchanged zip whose earlier geometry cannot be
read stops the build, naming the site: it is never rebuilt quietly, only with `build --rebuild-geometry <CODE>`.

`simplify: {over_vertices, tolerance_deg}` (optional) applies to a geometry built from a file of more than
`over_vertices` vertices only: simplified with its topology preserved, checked (`geom.simplify_checked`), and recorded
on the row (`source_vertices`: the count in NOAA's file; `simplified_deg`: the tolerance, null when not simplified).
a carried geometry is the one its rule gave: when the rule gives the file another tolerance now, the row is rebuilt.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import shutil
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
from typing import Callable
from urllib.parse import urljoin, urlsplit

import pyarrow.parquet as pq
import requests
import shapely

from .fetch import SourceResult, download, extract_stem, geographic_stem, get, head_info, now_iso, read_shapefile, session
from .geom import area_km2, simplify_checked, union_polygons
from .store import StoreError

FIELDS = [{"name": "code", "type": "string"}, {"name": "source_file", "type": "string"},
          {"name": "source_sha256", "type": "string"}, {"name": "source_polygons", "type": "int"},
          {"name": "source_vertices", "type": "int"}, {"name": "simplified_deg", "type": "float"}]
VALIDATORS = ("etag", "last_modified", "content_length")
ALL = "*"                      # `rebuild`: every site (build --rebuild-geometry with no code)


# the page ----
class _Links(HTMLParser):
  """every <a href> of a page, in document order."""
  def __init__(self):
    super().__init__()
    self.hrefs: list[str] = []

  def handle_starttag(self, tag, attrs):
    if tag == "a":
      self.hrefs += [v.strip() for k, v in attrs if k == "href" and v and v.strip()]


def file_name(url: str) -> str:
  """the file name a link ends in ('https://x/library/imast/cinms_py2.zip?v=2' -> 'cinms_py2.zip')."""
  return PurePosixPath(urlsplit(url).path).name


def zip_links(html: str, page_url: str, ignore: list[str] | None = None) -> list[str]:
  """the absolute URL of every .zip linked from the page, in page order, each once (relative and root-relative hrefs
  are resolved against the page; a fragment is dropped). a file name listed in `ignore` (config: a download that is
  not a site boundary) is left out."""
  p = _Links()
  p.feed(html)
  skip = set(ignore or [])
  out: list[str] = []
  for href in p.hrefs:
    url = urljoin(page_url, href).split("#", 1)[0]
    if urlsplit(url).path.lower().endswith(".zip") and file_name(url) not in skip and url not in out:
      out.append(url)
  return out


def match_sites(links: list[str], sites: dict) -> list[tuple[str, str, dict]]:
  """(url, file name, site) per site of the table, in table order. raises ValueError, naming every file, when the page
  links a zip the table does not list, when a site of the table has no link on the page, or when two links end in the
  same file name."""
  by_file: dict[str, str] = {}
  errs = []
  for url in links:
    f = file_name(url)
    if f in by_file:
      errs.append(f"two links end in {f} ({by_file[f]}, {url})")
    by_file[f] = url
  unlisted = [f for f in by_file if f not in sites]
  if unlisted:
    errs.append("the page links zip file(s) that `sites` does not list: " + ", ".join(f"{f} ({by_file[f]})" for f in unlisted)
                + "; add each to `sites` with its code and name (a new sanctuary), or to `ignore` (not a site boundary)")
  missing = [f for f in sites if f not in by_file]
  if missing:
    errs.append("the page no longer links the zip of: " + ", ".join(f"{sites[f]['code']} ({f})" for f in missing)
                + "; update the file name in `sites` (a replaced file) or remove the site")
  if errs:
    raise ValueError("; ".join(errs))
  return [(by_file[f], f, site) for f, site in sites.items()]


def page_links(s: requests.Session, src: dict) -> list[str]:
  """the zip links of the configured page, without the `ignore`d files; an empty page is an error (moved or changed)."""
  html = get(s, src["url"]).content.decode("utf-8", errors="replace")
  links = zip_links(html, src["url"], src.get("ignore"))
  if not links:
    raise RuntimeError(f"{src['url']}: no .zip link on the page (moved or changed?)")
  return links


# one site ----
def file_date(last_modified: str | None, shp_date: dt.date) -> str:
  """the file's own date as ISO 8601 UTC: the zip's HTTP Last-Modified (after redirects) when the server sends a
  usable one, else the newest member date of its shapefile. never the retrieval day."""
  if last_modified:
    try:
      d = parsedate_to_datetime(last_modified)
      d = d.replace(tzinfo=dt.timezone.utc) if d.tzinfo is None else d.astimezone(dt.timezone.utc)
      return d.strftime("%Y-%m-%dT%H:%M:%SZ")
    except (TypeError, ValueError):
      pass
  return shp_date.isoformat() + "T00:00:00Z"


def sha256_file(path: Path) -> str:
  h = hashlib.sha256()
  with open(path, "rb") as fh:
    for chunk in iter(lambda: fh.read(1 << 20), b""):
      h.update(chunk)
  return h.hexdigest()


def fresh_zip(url: str, dest_dir: Path, head: dict, s: requests.Session) -> Path:
  """the zip as the server has it now, in `dest_dir`. a cached copy is reused only when the validators recorded beside
  it (`http.json`) are the ones served now and include an ETag; `fetch.download` alone would keep a file of the same
  size, and here the zip's checksum decides whether a place keeps its geometry."""
  dest, side = dest_dir / Path(url).name, dest_dir / "http.json"
  now = {k: head.get(k) for k in VALIDATORS}
  if not (dest.exists() and side.exists() and now["etag"] and json.loads(side.read_text()) == now):
    dest.unlink(missing_ok=True)
    side.unlink(missing_ok=True)
  path = download(url, dest_dir, s)
  side.write_text(json.dumps(now))
  return path


def simplify_tolerance(rule: dict | None, source_vertices: int) -> float | None:
  """the tolerance the `simplify` rule gives a file of `source_vertices` vertices: `tolerance_deg` when it has more
  than `over_vertices`, else None (the geometry is kept as the file has it)."""
  return float(rule["tolerance_deg"]) if rule and source_vertices > rule["over_vertices"] else None


def zip_boundary(zip_path: Path, shp_dir: Path) -> tuple[object, int]:
  """(the boundary a build makes of a site's zip before any simplification, the number of polygon records): its
  geographic shapefile, every polygon unioned (`read_site`'s rule for a rebuilt site). the monthly area check
  (area_check.py) measures a changed zip with it. `shp_dir` is emptied first."""
  if shp_dir.exists():
    shutil.rmtree(shp_dir)
  shp, _ = extract_stem(zip_path, shp_dir, geographic_stem(zip_path))
  polys, _ = read_shapefile(shp)
  geom = union_polygons([p["geometry"] for p in polys])
  if geom is None:
    raise ValueError(f"{zip_path.name}: no polygon in {shp.name}")
  return geom, len(polys)


def read_site(url: str, site: dict, cache_dir: Path, s: requests.Session, simplify: dict | None = None,
              previous: "Previous | None" = None, forced: bool = False) -> tuple[dict, dict]:
  """download one site's zip (its own directory) and read its geographic shapefile; carry the site's earlier geometry
  when the zip is the one it was built from, else union the file's polygons (and simplify, see simplify_tolerance).
  returns (feature, file record for the provenance). the feature's `wkb` is the row's geometry, byte for byte."""
  code = site["code"]
  head = head_info(url, s)
  zip_path = fresh_zip(url, cache_dir / "zip" / code, head, s)
  sha = sha256_file(zip_path)
  shp_dir = cache_dir / "shp" / code
  if shp_dir.exists():
    shutil.rmtree(shp_dir)             # a sidecar left by an earlier file must not be read with this one
  shp, shp_date = extract_stem(zip_path, shp_dir, geographic_stem(zip_path))
  polys, _ = read_shapefile(shp)
  source_vertices = int(sum(shapely.get_num_coordinates(p["geometry"]) for p in polys if p["geometry"] is not None))
  tolerance = simplify_tolerance(simplify, source_vertices)
  prev = None if forced or previous is None else previous.record(code)
  how, why = geometry_plan(sha, prev, tolerance, forced)
  note = {}
  if how == "carried":
    try:
      wkb = previous.wkb(code)
    except StoreError:                 # the store itself cannot be read: that stops the run as it is
      raise
    except Exception as e:             # whatever the reason, the build stops and says which site and what to do
      raise RuntimeError(
        f"{code}: {file_name(url)} is unchanged (sha256 {sha[:16]}..., as for {prev['origin']}) but that geometry cannot "
        f"be read: {type(e).__name__}: {e}. an unchanged file keeps its geometry byte for byte, so nothing was built. fix "
        f"the read, or rebuild this site from its shapefile with `build --rebuild-geometry {code}` (its bytes change, "
        f"so statistics cached for it are computed again)") from e
    geom = shapely.from_wkb(wkb)
    note["geometry_from"] = prev["origin"]
  else:
    geom = union_polygons([p["geometry"] for p in polys])
    if geom is None:
      raise ValueError(f"{file_name(url)} ({code}): no polygon in {shp.name}")
    if tolerance is not None:
      note["source_area_km2"] = round(area_km2(geom), 3)
      try:
        geom = simplify_checked(geom, tolerance)
      except ValueError as e:
        raise ValueError(f"{file_name(url)} ({code}): {e}") from e
    wkb = shapely.to_wkb(geom, output_dimension=2, byte_order=1)
  date = file_date(head.get("last_modified"), shp_date)
  feature = {"properties": {"code": code, "name": site["name"], "source_file": file_name(url), "source_sha256": sha,
                            "source_polygons": len(polys), "source_vertices": source_vertices, "simplified_deg": tolerance},
             "geometry": geom, "wkb": wkb, "source_url": url, "data_last_edit": date}
  record = {"code": code, "file": file_name(url), "url": url, **{k: head.get(k) for k in VALIDATORS}, "date": date,
            "shp_date": shp_date.isoformat(), "polygons": len(polys), "zip_bytes": zip_path.stat().st_size, "sha256": sha,
            "geometry": how, "geometry_why": why, **note, "source_vertices": source_vertices,
            "vertices": int(shapely.get_num_coordinates(geom)), "simplified_deg": tolerance,
            "area_km2": round(area_km2(geom), 3), "wkb_bytes": len(wkb), "wkb_sha256": hashlib.sha256(wkb).hexdigest()}
  return feature, record


# the earlier geometry ----
def geometry_plan(sha256: str, prev: dict | None, tolerance: float | None, forced: bool = False) -> tuple[str, str]:
  """('carried' | 'rebuilt', why) for a site whose zip has `sha256` today. `prev` is what the site was last built from
  ({sha256, simplified_deg, origin}; None when nothing is on record), `tolerance` what the simplify rule gives the file
  now. carried only when the zip is the same file AND the earlier geometry is what the rule would give it."""
  if forced:
    return "rebuilt", "asked for (--rebuild-geometry)"
  if prev is None:
    return "rebuilt", "no earlier geometry on record"
  if prev["sha256"] != sha256:
    return "rebuilt", f"the zip changed (sha256 {prev['sha256'][:10]}... -> {sha256[:10]}..., last built as {prev['origin']})"
  if prev.get("simplified_deg") != tolerance:
    return "rebuilt", (f"the simplify rule changed (tolerance {prev.get('simplified_deg')} -> {tolerance} degrees, "
                       f"last built as {prev['origin']})")
  return "carried", f"the zip is unchanged since {prev['origin']}"


def load_lock(src: dict, config_dir: Path | None) -> dict | None:
  """the source's `lock` file (beside the config), checked: {geometry_from: {collection, version, file}, sites: {code:
  {zip_sha256, place_id, wkb_sha256}}}. None when the source names none."""
  if not src.get("lock"):
    return None
  if config_dir is None:
    raise ValueError(f"the source names a lock ({src['lock']}) but the config's folder is not known")
  path = Path(config_dir) / src["lock"]
  lock = json.loads(path.read_text(encoding="utf-8"))
  gf, sites = lock.get("geometry_from"), lock.get("sites")
  hex64 = lambda v: isinstance(v, str) and len(v) == 64 and all(c in "0123456789abcdef" for c in v)
  ok = (isinstance(gf, dict) and all(isinstance(gf.get(k), str) and gf[k] for k in ("collection", "version", "file"))
        and isinstance(sites, dict) and all(
          isinstance(e, dict) and hex64(e.get("zip_sha256")) and hex64(e.get("wkb_sha256"))
          and isinstance(e.get("place_id"), str) and e["place_id"] for e in sites.values()))
  if not ok:
    raise ValueError(f"{path.name}: needs geometry_from {{collection, version, file}} and sites {{code: {{zip_sha256, "
                     f"place_id, wkb_sha256}}}} (sha-256 as 64 hex digits)")
  codes = {site["code"] for site in src["sites"].values()}
  if set(sites) - codes:
    raise ValueError(f"{path.name}: site(s) the config does not list: {sorted(set(sites) - codes)}")
  return lock


def published_rows(read: Callable | None, slug: str | None, cache_dir: Path) -> dict[str, dict]:
  """the published rows of this collection that record the zip they were built from: code -> {sha256, simplified_deg,
  wkb, origin}. {} when there is no catalog to read, when the collection is not published, or when it was built before
  rows recorded their zip (no `source_sha256` column: noaa_sanctuaries before 2.0.0). a failed read raises."""
  if read is None or not slug:
    return {}
  path = read(f"{slug}/places.parquet", cache_dir / f"{slug}.parquet")
  if path is None:
    return {}
  f = pq.ParquetFile(path)
  names = set(f.schema_arrow.names)
  if not {"code", "source_sha256"} <= names:
    return {}
  cols = ["place_id", "code", "source_sha256", "version", "geometry"] + (["simplified_deg"] if "simplified_deg" in names else [])
  return {r["code"]: {"sha256": r["source_sha256"], "simplified_deg": r.get("simplified_deg"), "wkb": r["geometry"],
                      "origin": f"{slug} {r['version']} {r['place_id']}"}
          for r in f.read(columns=cols).to_pylist() if r["source_sha256"]}


class Previous:
  """the geometry each site was last built with: its published row in this collection when that row records its zip,
  else the lock's entry (a row of another published collection). `record(code)` says what it was built from,
  `wkb(code)` gives its bytes (read on demand for the lock) or raises with the reason."""

  def __init__(self, slug: str | None, read: Callable | None, lock: dict | None, cache_dir: Path):
    self.read, self.lock, self.cache = read, lock or {"sites": {}}, Path(cache_dir) / "previous"
    try:
      self.rows = published_rows(read, slug, self.cache)
    except StoreError:
      raise
    except Exception as e:
      raise RuntimeError(
        f"cannot read the published {slug}/places.parquet: {type(e).__name__}: {e}. a site whose zip did not change keeps "
        f"its published geometry byte for byte, so nothing was built. fix the read, or rebuild every row from its "
        f"shapefile with `build --rebuild-geometry` (statistics cached for the places are then computed again)") from e
    self._lock_rows: dict | None = None

  def record(self, code: str) -> dict | None:
    if code in self.rows:
      return self.rows[code]
    e = self.lock["sites"].get(code)
    if e is None:
      return None
    gf = self.lock["geometry_from"]
    return {"sha256": e["zip_sha256"], "simplified_deg": None, "origin": f"{gf['collection']} {gf['version']} {e['place_id']}"}

  def wkb(self, code: str) -> bytes:
    if code in self.rows:
      if not self.rows[code]["wkb"]:
        raise LookupError("the published row has no geometry")
      return self.rows[code]["wkb"]
    gf, e = self.lock["geometry_from"], self.lock["sites"][code]
    if self._lock_rows is None:
      if self.read is None:
        raise LookupError(f"no published catalog was given to read {gf['file']} from")
      path = self.read(gf["file"], self.cache / f"{gf['collection']}.parquet")
      if path is None:
        raise LookupError(f"{gf['file']} is not published")
      self._lock_rows = {r["place_id"]: r["geometry"] for r in pq.read_table(path, columns=["place_id", "geometry"]).to_pylist()}
    wkb = self._lock_rows.get(e["place_id"])
    if not wkb:
      raise LookupError(f"{gf['file']} has no row {e['place_id']}")
    got = hashlib.sha256(wkb).hexdigest()
    if got != e["wkb_sha256"]:
      raise LookupError(f"row {e['place_id']} of {gf['file']} is not the geometry the lock names (wkb sha256 "
                        f"{got[:16]}..., the lock has {e['wkb_sha256'][:16]}...)")
    return wkb


# the source ----
def fetch_onms_gis_page(src: dict, cache_dir: Path, s: requests.Session | None = None, slug: str | None = None,
                        config_dir: Path | None = None, published: Callable | None = None,
                        rebuild: list[str] | None = None) -> SourceResult:
  """read the page, match its zip links with `src.sites` (see match_sites) and build one feature per site.

  `slug` and `published` (a reader of the published catalog: (relative path, destination) -> the file, or None when it
  is not published) find each site's earlier geometry, with the `lock` file in `config_dir`; `rebuild` names the codes
  to build from their shapefile whatever is on record (ALL: every site, and nothing published is read).

  the result's `data_last_edit` is the newest file date, `checksum` covers every zip's sha256, and `extra.files` lists
  each file with its url, validators, dates and checksum (the record `detect` compares against), whether its geometry
  was carried or rebuilt and why, the vertices of the file and of the row, and the sha-256 of the row's WKB."""
  s = s or session()
  forced = set(rebuild or [])
  unknown = forced - {ALL} - {site["code"] for site in src["sites"].values()}
  if unknown:
    raise ValueError(f"--rebuild-geometry names no site of the table: {sorted(unknown)}")
  matched = match_sites(page_links(s, src), src["sites"])
  previous = None if ALL in forced else Previous(slug, published, load_lock(src, config_dir), cache_dir)
  feats, files = [], []
  for url, _, site in matched:
    feature, record = read_site(url, site, cache_dir, s, src.get("simplify"), previous,
                                ALL in forced or site["code"] in forced)
    feats.append(feature)
    files.append(record)
  # no count check here: one feature per site of the table, and config.onms_problems holds expected_count to the table
  h = hashlib.sha256()
  for f in sorted(files, key=lambda f: f["file"]):
    h.update(f"{f['file']}:{f['sha256']}\n".encode())
  return SourceResult(
    features=feats, fields=FIELDS, source_url=src["url"], item_id=src.get("item_id", ""), component=src.get("component"),
    data_last_edit=max(f["data_last_edit"] for f in feats), retrieved=now_iso(), record_count=len(feats),
    checksum=h.hexdigest(), extra={"files": files, "ignored": sorted(src.get("ignore") or []) or None})


def probe_onms_gis_page(s: requests.Session, src: dict) -> dict:
  """change token for `detect`: every zip the page links now (its file name and url) with its HTTP validators after
  redirects. the page is not matched with `sites` here: a new link reads as a change, and the build that follows is
  what fails and names the file."""
  files = [{"file": file_name(u), "url": u, **head_info(u, s)} for u in page_links(s, src)]
  return {"data_last_edit": None, "record_count": None, "files": files}

# places: the oceanmetrics marine gazetteer

One [STAC](https://stacspec.org) catalog of place layers (sanctuaries, MPAs, EEZs, leases, planning areas, AOAs,
stations ...). Each layer is a collection with a **GeoParquet** file and a **PMTiles** archive, and every feature
carries its own **licence** and **attribution**. Places are identified by `place_id = <authority>:<source_id>`
(for example `BOEM:OCS-P 0561`), ids never change; geometry versions do.

- Catalog: https://storage.oceanmetrics.io/gazetteer/ (the public bucket's prefix `gazetteer/`, on R2)
- Publishing: every upload (`scripts/publish_collections.sh`, `scripts/build_h3_membership.py --upload`, the index step
  of `sync.yml`) goes through oceanmetrics/platform `scripts/om-publish.sh`, the one publisher of the bucket: both stores
  (R2 `oceanmetrics-io-public-enam`, which the storage host serves, then S3), content types by extension, never a
  delete; the root `versions.json`, `catalog.json` and `index/layers.json` keep the R2 copy they replace under
  `gazetteer/_history/<date>/`. `sync.yml` checks platform out at `main` and sets `OM_PUBLISH`; by hand a platform
  checkout beside this repo is found (`scripts/om_publish_path.sh`). Tested against fakes in `tests/test_publish.py`.
- Reading what is published: a build that diffs or merges against the published catalog (`build.py detect` and
  `next-version` with `--published-base store:gazetteer`, the metadata tree `sync.yml` pulls, the live root files, the
  index, `layers.json`, the H3 membership check) reads the store itself through the same script (`om-publish.sh get`
  and `ls`; `gazetteer/store.py`, `python -m gazetteer.store get|ls|pull`): exit 4 is "not published yet", any other
  failure stops the build, nothing falls back to another copy. Tested against a fake om-publish in
  `tests/test_store.py`; `tests/test_no_s3.py` fails when code names the old S3 bucket or calls `aws s3`.
- Each collection: `places.parquet` (GeoParquet 1.1, WKB, `bbox` struct, EPSG:4326, split at +/-180; the file
  bbox and STAC extent cross +/-180 with west > east, per RFC 7946, when a place is cut there),
  `places.pmtiles` (layer name = collection slug, attribution in the metadata), `style.json`, `README.md`,
  `provenance.json`
- Rules for contributors and agents: [AGENTS.md](AGENTS.md)

Query a collection with DuckDB (bbox pushdown):

```sql
SELECT place_id, name, status
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/boem_wind_leases/places.parquet')
WHERE bbox.xmin < -117 AND bbox.xmax > -125;
```

## H3 membership (place × hexagon)

Every polygon collection also publishes which [H3](https://h3geo.org) cells of res 1–7 each place covers, and the
share of each cell's area inside the place, so an app can filter or summarise hexagon data by place with a join on
`h3` and no geometry (obis-hex's place filter; the obisindicators per-place layer):

| file under `<slug>/` | what |
|---|---|
| `h3/membership.json` | res list, `parent_res` (`{"6": 2, "7": 3}`), every file with rows and bytes, `min_share`, and what it was built from (`places_sha256`, `collection_version`) |
| `h3/res=<1..5>/membership.parquet` | `place_id VARCHAR, h3 VARCHAR (hex), share FLOAT`, sorted by place_id, h3 |
| `h3/res=<6\|7>/p=<parent>/membership.parquet` | the same, split by the res-2 / res-3 parent (the obis-h3 release splits res 6/7 by the same parents) |
| `h3/parents.parquet` | `place_id, res, parent`: which split files hold each place |

`share` is the fraction of the cell's area inside the place, from the intersection in the cylindrical equal-area plane
`(lon, sin lat)`; a cell is kept when share ≥ 0.01 or when it holds ≥ 1% of the place's own area (so a place smaller than
1% of a coarse cell keeps the cells it touches). Σ share × cell area equals the place's area to within the dropped slivers
(< 1%). Built by `gazetteer/membership.py` (refining down the hierarchy, testing only cells near an edge) from the
PUBLISHED `places.parquet`:

```sh
uv run scripts/build_h3_membership.py [--slug noaa_sanctuaries ...] --layers-out catalog/h3/layers.json [--upload]
```

`layers.json` advertises a row's `h3` (the URL of its `membership.json`) only while `places_sha256` equals the row's
`parquet_sha256`: a collection republished without rebuilding its membership drops back to `h3: null`, never to stale cells.
The membership is a derived sidecar, not a STAC asset, so building it changes no collection version.
`--missing` builds every polygon vector layer whose membership is absent from the bucket or stale (the sync passes it every
week); the contract is that each such layer has an `h3` URL.

### Access

`layers.json` rows end with `h3` and `access`. `access` is `public` or `unlisted`, from the optional `access:` key of the
layer's `sources/<authority>/<layer>.yml` (default `public`) through the collection's `gazetteer:access`. An unlisted layer
stays in `layers.json` so a link to it works, but it is not in the place index (no search) and
`@oceanmetrics/places` `layers()` omits it unless called with `{ includeUnlisted: true }`.

### Series, sets and where a place sits

`layers.json` has a top-level `series` (the kinds of place a picker offers: national marine sanctuaries, EEZs, BOEM
planning areas ...) and `sets` (named lists of layers offered as one choice, `set:<id>`), both from `sources/series.yml`,
and each row names its `series` (null for none). The place index (version 1.1.0) has `region`, the FAO Major Fishing Area
holding the place, and `parent`, the place_id of the place it belongs to by the optional `parent:` key of its source YAML
(a template of the place's own columns, e.g. `"MRGID:{mrgid_eez}"`, or `{within: boem_ocs_planning}`). Each collection's
rows are also in `index/collections/<slug>.parquet`, for an app that lists one series.

```sql
-- the res-5 cells of Monterey Bay NMS, with the share of each inside
SELECT h3, share
FROM read_parquet('https://storage.oceanmetrics.io/gazetteer/noaa_sanctuaries/h3/res=5/membership.parquet')
WHERE place_id = 'ONMS:MBNMS';
```

## National marine sanctuaries (`noaa_sanctuaries`)

One collection holds the U.S. national marine sanctuaries: `noaa_sanctuaries`, one row per sanctuary (18), ids
`ONMS:<CODE>` by NOAA's site code (`ONMS:FKNMS`, `ONMS:MBNMS`, `ONMS:PMNM`). It is built from the zipped shapefiles on
the GIS data page of NOAA's Office of National Marine Sanctuaries, https://sanctuaries.noaa.gov/library/imast_gis.html
(source kind `onms_gis_page`, `gazetteer/onms.py`): every polygon of a site's shapefile is unioned into one
multipolygon, and each row carries its own zip (`source_url`), that zip's checksum (`source_sha256`) and that file's
date (`source_date`, `status_date`: its HTTP Last-Modified, else the newest date inside the shapefile, never the day it
was fetched).

- **The page and the table must agree.** `sites` in `sources/noaa/sanctuaries.yml` maps each zip file name to a code
  and a name. A zip on the page that the table does not list, or a site whose zip the page no longer links, **fails the
  build** with a message that names the file: add the new sanctuary (and raise `expected_count`), or change the file
  name of a replaced file, by hand; a zip that is not a site boundary goes in the source's `ignore` list. Nothing is
  guessed or skipped.
- **An unchanged zip keeps its geometry byte for byte.** Statistics computed for a place are cached under a hash of the
  cells its outline covers, so an outline derived again from the same shapefile (another ring start, a vertex more)
  would have every number of that place computed again. A build therefore compares the sha-256 of each zip with the one
  its published row records (`source_sha256`): the same file carries the published WKB into the new row, a changed file
  is built from its shapefile. For 2.0.0, the first build from this page, `sources/noaa/sanctuaries.lock.json` names
  the row of `places` 2.0.0 (`NMS:<CODE>`) that each zip was built into (hashes only, no geometry): 17 sites keep that
  geometry, Florida Keys is NOAA's new file. An unchanged zip whose earlier geometry cannot be read **stops the build**;
  it is rebuilt only when asked: `uv run build.py build --slug noaa_sanctuaries --rebuild-geometry FKNMS` (no code:
  every site). The build reads the published catalog at `--published-base` (default the storage host; the sync passes
  `store:gazetteer`). `provenance.json` and the collection README say, per site, carried or rebuilt and from what.
- **A boundary of more than 250,000 vertices is simplified** (`simplify: {over_vertices, tolerance_deg}` in the source):
  by 0.0001 degrees (about 11 m) with its topology preserved, so no part or hole is lost. Today that is Florida Keys
  alone (2,293,210 vertices in NOAA's file, 105,418 in the row). `source_vertices` is the count in NOAA's file,
  `simplified_deg` the tolerance (null on every other row). The build fails when the simplified area differs from the
  file's by more than 0.2 % or the result is not valid. A carried row is the geometry its rule gave: change the rule
  and the rows it touches are rebuilt.
- **One row per row group** (`row_group_size: 1`), so a browser that draws or masks one sanctuary reads that sanctuary's
  bytes only.
- `detect` compares the page's list of zip links and every zip's HTTP validators (after redirects) with the `files`
  of the published `provenance.json`, so a replaced file or a new link rebuilds the collection.
- **The weekly sync does not rebuild it by itself** (`rebuild: on_request` in the source): it reports a changed zip as
  held. **The monthly area check** (`.github/workflows/area-check.yml`, the 2nd of each month; `gazetteer/area_check.py`)
  downloads every zip on the page and compares it with its published row: the same sha-256 is unchanged; a changed zip
  is read as the build reads it and its area compared with the area of the file the row was built from. Within 1 %
  (a file exported again, a vertex moved) is a note and nothing is rebuilt, so the place keeps its geometry and its
  statistics; more than 1 %, a new zip on the page or a site without one opens an issue naming the site and the old and
  new area. A person then rebuilds it: `gh workflow run sync.yml -f slug=noaa_sanctuaries`. By hand, read-only:
  `uv run python -m gazetteer.area_check` (`--published-base store:gazetteer` on the mini).
- Since 2.0.0 (before: 47 unit polygons of a MarineCadastre layer, ids `ONMS:<site-name>[:<unit>]`). `NMS:<CODE>` of
  the legacy `places` collection (erddap-places, the same 18 sites) is the same place as `ONMS:<CODE>`. **`places` is
  retired** (`sources/retired.yml`, 2026-12-21): it is in neither the place index nor `layers.json`, so no search, layer
  menu or collection list offers it, and `@oceanmetrics/places` reads `NMS:<CODE>` and the slug `places` as
  `ONMS:<CODE>` and `noaa_sanctuaries`. Its files stay in the store (old links keep working; its `collection.json` says
  `deprecated: true` with a `successor-version` link, its README opens with a notice), and so do the `NMS:` statistics.
- **Its statistics carry over.** Every precomputed unit of `gazetteer/stats/` was computed for `NMS:<CODE>`; for the 17
  sanctuaries whose outline is byte for byte the `places` one, the same files under `ONMS:<CODE>` are written by
  `uv run python -m gazetteer.stats_rekey --out DIR` (the rows with `place_id` rewritten; the provenance and Item say
  where they came from and why) and uploaded with om-publish.sh, where the engine cannot compute them again (the
  Copernicus Marine datasets, 2026-12). Florida Keys' are recomputed on its 2025 outline.

## Layout

| path | what |
|---|---|
| `sources/<authority>/<layer>.yml` | one config per source layer: endpoint, paging, field map, `place_type`, licence, attribution, cadence, status (event log, upstream code, layer status) |
| `gazetteer/` | the Python package: fetch -> normalise -> validate -> GeoParquet -> PMTiles -> STAC (the plan's `build/` stage) |
| `build.py` | CLI entry point: `build`, `restac`, `repack`, `detect`, `next-version`, `check` |
| `R/` | R code that still works as is (`build_places.R`: sanctuaries + MarineRegions + ProtectedSeas) |
| `catalog/` | the Portolan STAC tree, built here and published to the bucket; builds stage in `catalog/staging/`; H3 membership builds in `catalog/h3/` |
| `web/` | the website, places.oceanmetrics.io (placeholder) |
| `@oceanmetrics/places` (JS client) | not in this repo: lives in https://github.com/oceanmetrics/platform `packages/places` since 2026-10-22; on npm as `@oceanmetrics/places`, which `web/` depends on |
| `tests/` | pytest, one fixture per source rule |
| `.github/workflows/sync.yml` | weekly change detection, rebuild and publish |
| `.github/workflows/area-check.yml` | monthly area check of the sanctuaries against NOAA's page (an issue for a boundary change) |
| `sources/retired.yml` | collections retired from the index and layers.json, their files kept (`gazetteer/retire.py`) |
| `gazetteer/stats_rekey.py` | statistics of an unchanged sanctuary copied from `NMS:` to `ONMS:` ids, into a folder to upload |

## Quickstart

Needs [uv](https://docs.astral.sh/uv/) and, for PMTiles, [tippecanoe](https://github.com/felt/tippecanoe) on PATH.

```sh
uv run --group dev pytest -q                 # unit tests (staged-artifact tests skip when nothing is built)
uv run build.py detect                       # which collections changed upstream vs. the published copy
uv run build.py build --slug boem_wind_leases --version 1.0.0
uv run build.py check                        # parquet + PMTiles checks; 'not built' for absent collections
uv run build.py repack --slug mr_eez          # rewrite the staged parquet + PMTiles with the current writer (small row groups) and tile_args; no fetch
```

## Licence

The code is MIT ([LICENSE](LICENSE)). The data is **not** covered by it: each collection is distributed under its
own licence, recorded in its STAC `license`, in every row's `license` and `attribution` columns and in the PMTiles
metadata. Credit the sources shown there when you use the data.

Status: the plan is in the private notes (`om/plans_todo/2026-10-08_places-gazetteer_plan.md`). This repo was split
out of `oceanmetrics/erddap-places` `catalog/`; until that move completes, `R/build_places.R` still runs from there.

# Changelog

What the gazetteer build publishes and the checks around it (`build.py`, `gazetteer/`, `scripts/`, the workflows). The
`@oceanmetrics/places` client has its own changelog in oceanmetrics/platform `packages/places`; `web/` and `worker/` are
their own npm packages.

## 0.4.4 (2026-12-22)

- **The index prefers a published parquet to an internal copy.** `build_index.py` `merge_sources` read a collection from
  the build machine's private copy (`PLACES_INTERNAL`) before its published file, so the ten Marine Regions `mr_*` rows
  came from their internal 1.0.x copies, and the next sync would have put `fao_high_seas` back to its internal 1.0.0
  rows after its 1.1.0 publish. The order is now: a local staged build, else the published parquet, else the internal
  copy, which fills only a collection with no published parquet (a `reference:` or `display:` one). On the owner's
  decision (2026-12-22); the `mr_*` index rows move to their published files at the next index build. Regression test
  `test_published_parquet_wins_over_an_internal_copy`.

## 0.4.3 (2026-12-22)

- **`fao_high_seas` 1.1.0: an ordinary derived collection in the `download: false` tier, with PMTiles of its own.** The
  high seas cut by FAO major fishing area (18 places `FAOHS:*`, `mr_high_seas` x `fao_major_areas`) was a `display`
  collection: no tiles, a layers.json row `kind: "derived"` drawn by `fao_major_areas`' tiles, its parquet only in the
  unlisted bucket. On the owner's decision it takes the tier of the Marine Regions layers it is cut from (2026-12-20):
  the YAML's `display:` block is gone and `download: false` is set, so the build writes its PMTiles, `collection.json`
  lists its parquet and PMTiles marked `gazetteer:download: false`, `publish_collections.sh` uploads them, and its
  layers.json row is `kind: "vector"` with `pmtiles`, `parquet` and `"download": false`. The `display` and `reference`
  code paths and their tests stay (no collection uses either now). Tests: the config, the collection.json, the
  layers.json row, the publish script's upload, the PMTiles build (tippecanoe), the staged collection.
- AGENTS.md, CLAUDE.md and `RUNBOOK_PUBLISH.md` say how it is built and published: from the published `mr_high_seas` and
  `fao_major_areas` parquet pulled into `PLACES_STAGING`, with `PLACES_INTERNAL` pointing at a folder without them
  (`derive` reads `PLACES_INTERNAL` first), then `publish_collections.sh --republish --version 1.1.0`.

## 0.4.2 (2026-12-22)

- **`noaa_narw_sma` 1.1.0: the right whale Seasonal Management Areas read from NOAA Fisheries' own layer.** The
  MarineCadastre service the collection was built from answers 404 and its ArcGIS Online item is private, so every sync
  since then kept the published 1.0.0. The source is now NOAA Fisheries' public `Seasonal_Management_Areas` layer (item
  a41d8e7670074ddeb262fabd55a3369b). Its ten zones are the ten published areas (intersection over union 0.990 to 1.000),
  so every id is kept, through a table from the layer's `zone_abbr` (`maps.sma_ids`); a zone the table does not know
  fails the build instead of getting a guessed id. Names and seasons are NOAA Fisheries' as served: "Block Island"
  (was "Block Island Sound"), "Philadelphia" (was "Delaware Bay"), and most seasons start November 1 (were November 15).
  Tests for the ids (the regression that all ten 1.0.0 ids survive), the names and seasons, an unknown zone, the source.

## 0.4.1 (2026-12-21)

- **`boem_ocs_withdrawals` 1.1.0: 29 areas, two of them Flower Garden Banks.** BOEM added the 1991 sanctuary's withdrawal
  beside the 2021 expansion's, both with the acronym FGBNMS, and the template's duplicate id stopped the collection's build
  in every sync since 15 December. Of areas sharing an acronym the lowest `OBJECTID` now keeps the id (`dedupe`), so the
  published `BOEM:WD:FGBNMS` stays the 2021 expansion's and the new one is `BOEM:WD:FGBNMS:part`. Regression test.

## 0.4.0 (2026-12-21)

- **`python -m gazetteer.stats_rekey`** (plan B2 of the one sanctuary collection): the precomputed statistics of a
  sanctuary whose outline did not change are copied from `NMS:<CODE>` to `ONMS:<CODE>`, into a folder to upload; the
  units are by default the `ONMS:` entries of `erddap-places:pending` in the published `stats/collection.json` (270 on
  2026-12-21: 15 Copernicus Marine variables x 18 places, which the engine cannot compute while the ERDDAP that serves
  `cmems_*` answers 404).
  - Only an outline carried byte for byte: the `ONMS:` row of `noaa_sanctuaries/places.parquet` must hold the WKB of the
    `NMS:` row of `places/places.parquet` (17 of 18; Florida Keys was rebuilt on its 2025 outline and stays pending).
  - The data: the `NMS:` rows with `place_id` rewritten and nothing else (schema, ZSTD, one row group), the `NMS:` file
    checked against its Item's checksum. The provenance: `place_id`, `bytes` and `carried_from`. The Item: what the engine
    writes for an `ONMS:` unit (id, place id, `gazetteer:collection`, description, hrefs, sizes and checksums, the column
    example, the place collection link) plus `updated`, `gazetteer:carried_from` and a `derived_from` link to the `NMS:`
    Item. JSON as the engine writes it; a file it cannot write again byte for byte is not copied.
  - Never over anything published (an `ONMS:` Item or data file in the store leaves the unit alone), never a delete: the
    `NMS:` files stay. It prints the om-publish.sh upload (the parquet and provenance files, then the Items, with
    `--keep-history`) and writes `rekey.json` / `rekey.txt` beside the folder.

## 0.3.1 (2026-12-21)

- **CalCOFI's station files are found on its Station Positions page** (`calcofi_stations`, `calcofi_lines`): calcofi.org
  moved to a new site in late 2026; the old `/downloads/` URLs answer 404 and the files (byte for byte the ones published)
  are served from a dated folder, `/system/files/2026-06/`. A `calcofi_positions` source now names its `page` and the
  two file names (`file`, `core_file`); `calcofi.station_files` reads the page and finds each file by name (a new dated
  folder, or Drupal's `<name>_0.csv` copy, is followed; two links to one file stop the build, named). `url` and
  `core_url` hold the links found last and are read only when the page cannot be read or no longer links a file (the
  provenance says which, `links`, and why, `links_note`). `source_page` is the new page.
- **Change detection of CalCOFI compares the bytes**, not HTTP validators: the checksum of the two files where the page
  links them, as the build computes it, so the move reads as unchanged (both collections stay 1.0.1) and a changed
  75-station KML is now a change too. The weekly sync's probe of both collections had failed since the move (404, "probe failed" warnings from the
  2026-12-07 run; the 2026-11-30 run still read the old URL).
- **`parse_station_order` refuses a text that is not the station table**: `ValueError: not a station table (got HTML?)`,
  naming the missing columns and the first line, where a 404 page used to fail as `KeyError: 'Line'`. The live test
  finds the table on the page and calls `raise_for_status()`.

## 0.3.0 (2026-12-21)

- **The monthly area check of the sanctuaries** (`.github/workflows/area-check.yml`, the 2nd of each month on the Mac
  mini; `gazetteer/area_check.py`, `python -m gazetteer.area_check`): every zip on NOAA ONMS's GIS data page is
  compared with its published `noaa_sanctuaries` row, first by sha-256, then, when it changed, by area (the build's
  union of the file, on the WGS 84 spheroid, against the area of the file the row was built from). No change: green,
  nothing written. Within 1 %: a notice, nothing rebuilt. More than 1 %, a zip the table does not list, a site without a
  link or a site the published collection lacks: an issue naming the site and the old and new area (a comment on the
  open issue with the same title), with the rebuild command. Read-only otherwise: the published record is read from the
  store, nothing is uploaded.
- **`rebuild: on_request`** (new optional key of a source YAML, `auto` by default; `noaa_sanctuaries`): `build.py detect`
  reports such a collection `held` when it changed and the run does not name it (`pipeline.held`), so the scheduled
  sync and a `force` without a slug leave it; a sync run with its `slug` rebuilds it. The collection README's refresh
  line says so.
- **`places` is retired** (`sources/retired.yml`, `gazetteer/retire.py`): the place index and layers.json leave out every
  retired collection (`drop_retired`), so its places are in no search, layer menu, collection list or "also in", and the
  apps read its ids and slug as its successor's (`@oceanmetrics/places/alias`: `NMS:<CODE>` is `ONMS:<CODE>`, `places`
  is `noaa_sanctuaries`). Its files stay; the root catalog keeps its child link. The sync marks its `collection.json`
  (`deprecated: true`, STAC versioning indicators, a `successor-version` link and `gazetteer:retired`) and opens its
  README with a notice, once (`python -m gazetteer.retire mark`, uploaded with `--keep-history`), before it rebuilds the
  index and layers.json. `python -m gazetteer.retire <pub> <slug>` keeps working as `retire unlink`.

## 0.2.1 (2026-12-21)

- **Layer health: a replaced grid is not a failure.** A grid of the layer menus that fails and whose every variable has a
  Copernicus Marine tile equivalent (`@oceanmetrics/map` 0.4.0 `GRID_TO_CMEMS`: the ten `cmems_*` grids USF IMaRS's
  ERDDAP no longer serves, which the apps now open as tiles) is reported `replaced`, counted apart, with the tile keys and
  its server's answer in the note; the job passes on it. The table is read from the `@oceanmetrics/map` tarball that
  `web/package-lock.json` resolves (`gazetteer/health.py` `map_tarball`, `grid_replacements`, `mark_replaced`; the
  workflow checks the lock out beside the script); when it cannot be read the grid is judged as before.

## 0.2.0 (2026-12-20)

- **The index says where each place sits** (index version 1.1.0; columns appended, so a reader by column name is
  unchanged). `region`: the FAO Major Fishing Area (`fao_major_areas`) holding the place's representative point, by name
  (nearest area within 1 degree for a point on land by FAO's coastline; null for an ocean-scale place). `parent`: the
  place_id of the place it belongs to, by a new optional `parent` key in the source YAML: a template of the place's own
  columns (Marine Regions zones name their EEZ, a high-seas piece its FAO area) or `{within: <slug>}` (the BOEM leases,
  wind planning areas, withdrawals, Program 11 areas and the Southern California AOAs are placed in their OCS planning
  area). Rules in `gazetteer/hierarchy.py`.
- **One index file per collection**: `index/collections/<slug>.parquet`, the whole index's columns and that collection's
  rows, an asset `collection:<slug>` of `index/collection.json`, so a picker showing one series reads a few kB.
- **layers.json describes place series and sets** (`sources/series.yml`, `gazetteer/series.py`): top-level `series`
  (`{id, title, layers, note}`: national marine sanctuaries, EEZs, BOEM planning areas ...) and `sets` (`{id, title,
  groups, note}`, the indicators viewer's place-set shape; `political` = `mr_eez` + `fao_high_seas`), and `series` on
  every row. Additive; `schema` stays 1. The platform schema (`places-layers.schema.json`) needs v1.2.0 with these keys:
  the exact definitions are `tests/fixtures/places-layers.v1.2.additions.json`.
- **`index/grid_extents.json`**: where each variable of the gazetteer's ERDDAP grids has data, as latitude bands
  (`grids.<id>.variables.<variable>.bands`, `[west, south, east, north]` boxes), measured every ~2 degrees at four times
  a quarter-year apart (`scripts/build_grid_extents.py`, `gazetteer/grid_extent.py`), so an app can leave sea ice out of
  a tropical place's layer menu. Built by the weekly sync after the index; a grid that does not answer keeps its
  published entry.
- **Layer health check**: `.github/workflows/layer-health.yml` (daily, read-only, no secrets) asks every layer of the
  apps' layer menus (public layers.json rows, the catalog's ERDDAP grids) for one small request
  (`scripts/layer_health.py`, `gazetteer/health.py`); the report is the job summary and the artifact `layer-health`; a
  layer that does not answer fails the job.

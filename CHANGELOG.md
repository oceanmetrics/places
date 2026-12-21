# Changelog

What the gazetteer build publishes and the checks around it (`build.py`, `gazetteer/`, `scripts/`, the workflows). The
`@oceanmetrics/places` client has its own changelog in oceanmetrics/platform `packages/places`; `web/` and `worker/` are
their own npm packages.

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

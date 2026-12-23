# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

The working rules (licence tiers, data rules, publishing gate, code conventions, one pytest per source rule) are in
AGENTS.md and apply here in full:

@AGENTS.md

## What this repo is

The Ocean Metrics marine gazetteer: one STAC catalog of place layers (sanctuaries, MPAs, EEZs, leases, AOAs,
stations ...) published to `gazetteer/` of the public bucket (https://storage.oceanmetrics.io/gazetteer/; R2, through om-publish.sh).
Each collection = `places.parquet` (GeoParquet 1.1) + `places.pmtiles` + `collection.json`, `provenance.json`,
`README.md`, `AGENTS.md`, `styles/default.json`. Four independent parts live side by side:

| part | stack | role |
|---|---|---|
| `build.py` + `gazetteer/` + `sources/` | Python (uv), tippecanoe | build pipeline: YAML config -> staged collection |
| `scripts/` | Python, bash | catalog-wide artifacts (index, `layers.json`, browse pages), contribution validation, publish |
| `web/` | Svelte 5 + Vite + MapLibre 6 | the site (live at https://oceanmetrics.io/places/ via GitHub Pages); uses the `@oceanmetrics/places` client, `@oceanmetrics/map`, `@oceanmetrics/engine`, `@oceanmetrics/catalog` and `@oceanmetrics/places-ui` (the place picker's rules: the search's hit words and the layer list's tree, lazy chunks) from npm (see below); `/p/<id>` is the Place page (web/README "The Place page"); `npm run build` also writes 200-status shells with link-preview tags for the sanctuaries and layers (`scripts/prerender-shells.mjs`, web/README "Deep links and link previews") |
| `worker/` | Cloudflare Worker | the R2 front for storage (keys, Range/CORS, metering); serves `storage.oceanmetrics.io` as its custom domain since the DNS cutover of 2026-10-23 (the workers.dev preview https://om-gazetteer.ben-f07.workers.dev stays); the US (ENAM) R2 buckets since 2026-10-23 |

`R/build_places.R` is a copy that still runs from `oceanmetrics/erddap-places`; edits here are not picked up yet.

## Commands

Python (needs `uv`; PMTiles builds need `tippecanoe` on PATH):

```sh
uv run --group dev pytest -q                              # all tests
uv run --group dev pytest -q tests/test_ids.py            # one file
uv run --group dev pytest -q tests/test_ids.py -k lease   # one test by name
uv run --group dev pytest -q -m "not network"             # skip live-service tests (markers: network, tippecanoe)
uv run build.py build --slug boem_wind_leases [--version 1.0.1]   # -> catalog/staging/<slug>/
uv run build.py check [--slug ...]                        # parquet + PMTiles checks on staged builds
uv run build.py repack --slug ...                        # rewrite staged parquet + PMTiles with the current writer and tile_args, no fetch
uv run build.py detect                                    # upstream change vs. published provenance.json
uv run build.py next-version --slug ...                   # published current_version, patch bumped (the config's version when it is ahead)
uv run scripts/build_index.py                             # index/places_index.parquet (+ region, parent) + collections/<slug>.parquet + crosswalk.parquet
uv run scripts/build_layers_json.py                       # the client manifest layers.json (+ series and sets from sources/series.yml)
uv run scripts/build_grid_extents.py                      # index/grid_extents.json: where each ERDDAP grid variable has data (reads the grids' ERDDAPs)
python3 scripts/layer_health.py --out /tmp/h.json         # one small request to every layer of the apps' menus (stdlib; read-only HTTP)
uv run scripts/validate_contribution.py contrib/OM-<ulid> # check a community contribution
uv run python -m gazetteer.area_check [--published-base store:gazetteer]   # NOAA's sanctuary page vs the published noaa_sanctuaries (read-only)
uv run python -m gazetteer.retire mark --out DIR          # the marked collection.json / README.md of each collection in sources/retired.yml
uv run python -m gazetteer.stats_rekey --out DIR         # NMS: statistics of an unchanged sanctuary as ONMS: files to upload (read-only)
```

Tests in `tests/test_staged.py` and similar run only when `catalog/staging/<slug>/` exists; otherwise they skip.

JS (`web/` and `worker/` are each their own npm package; run `npm install` inside it first). The `@oceanmetrics/places` client
(reads `layers.json`, index, parquet and PMTiles straight from storage) lives in https://github.com/oceanmetrics/platform
`packages/places` since 2026-10-22 and is on npm: `web/` depends on
`@oceanmetrics/places` from the registry and consumes the client's built `dist/` like any other consumer. A client change is
made in oceanmetrics/platform `packages/places` and released there (version, `CHANGELOG.md`, npm publish); then bump the range
in `web/package.json` here. The place search's ranking (the match tiers, one typo, `groupHits`) is the client's too
(`@oceanmetrics/places/search`, since 0.7.0): `web/src/lib/searchIndex.ts` runs `rankRows` over the rows it reads by range and
keeps only the page's own rules (the computed copy first, `searchRank.ts`; the empty-query guard; the hit words), so a ranking
change is made in platform, not here. **How a layer's places are coloured is the client's too** (`@oceanmetrics/places/style`,
since places 0.8.0 and web 0.10.0, the Atlas's rules moved to the platform): every map draws its layers through it (`addLayer` with
`layerOptions`: a faint fill, the first layer in its published colours, the next in the palette's), the home page's style control
has the Atlas popover's choices and words, and the style is the Atlas's `ovs=` in the query. `web/src/lib/style/` (one lazy chunk,
size line `style`, asked for by `data.svelte.ts` `styleRules` alone) only wires it and reads an old link's `layers=` colour and
width into it (`styleQuery.ts`); a change to a style rule, word or the grammar is made in platform. `@oceanmetrics/catalog` 0.3.0 holds the indicator cards (`@oceanmetrics/catalog/indicators`, shared
with the indicators viewer; `web/src/lib/indicators.ts` only wires it) and brings the JSON schemas that
`tests/test_layers_schema.py` validates against; it comes from npm (`^0.3.0`) like the client, with no sibling checkout.
`@oceanmetrics/map` ^0.7.0 is the map stack (MapLibre 6 setup, `composeStyle` and the GEBCO basemap, the `grid` slot, and the
`cmems` kind, Copernicus Marine's tiles, from its `@oceanmetrics/map/cmems` entry in the lazy `web/src/lib/map/cmems.ts`; its tiers
are read from the storage host: `web/src/lib/map/basemap.ts`) and
`@oceanmetrics/engine` ^0.4.0 the grid slice in DuckDB-WASM 1.32 (pinned exactly; a lazy chunk) and, from its `@oceanmetrics/engine/cmems-arco`
entry, a place's Copernicus Marine series computed in the browser from Copernicus Marine's ARCO Zarr stores (web 0.9.0: the time bar's
"Compute in your browser" on a `cmems:` layer with no series published under `indicators/producers/cmems/`; the lazy `web/src/lib/map/arco.ts`,
its own size line `arco`; its panel is plain DOM, because a Svelte component in that chunk split the places client out of the first load; since
web 0.9.7 the button, the readout and the chart name the level read, the legend's `level`, and once one is computed for a layer and place a new
depth is computed on its own, `timeBar.ts` `computesAgain`). A click on Copernicus Marine's tiles (images, with no cells in the browser) asks its
server for the value at the month and depth drawn (`CmemsSlot.valueAt`, GetFeatureInfo; words in `@oceanmetrics/map/layers` `tileCellLines`), in
the same pinned popup as a grid's cell, asked again when the month or depth changes. **A layer from a URL** (web 0.10.2): the
control's "Add a layer from a URL" box takes any ERDDAP griddap dataset or Copernicus Marine product; what an address names, or why
not, is the map package's `parseLayerUrl`, an ERDDAP dataset is read by the engine's `readErddapDataset` (JSONP where the server
sends no CORS header, and that dataset's slice goes the same route; the gazetteer's keep `patientFetch`) and a product by
`readCmemsProduct` + `addCmemsProduct` (`ensureCmemsProduct`). The link carries it as `src=` beside `layer=` (the server,
or the product id; `grammar.ts` `parseSrc`, `withSrc`). The readers are the lazy `web/src/lib/map/urlLayer.ts` (size line `url`),
which imports none of the first load's modules (it is handed `LAYER_RULES`); the box is part of the control's chunk, because a
lazy root of its own split the places client out of the first load (`entryImports.test.ts`). The Place page's rules are
plain tested modules in `web/src/lib/` (`map/layerControl.ts`, `map/gridStep.ts`, `layers.ts`, `species.ts`, `reports.ts`, `downloads.ts`,
`cursor.ts`); the components only draw them. **The data layer's rules are the map package's** (web 0.10.3, map 0.7.0): the grids'
catalog entry, the choices, what fits a place, the period and legend words, the link keys (`layer= t= pal= src= lvl=`), the paste
readers and the cell readout are `@oceanmetrics/map/layers`, and the Copernicus Marine control's rules `@oceanmetrics/map/cmems`,
shared with the Atlas; this site keeps only its wiring (`map/erddapLayers.ts` names the gazetteer's STAC root, `map/urlLayer.ts`
binds the engine's reader, `map/cmems.ts` the slot at a depth and the note, `map/layerControl.ts` the place's metrics, the bands once
a page and the default's fallback). A change to one of those rules or words is made in platform, never copied back. The first load
may import `@oceanmetrics/map/layers` and nothing else of the map package (`entryImports.test.ts`). **A grid's colour scale range**
(web 0.10.5, map 0.8.0 `@oceanmetrics/map/scale`; since web 0.10.6 chosen in `<om-ramp>`'s own chooser, map 0.10.0, one control in
every app, Ben 2026-12-23): the bar's chooser holds the palettes, Reversed and the colour scale, This day (the default), This place's
whole record (the footer of its statistics file), Whole dataset (ERDDAP's colorBar or actual_range) or Custom, and for Copernicus
Marine's tiles their server's range or Custom (`CmemsSlot.setRange`), in the link as `scale=`; the rules and words are the
package's, this site reads the files (`web/src/lib/range/index.ts`), holds the slot's `domain` (`PlacesMap.svelte`) and hands the
chooser its state (`range/state.ts`, plain TS in the lazy `range` line; a Svelte component there grew the entry's exports). Never
build a separate scale picker beside the bar. The statistics
Item rules are `web/src/lib/statsItem.ts`, shared by the time bar and the range. **One time cursor per page** (web 0.8.0, `web/src/lib/cursor.ts`): the metric rows'
records, the OBIS decades and the time bar read one date, tied to the map's `t`; the rule is a tested copy of the Dashboards
viewer's `viewer/src/lib/cursor.ts` (no platform package holds it yet), so a change to how a record reads a date is made in both
with their tests. A pin moves the map only from a chart of the layer's grain (`pinTo`), else it stays on the page (`cursor/page.svelte.ts`,
no query key). The cursor's components are the lazy chunk `web/src/lib/cursor/` with a size line of its own (`cursor`);
the first load imports none of it (`entryImports.test.ts`).

```sh
# the client is tested in its own repo (oceanmetrics/platform: npm test && npm run typecheck)
cd web && npm run dev      # http://localhost:5180; also: npm test, npm run check (svelte-check), npm run build, npm run size
node scripts/shoot.mjs     # (in web/, after a build) the Place page shots at 390 and 1280 px in both themes -> web/docs/shots/; look at them
cd worker && npm test && npm run typecheck
```

If vitest cannot create its temp dir in a sandbox, set `TMPDIR` to a writable directory. The web app reads data from
`https://storage.oceanmetrics.io/gazetteer/` by default; override with `VITE_PLACES_BASE` at build time or `?base=` at
run time (e.g. serve the client repo's `packages/places/test/fixtures/` locally with CORS + Range).

## Build pipeline architecture

`gazetteer/cli.py` loads every `sources/<authority>/<layer>.yml` (`config.load_all`); the config's `slug`, not its
filename, names the collection. `pipeline.build_layer` then runs per slug:

1. **fetch** (`pipeline.fetch_source` dispatches on `sources[].kind`): `arcgis` and `shapefile_zip` in `fetch.py`,
   `wfs` in `fetch_wfs.py` (Marine Regions, and any GeoServer WFS without an `mr` block: FAO's `fao_major_areas` takes
   `cql_filter`, `sort_by` and `released`), `calcofi_positions` in `calcofi.py` (the station table and the 75-station KML,
   found by file name on CalCOFI's Station Positions page, `page` / `file` / `core_file`, since calcofi.org serves them
   from a dated `/system/files/<yyyy-mm>/` folder; `url` / `core_url` are the links found last, the fallback), `derive` in `derive.py` (a collection
   computed from other collections' built parquet, read from `PLACES_INTERNAL` then `PLACES_STAGING`; `op: intersect` of two
   inputs, slivers under `min_area_km2` dropped and listed; `fao_high_seas`, a `download: false` vector collection since
   2026-12-22, see AGENTS.md "Distribution tiers"), `onms_gis_page`
   in `onms.py` (`noaa_sanctuaries`: NOAA ONMS's GIS data page, one zipped shapefile per sanctuary; the page's zip links
   must equal the config's `sites` table or the build fails naming the file; a feature carries its own `source_url`,
   `data_last_edit` and `wkb`, the row's geometry byte for byte; see README "National marine sanctuaries"). Each returns a
   `SourceResult` (features, fields, url, `data_last_edit`, checksum) and raw pages are cached under `cache/<slug>/`.
2. **normalise** (`table.build_rows` -> `to_table`): renders `name` / `source_id` templates (`fmt.render`), builds
   `place_id`s (`ids.py`: rule `lease` or a `template`, duplicate suffixing, pattern check), resolves `status` from
   the config plus an optional dated event log (`status.py`, e.g. `sources/boem/wind_lease_status_events.csv`: the
   latest event is the current status, all events go to `status_history`; `status.upstream` copies the source's own
   status code into `status_upstream`), cleans geometry
   by type (`geom.py` polygons with antimeridian split, `lines.py`, `mixed.py`, `calcofi.clean_simple_geometry`).
   Every row gets the `COMMON` columns in `table.py`; native attributes follow. A source's `exclude` drops features by
   native value at fetch (e.g. RENACV leases in `boem_pacific_og_leases`); `expected_count` counts after it.
   A layer-level status (`layer_status` / `layer_status_history` in the YAML) goes to collection.json
   (`gazetteer:status`) and layers.json (`status`, `status_history`, `status_label`); titles stay plain.
3. **write**: `table.write_geoparquet` (WKB, `bbox` struct, provenance in metadata), `tiles.build_pmtiles`
   (tippecanoe with `--attribution`), then `stac.py` writes the style, README, per-collection AGENTS.md and
   `collection.json`; `provenance_record` writes `provenance.json`.
4. **validate**: `validate.check_parquet` + `check_pmtiles`; any problem raises and the build fails.

Adding a source = a new YAML (required keys in `config.REQUIRED`; `place_type` and `kind` must be in the sets in
`config.py`, extend them there if needed) plus a pytest with a synthetic `SourceResult` fixture (see
`tests/conftest.py` `lease_cfg` / `lease_result`).

Change detection (`pipeline.detect`) compares each source's change token with the published `provenance.json`: ArcGIS
`data_last_edit` + record count, else a payload checksum; zips use HTTP validators; CalCOFI the checksum of its two
files (a move of calcofi.org changed every validator and no byte); WFS uses layer title + count; a page
of zips (`onms_gis_page`) compares its list of links and every zip's validators with the record's `files`. A collection
whose YAML says `rebuild: on_request` (noaa_sanctuaries alone) is reported `held` when it changed and is rebuilt only by
a run that names its slug (`pipeline.held`, applied by `build.py detect`): **the monthly area check** decides
(`.github/workflows/area-check.yml`, the 2nd of each month on the mini, read-only but for an issue;
`gazetteer/area_check.py`): every zip on NOAA's page by sha-256 against the published row, and a changed one by its area
(the build's union, `onms.zip_boundary`, on the spheroid) against the area of the file the row was built from. No change:
green; within 1 %: a notice, nothing rebuilt; more than 1 %, a zip the table does not list, a site without a link: an
issue naming the site, the old and the new area. The rebuild is `gh workflow run sync.yml -f slug=noaa_sanctuaries`.

**A geometry that did not change keeps its bytes.** Statistics are cached under a hash of the cells an outline covers, so
`noaa_sanctuaries` never re-derives the geometry of a zip whose sha-256 is the one its row records (`source_sha256`):
`onms.py` reads the published row (or, before rows recorded their zip, `sources/noaa/sanctuaries.lock.json`, which names
the `places` 2.0.0 row of each zip) and hands its WKB to `table.build_rows` as the feature's `wkb`, which is written as it
is, not cleaned again. An unchanged zip whose earlier geometry cannot be read stops the build; `build --rebuild-geometry
[CODE ...]` is the only way to rebuild one. `build --published-base` (the sync passes `store:gazetteer`) is where it reads.
`geo` metadata states `orientation: counterclockwise` only when every ring winds so (a carried row keeps its own winding).

**A retired collection keeps its files** (`sources/retired.yml`, `gazetteer/retire.py`; `places`, superseded by
`noaa_sanctuaries` on 2026-12-21): `build_index.py` and `build_layers_json.py` leave it out (`drop_retired`), so no
search, layer menu, collection list or "also in" shows it and the apps read its ids and slug as the successor's
(`@oceanmetrics/places/alias`); the root catalog keeps its child link, and the sync marks its `collection.json`
(`deprecated: true`, a `successor-version` link, `gazetteer:retired`) and its README (a notice on top) once, before it
rebuilds the index and layers.json. Nothing of it is deleted: the `NMS:` statistics Items stay read by the Dashboards
adapters while a unit lacks its `ONMS:` twin. `python -m gazetteer.retire unlink` (drop the child link, by hand) is the
older way (protectedseas_navigator, 2026-10-20).

**Statistics of a carried sanctuary are copied, not recomputed, while their dataset cannot be computed**
(`gazetteer/stats_rekey.py`, plan B2, 2026-12-21): a unit (`stats/<dataset>/<variable>/NMS:<CODE>.parquet`, its
provenance and Item) is written as the `ONMS:<CODE>` unit when the `ONMS:` row of `noaa_sanctuaries` holds the WKB of
the `NMS:` row of `places` byte for byte (17 of 18; Florida Keys is rebuilt and waits for a compute): the rows with
`place_id` rewritten, the provenance and Item as the engine writes an `ONMS:` unit plus `carried_from`, into a folder.
A unit with an `ONMS:` file in the store is never written; the `NMS:` files are never touched. The upload is the
printed om-publish.sh command, run on the mini; oceanmetrics/indicators' daily stats job then lists the Items and the
units leave `erddap-places:pending` in `stats/collection.json`.

## Publishing

Staged builds in `catalog/staging/<slug>/` are integrated into `catalog/pub/` (a pulled copy of the published metadata
tree, git-ignored) and uploaded by `scripts/publish_collections.sh [--republish --version V] <slug>`, which guards known
`portolan add` 0.8.0 quirks (it rewrites other collections' JSON, auto-bumps ledgers, leaves stale checksums) and runs
the `rashid check` gate. Read `catalog/staging/RUNBOOK_PUBLISH.md` first: it has the hold/flag table of collections that
must not be published yet (e.g. `noaa_esa_critical_habitat`) and the reference collections (metadata only; none since 2026-12-22: the `mr_*` since 2026-12-20 and `fao_high_seas` since 2026-12-22 are `download: false`, published with their parquet and PMTiles and never linked as files; AGENTS.md "Distribution tier"). `.github/workflows/sync.yml` is the weekly detect ->
rebuild -> publish (through `publish_collections.sh --republish`) -> H3 / index / layers.json job on the self-hosted
`macmini` runner (Mondays 07:43 UTC; this repo is the only publisher of the place collections since 2026-10-16, when the
BOEM / NOAA AOA ones moved here from erddap-places); it reads the published catalog straight from the store through the same om-publish.sh (`get` and `ls`, `gazetteer/store.py`: exit 4 is "not published yet", any other failure stops the job), never from a host in front of it and no longer from the S3 bucket, which is retired; `pages.yml` deploys `web/` on pushes touching `web/` (npm ci, check, test, build, the size budget `npm run size`); `validate-contribution.yml` checks PRs adding `contrib/OM-<ulid>/` (see CONTRIBUTING.md); `area-check.yml` (monthly, the
mini, see "Change detection" above) compares NOAA's sanctuary page with the published `noaa_sanctuaries` and opens an issue
for a boundary change; `layer-health.yml` (daily, read-only, no secrets) asks every layer of the apps' layer menus for one small request (`gazetteer/health.py`) and fails when one does not answer (job summary + artifact `layer-health`); a grid a Copernicus Marine tile layer replaces (`GRID_TO_CMEMS`, read from the map package `web/package-lock.json` resolves) is reported `replaced`, not failed.

**Where a place sits, series and sets** (index 1.1.0, CHANGELOG 0.2.0): the index's `region` (FAO major area holding the place) and
`parent` (the source YAML's optional `parent`: a template of native columns, or `{within: <slug>}`) are `gazetteer/hierarchy.py`;
`sources/series.yml` (not a layer config) is the place series and sets layers.json writes (`gazetteer/series.py`); the platform
schema has to list `series`/`sets` (v1.2.0, `tests/fixtures/places-layers.v1.2.additions.json`) before `test_layers_schema.py`'s xfail
turns into a pass.

The client's own `CHANGELOG.md` and version are in oceanmetrics/platform `packages/places` (moved there 2026-10-22, on npm);
add an entry there with any user-facing change. The client's test fixtures (oceanmetrics/platform
`packages/places/test/fixtures/`, made by `make_fixtures.sh`) must mirror the schema that
`scripts/build_index.py` and `scripts/build_layers_json.py` publish; change them together (two repos, two commits).

# AGENTS.md: working rules for the places gazetteer

Rules for anyone (human or agent) changing this repo. Each rule is guarded by a test or a check where it can be.

## Licence tiers (decide before adding a source)

- **Tier 1: public domain or CC-BY.** Redistributed (GeoParquet + PMTiles) with attribution.
- **Tier 2: restricted or unclear terms.** Redistributed only after written confirmation from the licensor;
  keep the confirmation (email/link) in the source's `sources/<authority>/<layer>.yml` notes.
- **Tier 3: no redistribution right.** Crosswalk ids only (`index/crosswalk.parquet`); never geometry in the bucket.
- **Distribution tier `download: false`: published and read in code, not offered as files.** A top-level
  `download: false` in the YAML (default `true`; `gazetteer/config.py` rejects a non-boolean, a missing `source_page` /
  `source_home`, and the key beside `reference` or `display`) builds and publishes the collection like any vector
  collection: `places.parquet` + `places.pmtiles` in the public bucket, an ordinary `kind: "vector"` layers.json row with
  `"download": false` (written only when false), `h3` membership like any polygon layer. The apps read the PMTiles and
  the parquet in code; no page, menu, README, AGENTS.md, browse page or credit **links** to either file. Where a file link
  would be, one line says where the data comes from and that the files are available from the publisher (the
  collection's `source_link` / `source_page`). Credit and DOI stay on every map. The STAC `collection.json` keeps the
  data assets (portolan and the client need them) but marks collection and data assets `gazetteer:download: false`.
  The ten Marine Regions collections (`mr_*`: EEZ, territorial seas, contiguous zones, ECS, EEZ x IHO, internal waters,
  archipelagic waters, World Heritage marine, GOaS, high seas) moved to this tier on **2026-12-20**, on the owner's
  (Ben Best) decision after a conversation with the Marine Regions team at WCMB: Ocean Metrics may use their vector
  data in its apps, hosted as PMTiles and GeoParquet and read in code, but not offered to people as files. This
  supersedes the earlier arrangement for `mr_*` (the publisher's request of 2026-10-16 and the owner's email of
  2026-10-22: publisher's raster tiles, unlisted copies only). `fao_high_seas` (the high seas cut by FAO major fishing
  area, derived from `mr_high_seas`) joined this tier on **2026-12-22**, on the owner's decision: its pieces keep Marine
  Regions geometry. CC BY 4.0 and the "no legal value" disclaimer stay in each
  config. **Written confirmation from the publisher: not on file yet (ask Ben).** A new collection takes this tier only on
  the same kind of decision; keep the confirmation in its YAML notes once it exists.
- **Reference collections: the publisher asks us not to republish (even under CC-BY).** A `reference:` block in the
  YAML: public metadata, index rows and a layers.json `kind: "raster"` row on the publisher's own tiles; one boundary
  at a time from its `feature_url`; the parquet/PMTiles stay on the build machine (`~/data/oceanmetrics/places-internal`)
  for derived products. `publish_collections.sh` refuses to upload their data files. No collection uses a `reference:`
  block since 2026-12-20 (the code path and its tests stay, for a publisher who asks again).
  A collection computed from a reference one (`kind: derive`) inherits the restriction: it has a `display: {via,
  id_from}` block instead of `reference:`, so it is marked `gazetteer:reference` too, builds no PMTiles, and its
  layers.json row is `kind: "derived"` with `display`, drawn by the `via` collection's PMTiles (the piece's `source_id`
  is the `via` place_id; a place page highlights that one `via` feature, and offers no CalCOFI explore or Atlas link,
  which could not draw it: web 0.9.8). Public: metadata, index rows, and derived values tables (no geometry). No
  collection uses a `display:` block since 2026-12-22 (the code path and its tests stay).
  **Done 2026-12-22: `fao_high_seas` (`mr_high_seas` x `fao_major_areas`) is an ordinary derived collection**, the one
  `display` collection until then: its `display:` block dropped, `download: false` (its pieces keep Marine Regions
  geometry, so the `mr_*` tier), version 1.1.0, built with its own PMTiles, published, and a `kind: "vector"`
  layers.json row. `derive` reads its inputs from `PLACES_INTERNAL` first, then `PLACES_STAGING`: build it with the
  published `mr_high_seas` and `fao_major_areas` parquet pulled into `PLACES_STAGING` and `PLACES_INTERNAL` set to a
  folder without them, so no superseded private copy is read. Its 1.0.0 parquet in the unlisted R2 bucket
  `oceanmetrics-io-unlisted-enam` (`gazetteer/index/unlisted.json`, served by the Worker at `/unlisted/gazetteer/...`
  with a valid key only) is superseded and not updated again; retiring it (a delete) is the owner's call. The old
  unlisted `mr_*` copies in that bucket are superseded by the public ones and are not updated again.
- **Link back to the source.** `source_page`/`source_home` and `source_title` give every layer a `source_link`; a
  `place_url` template gives every index row its own page at the source (`url`). Apps show both next to the credit.

## Data rules

- **No feature without licence and attribution.** `license` (SPDX) and `attribution` are required in every source
  config and are written to every row; `gazetteer/config.py` rejects a config without them.
- **Every PMTiles carries attribution metadata** (`name`, `description`, `attribution`), written by tippecanoe
  `--attribution`; `check_pmtiles` fails a file without it.
- **Antimeridian:** geometries are stored split at +/-180 (GeoParquet 1.1, EPSG:4326, WKB, `bbox` struct).
  Published bboxes follow RFC 7946: the parquet `geo` bbox and the STAC extent of a layer with places cut at +/-180
  cross it (west > east, e.g. `noaa_sanctuaries` `[177.8, -15.4, -70.0, 48.5]`), never `-180..180` round the globe
  (`gazetteer/bbox.py`, checked by `check_parquet`; `publish_collections.sh` re-joins the extent after `portolan add`).
  The per-row `bbox` struct stays plain min/max for `xmin <= x <= xmax` filters; the index bbox and layers.json
  `bbox` are unwrapped instead (east beyond 180) so `fitBounds` takes them as is.
- **`place_id = <authority>:<source_id>`**; ids never change, geometry versions do. Duplicates within a layer are
  suffixed deterministically and reported.
- **One collection per source layer** (the unit of licence, cadence and style). Collection `version` is semver and
  is bumped on every rebuild that changes content.
- **Per-source provenance** in `provenance.json` and the STAC collection: `source_url`, `source_item_id`,
  `data_last_edit`, `retrieved`, `record_count`, `checksum`.

- **H3 membership follows its parquet.** `<slug>/h3/` is built from the PUBLISHED `places.parquet`
  (`scripts/build_h3_membership.py`) and `layers.json` advertises `h3` only while `membership.json`'s `places_sha256`
  is the row's `parquet_sha256`. Republishing a polygon collection means rebuilding its membership (or accepting
  `h3: null` until it is); the weekly sync runs `build_h3_membership.py --missing`, which also builds every polygon vector
  layer whose membership is absent or stale, so the schema's "polygon vector row has h3" rule holds after each sync. Shares are ≥ 0.01 of the cell or the cell holds ≥ 1% of the place (`MIN_SHARE`).

- **`access: public | unlisted`** (optional top-level key of a `sources/<authority>/<layer>.yml`, default `public`; any other value
  is a config error). It is written to collection.json as `gazetteer:access` and to every layers.json row as `access`
  (the manifest's field list: `... parquet`, `parquet_sha256`, `h3`, `access`, then `download` on a `download: false` row alone). An `unlisted` collection is published and
  reachable by link, and its layers.json row stays so the link works, but `build_index.py` leaves its places out of
  search and the client's `layers()` drops its row unless called with `{ includeUnlisted: true }`. The row schema is
  `packages/catalog/schemas/places-layers.schema.json` in oceanmetrics/platform (every row has `access`; a vector row with
  Polygon / MultiPolygon geometry has an `h3` URL; points and lines have `h3: null`; a mixed-geometry row that holds polygons, such as `gebco_undersea`, may carry one); a pytest validates the builder's output
  against it (`$OM_SCHEMAS_DIR`, else `web/node_modules/@oceanmetrics/catalog/schemas` from the web install, else `../platform/packages/catalog/schemas`).

## Publishing

- `rashid check` must pass before every publish (the sync workflow runs it; run it locally before any manual push).
- Publish with `portolan add` then upload to `gazetteer/` of the public bucket through om-publish.sh (served as
  https://storage.oceanmetrics.io/gazetteer/). Never `--delete` outside the collection being published.
- **Read what is published from the store, not from a host, when the build diffs or merges against it** (detect,
  next-version, the pulled metadata tree, the live root files, the index, layers.json, the H3 membership check):
  `gazetteer/store.py` (`om-publish.sh get` / `ls`). Not published (exit 4) is the caller's to decide; any other failure
  stops the build, and nothing falls back to another copy. No code names the old S3 bucket or calls `aws s3`
  (`tests/test_no_s3.py`, with its allow-list).
- Built artifacts (`*.parquet`, `*.pmtiles`, `*.thumb.jpg`, `collection.json`) are git-ignored.
- **A collection is retired, never deleted.** List it in `sources/retired.yml` with its successor: the index and
  layers.json leave it out, its files stay published, its collection.json and README are marked (`gazetteer/retire.py`).
  Statistics computed under its ids stay in the store until every unit has its twin under the successor's ids.
- **A boundary change of a sanctuary is rebuilt by a person**, after the monthly area check's issue
  (`gazetteer/area_check.py`: more than 1 % of the area); the scheduled sync holds `rebuild: on_request` collections.

## Code conventions

- Python with uv; DuckDB SQL and tippecanoe for heavy lifting; R only where it already works (`R/`).
- 2-space indent, snake_case, lowercase comments, section headings suffixed by `----` in long files.
- Logic lives in tested functions in `gazetteer/`; `build.py` and the workflow only call them.
- **A layer's style on the site is the platform's** (`@oceanmetrics/places/style`, web 0.10.0): the colours, ramps, steps, words
  and the `ovs=` grammar are the Atlas's, in one package. `web/` never copies a style rule or word; it changes in
  oceanmetrics/platform `packages/places` and is taken here by a version range.
- **A layer added from a URL is read, never hosted** (web 0.10.2): the site reads an ERDDAP dataset or a Copernicus Marine
  product a person pastes from its own server in the browser, credits its provider and says Ocean Metrics does not host or
  check it. The address rules and readers are the platform's (`@oceanmetrics/map` `parseLayerUrl`, `readCmemsProduct`;
  `@oceanmetrics/engine` `readErddapDataset`); `web/` only wires them. Fetched metadata is shown as text, never as markup.
- **One pytest per source rule**, with a small synthetic fixture asserting the exact expected output. A bug fix adds
  a named regression assertion. `uv run --group dev pytest -q` must be green before committing; a red test is a
  hard stop. Tests needing staged artifacts or the network skip with a reason (`network`, `tippecanoe` markers).

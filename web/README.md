# web/

The website at places.oceanmetrics.io: search the places index, browse layers on a map, and read the licence and
citation of everything on screen; each place's page is the Place page of the Ocean Metrics vision (one URL per
gazetteer id). Svelte 5 + Vite + TypeScript + MapLibre GL 6 through `@oceanmetrics/map`, a static SPA with
client-side routing. Data comes from the `@oceanmetrics/places` client (since 2026-10-22 in
[oceanmetrics/platform `packages/places`](https://github.com/oceanmetrics/platform/tree/main/packages/places), installed from npm;
a client change is made and released there, then the range in `package.json` is bumped here), which reads `layers.json`, the places index, GeoParquet and PMTiles straight from object storage.

The top bar is the shared Ocean Metrics bar, `<om-nav current="places">` from `@oceanmetrics/nav` (`src/App.svelte`: the doors Places / Dashboards /
Atlas, the place search, What changed, Docs; it collapses to the mark and a menu button below 860 px). The site's own links (Map, Credits, Data,
Feedback) and the theme toggle sit in its slot, styled in `src/app.css` (`.app-nav`, `.theme-toggle`); the bar follows `<html data-theme>` itself. Its search is
cancelled in `App.svelte` (`navSearchTarget`, `helpers.ts`) and routed in-app to `/?q=<text>`, which the home page's search field starts from
(`queryOf`). Since 0.9.9 the bar's field suggests places as one types (`@oceanmetrics/nav/suggest`, attached lazily in `App.svelte`
from `src/lib/navSuggest.ts`, which turns this site's `searchPlaces` hits into suggestions; a pick is routed in-app like the search), and
the home page sets `nosearch` on the bar: it has its own search with the layer filter, so a page shows one search box. `src/lib/navItems.ts` holds the rest (audit PLC-09, PLC-10): `changes-href` is https://oceanmetrics.io/alerts/, as the Dashboards
app sets it; Feedback is a new GitHub issue on this repo (the Dashboards app has Feedback in its slot too, with its Help menu; the Atlas has
no second row); on a Place page the bar's `items` are its defaults with the Atlas door opening the atlas on the place (`navItems`, `atlasHref`).

| route | page |
|---|---|
| `/` | search + browse map with layer toggles and each layer's style; reads and writes `?layers=slug,…&ovs=<styles>&place=<place_id>` (below, "Layer styles") |
| `/p/<place_id>` | the Place page: map with the layer under it, metrics, species, layers, reports, same place in other layers, metadata, licence, "use in", downloads; reads `?layer=<kind>:<id>[:<variable>]&t=<period>`, and `&src=<source>` for a layer added from a URL |
| `/l/<slug>` | layer page: n, version, updated, licence, attribution, citation, README, "Add to map", the layer's places by region (below) |
| `/credits` | every layer's attribution and citation, grouped by authority |
| `/docs` | STAC root, the `layers.json` contract, DuckDB / Python / R recipes |

## Develop

```sh
cd web
npm install          # @oceanmetrics/places and @oceanmetrics/catalog from npm (their built dist/); no sibling checkout
npm run dev          # http://localhost:5180
npm test             # vitest: URL grammar, helpers, the indicators slot, the map rules, layers, species, reports, downloads (synthetic fixtures, no network)
npm run check        # svelte-check
npm run build        # dist/
npm run size         # the size budget over dist/ (below); pages.yml runs it after the build
node scripts/shoot.mjs [--url http://localhost:5180/] [--only ONMS:CINMS | NMS:CINMS | home]   # home and place page screenshots -> docs/shots/; look at them
```

`scripts/shoot.mjs` (Playwright, headless Google Chrome through `channel: "chrome"`, else Playwright's chromium after
`npx playwright install chromium`) serves `dist/` with `vite preview` unless `--url` names a running server, opens the CPO
task force's two sanctuaries, `/p/ONMS:CINMS?layer=grid:jplMURSST41mday:sst&t=2024-07` (with the MUR SST slice of July
2024 under the map) and `/p/ONMS:FGBNMS`, at 390 px and 1280 px in light and dark (the theme is set as `localStorage`
`om-theme` before load), waits until no section is loading and the slice is in, and saves two parts (the home page too: `docs/shots/home_<width>_<theme>.png`, and at 390 px `..._menu.png` with the bar's menu open):
`docs/shots/place_<id>_<width>_<theme>.png` (the top: title, map, layer, the first indicator cards) and
`..._sections.png` (Species, Layers, Reports). It reads the live catalogs and warns when a page is wider than the window.
`--only` takes either id form of a sanctuary (`ONMS:CINMS`, or the old `NMS:CINMS`) and shoots the page of the id as given
(`scripts/shoot-lib.mjs` `shotPlaces`): two pages while both are published, and the old link's redirect after the cut.
The committed shots were made small with a palette (sharp `png({ palette: true, quality: 80 })`, run from a scratch
folder, about a quarter of the size).

If vitest cannot create its temp dir in a sandbox, set `TMPDIR` to a writable directory.

Data base URL: `https://storage.oceanmetrics.io/gazetteer/` by default; override at build time with
`VITE_PLACES_BASE=https://…/` or at run time with `?base=https://…/` (internal links keep it). To develop offline, serve
the client repo's `packages/places/test/fixtures/` (oceanmetrics/platform) with CORS and Range support and use `?base=http://127.0.0.1:<port>/`.

## The Place page

`/p/<place_id>` (`src/pages/Place.svelte`) is the front door of the vision ("The Place page as the front door"): one URL
per gazetteer id, the sections in this order, each a component that only draws, with its rules in a plain tested `.ts`:

1. **Title** and the source link, and the hero line under them: in-page anchors to the parts of the page,
   "map · metrics · species · layers · reports" (`src/lib/thenNow.ts` `PAGE_ANCHORS`; the router leaves a same-page
   `#` link to the browser, `inPageAnchor`).
2. **The map** (`src/lib/PlacesMap.svelte`, shared with the home and layer pages): MapLibre 6 through `@oceanmetrics/map`
   `setupMapLibre`, once a page (`src/lib/map/setup.ts`; the worker chunk is `.mjs`, `vite.config.ts` `worker`), the style
   `composeStyle` builds (`src/lib/map/basemap.ts`): CARTO's positron or dark-matter with the GEBCO 2025 sea floor,
   isobaths, the OSM land mask and the GEBCO undersea names, both themes. It boots on CARTO's own style and turns the
   tiers on at `load`; the tiers are read from `BASEMAP_BUCKET`, the storage host's `basemap/`
   (`store('basemap/')`, `https://storage.oceanmetrics.io/basemap/` since the DNS cutover of 2026-10-23). A theme flip is
   `setStyle(..., { diff: true, transformStyle: carryLayers(id => !basemap.has(id)) })` with `basemapLayerIds` of the style
   set; the place layers go back under the names (`placesBeforeId`), the highlight is redrawn, and the layer under the map
   stays under the land mask (`seaSurfaceId`).
   **The layer under the map**: `?layer=grid:<dataset>:<variable>&t=<period>` (`src/lib/grammar.ts`; `t` is a year, month
   or day, absent = the latest; both are carried from page to page like `proj`). The "Layer under the map" select lists
   every variable of the gridded ERDDAP collections of the gazetteer's STAC catalog (`erddap/<id>/collection.json`,
   `@oceanmetrics/map/layers` `layerChoices`; masks, counts and error bands left out), with a period and the legend line
   (`legendLine`: title, the step drawn, how it is drawn, the range). **The period is the layer's own** (2026-12-20): a
   month field on a monthly record (`stepKind`), else a day; with no `t` it shows the step drawn, the record's last
   ("Month (the latest)", `controlValue`), never an empty field. **The step drawn is picked from the server's time axis**
   (`src/lib/map/gridStep.ts` `pickStep` over `gridSource.ts` `timeSteps`, one small cached request per period): the
   first step inside the period, else the nearest to its first day, said as such ("Nov 2025, the nearest step (none in
   Dec 2025)", `atLabel`). ERDDAP answers the step nearest the instant asked, and a monthly record held at mid-month
   drew February for a link to March: the first of March is nearer 16 February than 16 March. **A slice says what it is
   doing** over the map (`GridProgress`, `stageLine`: reading the grid, finding the cells inside the place, reading the
   step from its server; `gridKind(placeId, onprogress)`; a bar that moves by `transform` alone, so it keeps moving
   while the mask holds the main thread), and **the line "Data:" links the dataset** (`sourceLinks`: its page on the
   ERDDAP that serves it, the producer's page from the entry's `about` link, and the server it is copied from, its
   `via` link, when that is another host). `LayerUnder.svelte` is loaded once a polygon place is shown and
   the control's rules with it, so they are not in the first load. Since 0.10.3 the rules of this layer, its link keys, its
   paste readers and its words are `@oceanmetrics/map/layers` (map 0.7.0), shared with the Atlas: this site keeps its wiring. The slot is `@oceanmetrics/map` `gridSlot` over
   `@oceanmetrics/engine` `sliceSource` of the place's own lobes (`placeLobes` on the polygon as published, split at ±180;
   `lobeAxes`, `lobeMasks`, `fetchTimeExtent`), registered with `registerSlotKind('grid', gridKind(placeId))`
   (`src/lib/map/gridKind.ts`). The engine and DuckDB-WASM 1.32 (self-hosted mvp and eh bundles, `?url`) are the lazy
   chunk `src/lib/map/gridSource.ts`, loaded on the first slice. A place over the cell budget (250,000 cells a request,
   600,000 a step) says so. The ERDDAP mirror at erddap.oceanmetrics.io answered the same url 404 and 200 by turns on
   2026-10-23, so every slice request goes through `patientFetch` (asks again after a 404 or a 5xx, six tries).
   **The colour scale** (0.9.4) is `@oceanmetrics/map/ramp`'s `<om-ramp>` (map 0.5.0, the Dashboards Map's and the Atlas's
   too): the column's width up to 40rem, ticks with the low and high values, and a click that opens the palettes (those that
   suit the layer, then All palettes, with Reversed; since 0.10.6 for every layer whose palette can change, and by a tap on a phone). The choice is `?pal=<id>` (`grammar.ts` `withPal`; carried like `t`), which
   `PlacesMap.svelte` gives the slot (`setRamp`); Copernicus Marine's tiles take the 19 palettes its server draws.
   **The colour scale's range** (0.10.5, `@oceanmetrics/map/scale`; in the bar's own chooser since 0.10.6, map 0.10.0): a click or
   a tap on the bar opens one chooser, the same as on the Dashboards Map and in the Atlas: the palettes and Reversed, then the
   colour scale. For a grid: **This day** (the slice's own range, the default: the colours stretch again each day), **This place,
   whole record** (the lowest and highest daily cell value in the place's published statistics, read from the file's footer by
   one range request; disabled with the reason for a layer added from a URL or a place without statistics), **Whole dataset**
   (ERDDAP's `colorBarMinimum`/`colorBarMaximum`, else `actual_range`, kelvin moved as the slice is) and **Custom** (two numbers,
   filled with the range drawn, checked). For Copernicus Marine's tiles: Whole dataset (the range their server draws, the
   default) and Custom (the WMTS draws over it, `CmemsSlot.setRange`). The choice is `?scale=` (`place`, `dataset`,
   `<min>:<max>`; none for this day, or on tiles for the server's range; not carried to another page, so a custom range is shared
   by its link). `PlacesMap.svelte` reads it and holds the grid slot's `domain` across days (`range/index.ts` `domainFrom`) or sets
   the tiles' range; the bar shows the range drawn, cells beyond it take the end colours and the line under it says the scale
   held and how many cells are beyond (`GridSlot.outside()`); the legend line keeps the slice's own range. What the chooser is
   handed (`scale-modes`, `scale`, `scale-context`) is `range/state.ts`'s, in the lazy `range` chunk with the reads.
   **Copernicus Marine's tiles** (0.5.0, `@oceanmetrics/map` 0.4.0 `@oceanmetrics/map/cmems`; wiring in `src/lib/map/cmems.ts`): after the
   grids the select offers the 30 layers of four global monthly products (the multi-year Physics Reanalysis and
   Biogeochemistry Hindcast, the Physics and Biogeochemistry Analysis and Forecast), grouped by product (`withCmemsChoices`),
   as `?layer=cmems:<monthly dataset>:<variable>`. They are Copernicus Marine's own WMTS tiles, drawn by its server for
   the whole ocean in its own colours and range: not cut to the place, no slice, no Then vs Now (the Dashboards' compare
   needs a layer sliced in the browser); the place's mean is the time bar's (below: the series published for the place,
   or one computed in this browser), and the page says so under the control (`CMEMS_NOTE`), with
   the product's DOI on the "Data:" line (`cmemsSources`) and its credit (`cmemsCredit`). The legend line is the slot's own
   (`legendLine`: the month drawn, the level, the server's colour scale, a month moved into the record). A 3-D layer has a
   Depth select (`?lvl=<metres>`, the listed level nearest; the Dashboards Map's name, where `depth=` is another thing;
   carried from page to page like `t`; a new layer drops it).
   The period control and the time bar step over the layer's months from the product's capabilities (`cmemsInfo`, which
   also hands the bar the dataset, the variable, its unit in words and its level); a product's capabilities are read once
   a page (`capsFetch`), shared by the slot, the control and the bar.
   **The place’s series of a tile layer** (0.9.0): the time bar reads the series the indicators' producer published for the
   place (`statsRead.ts` `readCmemsSeries`: `store('indicators/producers/cmems/')<dataset>/<variable>/<place id, ':' as
   '-'>/data.parquet`, its month rows, under the place's id or its earlier one; the top level only) and charts it like any
   record, with a link to the file. With none published (any place but the sanctuaries computed so far, or a level asked
   with `lvl=`), the bar offers **Compute in your browser**: `map/arco.ts`, a lazy chunk with
   `@oceanmetrics/engine/cmems-arco` (engine 0.3.0), reads the place's polygon as the gazetteer publishes it, finds the
   dataset in Copernicus Marine's STAC and reads, anonymously over HTTPS, only the chunks of its ARCO Zarr store that hold
   the place; the mean of the cells whose centres fall inside, per month, with their SD, by om-extract's own rule (the
   published series' rule: the engine's live test finds the Florida Keys equal to the last bit). Under the bar a line says
   what it is doing ("Reading the data: 7 of 18 pieces, 3.7 MB…") with Cancel; then the series is charted, the caption
   says "computed in this browser", and under the bar a line names the dataset version, the read time, the cells and the
   level, with **Download CSV** (the engine's `seriesCsv`: one row a month, each naming the place, dataset, version,
   variable, unit and level) and **Where it comes from** (product and DOI, dataset version and its catalogue item, the
   store and its Last-Modified, the read: pieces, MB, requests; cells, steps, method, citation, engine). A failure says
   what in words (`arcoWords.ts`: a place smaller than the grid, land, a store that refused, a place too large) with Try
   again. A series computed once is kept for the page (another date, a layer switched away and back). The panel is plain
   DOM, not a Svelte component: a component in that chunk made the bundler split the places client out of the first load
   (+1.5 kB on the entry line). Measured on 2026-12-21 (Chrome, this machine, the Senegal EEZ `MRGID:8371`, the whole
   record, 1993-01 to 2026-10, 1,867 cells, 18 pieces): sea temperature 2.8 to 3.4 s (5.0 s once at phone size) and
   12.5 MB, salinity 2.3 to 3.0 s and 9.6 MB, at 1440 and 390 px alike. **An old link to a removed grid** (`?layer=grid:cmems_salinity:so`, or any key of
   `GRID_TO_CMEMS`: the 30 variables of the ten `cmems_*` grids USF IMaRS's ERDDAP no longer serves; `erddap:` keys too)
   opens its tile equivalent: the map rewrites the address with `replaceState` (`gridToCmems`, `t` kept), and those grids
   are no longer listed. `cmems.ts` is a lazy chunk of its own (the `cmems` size line), loaded by the control, by the map
   for a `cmems:` key or a `grid:cmems_*` one, and by the time bar; never by the first load (`entryImports.test.ts`).
   **Finding it** (Ben 2026-10-23: he could not find the layer or Then vs Now without asking; `src/lib/thenNow.ts`): with no
   layer chosen, the map of a polygon place says "Add a layer under the map: sea surface temperature, chlorophyll, …" over
   its top left, with one click to MUR SST at the latest month (`DEFAULT_LAYER`, `grid:jplMURSST41mday:sst`, no `t`) and a
   Then vs Now link. Beside the month picker, **Then vs Now ↗** opens the Dashboards Map at the place with compare on
   (`compareHref`: `#view=map&ind=erddap:dhw_5km:CRW_SST:mean&pi=coll:<the sanctuary's collection>&grain=month&t=<now>&t2=<now - 8
   years>&layer=<the layer>&place=<id>`: `coll:noaa_sanctuaries` for `ONMS:<CODE>`, and `coll:places` for an `NMS:<CODE>` page while it is still published; Now is the
   picker's month, else the layer's latest; a place that is not a computed sanctuary opens over itself, `pi=<id>`). The swipe,
   the difference and the year-range Then live there, not here.
   **A layer from a URL** (0.10.2, `@oceanmetrics/map` 0.6.0 and `@oceanmetrics/engine` 0.4.0): **Add a layer from a URL**
   under the control opens a box (`UrlLayerForm.svelte`) for the address of any ERDDAP griddap dataset
   (`https://<server>/erddap/griddap/<dataset>.html`, or its `info/…` page) or any Copernicus Marine product (its page on
   `data.marine.copernicus.eu/product/<PRODUCT_ID>`, the id alone, or a dataset id of a product the page already holds). What it
   names, or why it cannot be drawn ("… is a tabledap dataset, a table of points …"), is the map package's `parseLayerUrl`; the
   box says what it is reading and from whom, then offers the variables and, where the data has more than one level, a Depth. An
   ERDDAP dataset is read with the engine's `readErddapDataset` (its info table, into the gazetteer's collection shape, so the
   grid slot slices it as one of its own): with CORS where the server sends it, else as JSONP (NOAA CoastWatch sends none), and
   every later request of that layer, the slice included, goes the route that answered (`UrlLayer.fetch`); the gazetteer's own
   datasets keep `patientFetch`. A product is read with `readCmemsProduct` (its STAC and its capabilities: monthly and daily
   layers, depths) and registered (`addCmemsProduct`) before its slot is made (`ensureCmemsProduct`, once a page); a daily
   layer is stepped by day by the period control and the time bar. **The link carries it**: the key as before
   (`layer=grid:<dataset>:<variable>` or `layer=cmems:<dataset>:<variable>`) and where it is read beside it, `src=` (`grammar.ts`
   `parseSrc`/`withSrc`): the ERDDAP server (`src=https://coastwatch.pfeg.noaa.gov/erddap`) or the product
   (`src=GLOBAL_MULTIYEAR_PHY_001_030`), with `lvl=` for the depth (metres down, as the tiles'). `src=` is carried from page to page
   with its layer, never onto a link that names its own layer; a link without it reads as before. Once drawn, the layer's
   variables head the menu under its title and server; its "Data:" links are its own (the dataset's ERDDAP page, its producer's
   page; the product's DOI or page and licence), its credit is its provider's, and a line says it is read in the browser from that
   server and that Ocean Metrics does not host or check it, with its licence as its provider states it (text, never markup). No
   series is published for such a layer (the time bar steps through its own steps; a product's layer may still be computed in the
   browser) and it has no Then vs Now. The readers and their rules are `@oceanmetrics/map/layers`' (0.10.3), held by
   `map/urlLayer.ts`, a lazy chunk (the `url` size line) loaded when the query names a source or the box opens; it imports none of
   the first load's modules (it is handed `LAYER_RULES`), and the box is part of the control's chunk: either as a lazy root of its own split the places client out of
   the first load ("Size budget").
   **The time bar** (`src/lib/TimeBar.svelte`, a lazy chunk loaded when a layer is under the map; rules in
   `src/lib/timeBar.ts`, the reads in `src/lib/statsRead.ts`): under the layer line, the place's own record of that layer
   with a cursor at the map's date. The record is the place's file of the published statistics collection
   (`store('gazetteer/stats/')`: the Item `items/<dataset>_<variable>_<place id, ':' as '-'>.json`, then its parquet, read
   whole with hyparquet, no DuckDB); a sanctuary whose unit is still pending under `ONMS:<CODE>` is read from the Item of
   its earlier id `NMS:<CODE>` and the caption says so (`itemUrls`, the carry rule of the statistics adapter). The line is
   the place mean (`mean_wt`, else `mean`), the band its spread inside the place (±1 `sd`), the dashes **the usual for the
   day**: the mean of that calendar day (that month, for a monthly record) over the record's full years, which the caption
   names (`fullYears`, `usual`). The readout is statistical only: "+0.73 °C relative to the usual for this day in its own
   record (1986 to 2025)", never better or worse. The date is the query's `t`, written as the layer control writes it
   (`replace`, no history entry per step), so the map re-slices on its own: a click or a drag on the chart shows at once
   and is sent on release, a run of arrow keys after a 250 ms pause, so each stop is one ERDDAP request; ◀ ▶ move by the
   record's step, or by a week, month or year (the **Step** choice, worded as a length, "1 day", "1 month": the map always
   shows one step of the layer, never an average over the step chosen); Latest drops `t`; Record high and Record low go to those dates; Play steps
   on only once the slice of the step before has drawn (`sliceDrawn`: the legend names that day), waits 0.7 s (1.5 s under
   reduced motion) and stops at the end. The window is 30 days, 1 year, 5 years or All (`presetChoices`), follows the
   cursor, and is the band of the whole-record strip, which drags whole or by an edge; a window with more than two steps a
   pixel draws each pixel's lowest to highest (`columns`). The chart is a slider with the text alternative `chartAlt`.
   **The same date inside the map:** over the map's bottom edge, ◀ Play ▶, a slider and the date, which links down to the
   bar (`.onmap`, the bar's own element moved into the page's `#map` box, so the first load carries none of it). The
   slider runs along the record's steps inside the chart's window (`winRange`: its two ends are the chart's), shows the
   date at once and sends it when let go; without a record it reaches a year of the dataset's own steps back
   (`extentReach`). **A click on a cell** of the layer pins a popup on it (`PlacesMap.svelte`, words from
   `@oceanmetrics/map/layers` `cellWords`, the cell from `@oceanmetrics/map` `GridSlot.cellAt`): its value at the step drawn, that step,
   the cell's centre and the share of the cell inside the place, which is its weight in the place's mean. The popup stays
   on its cell while the date moves and is written again from each new slice; a click off the cells closes it. **The
   credits** of every map of the site are closed until the `i` is pressed, at every width. **Copy the picture** (audit row 12; `src/lib/map/picture.ts`, a
   button under the map's zoom buttons on every map): the map as drawn, with a credit line under it (the place, the layer
   under the map, every source's credit once, the page's url and the day: `pictureCredit`), copied to the clipboard as a
   PNG, else saved as `<place id>_map_<day>.png`.
   A layer with no record of the place (MUR SST: none is computed) keeps the step controls over the dataset's own time
   extent, its last step asked of the dataset's ERDDAP (`latestStep`, `time[last]`), says in words that no series is
   computed, and offers the layer that has one; a categorical record (classes, not a mean) is not charted. **The lead
   layer**: the empty map of a computed sanctuary leads with "Sea surface temperature, daily, with its record"
   (`thenNow.ts` `recordLayer`, `RECORD_LAYER` = `grid:dhw_5km:CRW_SST`), so the first click shows the map and its series
   together; "MUR SST, latest month" stays beside it. Not here yet: one colour scale across the days (each slice is
   stretched to its own range until the slot is given a `domain`), a hover readout, the window in the link.
   **One time cursor for the page** (0.8.0; the rules in `src/lib/cursor.ts`, a tested copy of the Dashboards viewer's
   `viewer/src/lib/cursor.ts`: no platform package holds it yet, so a change is made in both with their tests): the time
   bar's chart, the metric rows' records and the OBIS decades read one date. It is the date under the pointer (or the keys)
   on any of them, else a date pinned on the page, else the map's `t`. Each record reads it at its own grain: the period
   that holds the date, else the nearest of its own periods, said as such ("8.043 (2016)", "2.066 mol m⁻³ (2022, the
   record's first)"). Moving the map moves every record; a click, a tap or Enter on a record pins its date, and **a pin
   moves the map only from a chart of the layer's grain** (`pinTo`: a monthly layer and a monthly record, a daily one and a
   daily record; the time bar always is). The metrics' records are yearly, so their pin stays on the page
   (`cursor/page.svelte.ts` `local`, no query key: the map shows one step of its layer, and a year is not one), until the
   map's date moves or Esc or Clear unpins it. The time bar shades the period of a date from another record, or under the
   pointer on its own chart (`timeBar.ts` `cursorSpan`).
   **Try these** (Ben 2026-10-23; `src/lib/tryThese.ts`, drawn by `TryThese.svelte`): the home page under the search (until a
   search or a place replaces it) and the Data page (`/docs`) list five examples: three Place pages (Channel Islands with
   `?layer=grid:jplMURSST41mday:sst` under the map, Flower Garden Banks, the Senegalese EEZ `MRGID:8371`) and two ways out, in a
   new tab (the viewer's Then vs Now at the Channel Islands, the atlas's OBIS species richness on the globe). The same
   examples are in the Dashboards viewer's and the atlas's Help and on oceanmetrics.io `/docs/`; `tryThese.test.ts` reads
   every link with the grammar that owns it.
3. **Metrics** (below; the section was called Indicators until 2026-12-20): led by the roll-up line (`src/lib/reports.ts` `summaryLine` over `@oceanmetrics/catalog`
   `rollups`): "N metrics with a value: a above, w within, b below the place's own record, n without a status; the newest
   data are of <period>". **The newest period is the one that ends last** (`newestPeriod`, `periodEnd`; audit PLC-04): the
   package's roll-up orders periods by their first day, so a year (`2025-01-01`) read older than its own February and the
   Florida Keys said "latest 2025-02" with months to 2026-11. Each metric is **a row** (IND-10: the page listed 45 full
   cards), grouped by its section (`sectionsOf`: the manifest's series, in the order its first card comes, "Other
   metrics" last) and stamped **"data through <period>"**, the newest of the metric's rows at the place over every grain
   (`dataThrough`); a click opens the row to its full card (sentence, method, citation, Reproduce, Open in Dashboards).
   Beside each row (under it on a phone) is **its record** (0.8.0): the coverage's sparkline, the last 40 periods at the
   card's grain (`cursor.ts` `parseSpark`, read for the place alone with the one column the cards do not read, from the
   browser's cache of the file the section has just read), a slider on the page's one cursor: the row's value is its value
   at the date shown, at its own grain. Above the rows a bar says that date once and stays at the top of the screen while
   they scroll ("Pinned on this page 2016", "Map date 2016-08-15", Clear); a pin or an unpin is said to a screen reader.
   The rows, the records and the bar are the lazy chunk `src/lib/cursor/` (`MetricRows.svelte`, `Spark.svelte`,
   `CursorBar.svelte`), loaded while the catalog is read.
4. **Species** (`src/lib/species.ts`, the reads in the lazy `speciesRead.ts`):
   - *OBIS records in the place*: the obis-h3 release (`obis-h3/latest.json` -> `place_exact/coll=<coll>/indicators.parquet`,
     the place's own collection first, then its copies'), the `eov='all'` rows: records `n`, species `sp` and ES(50) `es`
     for every year and by decade, the latest decade in the line, species by EOV group, with Reproduce (the file and a
     DuckDB query). They are counted point-in-polygon on the place itself. The decades are bars of the species recorded,
     on the page's one cursor, with the decade at the date shown marked in their table (0.8.0, `cursor/Decades.svelte`, a
     lazy chunk; a decade's pin stays on the page).
     **Where the counts are** (audit PLC-03; `species.ts` `obisTargets`, `speciesRead.ts` `readObis`): the targets are the
     place's collection under its id, each copy's collection under the copy's id, and for `ONMS:<CODE>` the legacy collection
     under `NMS:<CODE>` (the package's alias constants). They are tried in the newest release, then in the earlier ones the
     storage host keeps under `obis-h3/_history/<date>/latest.json` (its JSON listing, newest first, at most 3 releases): on
     2026-12-20 v20261101 counts `mr_eez`, `mr_high_seas` and `fao_high_seas` only, and v20261012 still holds the sanctuaries
     as `coll=places`, `NMS:<CODE>`. The section then says "These counts are from release v20261012: the latest, v20261101,
     has none for this place yet. They are kept under NMS:FKNMS in ..., the same place." (`obisFromLine`), and the species
     list and SQL read the same file under that id. With no release holding the place it says what the latest counts and
     that the place waits on an obis-h3 release that counts its layer (`obisWaitLine`).
     **Species with records in the place** (since 2026-10-23): the same folder's `species.parquet` (`place_id, aphiaid,
     name_key, n, year_min, year_max`, the exact per-place species of the same pass, all places of the collection in one
     file sorted by `place_id`). `readPlaceSpeciesRows` reads the footer (the last 64 kB), then only the row groups whose
     `place_id` min/max statistics can hold the place (`groupsHoldingText`; a place may span two), filtered by `place_id`;
     a file under 1 MB is fetched once whole. Measured 2026-10-23 (release v20261012): the sanctuaries' file
     (`coll=places`, 202 kB) is one row group, so the whole file, 202 kB a page (the same as no pruning); `coll=mr_eez`
     (4.97 MB, 6 row groups of 122,880 rows) is 0.94 MB for a place in one group and 1.83 MB for one that spans two, against
     4.97 MB whole; `coll=fao_high_seas` 510 kB (one group). The names, ranks and EOV groups come from the release's `species/species.parquet`
     (one row per `aphiaid`, sorted by `aphiaid`, 17 row groups of 10,240 rows, 4.50 MB since obisindicators 0.12 amended
     v20261012 on 2026-10-23; `lineage`, the taxon names above species and `records` are in it too and are not read here). `readObisLookup` reads
     the columns `aphiaid, species, class, eov` (+ `redlist_code` when it has one; ~1.7 MB of the 4.50 MB, the column
     chunks are separate ranges) and only the row groups whose `aphiaid` min/max can hold one of the place's aphiaids
     (`groupsHolding`, `groupIndexes`); a group read once is kept for the page load. A place's aphiaids are spread over the
     whole range, so a large place still touches most groups (measured below). `placeSpecies` merges the rows of one `name_key` (richness counts names, not aphiaids: CINMS
     has 2,266 aphiaids of 2,258 names), sums the records, spans first and last year, and ranks by records then name.
     The table shows the first 20 ("Show all N"), species with a WoRMS link, the group (the EOV group when the lookup has
     an `eov` column, else the OBIS class: the release's lookup has no `eov` or `redlist_code` column yet, so today it is the
     class), records and first-last year; a CSV that follows the EOV chip and the taxon (below); "Explore in OBIS" (the OBIS mapper) and the OBIS
     checklist (JSON) for the place's box (`bboxWkt`, two boxes across +-180), which is a box, not the boundary.
     **The count line** "N species with records in the place (exact), M in the latest decade (the 2020s)" is the list's own
     count (`speciesCounts`: N names; M names whose last year is in or after the latest decade of the indicators), and it
     must equal `sp` of the `indicators.parquet` row (`eov='all'`, decade null; the latest decade). `speciesCheck` writes
     the warning line the page shows when they differ (two files of different releases). The rule held for all 318 places
     of the four collections on 2026-10-23, checked with DuckDB, and is asserted on a synthetic fixture in
     `species.test.ts` and `speciesRead.test.ts` (a tiny species.parquet written in the test with hyparquet-writer).
     CINMS: 2,258 species, 668 in the 2020s; FGBNMS: 469, 160 (both equal `sp`).
     **The EOV chips and the taxon box** (since 2026-10-23, obis-h3 v20261012 amended by obisindicators 0.12):
     - *EOV chips* (`eovChips`, `filterEov`): above the table, "all" and the EOV groups that have species in the place (the
       release's `eov` column: fish, hardCorals, mangroves, marineMammals, seabirds, seagrasses, seaTurtles, or NULL; most species first), each
       with the place's count of species names (a name takes the `eov` of its aphiaid with the most records, else of the next that
       has one). One chip at a time (`aria-pressed`); a chosen group the place lacks stays on the bar with 0, so a link never hides
       the filter it carries. The counts equal the `sp` of that EOV's row of `indicators.parquet`, as the "By EOV group" line
       above says them: checked on 2026-10-23 for all 317 places of `places`, `mr_eez` and `fao_high_seas` (0 differ); CINMS fish 338,
       seabirds 94, marine mammals 23, hard corals 10, seagrasses 1, sea turtles 1. The group column of the table is the EOV
       group when there is one, else the OBIS class.
     - *Taxon box* (`filterTaxon`, `pickWormsTaxon`; `readLineage`, `readWormsTaxon` in the lazy chunk): the typed text is looked up
       in WoRMS (REST `AphiaRecordsByName/<name>?like=false`, CORS-open, once per text; a full name of any rank, a synonym stands
       for its accepted name) and narrows the list to the species whose `lineage` holds that AphiaID. The release's `lineage` is the
       AphiaID itself, then its ancestors up to the root (self first), so the subtree test is "the lineage contains the id" (the
       atlas's `list_contains(lineage, id)`; it is not a prefix of the array). A name matches through any of its aphiaids.
       The lineages come from `species/lineage.parquet` (`aphiaid, name_key, lineage`, sorted by `aphiaid`, 10,240-row groups,
       1.68 MB), read only on the first taxon and only for the place's aphiaids (columns `aphiaid, lineage`, the row groups that
       hold them), never from the species lookup; with no taxon the file is not requested. While the record or the lineages load,
       the list says so and is not drawn unfiltered; a name WoRMS does not know, a WoRMS error or an unreadable lineage file is
       said and the taxon is not applied. The text box, the sort and "Show all" are unchanged; the three filters stack.
     - *In the URL* (`src/lib/grammar.ts`, round-trip tested in `grammar.test.ts`): `?eov=<group>` (one of the seven; absent = all)
       and `?taxon=<name as typed>` (a name of 2 to 100 characters), next to `layer=` and `t=`; the chips and the box write them with a
       replace (no history entry per click), the page reads them on load, and `carryView` does not carry them to another place.
       The Reproduce SQL for the species adds `AND l.eov = '<group>'` and `AND list_contains(l.lineage, <id>)` for the filters on.
     - *The CSV follows the filters* (`speciesDownload`, tested in `species.test.ts`): its rows are the rows the table shows with the EOV
       group and the taxon applied (in the list's order; the text box and the sort do not change the file), written by `placeSpeciesCsv`, so
       with no filter it is byte-identical to the whole list. The file is `<place>_species[_<eov>][_<taxon>].csv` (the place with `:` as `_`,
       the EOV key as in the URL, the taxon's WoRMS name slugged: `NMS_CINMS_species_fish_scombridae.csv`), and a line under the table says
       what it holds ("The CSV holds the 3 species of the 5 left by the filters: EOV group fish, taxon Scombridae."). A taxon counts once its
       record and lineages are in: while they load the link is not drawn, and a taxon WoRMS cannot resolve is not applied (not in the
       file, the name or the Reproduce SQL). The AquaMaps list keeps `aquamaps_species_<place>.csv`.
     - *Measured* (live, `node scripts/shoot.mjs`, CINMS, 2026-10-23, release v20261012 as amended): the species section reads 202 kB of
       `place_exact/coll=places/species.parquet` (one group), 1.8 MB of the species lookup (17 of 17 row groups: a place's 2,266
       aphiaids are spread over the whole aphiaid range, so the group pruning saves nothing there; columns `aphiaid, species,
       class, eov` of the 4.50 MB file), and, only after the first taxon, 1.3 MB of `lineage.parquet` (17 of 17 groups, columns
       `aphiaid, lineage` of the 1.68 MB file). "Cetacea" under the marine mammals chip leaves 16 of 23 (16 Cetacea species of the
       place). The entry JS went 165.9 -> 169.7 kB gzip of the 172 budget. A machine whose resolver still returns the old
       `storage.oceanmetrics.io` record shoots with `--resolve storage.oceanmetrics.io=<A record of 1.1.1.1>`.
   - *Species on the map* (since 2026-10-23, `src/lib/obisLink.ts` `placeObisUrl`): under the OBIS heading, "Species on the map
     (Ocean Metrics Atlas, OBIS H3 layer)" opens `https://oceanmetrics.io/atlas/?c=obis_h3&i=all&dim.indicator=es&dim.period=all&res=auto&map=<lon,lat,zoom>&collection=<OBIS_COLLECTION_HREF>#pl=<p. token>`
     with the place selected and the camera on its box (zoom `log2(600/span)`, clamped 1..10). The rule is the atlas's own
     (oceanmetrics/atlas `src/lib/state/obisPlace.ts`, `docs/obis-layer.md`), ported with its test cases in `obisLink.test.ts` (the CINMS
     url byte for byte, a box across 180, the zoom clamps). `OBIS_COLLECTION_HREF` (the bucket's `obis-h3/collection.json`) rides along as
     `&collection=` so the link works before `atlas/catalog.json` lists obis_h3: drop it then (one constant and its test). The per-species WoRMS links stay.
   - *Species from AquaMaps*: the atlas collection `aquamaps_eov` declares `atlas:cell_species`, a cell -> species table in
     5° tiles of the 0.05° grid (not H3). The place's cells are the cells whose centre falls in its polygon (exact on the
     native grid; a part too small for a centre keeps the cell under it: `placeCells`), only the tiles' row groups whose
     `cell_id` range holds one are read (`groupsHolding`), joined with `species.parquet` (`sdmSpecies`: most cells first,
     then the mean suitability). CINMS: 152 cells in 2 tiles, 920 species; FGBNMS: 26 cells, 1,320 species (2026-10-23). A
     table of the first 20, "Show all", a CSV (`sdmCsv`) and the atlas link; the AquaMaps EOV citation and its licence (CC
     BY-NC 3.0). The place's H3 membership is not a step here: the tiles are keyed on the 0.05° grid, so the exact mask is
     both simpler and the record.
5. **Layers that cover this place** (`src/lib/layers.ts` `layersCovering`): the atlas collections
   (`atlas/catalog.json`, its MarineSensitivity children by reference) and the gazetteer's ERDDAP layers whose extent meets
   the place's box (either may cross ±180 or be unwrapped), regional ones listed, the global ones folded with the line
   saying how many are global, since a box says little about where a global layer has data; a check by data cell waits
   on the atlas collections' H3 cells. **Every Atlas link passes the place and its box** (audit PLC-10, `atlasHref`):
   `https://oceanmetrics.io/atlas/?c=<collection>&map=<lon,lat,zoom>#pl=<p. token>`, the keys the atlas's main reads
   (oceanmetrics/atlas `src/lib/state/codec.ts`: `c` and `map` in the query, `pl` in the hash; the camera is
   `cameraForBbox`, the atlas's OBIS-link rule; `placeToken`, the `g1` encoding of atlas `docs/gazetteer-places.md`,
   escaped once more for the atlas's `URLSearchParams`), here, in the AquaMaps links and in the bar's Atlas door; gridded
   ERDDAP layers open under this page's map.
   **The layer under the map** offers only what can have data at the place (`@oceanmetrics/map/layers` `fits`, `hiddenCount`):
   the dataset's extent (`extent.spatial.bbox` of its collection) and, when a collection states one, the variable's own
   (`cube:variables.<v>.bbox`) must meet the place's box, and a variable the metrics catalog has rows for at the place
   without a value is left out (`noDataLayers`); the line under the control says how many are not offered. Variables are
   named in words (`variableLabel`: the description, else the dataset's title for its one field; the code is the option's
   tooltip). Below 600 px the menu is a sheet over the bottom of the page.
   **Where each variable has data** (0.3.0, audit PLC-11): the sea-ice variables are fields of global datasets whose
   collections state one global extent, so the box rule offered them at the Florida Keys. The gazetteer measures where each
   variable of its ERDDAP grids has values (`index/grid_extents.json`, `scripts/build_grid_extents.py`: latitude bands,
   `[west, south, east, north]` boxes), and `fits` also asks that one of the variable's bands meets the place's box
   (`gridBands`, `readGridBands`: the file read once a page, by the lazy control only). Only what the file measured
   narrows the menu: a grid it does not hold, a grid whose ERDDAP did not answer the builder (no variables), or a variable
   it did not measure is offered as before, and with the file missing or unreadable the menu is the one of 0.2. A variable
   measured with no band at all is not offered anywhere. The layer a link names stays in the menu, as before. On
   2026-12-21 (file of 09:03 UTC) this leaves MUR's `sea_ice_fraction` out at the Florida Keys (43 entries, not 44); the
   sea ice of `cmems_altimetry` (`siconc`, `sithick`, ...) is still offered there, because the builder could not read that
   grid (its ERDDAP answered "Currently unknown datasetID") and so the file has no bands for it yet.
   **Copernicus Marine's sea ice** (0.9.2; the rule is `@oceanmetrics/map/cmems`'s since map 0.4.3, web 0.9.3, so the
   Dashboards Map reads it too): its nine sea-ice fields (`isSeaIce`, by CF standard name) are offered only for a place
   whose box reaches 35 N or 50 S (`seaIceCanReach`), the layer a link names kept; `map/cmems.ts` `cmemsMenu` and
   `cmemsHidden` call the package's `withCmemsChoices(choices, { box, current })` and `cmemsLeftOut()`.
6. **Reports** (`src/lib/reports.ts`): the Dashboards app's Report view (`#view=report&pi=<id>`) for the place alone, the
   default selection (the sanctuaries) when the place's values are in the sanctuaries' collection (`noaa_sanctuaries`, or
   its legacy slug `places`), each manifest `place_sets` entry whose groups hold one of the place's collections (`set:political`
   for an EEZ or a high-seas area), and for a sanctuary (`ONMS:<CODE>` or `NMS:<CODE>`) the SanctuaryWatch bundle, which the
   Report view builds (Export, "SanctuaryWatch bundle (zip)").
7. **Same place in other layers**, **Metadata**, **Licence, attribution and citation**, **Use in**.
8. **Downloads**: *Values of this place's metrics* as CSV or Parquet (`src/lib/downloads.ts` `downloadValues`, a lazy
   chunk: every values file the place's coverage rows list, read whole with one fetch each, filtered to the place,
   concatenated with a `source` column; Parquet by hyparquet-writer with `time` as an ISO date string; FGBNMS: 13,458 values
   from 80 files), then the boundary as before (the collection's GeoParquet, the place's GeoJSON, the DuckDB SQL).

## Layer styles

Every map of the site draws its layers through one style, the Atlas's (0.10.0): `@oceanmetrics/places/style` from the
platform holds the rules, the words and the link grammar, and `addLayer` draws what they make. A layer looks the same here and
in the Atlas: a faint fill (0.12; the published 0.45 is gone), the first layer on the map in its published colours, the next in
the palette's (Okabe and Ito's, without black) in turn. On the home page the swatch of each layer on the map is a button that
opens its style control, with the Atlas popover's choices and words: one colour (a swatch of the palette, the default or a colour
of one's own) or "From a ramp" (distinct colours, Viridis, Cividis, Magma, Spectral; each place its own colour in A to Z order of
the names; refused for a layer of more than 1,000 places), the outline (thin, medium, thick), the fill (none, faint, medium; not
for lines and points), single places in their own colour (a search by name, at most 20) and "Back to the default style". A raster
layer has none (its publisher's tiles). The places of a ramp and of the search are the layer's per-collection index file
(`index/collections/<slug>.parquet`, `place_id` and `name`, read once: `style/placeRows.ts`); a derived layer's ids
(`FAOHS:21`) are drawn in the `via` feature that shows each.

The style is the query's `ovs=`, the Atlas's own key and value, so a link reads the same in both apps:
`ovs=noaa_sanctuaries:rokabe,pd55e00ONMS:CINMS` is the sanctuaries in distinct colours with Channel Islands in vermillion
(`c<hex>` one colour, `r<ramp>`, `w2`/`w3` the outline, `f0`/`f2` the fill, `p<hex><id>` a place's own). A layer keeps its style
when it leaves the map and comes back, as in the Atlas. Old links keep drawing: `layers=slug:colour:opacity:width` is read as the
colour and the nearest outline step (thin is the layer's own width, then 2.5 and 4 px; a tie takes the thinner), the opacity not at
all (the fill steps take its place), and the address becomes `layers=slug&ovs=...` with no history entry; nothing writes those
fields now. The rules are in `src/lib/style/` (`styleQuery.ts`: the old fields, `ovs=` of an old slug, the layers a style colours;
`draw.ts`: what the map hands `addLayer`), tested there; the components only wire the package. It is one lazy chunk with a size line
of its own (`style`), asked for by `data.svelte.ts` `styleRules` beside the map and by the home page with its first layer on the map.

## The layer page's places by region

`/l/<slug>` lists the layer's places under **Places by region** (0.4.0, `src/lib/LayerRegions.svelte`, rules and the read
in `src/lib/layerRegions.ts`, tested in `layerRegions.test.ts`). The rows are the gazetteer's per-collection index file,
`index/collections/<slug>.parquet` (index 1.1.0, `scripts/build_index.py`: the places index's columns, that collection's
rows), read with the site's range reader (`indexRead.ts` `openIndexFile`, `readColumns`) for `place_id, name, region`
only. `region` is the FAO major fishing area that holds a point on the place (`gazetteer/hierarchy.py`).

- **Groups**: one per region, A-Z; the places of each A-Z by name, then id (`groupByRegion`); a null or blank region goes
  to the last group, "No region"; a name that occurs twice in a group shows the place's id beside it (`repeatedNames`).
- **Large layers**: a layer of at most 40 places opens every group (`startOpen`, `OPEN_ALL_MAX`), a bigger one none; a
  group's links are drawn only while it is open, 200 at first, then "Show all N" (`shown`, `GROUP_PAGE`).
- **When it is read**: once a mark under the About table comes within 400 px of the screen (an `IntersectionObserver`),
  and the section is drawn only when the rows are in. A file that is missing, unreadable, without a `region` column or
  without rows gives null (`readRegions`), and the page is the page of 0.3. Raster layers (no index rows) do not ask.
- **Measured** (2026-12-21, `vite preview` of the build against the live storage host): `noaa_sanctuaries` 18 places in
  4 regions and 3 with none (the Great Lakes), one range of 8.9 kB; `mr_eez` 285 places in 18 regions and 4 with none,
  one range of 43 kB; `protectedseas_mpa` 13,061 places in 19 regions and 62 with none, 0.37 MB of the 1.59 MB file in
  4 ranges, drawn 1.6 s after the page opened.

## The places index, read by range

`index/places_index.parquet` is 5.26 MB (49,489 rows in 10 row groups of 5,000, sorted by collection; 2026-12-19). The
client reads it whole with one GET, and until 0.2.0 every page that touched it paid that, and an id it did not hold walked
every collection's parquet before "not found" (100 s and more). `src/lib/indexRead.ts` reads it as a sparse buffer instead
(audit PLC-06, PLC-07): one suffix range brings the footer (64 kB; the file's size from `content-range`), then only the
column chunks a reader asks for, chunks closer than 8 kB as one range, up to 32 ranges at once, each byte once a page load.
The ranges skip the browser's HTTP cache (`cache: 'no-store'`): Chrome lets one request of a url use its cache entry at a
time, so 30 ranges of the one file ran one after another (9.7 s for the search's columns, against 0.6 s outside the
browser). A server that ignores ranges sends the whole file once, which is kept.

- **One place** (`lookupPlace`, `src/lib/placeRead.ts` `readPlace`; the Place page and the home page's `?place=`): the row
  groups whose `place_id` statistics can hold the id (or its canonical form, `NMS:` -> `ONMS:`), their `place_id` and
  `collection`, then every column of the group that holds it. No row: the page says "No published layer holds a place
  with the id ..." at once and links to a search for the id without its authority (`searchText`). A row: the boundary is
  read from its own layer, pinned (`getPlace(id, { slug })`), a reference layer's from its publisher (`referenceFeature`),
  a derived layer's is none; the collection is remembered for the grid slice (`collectionOf`), so nothing later walks
  the index. The copies in other layers are the rows of the same `group_id` (`copiesOf`: that column of every group,
  14 kB, then the copies' rows).
- **Search** (`src/lib/searchIndex.ts`, audit PLC-08): the seven columns `place_id, name, place_type, collection, area_km2,
  group_id, keywords` of every group, read once (on the search box's focus). The ranking is the client's, one for every
  app (`@oceanmetrics/places/search` `rankRows`, 0.7.0: these rules began here and moved there with their tests; the page
  runs them over the rows it reads by range, not through the client's `search`). A hit's tier comes first: the name or id
  exactly, the name's start, every word the start of a word of the name, inside the name or id, a keyword, then one typo
  (a letter added, dropped, changed or two swapped, for words of four letters or more, against the words of the name and
  of the id); the place's area only orders equal tiers, so a huge EEZ that merely contains the text no longer leads. An
  empty query finds nothing. The copies of one place are one hit (the client's `groupHits`), the computed copy shown
  (`searchRank.ts`, the page's own rule), and the page says
  "12 of N places" with "Show 12 more". A hit's words are the place picker's (`@oceanmetrics/places-ui` `hitWords`, since 0.6.0,
  audit PLT-01): kind of place, area, the layer's title, and "Also in N other collections". The module is a lazy chunk
  (size line `places-ui`). The layer list has its own filter box; the place search no longer filters it (with no index published,
  the search text still does). Two hits of one name show where each is (`centresOf`: the centroid columns of their groups).
- **The client** keeps its own whole-file read for what it still does itself (a derived layer's pieces, a reference
  layer's place under a click, the bbox that narrows a big layer's row groups): `configure({ fetch: indexFetch(...),
  indexColumns: CLIENT_COLUMNS })` answers that GET from the same sparse file with only its six columns, about 3.1 MB.

Measured on 2026-12-20 against the live storage host (Playwright, Chrome, a cold page each; `index` bytes on the wire):

| page | before (0.1.0, the live site) | after (0.2.0, `vite preview` of the build) |
|---|--:|--:|
| `/p/ONMS:FKNMS/` (the row, its boundary, its 3 copies) | 5.27 MB in 1 request; title at 2.8 s | 1.03 MB in 26 ranges (footer 64 kB, the row's group 0.46 MB, `group_id` 14 kB, the copies' columns 0.4 MB); title at 2.1 to 2.7 s |
| `/?q=monterey` (the first hits) | 5.27 MB; 1.1 s | 1.61 MB in 32 ranges; 1.4 s (16 s before the ranges skipped the cache) |
| `/p/ONMS:FKNMX/` (a wrong id) | 5.27 MB, then every layer's parquet; no answer in 150 s | 0.14 MB in 6 ranges; "No published layer holds ..." at 0.9 to 2.0 s |

## The sanctuaries under two ids

The 18 national marine sanctuaries are `ONMS:<CODE>` of the collection `noaa_sanctuaries` (since its 2.0.0). Before it
they were `NMS:<CODE>` of the legacy collection `places` (the same 18 codes), which stays published beside the new one
for a while and then leaves the catalog. **The alias is `@oceanmetrics/places`' (0.6.0, `@oceanmetrics/places/alias`):**
`canonicalPlaceId`, `canonicalColl`, `samePlaceId`, `sameColl` and the four constants. No source of the app or of its
scripts spells a sanctuary slug or id prefix as a value (`src/lib/aliasOnce.test.ts` reads the sources and fails if one
does), so no rule special-cases a place. The rules hold in all three states of the index (`src/lib/searchRank.ts`, and
the search's own two, `computedPrefer` and `computedFirst`, in `src/lib/searchIndex.ts`, the search's lazy chunk since
0.7.0; one test per state in `searchRank.test.ts`):

| index | search (`searchIndex.ts` `searchRows`: `computedPrefer`, `computedFirst`) | the pages |
|---|---|---|
| before: `noaa_sanctuaries` 1.x (47 long ids, nothing computed) and `places` (18 `NMS:<CODE>`) | the NMS place leads; the long-id row is one of its copies | a long-id page names its NMS twin in Indicators |
| stage 1: `noaa_sanctuaries` 2.0.0 (18 `ONMS:<CODE>`) beside `places` | the ONMS place leads, its NMS twin first among the copies | an old link opens the ONMS page (the alias holds from the day the ONMS place is published: "Old links" below); the ONMS page names the indicators still under its NMS twin until the catalog is rebuilt |
| the cut: `noaa_sanctuaries` alone | the ONMS place leads | an old link opens the ONMS page; no twin is left to say anything |

- **Computed** (`isComputedPlace`): a place counts as computed when its collection is one of `COMPUTED_COLLECTIONS`
  (`noaa_sanctuaries`, then `places`: the order of preference) and its id is a sanctuary's code id (`isSanctuaryId`,
  `src/lib/sanctuaries.mjs`: `ONMS:<CODE>` or `NMS:<CODE>`, capitals only). The collection alone is not enough: the 47
  long-id rows of `noaa_sanctuaries` 1.x (`ONMS:florida-keys-national-marine-sanctuary`) are in a listed collection and
  have nothing computed. The index has no "computed" column and the indicators catalog is not read to rank a search, so
  the id form is what the rule reads. The search prefers, when it groups the copies of one place, only the computed
  collections the index holds a computed place of (`computedPrefer`).
- **The twin notice** (`replacedBy`, drawn by `Place.svelte` under the title): of two places of one dedup group (the
  index's `group_id`), the page of the one in the less preferred computed collection says "This place has been replaced by
  ..." and links to the preferred one. A place that is not computed itself (a long-id row, a copy in the MPA Inventory) is
  not replaced; its Indicators section names the twin that holds the indicators. After the cut no page is the less
  preferred one, so the notice is never drawn.
- **Metrics of a twin** (`src/lib/indicators.ts` `twinWithMore`, drawn by `Indicators.svelte`): the first copy, the
  preferred first, with a value for an indicator the place has none for: "Metrics for this place are computed for
  ..." when the place has none of its own, "N more metrics of this place are computed for ..." when it has some
  (stage 1: `ONMS:<CODE>` has its own values for some indicators and its `NMS:<CODE>` twin has the rest).
- **Defaults and examples** are written in the new form from the package's constants: the "Try these" examples
  (`tryThese.ts`), the default selection of the Reports section (`reports.ts`), the screenshot pages (`scripts/shoot-lib.mjs`).

### Old links

A link written before the change opens the same place or layer, and the address bar takes the canonical url with
`history.replaceState` (no history entry, so Back does not bounce). The rules are `src/lib/oldLinks.ts`, tested in
`oldLinks.test.ts` with the client in front of a gazetteer in each of the three states. **A place's old id is an alias from
the day its canonical place is published** (`readAliased`: the page asks for the canonical place first and for the id as
asked only when there is none, or when that read fails; since 0.2.0 the pages apply the rule in the index lookup,
`indexRead.ts` `lookupPlace`, which reads the canonical id's row when the index holds one), even while the old row is still in the index: once the
indicators catalog is keyed by the new ids the old row is the same sanctuary with no indicators of its own (seen live
on 2026-12-19, hence the rule). A layer's old slug stays its own page while the manifest lists it:

| link | while the old id or slug is still published | once the new one is published (a place), or only the new one is (a layer) |
|---|---|---|
| `/p/NMS:<CODE>` | before `ONMS:<CODE>` exists: the old place's own page | the page reads `ONMS:<CODE>` (`readAliased`) and becomes `/p/ONMS:<CODE>` with its query and hash (`movedPlace`, `movedUrl`); what was read is handed to it, so the place is read once |
| `/?place=NMS:<CODE>` | before `ONMS:<CODE>` exists: the old place on the map | the same, as `?place=ONMS:<CODE>` |
| `/l/places` | the old layer's page | the page of `noaa_sanctuaries`, as `/l/noaa_sanctuaries` (`currentSlug`: the client's layer functions take a slug as it is, so a slug from a url is read as the manifest lists it now) |
| `/?layers=places:<colour>:<opacity>:<width>` | the old layer on the map | `?layers=noaa_sanctuaries&ovs=noaa_sanctuaries:c<colour>,w<step>`, in its place in the draw order (`currentLayers`): since 0.10.0 the colour and the nearest outline step move into `ovs=` and the opacity is dropped ("Layer styles") |
| `/?ovs=places:...` | the old layer's style | the style of `noaa_sanctuaries`, its single places' ids as `ONMS:<CODE>` (`style/styleQuery.ts` `stylesFrom`; a style the link gives the new slug wins) |

The retired folder is never read: the client asks the index (a place) and the app asks the manifest (a layer) before any
file of the collection. This app reads no `coll=` parameter, and its `layer=` names an ERDDAP dataset under the map, not
a gazetteer layer; the links out to the Dashboards app (Then vs Now, the reports) are built from the page's own id and
collection, so they are canonical once the page is. The long ids of `noaa_sanctuaries` 1.x are not aliased by the
package: after 2.0.0 such a link says the place is in no published collection.

## Metrics on the place page

The place page shows the place's metrics right after the map (`src/lib/Indicators.svelte`). The rules are
`@oceanmetrics/catalog/indicators` (oceanmetrics/platform `packages/catalog`, 0.3.0: the one implementation of the cards,
shared with the indicators viewer, and tested there); `src/lib/indicators.ts` only wires them to this site (the catalog
base, the dated "not computed yet" sentence), checked in `indicators.test.ts` with `src/lib/fixtures/` (a copy of the
package's fixtures: `indicators.json`, and `coverage.parquet` made by `make_coverage.sql`). It reads the Ocean Metrics indicators catalog
(oceanmetrics/indicators): `indicators.json` (the manifest: titles, units, series, leads, status method, dataset citation)
and `coverage.parquet` (one row per place × indicator × grain with the last value, status, trend and the method's
sentence, all computed there with `@oceanmetrics/status`; nothing here computes a status). Each card has the title, the
last value with its unit, the period (by grain: `2025`, `2025-07`, `the 2020s`), the status glyph and caption (shapes
from the indicators viewer: a ring with a plus, a filled centre, a minus, a dashed ring for none; captions say "its own
record"), the sentence, method (label and note) and the citation with the place in its "Values:" clause under a
disclosure, a "Reproduce" disclosure (the values parquet url, a DuckDB query for the place's rows, the config lines and
their hash), and "Open in Dashboards ↗", the Dashboards app's Place
view (`https://oceanmetrics.io/dashboards/#view=place&place=<id>&coll=<coll>&ind=<indicator>`). Leads show first, then
"Show all"; the OBIS series that are not leads fold into one "no status rule" line with a count. With no cards the
section says which absence applies: **no data here** (the catalog covers the place's layer but has no value for it) or
**not computed yet** (nobody computed the place, whatever its layer: indicators for every gazetteer place arrive in
build week 3, 2026-11-13 to 11-19, a sentence this site passes to the package; until then the link goes to ERDDAP
Places). `readCatalog()` (`src/lib/indicators.ts`) reads the two files once a page for every section that needs them
(Metrics, Reports, Downloads).

Catalog base: `https://storage.oceanmetrics.io/indicators/` by default; override at build time with
`VITE_INDICATORS_BASE=https://…/` or at run time with `?indicators=https://…/` (for example a local `catalog/` of the
indicators repo served with CORS). Both files are read whole, once per page load, and shared by every place page
visited: on 2026-10-22 `coverage.parquet` was 1.9 MB (1,898,582 bytes, 52,660 rows, 319 places; 63% of it is the
`spark` column, which is not decoded: the read projects to the 13 columns the cards need) and `indicators.json` 433 kB;
fetching coverage took 0.46 to 1.45 s and decoding it 22 to 48 ms (Node, from this machine). Range reads of only the
needed column chunks (hyparquet `asyncBufferFromUrl`) would fetch about a third of it, if the size starts to matter.

Everything degrades: when `index/layers.json` or the places index is not published the page shows a notice and still
renders (search falls back to filtering the layer list; a layer whose tiles are missing is flagged, not fatal; an
unreadable indicators catalog is a notice in the Indicators section).
`attribution_html` is sanitised (inline tags and http(s) links only) because the base URL can be overridden.

## Deep links and link previews

GitHub Pages answers a path it has no file for with `404.html` (`pages.yml` copies `index.html` there), so a deep link that only
exists in the router has the status 404, one shared `<title>`, and nothing for a crawler or a chat link preview to read.
`npm run build` therefore ends with `scripts/prerender-shells.mjs` (npm's `postbuild`, so `npm run build -- --base=/places/` in
`pages.yml` runs it too): it writes `dist/<route>/index.html` for a chosen set of pages, each the built `index.html` with the
page's own head, and the app mounts over it as usual. A folder with an `index.html` answers 200 (Pages redirects `/p/ONMS:CINMS` to
`/p/ONMS:CINMS/`; `matchRoute` takes the trailing slash, and the built asset urls are absolute under the base, so they resolve from
the deeper path). Every other place still goes through `404.html`: since 0.2.0 that is only a place with nothing computed (audit PLC-05).

Each shell has `<title>` ("<name> · Places · Ocean Metrics"), `<meta name="description">`, `<link rel="canonical">`, Open Graph
(`og:title`, `og:description`, `og:url`, `og:type` website, `og:image`, `og:site_name`), the Twitter card and a JSON-LD
schema.org `Place` (`name`, `identifier`, `url`, `geo` as a `GeoShape` box from the index bbox, south west north east). The
description is the place's layer title, its authority and what it is (`placeDescription`). `og:image` is `favicon.svg`, the only
image in `public/`; most chat apps do not draw an SVG preview image, so a 1200x630 PNG in `public/` and the `image` constant in
the script is the next step. The app sets the same title once it has mounted (`Place.svelte`, `LayerPage.svelte`).

| shell | pages | from |
|---|---|---|
| `/p/<id>/` | the 18 sanctuaries (`NMSAS`, `HIHWNMS`, `FGBNMS`, `OCNMS`, `MBNMS`, `CBNMS`, `GFNMS`, `CHNMS`, `CINMS`, `MNMS`, `MBPR`, `SBNMS`, `LONMS`, `WSCNMS`, `TBNMS`, `PMNM`, `GRNMS`, `FKNMS`) as `ONMS:<CODE>` (the long ids of `noaa_sanctuaries` 1.x are never prerendered), then **every place with computed metrics or statistics** the index holds (`computedIds`: the places of the metrics catalog's `coverage.parquet` with a value, and `erddap-places:place_id` of the statistics collection's summaries): 320 places on 2026-12-20 (281 `mr_eez`, 18 `fao_high_seas`, 18 `noaa_sanctuaries`, one each of `mr_high_seas`, `noaa_nerrs`, `protectedseas_mpa`), about 3.7 kB a shell, 1.3 MB in `dist/p/` with the old paths; plus any you add | the published index (`places_index.parquet`) read with the `@oceanmetrics/places` client; the metrics catalog (`--indicators` / `PRERENDER_INDICATORS`, else `VITE_INDICATORS_BASE`, else the storage host's `indicators/`); `gazetteer/stats/collection.json`. If the catalog cannot be read the build warns and writes the sanctuaries' shells |
| `/p/NMS:<CODE>/` | the old path of each of the 18: the shell of the new page (its title, description, JSON-LD, and `<link rel="canonical">` and `og:url` of `/p/ONMS:<CODE>/`), so an old link answers 200, loads the app and names the new page (`shellPages`). Written as soon as the index holds `ONMS:<CODE>`, whether or not it still holds `NMS:<CODE>`; before that the old id is its own page | the same index row as the new page |
| `/l/<slug>/` | every public layer (52 on 2026-10-23); JSON-LD `Dataset`. Once the manifest lists `noaa_sanctuaries` without `places`, also `/l/places/` as the shell of the new layer's page (`layerShells`) | `layers.json` |
| `/credits/`, `/docs/` | the two static pages | the script |

The home page is `index.html` itself. The pure parts (titles, descriptions, escaping, JSON-LD, the head rewrite) are
`scripts/shell-lib.mjs`, tested in `src/lib/shells.test.ts`.

To add places: `PRERENDER_IDS="MPAINV:NMS9 <more ids>" npm run build`, or `node scripts/prerender-shells.mjs --ids=MPAINV:NMS9,<more ids>`
on a built `dist/`; for a standing addition put the id in the `pages.yml` build step's `env: PRERENDER_IDS`. An id that is not
in the index is skipped with a warning; the build fails if the set is over `--limit` (default 1000 since 0.2.0, raised from 100 for the 320 computed places; raise it on purpose) or the
index holds no sanctuary under either id form (`requireSanctuaries`: `ONMS:<CODE>` or `NMS:<CODE>`; either set is enough). The old paths are written on top of the chosen set and do not count against `--limit`; the script's last line counts them (`N old paths`). Other flags and env: `--data` / `PRERENDER_BASE` (the gazetteer url; default the storage host,
`https://storage.oceanmetrics.io/gazetteer/`, as the app reads it), `--origin` / `PRERENDER_ORIGIN` (default `https://oceanmetrics.io`), `--dist`, `PRERENDER_SKIP=1` to build
offline with no shells. The shells are written at build time, so a renamed place shows its old name until the next deploy.

## Size budget

`scripts/size-budget.mjs` (`npm run size`, in `pages.yml` after the build) sums the gzip (level 9) of the built JS and CSS
by when they load, told apart by Vite's manifest; a line over its budget fails the job. Raise a line only with the reason
written here. Set on 2026-10-23 from a measurement, with about 10 % headroom:

| line | what | measured | budget |
|---|---|--:|--:|
| entry JS | what `index.html` loads up front: router, pages, the places client with hyparquet and its codecs (since 0.7.0 with the shared search rules, `@oceanmetrics/places/search`), the indicator cards, the range reader and the search (0.2.0) | 172.5 kB (0.10.3, 2026-12-22: 172,518 B, the data layer's rules from `@oceanmetrics/map/layers`; 0.10.2: 172,808 B; 172,674 B at 0.10.1 with the same packages; 172.6 kB at 0.10.0, 172,631 B; 172.0 kB at 0.9.10, 171.2 kB at 0.8.0, built with an analytics id as the deploy is; 171.9 kB in 0.7.0) | 173 kB (172 until 0.9.10: the bar's suggestions wiring and the derived place's atlas link left 13 B) |
| map JS | `PlacesMap.svelte`'s chunk: MapLibre 6, `@oceanmetrics/map`, the basemap and the slot | 305.7 kB (2026-12-20, with the slot factory that had sat in the entry) | 330 kB |
| engine JS | `map/gridSource.ts`: `@oceanmetrics/engine`, Apache Arrow, the mask, DuckDB-WASM's JS API (on the first slice); since 0.9.0 also the engine's modules it shares with `arco` (the patient fetch, the lobes, the WKB reader: 2.1 kB); since 0.10.2 also those it shares with `url` (the JSONP and patient fetches) | 66.9 kB (0.10.2; 65.5 kB at 0.9.0) | 70 kB |
| rest JS | the other lazy chunks: the species reader, the values download (hyparquet-writer), the control under the map (`LayerUnder.svelte` with its rules, and since 0.3.0 the grid extents read), the time bar (`TimeBar.svelte` with `timeBar.ts` and `statsRead.ts`, 11.3 kB, and the page's cursor state it shares with the `cursor` chunk); since 0.10.2 the paste box of a layer from a URL, inside the control's chunk | 38.9 kB (0.10.2; 36.3 kB at 0.9.0) | 40 kB (37 until 0.10.2) |
| CSS | the site's styles: the first load's and those of the lazy chunks under the map (the control with its phone sheet 0.8 kB, the time bar 0.95 kB) | 5.2 kB (0.8.0: the metric rows' styles moved to the `cursor` line) | 5.7 kB |
| map CSS | MapLibre's stylesheet and the map's | 10.4 kB | 12 kB |
| regions | the layer page's places by region (`LayerRegions.svelte` with `layerRegions.ts`), its JS and its stylesheet (0.4.0) | 2.0 kB (1.8 JS, 0.2 CSS) | 2.5 kB |
| cmems | Copernicus Marine's tiles under the place map (`map/cmems.ts` with `@oceanmetrics/map/cmems`: the 30 layers, `GRID_TO_CMEMS`, the WMTS kind; since 0.10.2 map 0.6.0's product reader, daily layers and the products read at run time), loaded by the control under the map, the map and the time bar (0.5.0) | 10.1 kB (0.10.2; 7.5 kB at 0.5.0) | 11 kB (8.5 until 0.10.2) |
| places-ui | the place search (`searchIndex.ts`: the computed copy first, the hit words) and the layer list's tree (`layerTree.ts`), with the place picker's rules they share (`@oceanmetrics/places-ui`, 0.6.0) | 2.5 kB (0.7.0: rules 1.6, search 0.7, tree 0.2) | 3.2 kB |
| cursor | the place page's time cursor (`src/lib/cursor/` with `cursor.ts`): the metric rows with their records, the OBIS decades, the bar that says the date; its JS and its stylesheets (0.8.0) | 8.5 kB (7.0 JS, 1.5 CSS) | 9.5 kB |
| arco | a place's Copernicus Marine series computed in the browser (`map/arco.ts` with `arcoWords.ts` and `@oceanmetrics/engine/cmems-arco`: the STAC lookup, the Zarr and blosc-lz4 reader, the centre rule, the panel), loaded by the time bar's "Compute in your browser" (0.9.0) | 9.3 kB | 13 kB |
| style | the layers' styles (`src/lib/style/` with `@oceanmetrics/places/style`: the rules every map draws its layers with, the home page's style control and its stylesheet), one lazy root loaded beside the map (0.10.0) | 8.0 kB (6.9 JS, 1.1 CSS) | 9.5 kB |
| range | the colour scale under the place map (`src/lib/range/`: `state.ts`, what `<om-ramp>`'s chooser is handed, and the reads of the place's statistics footer and the dataset's ERDDAP info; `@oceanmetrics/map/scale`'s rules and the chooser's scale section, `rampScaleMenu`), loaded by the control under the map with the first grid drawn and by the map when the link names a scale (0.10.5; the picker gave way to the chooser in 0.10.6) | 7.8 kB | 9 kB |
| url | a layer added from a URL (`map/urlLayer.ts` with `@oceanmetrics/map/layers`' paste readers and `@oceanmetrics/engine`'s ERDDAP info reader), loaded by the control under the map, the time bar and the grid kind when the query names a source, or by the paste box (0.10.2) | 5.4 kB | 6.5 kB |

Raised on 2026-12-20, with the time bar of the place page. **rest JS** 24 -> 34 kB: the bar is a lazy chunk of 10.0 kB
(`TimeBar.svelte` with its rules and the statistics reader) beside the 21.2 kB the line held once the control under the
map had become a chunk of its own; measured 31.0 kB, with about 10 % headroom. **entry JS** stays at 172 kB: the bar's
hook-up (the import and its props in the place page, the lead-layer button of a sanctuary's empty map) costs about
0.4 kB, which the control under the map leaving the entry paid for (171.4 -> 171.7 kB). No headroom is left on that
line, so the next addition to the entry has to pay for itself. **CSS** 5 -> 5.7 kB: the line sums every stylesheet that
is not the map's, the lazy chunks' included, and the time bar's now holds the date control it puts inside the map
(a slider and the step buttons). The first load's stylesheet is unchanged at 3.8 kB; measured 5.1 kB in all.

**Measure as the deploy builds.** `pages.yml` builds with the repository variable `VITE_GA_ID`, and the analytics
hook-up is about 0.2 kB of the entry, so a build without it reads low: on 2026-12-20 the time bar measured 171.8 kB here
and 172.0 kB in the deploy, which failed on the line. Before a merge run
`VITE_GA_ID=G-TEST000000 npm run build -- --base=/places/ && npm run size`. The fix was not a higher line: the place page
imported the layer list's loader from `map/gridKind.ts`, and a module the first load imports arrives whole, so the slot
factory and `@oceanmetrics/map`'s `gridSlot` came with it. The loader is now `map/erddapLayers.ts`; the entry went from
172.0 to 166.1 kB and the map's chunk took the 5.6 kB (`entryImports.test.ts` holds the rule: nothing the first load
imports may import `map/gridKind.ts`, `map/gridSource.ts` or `@oceanmetrics/map`).

0.6.0 (2026-12-21) added the `places-ui` line and raised none. The layer list's tree from the place picker's rules
(`authorityGroups`, `collectionOf`, `filterChooser`) costs about 1.5 kB gzip, mostly the picker's theme tables, against
0.15 kB for the site's own grouping; the entry had 0.23 kB left. So the tree (`layerTree.ts`, asked for beside the manifest:
`data.svelte.ts` `loadTree`) and the search (`searchIndex.ts`, on the search box's focus) are lazy chunks that share the
picker's rules, and the entry went from 171.77 to 171.44 kB. `entryImports.test.ts` holds it: the first load imports neither
module nor `@oceanmetrics/places-ui`.

0.7.0 (2026-12-21) raised no line. `@oceanmetrics/places` 0.7.0 ranks its own `search()` by the rules this site's search
had, so they are in the client's module graph and arrive with the client in the first load (`search.js`, about 0.57 kB
more than 0.6.0's client): 171.44 -> 172.01 kB, over the line. What paid for it: the two rules only the search uses,
`computedPrefer` and `computedFirst`, moved from `searchRank.ts` (which the first load imports for the place page's twin
notice) to `searchIndex.ts` (the search's lazy chunk). The entry is 171.86 kB (171.87 as the deploy builds, 0.13 kB under
the line); `places-ui` went from 2.9 to 2.5 kB, its own copy of the ranking gone.

0.2.0 (2026-12-20) raised no line: the entry took the range reader, the search and the metric rows (166.6 -> 171.4 kB),
the rest the OBIS release fallback and the layer sheet (32.1 -> 33.6 kB), and the CSS the rows and the sheet (5.1 -> 5.6
kB; the sheet's rules were cut to fit). The first two lines are now within 1 kB of their budgets.

0.3.0 (2026-12-21) raised no line: the grid extents read sits in the control's lazy chunk (rest JS 33.6 -> 33.8 kB) and
the entry is unchanged (171.5 kB, built as the deploy builds).

0.4.0 (2026-12-21) raised no line and added one, **regions** (2.5 kB): the layer page's places by region is a chunk of
its own (1.8 kB JS and 0.2 kB CSS), so it would not fit the rest line (33.8 of 34 kB) nor the CSS line (5.6 of 5.7 kB).
It reads with the range reader the entry already holds. The entry took 0.25 kB (171.5 -> 171.7 kB, built as the deploy
builds): the chunk's import in the layer page, the names the entry now exports to it, and a split of the shared modules
the bundler makes once one more chunk imports `helpers.ts`. Passing the links in as a prop instead split the svelte
runtime and cost 2.8 kB, so the chunk imports `helpers.ts` itself.

Raised on 2026-12-21: **rest JS** 34 -> 35 kB. 0.3.1 (the rule that leaves out a grid its server no longer holds, in the
control's lazy chunk) and 0.4.0 were each within the line alone; merged together they measured 34.0 kB as the deploy
builds, and the deploy stopped.

0.5.0 (2026-12-21) added a line, **cmems** (8.5 kB): the Copernicus Marine tile kind is a chunk of its own (7.5 kB, about
2.5 kB of it the generated list of layers and the table of replaced grids), and raised **rest JS** 35 -> 36 kB: the
control under the map took 0.58 kB (the tile choices, the Depth select, the credit and the note) and the time bar 0.16 kB
(the months of a tile layer, handed on by the map with the legend rather than read again), measured 34.6 kB. The map
package's slot registry (0.7 kB), which the kind shares with the map, became a chunk of its own; it is counted on the
map line (files only the map and the kind reach), where it sat before. The entry took 29 B (the `cmems` kind and the
carried `lvl` in `grammar.ts`): 171.77 of 172 kB.

0.8.0 (2026-12-21) added a line, **cursor** (9.5 kB), and raised none. The place page's one time cursor is a chunk of
its own (8.5 kB: the rules with the records' slider 3.1, the metric rows with the bar 2.8, the decades 1.1, and their
stylesheets 1.5), so it would fit neither the entry (171.9 of 172 kB) nor the rest line. What it holds came partly out of
the first load: the metric rows (`Indicators.svelte`) and the decades table (`Species.svelte`) moved into it, so the
**entry went down**, 171.86 -> 171.17 kB as the deploy builds, and the **CSS** line 5.58 -> 5.23 kB (the rows' styles left
it for the chunk's). **rest JS** took 0.55 kB (34.65 -> 35.20 kB): the time bar's share of the cursor (the date under its
pointer, a period from another record shaded) and the page's cursor state it shares with the chunk. A first try mounted
the bar from the place page with a lazy import of its own: one more dynamic import from the page made the bundler split
the client's shared modules into a chunk the entry loads up front, +0.9 kB on the entry line, so the bar is mounted by
the metric rows instead.

0.9.0 (2026-12-21) added a line, **arco** (13 kB, about 1.4 times its 9.3 kB), and raised **rest JS** 36 -> 37 kB. The computation is a
chunk of its own, loaded on the button; the engine modules it shares with the grid slice became a chunk of their own and
stay on the engine line (64.5 -> 65.5 kB). The time bar took the published series' read, the button and the panel's slot
(rest JS 34.6 -> 35.8 kB alone; with the cursor of 0.8.0 beside it 36.3 kB, over 36, hence the raise). The entry is unchanged (171.86 kB) and the CSS too (the panel has no stylesheet). A first
version drew the panel as a Svelte component in the lazy chunk: the bundler then split the places client and its search
rules out of the entry into two chunks of their own (+1.5 kB, 173.4 kB, over), so the panel is plain DOM in `arco.ts`.

0.10.0 (2026-12-22) added a line, **style** (9.5 kB), and raised none. The layers' styles are a chunk of their own (8.0 kB: the
package's rules and words with the site's 6.9, the control's stylesheet 1.1), loaded beside every map. The entry took 0.58 kB
(172.05 -> 172.63 kB as the deploy builds): the places client 0.8.0 (0.29 kB, the per-place paint and the fill's opacity in
`addLayer`) and the wiring (0.29 kB: `ovs=` in `grammar.ts`, the swatch button's slot in the home page, the chunk's import, the
Docs page's grammar); the home page's colour input and sliders left it. 0.37 kB of the line is left. The chunk has one root on purpose (`style/index.ts`, imported by `data.svelte.ts`
alone): a second root of the map's rules alone, beside the control's, made the bundler split the places client and its search
rules out of the entry into chunks of their own, +1.2 kB (174.0 kB, over), as the arco panel's Svelte component did in 0.9.0.
`entryImports.test.ts` holds both: the first load imports nothing of `lib/style/`, and only `data.svelte.ts` asks for it.

0.10.2 (2026-12-22) added a line, **url** (6.5 kB, about 1.2 times its 5.4 kB), and raised two lazy lines; the entry took 0.13 kB
(172.67 -> 172.81 kB as the deploy builds, main at 0.10.1 measured with map 0.6.0 and engine 0.4.0: the `src=` key in `grammar.ts`, the slice's host and grain in the place page), 0.19 kB of
its line left. The readers of a layer added from a URL are a chunk of their own (`map/urlLayer.ts`); the engine modules it shares
with the grid slice (the JSONP and patient fetches) became chunks of their own and are counted on the engine line. **rest JS**
37 -> 40 kB (measured 38.9 kB): the paste box is part of the control under the map's chunk (the box 1.3 kB, the control's wiring
0.6 kB; the time bar 0.12 kB). Each lazy arrangement of the box split the places client and its search rules out of the entry
into chunks of their own, +1.5 to 1.7 kB (174.3 kB, over), as the arco panel's component (0.9.0) and a second style root (0.10.0)
did: the box as a root of its own (`import('./UrlLayerForm.svelte')`, with or without importing the readers) and the box
re-exported by the readers' chunk. The readers' chunk alone, a root reached by the control, the time bar and the grid kind, did not
split it; it imports none of the entry's own modules all the same (the page hands it its rules, `PageRules`, as `navSuggest.ts`
takes its link builder). In the builds that split, 16 lazy roots reached the entry's own chunk; in those that did not, 15 (main's
count): the bundler's rule is not known, so the next lazy root that reaches the entry's chunk should be measured. **cmems** 8.5 -> 11 kB
(measured 10.1 kB): `@oceanmetrics/map` 0.6.0 alone brings it to 9.7 kB (the product reader, the daily layers), and the products
read at run time (`ensureProduct`, now the package's `ensureCmemsProduct`; the product's page and licence, the daily grain) add 0.36 kB. `entryImports.test.ts` holds it:
the first load imports neither `map/urlLayer.ts` nor `UrlLayerForm.svelte`, the readers import none of the first load's modules,
and the box is no root of its own.

0.10.3 (2026-12-22) moved the data layer's rules into the map package (`@oceanmetrics/map/layers` and `@oceanmetrics/map/cmems`,
map 0.7.0, shared with the Atlas) and changed no line's budget. Measured as the deploy builds (with an analytics id): the entry
172,811 -> 172,518 B (-0.29 kB: the first load takes the package's period, link and catalog rules in place of this site's copies,
and imports `@oceanmetrics/map/layers` alone of the map package, `entryImports.test.ts`), rest JS 38,828 B, cmems 10,061 B, url
5,422 B; the other lines as at 0.10.2.

0.10.5 (2026-12-23) added a line, **range** (9 kB, about 1.4 times its 6.5 kB), and raised none. The colour scale's picker, its
reads and the map package's scale rules are one lazy chunk (`range/index.ts` with `range/picker.ts`), loaded by the control under
the map and by the map. The picker is plain DOM: as a Svelte component mounted from the control's chunk it put two of Svelte's
block helpers among the entry's exports (+26 B with the split below), as the arco panel's component did (0.9.0). The statistics
Item rules the time bar and the range both read are a module of their own (`statsItem.ts`, 0.5 kB, on the rest line); the
shared chunk adds its file name to the preload list of the time bar's import in the entry, **+15 B** (172,873 -> 172,888 B as
the deploy builds, 112 B left), and no code. Copying the Item read into the range chunk would avoid it; this site imports its
rules instead. **rest JS** 38,824 -> 39,612 B (the control's wiring of the picker 0.4 kB, `statsItem` 0.5 kB, the time bar
0.2 kB smaller without it), 388 B left; the map line +0.36 kB (the domain the slot is held to, the legend's own range and the
cells beyond); `rampNumber` (map 0.8.0's bar number format, a chunk the range shares) counts on the `scale` line (8,427 B). `entryImports.test.ts` holds it: the first load imports
neither `src/lib/range/` nor `statsItem.ts` nor `@oceanmetrics/map/scale`, and the picker imports no Svelte component.

0.10.6 (2026-12-23) raised none. The picker is gone: the colour scale is chosen in `<om-ramp>`'s own chooser (map 0.10.1),
whose scale section is a chunk of the map package (`rampScaleMenu`, 3.2 kB) counted on the **range** line with the reads and
`range/state.ts`: range 7,847 B. The Copernicus Marine tiles' custom pair is read by `range/link.ts` (the package's
`parseScale`, import()ed by the map), so the shared `scaleLink` chunk stays off the rest line. **entry JS** 172,888 -> 172,885 B;
**rest JS** 39,612 -> 39,784 B (the chooser's wiring in the control, 216 B left).

Not budgeted, and printed: DuckDB-WASM's worker scripts (381 kB) and wasm (eh 7.6 MB, mvp 8.7 MB gzip, fetched by the
engine's worker on the first slice), MapLibre's worker module (147 kB), and geotiff's decoders that the map package's COG
protocol would import (never requested: no `cog` slot here).

## Analytics

Off unless the repository variable **`VITE_GA_ID`** (Settings -> Secrets and variables -> Actions -> Variables) holds a
GA4 measurement id. `pages.yml` passes it to `vite build`; `src/lib/ga.ts` `gaId()` keeps it only when it matches
`^G-[A-Z0-9]{4,16}$`, and `App.svelte` sets it on the bar as `<om-nav data-ga>`. The bar (`@oceanmetrics/nav` >= 0.2.0,
README "Analytics") loads gtag.js once, with `anonymize_ip`, no Google signals and no ad personalization, and sends a
page_view on load and on each route change (pushState, popstate) with a rebuilt `page_location`: origin + path, never
the query (`?q=`, `layers=`, `place=`) or a fragment. No id is written in the repo.

- `npm test`: `src/lib/ga.test.ts` (the id rule, and `scripts/check-ga.mjs` on small dists).
- `npm run check:ga` (after a build; `pages.yml` runs it with `--id "$VITE_GA_ID"`): no page carries a gtag.js script
  tag, and a measurement id is in the bundle exactly when one was given.
- `npm run e2e:ga [-- --id G-TEST000000]` (after a build with or without `VITE_GA_ID=G-TEST000000`): the built site in
  headless Chrome, every request off its origin aborted, opened with a polygon, a title and a search in its url and
  moved by pushState, replaceState and the hash. Unset: no script tag, no dataLayer. Set: one script tag,
  `anonymize_ip: true`, `send_page_view: false`, and no gtag() call or request carries the query or the fragment.

The GA4 stream's enhanced measurement "Page changes based on browser history events" must be off (the nav README says why).

## Deploy

**Live now at <https://oceanmetrics.io/places/>** via GitHub Pages (`.github/workflows/pages.yml`: on push to `main`
touching `web/`, it runs `npm ci`, checks, tests, builds with `--base=/places/` and deploys; `404.html` is a copy of
`index.html`, the SPA fallback). The app base is `import.meta.env.BASE_URL` (`APP_BASE` in `lib/helpers.ts`): routes
are matched and internal links written under it, so the same build runs at `/` (dev, Workers) and `/places/` (Pages).

## BEN-DOES: deploy to places.oceanmetrics.io (not done)

Hosting there is Cloudflare Workers static assets (decision D11). `wrangler.jsonc` is ready (assets from `dist/`, SPA fallback so
`/p/…` and `/l/…` resolve to `index.html`). After the `oceanmetrics.io` DNS move to Cloudflare:

1. `cd web && npm ci && npm run build`
2. `npx wrangler deploy` (log in first with `npx wrangler login`)
3. In the Cloudflare dashboard add the route / custom domain `places.oceanmetrics.io` to the `places-web` Worker.
4. Confirm CORS and Range work from the new origin against `storage.oceanmetrics.io` (S3 supplies the CORS headers) and
   that `index/layers.json` is publicly readable (it returned 403 on 2026-10-08, before the first publish).

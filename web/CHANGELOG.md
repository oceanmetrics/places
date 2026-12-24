# Changelog

The Places website (`web/`). Each version bump of `package.json` has its entry here, in the same change.

## 0.10.8 (2026-12-24)

- **The Data menu item stays in the top bar.** It was missing here while the site's other pages showed it
  (`@oceanmetrics/nav` ^0.7.0, whose default items now include it).

## 0.10.7 (2026-12-24)

- **More numbers on the colour bar** (asked for by Frank Muller-Karger): the bar under the place map labels its ends and its
  middle on a phone, and the quarters too on a larger screen, five values in all, fewer only when they would not fit
  (`@oceanmetrics/map` ^0.10.3).

## 0.10.6 (2026-12-23)

- **One control in every app** (Ben: "We need consistency across apps"). A click or a tap on the colour bar under the place map
  opens one chooser, `@oceanmetrics/map` ^0.10.2's `<om-ramp>`, the same as on the Dashboards Map and in the Atlas. It holds
  the palettes and Reversed, then the colour scale: for a grid This day, This place over its whole record, Whole dataset and
  Custom, each with its numbers and its source (the place's and the dataset's ranges read when the chooser opens); for
  Copernicus Marine's tiles the range their server draws (the default) or a custom pair, which the server then draws over
  (the WMTS style's `range:`). The bar opens the palettes for every layer whose palette can change (`choosable`), not only when
  a default palette is known; Copernicus Marine's tiles offer the palettes their server draws.
- The separate **Colour scale** button and its picker (`range/picker.ts`, `picker.css`) are gone. `range/state.ts` (plain TS,
  tested) hands the chooser its modes, the link value and the ranges read, and makes the line under the bar; the reads
  (`range/index.ts`) and the `scale=` key are unchanged; on tiles `scale=` carries only a custom pair.
- A tap opens the chooser on a phone, at once (map 0.10.0: `pointerup`); it fits a 390 px screen.
- **Reversed turns the layer's own palette round** (map 0.10.1): with no palette chosen it did nothing; now it sends the
  reverse of the palette drawn (`thermal` -> `pal=thermal_r`).
- The bar opens its chooser whichever loads first (map 0.10.2): Svelte sets a defined element's property from `choose=""`, which
  0.10.1 read as false, so the chooser did not open when the element was defined before the control rendered.
- `@oceanmetrics/map` ^0.10.2, `@oceanmetrics/places` ^0.8.5 (its optional map peer accepts 0.10).
- Sizes: entry 172,885 B (172,888 at 0.10.5), rest 39,784 B (39,612), range 7,847 B (budget 9 kB); no budget raised.

## 0.10.5 (2026-12-23)

- **Colour scale: choose what a grid's colours stretch over.** A reader asked whether the scale under the Florida Keys' SST is
  rescaled every day: it was, and stays so by default. Beside the colour bar under the place map, **Colour scale: This day ▾**
  opens four choices, each with what it is and its numbers:
  - **This day** (This month on a monthly layer): the slice's own range, as before;
  - **This place, whole record**: the lowest and highest daily cell value over the place's whole record, from its published
    statistics (the footer of the file the time bar reads, by one range request; the area-weighted daily mean's range when a
    file holds no cell columns, and the picker says which); disabled, with the reason, for a layer added from a URL or a place
    with no statistics;
  - **Whole dataset**: the dataset's range as its ERDDAP states it (`colorBarMinimum` and `colorBarMaximum`, else `actual_range`,
    kelvin moved to °C as the slice is), and the line says which;
  - **Custom**: two numbers, filled with the range drawn, checked (both numbers, min below max) before they apply: the same
    range on two places compares them.
  A fixed choice holds the scale from day to day; cells beyond it take its end colours and the line under the bar says how
  many. The choice is the link's `scale=` (`place`, `dataset`, `<min>:<max>`; none for this day). The rules and words are
  `@oceanmetrics/map` ^0.8.0's `@oceanmetrics/map/scale`, shared with the Dashboards and the Atlas.
- The legend line under the bar keeps the slice's own range; the bar shows the range drawn.
- `@oceanmetrics/map` ^0.8.0 and `@oceanmetrics/places` ^0.8.3 (whose optional map peer accepts 0.8).
- The statistics Item rules (`itemId`, the carry rule, `recordUrl`, `findItem`) moved from `timeBar.ts` and `statsRead.ts` to
  `statsItem.ts` (re-exported, unchanged), so the time bar and the colour scale's range share them without either chunk taking
  the other's code.
- Size: a new line, **range** (9 kB; measured 6.5 kB): the picker (plain DOM), its stylesheet and its reads, one lazy chunk.
  The entry is 15 B larger (172,888 B of 173,000): one more file name in the preload list of the time bar's chunk, the shared
  `statsItem` chunk; no code. No budget raised.

## 0.10.4 (2026-12-22)

- A page left open over a deploy reloads itself once into the new build when it next loads a part whose file the deploy
  removed, instead of failing with a 404 (`@oceanmetrics/nav` ^0.6.0, `@oceanmetrics/nav/fresh` `reloadOnStaleChunks()`,
  called first in `main.ts`; it never reloads twice within a minute). GitHub Pages lets browsers keep the page for 10
  minutes, so this was seen after deploys: the Dashboards' Map stuck on "Loading the map..." (2026-12-22).

## 0.10.3 (2026-12-22)

- The data layer's rules come from `@oceanmetrics/map` ^0.7.0 and this site's copies are gone, with no change to what the page
  shows or does: the grids' catalog entry, the "Layer under the map" choices and what fits a place, the period, legend and
  "Data:" words, the link keys (`layer=`, `t=`, `pal=`, `src=`, `lvl=`), the readers of a layer added from a URL and the cell
  readout are `@oceanmetrics/map/layers`; the Copernicus Marine control's rules (a product read once and registered, its menu,
  its months and depths, the depth select, the sources) are `@oceanmetrics/map/cmems`. The Atlas takes the same rules for its
  Data layer. Removed: `map/gridLayer.ts`, `map/cellReadout.ts` and the moved parts of `map/layerControl.ts`, `map/urlLayer.ts`,
  `map/cmems.ts`, `grammar.ts` and `layers.ts`, with their tests (now the package's).
- The first load may import `@oceanmetrics/map/layers` and nothing else of the map package (`entryImports.test.ts`); it is
  0.29 kB smaller (172,518 B of 173,000, as the deploy builds). No budget changed.

## 0.10.2 (2026-12-22)

- **Add a layer from a URL.** Under the place map's layer control, **Add a layer from a URL** opens a box for the address of any
  ERDDAP griddap dataset (`https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41.html`) or any Copernicus Marine product
  (`https://data.marine.copernicus.eu/product/GLOBAL_MULTIYEAR_PHY_001_030/description`, or its id). It says what it is reading
  and from whom, or why an address cannot be drawn, in a sentence (a tabledap dataset, another host, a dataset id that names no
  product); then offers the variables and, where the data has more than one level, a Depth, and draws the layer. The time bar
  keeps time: it steps through the layer's own steps (a product's daily layer by day).
- An ERDDAP dataset is read in the browser from its own server, as JSONP when the server sends no CORS header (NOAA
  CoastWatch), and sliced to the place like the gazetteer's own layers, every request of it on the route that answered; the
  gazetteer's datasets keep their own fetch. A product is read from Copernicus Marine (its layers, monthly and daily, and
  depths) and drawn as its own tiles.
- **The link carries it**: `src=` beside `layer=` names where the layer is read (the ERDDAP server, or the product id), with `lvl=`
  for the depth, so a link reproduces it. It goes from page to page with its layer; a link without it reads as before.
- **Credits are the provider's.** The layer's "Data:" links are its own (the dataset's ERDDAP page and producer's page, or the
  product's DOI or page and licence), and a line says it is read in your browser from that server and that Ocean Metrics does not
  host or check it, with its licence as the provider states it. What a server says is shown as text.
- A click on a daily tile layer names the day ("on 5 Jun 2021").
- `@oceanmetrics/map` ^0.6.0 (`parseLayerUrl`, `readCmemsProduct`, daily layers) and `@oceanmetrics/engine` ^0.4.0
  (`readErddapDataset`, JSONP).
- Size: a new line, **url** (5.4 kB gzip of 6.5: the readers, a lazy chunk); **rest JS** 37 -> 40 kB (38.9: the box is part of the
  control's chunk, because a lazy root of its own split the places client out of the first load, +1.5 kB); **cmems** 8.5 -> 11 kB
  (10.1: map 0.6.0 alone is 9.7). The first load took 0.13 kB (172.81 of 173 kB).
## 0.10.1 (2026-12-22)

- The Docs page's layers.json section says that `fao_high_seas` (High Seas by FAO Major Fishing Area) is a `download:
  false` vector layer with tiles of its own, like the Marine Regions layers, and that no layer is `kind: "derived"` any
  more. The code that draws a derived layer stays, for a later one.

## 0.10.0 (2026-12-22)

- **Each layer on the map has the Atlas's style control.** On the home page a layer's swatch is a button that opens it, with
  the Atlas popover's choices and words: one colour (the palette's swatches, the default or one's own), **"From a ramp"**
  (distinct colours, Viridis, Cividis, Magma, Spectral: each place its own colour, in A to Z order of the names; refused, with the
  reason, for a layer of more than 1,000 places), the outline (thin, medium, thick), the fill (none, faint, medium), single places
  in their own colour (find one by name, at most 20) and "Back to the default style". A FAO high seas layer takes a ramp too: its
  places are coloured in the FAO areas that draw them. The rules, the words and the link are `@oceanmetrics/places/style` (places
  0.8.0), the Atlas's own moved to the platform, so the two apps cannot drift.
- **Layers are drawn with the Atlas's look, a faint fill.** Every map of the site (home, layer and place pages) draws its layers
  through the shared style: the fill at 0.12 (was the published 0.45), the first layer in its published colours and the next in
  the palette's, so a layer looks the same here and in the Atlas.
- **The style is in the link as `ovs=`**, the Atlas's own key and value (`ovs=noaa_sanctuaries:rokabe,pd55e00ONMS:CINMS`), so a
  style reads the same in both apps. The colour, opacity and width fields of `layers=` give way to it: an old link still draws, its
  colour as the style's colour and its width as the nearest outline step (the opacity is not carried: the fill steps take its
  place), and its address becomes `layers=<slug>&ovs=...` with no history entry. New links write `ovs=` only. A style of the old
  sanctuaries slug is read as `noaa_sanctuaries`'s.
- The colour input and the Opacity and Width sliders of a layer on the map are gone (the style control replaces them). The Data
  page's URL grammar says `ovs=`.
- `@oceanmetrics/places` ^0.8.0, `@oceanmetrics/catalog` ^0.8.3 and `@oceanmetrics/places-ui` ^0.3.3, so the app holds one copy of
  the client.
- Size: a new line, **style** (8.0 kB gzip of 9.5: the shared rules, the control and its stylesheet, one lazy chunk loaded beside the
  map); the first load took 0.58 kB (172.63 of 173 kB), the client's share 0.29 kB. A second lazy root for the map's rules split the
  client out of the first load (+1.2 kB), so there is one; `entryImports.test.ts` holds it.

## 0.9.11 (2026-12-22)

- `@oceanmetrics/nav` 0.5.1: on a phone, the bar's menu stays open and the search field keeps what one is typing when a place
  page finishes loading (the bar is redrawn then, with the Atlas door on the place). Before, the menu closed and the text was lost.

## 0.9.10 (2026-12-22)

- **"Layers that cover this place" no longer sends a FAO high seas place to the Atlas by name.** On a place of a derived
  layer (High Seas by FAO Major Fishing Area, its boundary internal) each atlas collection opened the Atlas with that
  place, which it cannot find; it now opens the collection on the place's box ("Open in the atlas here"), as "Use in"
  and the bar's Atlas door already did since 0.9.8 (`atlasCoverHref`, `layers.ts`). Found by a sweep of all 51 layers.
- The first load's budget is 173 kB (was 172): it read 171,987 B with 0.9.9's wiring of the bar's suggestions and this fix.

## 0.9.9 (2026-12-22)

- **The top bar's "Search places" suggests places as you type** (`@oceanmetrics/nav` 0.5.0), from the same search as the
  home page's: the name, its layer and its id, at most 8. The arrows and Enter, or a click, open the place's page;
  Enter with nothing chosen is the search as before (the home page with `?q=`).
- **One search box a page.** The home page has its own place search, with its layer filter, so the bar's field is off
  there (`nosearch`); every other page keeps it.
- The suggestions are a lazy chunk with their own size line (`suggest`, 1.9 kB gzip of 3); the first load grew 0.3 kB
  (171.9 of 172).

## 0.9.8 (2026-12-22)

- **A FAO high seas place's page shows that place, not the whole layer.** The 18 places of High Seas by FAO Major Fishing
  Area keep their geometry internal and are drawn by the FAO area each stands for. Their page drew every FAO area, with
  none highlighted; it now reads the one area (FAOHS:47 is drawn as FAO:47), highlights it and frames it. The whole layer
  is drawn only when that area cannot be read. The other 50 layers were not affected: their pages highlight the place
  from its own boundary.
- **"Use in" has the Atlas**, opened on the place (its box, and the place in the Atlas's list), beside CalCOFI explore.
- On a layer whose boundaries stay internal (the FAO high seas), "Use in" offers neither CalCOFI explore nor the Atlas,
  which would open with nothing drawn, and one line says why; the layer page leaves out its CalCOFI explore link the same
  way, and the bar's Atlas door opens the Atlas on the place's box, with no place it would not find.

## 0.9.7 (2026-12-22)

- **A click on Copernicus Marine's tiles gives the value there.** The tiles are images drawn by Copernicus Marine, so the
  page asks its server (GetFeatureInfo) for the value at the point, at the month and depth on the map. The popup is the
  one a grid's cell opens: the value with its unit, "in Nov 2026 · at 6.44 m depth", the grid cell's centre, and where the
  value comes from; on land, "No value here". It stays on its point and asks again when the month or the depth changes.
  Before, a click on these tiles did nothing.
- **The depth is named wherever a Copernicus Marine series is.** The button says what it computes ("Compute the place's
  mean at 6.44 m depth"), and so do the readout ("Place mean 0.55 mmol/m³ at 55.8 m depth"), the chart's caption and the
  line when nothing is published at that depth.
- **A new depth is computed on its own** once a series was computed for the layer and place: before, a change of depth
  dropped the series and the button had to be pressed again, with no word of which depth it would read. Cancel stops it.
  A depth computed earlier on the page comes back at once.

## 0.9.6 (2026-12-22)

- `@oceanmetrics/map` 0.5.2: the colour scale under the map keeps its colours in Windows high contrast (forced colors) and
  in print, where browsers otherwise drop background colours; its edge and marker take the system's colours.

## 0.9.5 (2026-12-22)

- `@oceanmetrics/map` 0.5.1: the legend line of a Copernicus Marine layer names its palette in words ("viridis, reversed",
  not the server's style `cmap:viridis,inverse`) and says the range is the one Copernicus Marine sets.

## 0.9.4 (2026-12-22)

- **The colour scale runs the width of the column, with its values at ticks, and a click changes the palette.** The
  scale under the layer control was a 7rem bar with no values. It is now `@oceanmetrics/map` 0.5.0's `<om-ramp>`, the
  element of the Dashboards Map and the Atlas: up to 40rem wide, ticks under its ends with the low and high values and the
  units. A click opens the palettes: first those that suit the layer (its own, then viridis, cividis, plasma, magma,
  inferno and gray for a magnitude), then **All palettes**, with a **Reversed** switch. The new colours fade in. The element
  loads as a chunk of its own with the first layer drawn.
- **`pal=`** in the query keeps the palette chosen (`grammar.ts` `PAL_PARAM`, `parsePal`, `withPal`; '' or none is the
  layer's own) and is carried from page to page with the layer, its period and its depth (`CARRIED`). The map gives it to
  the slot when it is made and on every change (`GridSlot.setRamp`). Copernicus Marine's tiles take it too, of the 19
  palettes its server draws, reversed by its `inverse` option. The legend hands the scale the palette drawn, the layer's
  own and those a server draws (`TilesLegend` `palette`, `defaultPalette`, `palettes`).
- Size: a `scale` line of its own (8.2 kB of 10: the element, 5.5, and the ramps as data, 2.8, which the map shares);
  without it the rest JS read 44.8 kB of 37. It reads 36.5. No other line was raised.

## 0.9.3 (2026-12-22)

- The sea-ice rule of 0.9.2 is `@oceanmetrics/map`'s since map 0.4.3 (moved there so the Dashboards Map reads the same
  rule): `map/cmems.ts` re-exports `isSeaIce`, `seaIceCanReach`, `SEA_ICE_NORTH` and `SEA_ICE_SOUTH`, and `cmemsMenu` and
  `cmemsHidden` call `withCmemsChoices(choices, { box, current })` and `cmemsLeftOut()`. Nothing a visitor sees changes; the
  tests of 0.9.2 pass unchanged.

## 0.9.2 (2026-12-22)

- **Sea ice only where it can occur.** "Layer under the map" no longer offers Copernicus Marine's nine sea-ice fields
  (concentration, thickness, its velocities and speed, albedo, age, surface temperature, snow on the ice) at a place whose
  box stays between 35 N and 50 S, such as the Florida Keys; Copernicus Marine publishes no extent per variable, so the rule
  is ours (`map/cmems.ts` `isSeaIce`, by the CF standard name, and `seaIceCanReach`: the lowest seasonal sea ice is near
  37 N in the Bohai Sea and the Chesapeake Bay, the Antarctic edge near 55 S; loose on purpose). The layers left out are
  counted in the control's "not offered" line, and a sea-ice layer a link names is kept. Sizes: cmems 7.6 -> 7.8 kB.

## 0.9.1 (2026-12-21)

- `@oceanmetrics/map` 0.4.2: a grid slice's cells are never simplified away, so a place far from the frame keeps its slice
  at a wide zoom (Papahanaumokuakea on the Dashboards' national map was the case found).
- `@oceanmetrics/catalog` 0.8.2: one copy of `@oceanmetrics/places` in the bundle. Sizes unchanged.

## 0.9.0 (2026-12-21)

- **A Copernicus Marine layer under the map has the place's series in the time bar.** Where the indicators' producer has
  published it (the sanctuaries computed so far), the bar reads it (`indicators/producers/cmems/<dataset>/<variable>/<place>/data.parquet`,
  its month rows, under the place's id or its earlier one) and charts it as any record, with a link to the file.
- **Everywhere else, "Compute in your browser".** One click reads the place's polygon, finds the dataset in Copernicus
  Marine's catalogue (STAC) and reads, with no login and no server of ours, only the parts of Copernicus Marine's own data
  store (its ARCO Zarr store) that hold the place: the mean of the cells whose centres fall inside, month by month, with
  their spread, by the rule the published series are made with (`@oceanmetrics/engine` `^0.3.0`, its `/cmems-arco` entry).
  A line says how far it is, with Cancel; the chart then says "computed in this browser", and under it are the dataset
  version, the read time, the cells and the level, **Download CSV** and **Where it comes from** (product and DOI, dataset
  version, store and its update time, what was read, method, citation). A level asked with `lvl=` is computed at that
  level. A series computed once is kept for the page. The Senegal EEZ's whole record (1993 to 2026): about 3 s and 12 MB
  for sea temperature, on desktop and phone.
- The note under the layer control no longer says there is no place mean of the tiles: it says where it is.
- Sizes: a new line, `arco` (9.3 kB of 13 kB), loaded on the button only; the first load is unchanged (171.2 kB); engine JS
  64.5 -> 65.5 kB (the engine modules the computation shares with the grid slice); rest JS 36 -> 37 kB (36.3 kB: the time
  bar's share of the cursor of 0.8.0 and of this computation together).
- `@oceanmetrics/engine` 0.3.0 and `@oceanmetrics/places-ui` 0.3.2 (the picker's pager stays in reach on a phone).

## 0.8.0 (2026-12-21)

- **One time cursor for the place page** ("Several places, one cursor"): the time bar's chart, the metrics and the OBIS
  decades read one date. Point at any of them (or Tab to one and use ← →, Home, End) and every record reads that date, at
  its own grain: the period that holds it, else the nearest of its own periods, said as such ("2.066 mol m⁻³ (2022, the
  record's first)"). Moving the map's date moves every record.
- **Each metric row shows its record** beside it (under it on a phone): the last 40 periods of the metric at this place, with
  the rule at the date shown. The row's value is its value at that date; with no date chosen, its latest, as before.
- **A click, a tap or Enter pins the date.** A record of the map layer's grain moves the map (the time bar always does); a
  record of another grain (the metrics are yearly, the decades decades) pins on the page alone, until the map's date moves,
  Clear or Esc. A bar above the metrics says the date once, stays at the top of the screen while the rows scroll, and says
  a pin or an unpin to a screen reader.
- **The OBIS decades are drawn as bars** of the species recorded, the decade at the date shown marked in the table.
- **The time bar shades a period from another record** (a year pinned on a metric, a decade) where it falls in its window,
  and marks the day under its own pointer.
- The rule (`src/lib/cursor.ts`) is a tested copy of the Dashboards viewer's, which has the same cursor on its Report.
- **The first load got smaller**: the metric rows and the decades table moved into the cursor's lazy chunk (a size line of
  its own, `cursor`, 9.5 kB; entry 171.86 -> 171.17 kB, CSS 5.58 -> 5.23 kB; no line raised).

## 0.7.0 (2026-12-21)

- **The place search ranks places by the rules every Ocean Metrics app now shares** (`@oceanmetrics/places` `^0.7.0`, its
  `@oceanmetrics/places/search`; `@oceanmetrics/places-ui` `^0.3.0`). These rules began on this site (audit PLC-08) and
  moved into the places client with their tests, so the place picker of the Atlas and the Dashboards now finds and orders
  places as this search does: the best match first, one typo forgiven ("montery" finds Monterey Bay), a place's size only
  ordering equal matches. **What a visitor sees here does not change:** the same hits in the same order, the same "12 of
  N places", the computed sanctuary still shown ahead of its copies in other layers. The site's own copy of the rules is
  gone; it keeps only what is its own (the computed copy first, the hit words, the empty search box finding nothing).
- **The first load stays within its size line** (172 kB): the newer client carries the shared rules up front (+0.57 kB), so
  the two rules only the search uses (which copy of a place to show first) moved into the search's own lazy chunk, fetched
  when the search box gets the focus. Entry 171.44 -> 171.86 kB; the search's chunk line (`places-ui`) 2.9 -> 2.5 kB.

## 0.6.0 (2026-12-21)

- **The place search and the layer list use the place picker's rules** (audit PLT-01, one place list, search and tree in
  every app; `@oceanmetrics/places-ui` `^0.2.0` from npm). Nothing in the site was a copy of the picker as a whole: it has
  no "choose places" flow, so `<om-place-picker>` is not used. What was a copy is replaced:
  - a hit's line is the picker's `hitWords`: kind of place in words, area, then the layer's title ("protected area ·
    3,800 km² · National Marine Sanctuaries"; was "National Marine Sanctuaries · protected_area · 3,800 km²"), and the
    copies of one place say "Also in N other collections", counted by collection (was "also in N other layers", counted by
    copy). The list under it still opens each copy's page. A place of no area still says none; two hits of one name still
    say where each is.
  - the copies of one place are grouped by the client's own `groupHits` (`@oceanmetrics/places`), of which the site held a
    copy (`groupCopies`). The ranking (one typo, every word a word start, "12 of N places") and the computed copy first
    stay the site's own: the picker has no ranking of its own (it calls the client's `search`, which has neither).
  - the layer list, the "Search in" menu and the Credits page are grouped by publisher by the picker's `authorityGroups`:
    a heading is the publisher's name when most of its layers share it ("Marine Regions (VLIZ)", "Bureau of Ocean Energy
    Management (BOEM)", "ProtectedSeas Navigator"), else the authority code as before ("NMFS"); the Credits anchors stay
    the codes (`/credits#MRGID`). The layer filter is the picker's `filterChooser`: every word, in any order, in a layer's
    title, slug, kind of place or heading (was one run of text, which also matched the authority code).
- **Both are lazy chunks**, with the picker's rules they share (2.9 kB, size line `places-ui`, 3.2 kB): the search is
  fetched on the search box's focus beside the index's columns, the tree beside the manifest. The first load went from
  171.77 to 171.44 kB and never imports `@oceanmetrics/places-ui` (`entryImports.test.ts`).

## 0.5.0 (2026-12-21)

- **Copernicus Marine's tiles under the place map** (`@oceanmetrics/map` `^0.4.0` and its `@oceanmetrics/map/cmems` entry).
  "Layer under the map" offers, after the grids, the 30 Copernicus Marine layers of four global monthly products (the
  multi-year Physics Reanalysis and Biogeochemistry Hindcast, the Physics and Biogeochemistry Analysis and Forecast),
  grouped by product, as `?layer=cmems:<monthly dataset>:<variable>`. They are Copernicus Marine's own WMTS tiles, drawn by
  its server for the whole ocean in its own colours and range: the page says plainly that they are not cut to the place,
  links the product by its DOI on the "Data:" line and gives its credit. The legend line names the month drawn, the level
  and the server's colour scale; a 3-D layer has a **Depth** choice (`?lvl=<metres>`, the listed level nearest, the Dashboards Map's name; carried
  from page to page like `t`, dropped when the layer changes). The period control and the time bar step over the layer's
  own months, as for a grid without a computed series. Then vs Now is not offered for them (the Dashboards' compare
  needs a layer sliced in the browser).
- **Old links to the removed grids open their tile equivalent.** `?layer=grid:cmems_salinity:so`, or any key of
  `GRID_TO_CMEMS` (the 30 variables of the ten `cmems_*` grids USF IMaRS's ERDDAP no longer serves; `erddap:` keys and a
  grid without its variable too), opens the matching Copernicus Marine layer and rewrites the address with
  `replaceState`, keeping `t`. Those grids are not listed in the menu, nor counted among the layers "whose data cannot
  reach this place" (32 at the Florida Keys in 0.4.0, 2 now).
- The kind is a lazy chunk of its own (`src/lib/map/cmems.ts`), loaded by the control under the map, by the map for a
  `cmems:` key or a replaced grid, never by the first load; a product's capabilities are read once a page. Size: a new
  line `cmems` (7.5 kB of 8.5 kB); **rest JS** raised 35 -> 36 kB (34.6 kB measured: the control and the time bar took
  0.74 kB of wiring); the entry took 29 B (171.77 of 172 kB); the map package's slot registry, now shared by the map and
  the kind, is counted on the map line.

## 0.4.0 (2026-12-21)

- **A layer's places, by region** (audit upgrade row, group by region). The layer page `/l/<slug>` lists the layer's
  places grouped by the FAO major fishing area that holds a point on each place, regions A-Z with the places A-Z under
  each, every place a link to its page, and the places without a region in a last group, "No region". The list reads the
  gazetteer's per-collection index file (`index/collections/<slug>.parquet`, index 1.1.0: `place_id`, `name`, `region`
  only) when the section comes near the screen. A layer of up to 40 places opens every group; a bigger one opens none,
  and a group lists 200 places, then "Show all N" (`mr_eez`: 285 places in 18 regions, 43 kB; `protectedseas_mpa`:
  13,061 places, 0.37 MB of its 1.59 MB file). With the file missing or unreadable the page is as in 0.3. The list is a
  lazy chunk with its own size line (`regions`, 2.0 kB of 2.5 kB).

## 0.3.1 (2026-12-21)

- **A layer its server no longer holds is not offered.** "Layer under the map" leaves out every variable of a grid whose
  ERDDAP answered "Currently unknown datasetID" when the gazetteer last measured it (`index/grid_extents.json`, `error`):
  today the ten CMEMS grids USF took down. Any other failure (a timeout, a certificate) leaves the grid offered, a layer the
  link names stays, and the grid comes back once a later sync reads it.

## 0.3.0 (2026-12-21)

- **The layer under the map leaves out a variable whose data never reach the place** (audit PLC-11, layers that fit the
  place). The menu and its phone sheet read the gazetteer's `index/grid_extents.json` (where each variable of the ERDDAP
  grids has values, as latitude bands) and offer a variable only where one of its bands meets the place's box: MUR's sea
  ice fraction is no longer offered at the Florida Keys, and the line under the control counts it among the layers not
  offered. Only what the file measured narrows the menu: a grid or variable it has no bands for is offered as before, and
  with the file missing or unreadable the menu is exactly as in 0.2. The sea ice of the CMEMS ocean physics grid is still
  offered at the Florida Keys until the file has bands for that grid (its ERDDAP did not answer the gazetteer's builder on
  2026-12-21).

## 0.2.1 (2026-12-21)

- **Engine 0.2.0 and catalog 0.8.1** (`@oceanmetrics/engine` `^0.2.0`, `@oceanmetrics/catalog` `^0.8.1`). A map layer whose
  server does not hold the dataset now fails in one request, not after six (about 8 s). A citation without its own Values
  clause now says "Values: Ocean Metrics Dashboards".

## 0.2.0 (2026-12-20)

The audit's open rows for the Places site.

- **The places index is read by range, not whole** (PLC-07). A page reads the index's footer, then only the column chunks
  it needs (`src/lib/indexRead.ts`): the Place page of a sanctuary reads about 0.7 to 0.8 MB of the 5.26 MB file, a
  search about 1.6 MB (its seven columns), a wrong id 0.14 MB. The `@oceanmetrics/places` client's own whole-file read is
  answered from the same sparse file with only its six columns (`configure({ fetch, indexColumns })`).
- **A wrong id fails fast** (PLC-06): the id is looked up in the index first (`src/lib/placeRead.ts`); one it does not hold
  says so in about 2 s, not after 100 s or more of reading every layer, with a link to search for it. A place the index
  holds is read from its own layer only; the grid slice under the map is pinned to that layer too.
- **Search** (PLC-08): best match first (exact, name start, word starts, inside the name, keyword, then one typo), the
  place's size only to order equal matches; "12 of N places" with "Show 12 more"; a layer filter of its own above the
  layer list, apart from the place search. Two hits of one name say where each is.
- **Species of a sanctuary** (PLC-03): the OBIS counts are read from the newest obis-h3 release that has them, under the
  id the place had there (`NMS:<CODE>` in the legacy collection for an `ONMS:<CODE>` page), and the section says which
  release and id they come from. With none, it says what the latest release counts and that the place waits on one that
  counts its layer.
- **Metrics** (PLC-04, IND-10): the summary names the newest period by when periods end (a year ends in December), not
  "latest 2025-02" on a place whose months ran to 2026-11; each metric is a row grouped by its section and stamped "data
  through <period>", opened on click to its full card.
- **Every place with computed metrics has its own page shell** (PLC-05): 320 places plus the 18 old sanctuary paths
  answer 200 on GitHub Pages (36 before); `--limit` defaults to 1000.
- **The shared bar** (PLC-09): "What changed" goes to https://oceanmetrics.io/alerts/, as in the Dashboards app; a Feedback
  link joins Map, Credits and Data.
- **Links to the Atlas pass the place and its box** (PLC-10): `?c=<collection>&map=<lon,lat,zoom>#pl=<place>`, and on a
  Place page the bar's Atlas door opens on the place.
- **The layer under the map** (PLC-11, layers that fit the place): variables are named in words (the code is a tooltip),
  only the layers whose extent can reach the place are offered (the dataset's extent, a variable's own when its collection
  states one, and none the metrics catalog has rows for without a value at the place), with a line saying how many are
  left out; on a phone the menu is a sheet.
- **Copy the picture** (row 12): a map button copies the map with its credit line under it, or saves it as a PNG.

// the site's size budget: gzip sizes (level 9) of the built JS and CSS by what loads when (README "Size budget"). raise a
// line only with the reason written in the README. chunks are told apart by Vite's manifest (build.manifest): a chunk
// belongs to a lazy root when only that root's static imports reach it.
//   entry JS   what index.html loads up front (its module script and modulepreloads): the router, the pages, the places
//              client with hyparquet and its codecs, the indicator cards
//   map JS     PlacesMap.svelte's chunk and what only it reaches: MapLibre 6, @oceanmetrics/map, the basemap and the slot (and the
//              package's modules only it and the tile kind reach: the slot registry)
//   engine JS  map/gridSource.ts's chunk (on the first slice of a layer under the map): @oceanmetrics/engine, Apache Arrow,
//              the mask, DuckDB-WASM's JS API
//   rest JS    the other lazy chunks: the species reader, the values download (hyparquet-writer), the control under the map (with the
//              paste form of a layer added from a URL, 0.10.2), the time bar
//   scale      the layer's colour scale (<om-ramp>) and the ramps as data, loaded with the first layer drawn (with the bar's number
//              format, which the colour scale's range shares: map 0.8.0's rampNumber)
//   regions    the layer page's places by region (LayerRegions.svelte with layerRegions.ts, 0.4.0): its JS and its stylesheet
//   cmems      Copernicus Marine's tiles under the place map (map/cmems.ts with @oceanmetrics/map/cmems, 0.5.0): loaded by the
//              control under the map, the map and the time bar
//   places-ui  the place search's rules (searchIndex.ts) and the layer list's tree (layerTree.ts), with the place picker's
//              rules they share (@oceanmetrics/places-ui, 0.6.0): what only those two lazy roots reach
//   cursor     the place page's time cursor (lib/cursor/ with lib/cursor.ts, 0.8.0): the metric rows with their records, the
//              OBIS decades, the bar that says the date; its JS and its stylesheets. the state it shares with the time bar
//              (cursor/page.svelte.ts) is on the rest line
//   suggest    the bar's place suggestions (lib/navSuggest.ts with @oceanmetrics/nav/suggest, 0.9.9): loaded after the first paint
//   style      the layers' styles (lib/style/ with @oceanmetrics/places/style, 0.10.0): the rules every map draws its layers with and
//              the home page's style control, one lazy root (style/index.ts) loaded beside the map; its JS and its stylesheet
//   arco       a place's Copernicus Marine series computed in the browser (map/arco.ts with its panel and
//              @oceanmetrics/engine/cmems-arco, 0.9.0): loaded by the time bar's "Compute in your browser", never before. the
//              engine's modules it shares with the grid slice (the patient fetch, the lobes, the WKB reader) stay on the engine line
//   url        a layer added from a URL (map/urlLayer.ts with @oceanmetrics/map's paste rules and @oceanmetrics/engine's ERDDAP info
//              reader, 0.10.2): loaded by the control under the map, the time bar and the grid kind when the query names a
//              source, or by "Add a layer from a URL". the engine's modules it shares with the grid slice (the JSONP and patient
//              fetches) stay on the engine line; its form is in the control's chunk (rest), not a root of its own
//   range      the colour scale's range under the place map (lib/range/: the picker beside the bar with its stylesheet, the reads of
//              the place's statistics footer and the dataset's ERDDAP info, and @oceanmetrics/map/scale's rules, 0.10.5): loaded by the
//              control under the map with the first grid drawn, and by the map when the link names a scale
// outside every line, and printed: DuckDB-WASM's worker scripts and wasm (fetched by the engine's worker), MapLibre's
// worker (.mjs), and geotiff's decoders that @oceanmetrics/map's COG protocol would import (never: no cog slot here).
//   node scripts/size-budget.mjs      (after npm run build)
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'

const DIST = new URL('../dist/assets/', import.meta.url).pathname
// set 2026-10-23 from a measurement (entry 155.7, map 299.3, engine 63.2, rest 17.8, CSS 3.5, map CSS 10.4 kB) with about 10 % headroom
// raised 2026-12-20 with the time bar (README "Size budget"): rest 24 -> 34 kB (its lazy chunk, 10.0 kB, beside the control under the map's),
// CSS 5 -> 5.7 kB (the line also sums the lazy chunks' stylesheets: the time bar's, 0.95 kB with the date control inside the map; first load 3.8 kB)
// measure as the deploy builds, with VITE_GA_ID set (the analytics hook-up is about 0.2 kB of the entry): README "Size budget"
// added 2026-12-21 with 0.4.0: regions 2.5 kB, the layer page's places by region (a chunk of its own, so no other line moved)
// raised 2026-12-21: rest 34 -> 35 kB. 0.3.1 (the gone-grid rule) and 0.4.0 merged together measured 34.0 kB as the deploy builds and stopped it
// 0.5.0 (2026-12-21): cmems 8.5 kB, the Copernicus Marine tile kind (its own chunk, 7.5 kB); rest 35 -> 36 kB, the control and the
// time bar took its wiring (depth select, credit and note, the months; +0.74 kB, measured 34.6 kB)
// added 2026-12-21 with 0.6.0: places-ui 3.2 kB, the search and the layer tree on @oceanmetrics/places-ui's rules (2.9 kB: the shared rules
// 1.6, the search 1.1, the tree 0.2), lazy chunks of their own; the entry went from 171.77 to 171.44 kB
// 0.7.0 (2026-12-21): no line raised. the client 0.7.0 brings the shared search rules into the entry (+0.57 kB, 172.01 kB, over);
// computedPrefer and computedFirst moved from searchRank.ts to the search's lazy chunk: entry 171.86 kB, places-ui 2.9 -> 2.5 kB
// added 2026-12-21 with 0.8.0: cursor 9.5 kB, the place page's time cursor (a lazy chunk of its own, 8.5 kB: as regions, no other
// line raised). the metric rows and the decades table moved into it from the entry (entry 171.86 -> 171.17 kB, CSS 5.58 -> 5.23 kB; rest 34.65 -> 35.20 kB, the time bar's share)
// added 2026-12-21 with 0.9.0: arco 13 kB, the browser's Copernicus Marine computation (its own chunk, 9.3 kB, about 1.4x); and rest JS
// 36 -> 37 kB: the time bar's share of the cursor (0.8.0) and of the computation (the published series' read, the button) together, 36.3 kB
// the engine modules it shares with the grid slice (patient fetch, lobes, WKB; 2.1 kB) left gridSource's chunk for one of their own,
// counted on the engine line (64.5 -> 65.5 kB); the time bar took the published series, the button and the panel's slot (rest 34.6 -> 35.8 kB)
// added 2026-12-22 with 0.9.4: scale 10 kB, the layer's colour scale (@oceanmetrics/map 0.5.0's <om-ramp>: rampDefine, 5.5 kB, a lazy
// chunk loaded with the first layer drawn) and the ramps as data (ramps, 2.8 kB, which the map and the element share, so a chunk of
// its own); 8.2 kB, about 1.2x. without its line rest JS read 44.8 kB of 37; no other line raised
// added 2026-12-22 with 0.9.9: suggest 3 kB, the bar's place suggestions (@oceanmetrics/nav 0.5.0's `./suggest` with lib/navSuggest.ts, a
// lazy chunk loaded after the first paint; 2.3 kB as the platform measures it). without its line rest JS read 38.5 kB of 37; no other line raised
// entry 172 -> 173 kB on 2026-12-22 (0.9.10): the bar's suggestions wiring (0.9.9, +0.3 kB, the module itself lazy) and the covering
// layers' atlas link on the box for a derived place (0.9.10) read 171,987 B of 172,000; 1 kB for the place colouring's and the URL layer's
// wiring, whose code is lazy
// added 2026-12-22 with 0.10.0: style 9.5 kB, the layers' styles (lib/style/: the shared style rules, the control and its stylesheet, one
// lazy root; 8.0 kB: JS 6.9, CSS 1.1). no other line raised. the entry 172.05 -> 172.63 kB: the places client 0.8.0 (+0.29 kB, its paint
// rules) and the wiring (+0.29 kB, with the Docs page's grammar). one root on purpose: a second root of the rules alone moved the client
// out of the entry (+1.2 kB)
// 0.10.3 (2026-12-22): the data layer's rules from @oceanmetrics/map/layers (map 0.7.0); no budget changed, the entry 0.29 kB smaller.
// added 2026-12-22 with 0.10.2: url 6.5 kB, a layer added from a URL (map/urlLayer.ts: the paste rules of @oceanmetrics/map 0.6.0 and
// the engine 0.4.0's ERDDAP info reader, 5.4 kB, about 1.2x); the engine's JSONP and patient fetches it shares with the grid slice
// stay on the engine line. rest JS 37 -> 40 kB: the paste form is part of the control under the map's chunk (+1.9 kB with the
// control's wiring; the time bar +0.12 kB), because a lazy root of its own, the form or the readers holding it, split the places
// client out of the entry (+1.5 kB, 174.3 kB, over); measured 38.9 kB. cmems 8.5 -> 11 kB: @oceanmetrics/map 0.6.0's product reader and daily
// layers (9.7 kB with no change here) and the products read at run time (+0.36 kB), measured 10.1 kB. the entry 172.67 -> 172.81 kB
// (the `src=` key in grammar.ts, the slice's host and grain in the place page); no entry raise
// added 2026-12-23 with 0.10.5: range, the colour scale's range (lib/range/, one lazy chunk with its stylesheet; README "Size budget")
const BUDGET = { jsEntry: 173_000, jsMap: 330_000, jsEngine: 70_000, jsRest: 40_000, css: 5_700, cssMap: 12_000, regions: 2_500, cmems: 11_000, placesUi: 3_200, cursor: 9_500, arco: 13_000, scale: 10_000, suggest: 3_000, style: 9_500, url: 6_500, range: 9_000 }   // bytes, gzip

const files = readdirSync(DIST)
const manifest = JSON.parse(readFileSync(join(DIST, '..', '.vite', 'manifest.json'), 'utf8'))
const fileOf = (k) => manifest[k].file.replace(/^assets\//, '')
const closure = (k, seen = new Set()) => { if (seen.has(k) || !manifest[k]) return seen; seen.add(k); for (const i of manifest[k].imports ?? []) closure(i, seen); return seen }
const roots = Object.keys(manifest).filter((k) => manifest[k].isEntry || manifest[k].isDynamicEntry)
const reachedBy = new Map()
for (const r of roots) for (const k of closure(r)) { const f = fileOf(k); reachedBy.set(f, [...(reachedBy.get(f) ?? []), r]) }
const cssOf = new Map()
for (const r of roots) for (const k of closure(r)) for (const c of manifest[k].css ?? []) { const f = c.replace(/^assets\//, ''); cssOf.set(f, [...(cssOf.get(f) ?? []), r]) }
const onlyFrom = (test, by = reachedBy) => (f) => { const rs = by.get(f) ?? []; return rs.length > 0 && rs.every(test) }
const isCmems = onlyFrom((r) => r.endsWith('src/lib/map/cmems.ts'))
// the map package's own modules that the tile kind shares with the map (its slot registry, 0.5.0) stay on the map line
const isMap = (f) => !isCmems(f) && onlyFrom((r) => r.endsWith('src/lib/PlacesMap.svelte') || r.endsWith('src/lib/map/cmems.ts'))(f)
const isArco = onlyFrom((r) => r.endsWith('src/lib/map/arco.ts'))
// the colour scale and the ramps as data (@oceanmetrics/map's rampDefine.js and ramps.js, Vite's chunks of the same names)
const isScale = (f) => f.startsWith('rampDefine-') || f.startsWith('ramps-') || f.startsWith('rampNumber-')
const isUrl = onlyFrom((r) => r.endsWith('src/lib/map/urlLayer.ts'))
// the colour scale's range, and since web 0.10.6 the chooser's own colour scale section (map 0.10.0's rampScaleMenu.js, which <om-ramp>
// import()s) with the words it shares with lib/range/
const isRangeRoot = (r) => r.includes('src/lib/range/') || /@oceanmetrics\/map\/dist\/rampScaleMenu\.js$/.test(r)
const isRange = onlyFrom(isRangeRoot)
const isEngine = (f) => !isArco(f) && !isUrl(f) && onlyFrom((r) => r.endsWith('src/lib/map/gridSource.ts') || r.endsWith('src/lib/map/arco.ts') || r.endsWith('src/lib/map/urlLayer.ts'))(f)
const isRegions = onlyFrom((r) => r.endsWith('src/lib/LayerRegions.svelte'))
const isPlacesUi = onlyFrom((r) => r.endsWith('src/lib/searchIndex.ts') || r.endsWith('src/lib/layerTree.ts'))
const isCursor = onlyFrom((r) => r.includes('src/lib/cursor/'))
const isSuggest = onlyFrom((r) => r.endsWith('src/lib/navSuggest.ts'))
const isStyle = onlyFrom((r) => r.includes('src/lib/style/'))
const isCog = onlyFrom((r) => /maplibre-cog-protocol|geotiff/.test(r))
const isDuck = (f) => f.startsWith('duckdb-')
const gz = (f) => gzipSync(readFileSync(join(DIST, f)), { level: 9 }).length
const all = files.filter((f) => f.endsWith('.js')).map((f) => ({ f, gz: gz(f) }))
const outside = all.filter((x) => isDuck(x.f) || isCog(x.f))
const js = all.filter((x) => !outside.includes(x))
const css = files.filter((f) => f.endsWith('.css')).map((f) => ({ f, gz: gz(f) }))
const sum = (xs) => xs.reduce((s, x) => s + x.gz, 0)
const html = readFileSync(join(DIST, '..', 'index.html'), 'utf8')
const upfront = new Set([...html.matchAll(/(?:src|href)="[^"]*\/assets\/([^"/]+\.js)"/g)].map((m) => m[1]))
if (!upfront.size) throw new Error('size budget: found no script in dist/index.html')
const isMapCss = onlyFrom((r) => r.endsWith('src/lib/PlacesMap.svelte'), cssOf)
const isRegionsCss = onlyFrom((r) => r.endsWith('src/lib/LayerRegions.svelte'), cssOf)
const isCursorCss = onlyFrom((r) => r.includes('src/lib/cursor/'), cssOf)
const isStyleCss = onlyFrom((r) => r.includes('src/lib/style/'), cssOf)
const isRangeCss = onlyFrom((r) => r.includes('src/lib/range/'), cssOf)
const rows = [
  ['entry JS', sum(js.filter((x) => upfront.has(x.f))), BUDGET.jsEntry],
  ['map JS', sum(js.filter((x) => isMap(x.f) && !upfront.has(x.f))), BUDGET.jsMap],
  ['engine JS', sum(js.filter((x) => isEngine(x.f))), BUDGET.jsEngine],
  ['rest JS', sum(js.filter((x) => !upfront.has(x.f) && !isMap(x.f) && !isEngine(x.f) && !isRegions(x.f) && !isCmems(x.f) && !isPlacesUi(x.f) && !isCursor(x.f) && !isArco(x.f) && !isScale(x.f) && !isSuggest(x.f) && !isStyle(x.f) && !isUrl(x.f) && !isRange(x.f))), BUDGET.jsRest],
  ['CSS', sum(css.filter((x) => !isMapCss(x.f) && !isRegionsCss(x.f) && !isCursorCss(x.f) && !isStyleCss(x.f) && !isRangeCss(x.f))), BUDGET.css],
  ['map CSS', sum(css.filter((x) => isMapCss(x.f))), BUDGET.cssMap],
  ['regions', sum(js.filter((x) => isRegions(x.f) && !upfront.has(x.f))) + sum(css.filter((x) => isRegionsCss(x.f))), BUDGET.regions],
  ['cmems', sum(js.filter((x) => isCmems(x.f) && !upfront.has(x.f))), BUDGET.cmems],
  ['places-ui', sum(js.filter((x) => isPlacesUi(x.f) && !upfront.has(x.f))), BUDGET.placesUi],
  ['cursor', sum(js.filter((x) => isCursor(x.f) && !upfront.has(x.f))) + sum(css.filter((x) => isCursorCss(x.f))), BUDGET.cursor],
  ['arco', sum(js.filter((x) => isArco(x.f) && !upfront.has(x.f))), BUDGET.arco],
  ['scale', sum(js.filter((x) => isScale(x.f) && !upfront.has(x.f))), BUDGET.scale],
  ['suggest', sum(js.filter((x) => isSuggest(x.f) && !upfront.has(x.f))), BUDGET.suggest],
  ['style', sum(js.filter((x) => isStyle(x.f) && !upfront.has(x.f))) + sum(css.filter((x) => isStyleCss(x.f))), BUDGET.style],
  ['url', sum(js.filter((x) => isUrl(x.f) && !upfront.has(x.f))), BUDGET.url],
  ['range', sum(js.filter((x) => isRange(x.f) && !upfront.has(x.f))) + sum(css.filter((x) => isRangeCss(x.f))), BUDGET.range],
]
let over = false
for (const [name, got, max] of rows) {
  const ok = got <= max
  over ||= !ok
  console.log(`${ok ? 'ok  ' : 'OVER'} ${name.padEnd(10)} ${(got / 1000).toFixed(1).padStart(6)} kB gzip (budget ${max / 1000} kB)${process.env.SIZE_BYTES ? ` ${got} B` : ''}`)
}
const kb = (n) => `${(n / 1000).toFixed(1)} kB`
const wasm = files.filter((f) => f.endsWith('.wasm'))
const workers = files.filter((f) => f.endsWith('.mjs'))
console.log(`     (not budgeted) DuckDB-WASM workers ${kb(sum(outside.filter((x) => isDuck(x.f))))} gzip, wasm ${wasm.map((f) => `${f.split('-').slice(0, 2).join('-')} ${kb(gz(f))}`).join(', ')} gzip; ` +
  `MapLibre worker (.mjs) ${kb(workers.reduce((s, f) => s + gz(f), 0))}; COG decoders ${kb(sum(outside.filter((x) => isCog(x.f))))} (never requested); raw wasm ${kb(wasm.reduce((s, f) => s + statSync(join(DIST, f)).size, 0))}`)
process.exit(over ? 1 : 0)

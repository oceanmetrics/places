// writes a shell per deep link into dist/ after `vite build`: the built index.html with the page's own <title>, description,
// Open Graph / Twitter tags, canonical and JSON-LD, so GitHub Pages answers 200 (not the 404.html fallback) and crawlers and chat
// link previews read something. The app mounts as usual over the shell. README "Deep links and link previews".
// the old path of a sanctuary (p/NMS:<CODE>/) and of its layer (l/places/) get the shell of the new page: an old link
// answers 200, the app opens the canonical place, and the shell's canonical is the new url (shell-lib.mjs `shellPages`).
// every place with computed metrics or statistics gets a shell too (audit PLC-05: their pages answered 404): the places of
// the metrics catalog's coverage.parquet with a value and those of erddap-places' statistics collection (shell-lib.mjs
// `computedIds`; 320 places on 2026-12-20, about 2 MB of shells). if neither can be read the build goes on with the
// sanctuaries and says so.
//   node scripts/prerender-shells.mjs [--ids=MPAINV:X,MRGID:Y] [--limit=1000] [--data=<gazetteer url>] [--indicators=<catalog url>] [--origin=https://oceanmetrics.io] [--dist=dist]
//   env: PRERENDER_IDS (more ids, comma or space separated), PRERENDER_BASE, PRERENDER_INDICATORS, PRERENDER_ORIGIN, PRERENDER_SKIP=1 (build offline, no shells)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createClient } from '@oceanmetrics/places'
import { resolveStorageHost, storageUrl } from '@oceanmetrics/catalog/storage'
import { DEFAULT_INDICATORS_BASE, loadCoverage } from '@oceanmetrics/catalog/indicators'
import {
  baseOfIndex, chooseIds, computedIds, layerDescription, layerJsonLd, layerPageTitle, layerShells, pageUrl, placeDescription, placeJsonLd, placeTitle,
  renderShell, requireSanctuaries, shellFolder, shellPages, splitIds, SITE_NAME, SITE_ORIGIN,
} from './shell-lib.mjs'

const arg = (k) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3)
if (process.env.PRERENDER_SKIP === '1') { console.log('prerender-shells: skipped (PRERENDER_SKIP=1)'); process.exit(0) }

const DIST   = resolve(arg('dist') ?? new URL('../dist', import.meta.url).pathname)
// the gazetteer as the app reads it: the storage host over https (a public read, nothing is diffed against it; the build
// runs on a GitHub runner without the publisher's credentials), VITE_OM_STORAGE choosing the host as in src/lib/storage.ts
const BASE   = arg('data') ?? process.env.PRERENDER_BASE ?? storageUrl('gazetteer/', { host: resolveStorageHost(process.env.VITE_OM_STORAGE) })
const ORIGIN = arg('origin') ?? process.env.PRERENDER_ORIGIN ?? SITE_ORIGIN
// the guard: 320 computed places and 18 sanctuaries on 2026-12-20; raised from 100 for them (PLC-05), with room to grow
const LIMIT  = Number(arg('limit') ?? process.env.PRERENDER_LIMIT ?? 1000)
const INDICATORS = arg('indicators') ?? process.env.PRERENDER_INDICATORS ?? process.env.VITE_INDICATORS_BASE ?? DEFAULT_INDICATORS_BASE
const EXTRA  = [...splitIds(arg('ids')), ...splitIds(process.env.PRERENDER_IDS)]

const html = readFileSync(join(DIST, 'index.html'), 'utf8')
const appBase = baseOfIndex(html)
if (appBase == null) throw new Error(`${DIST}/index.html: no module script under assets/; run vite build first`)
const image = pageUrl(ORIGIN, appBase, 'favicon.svg')   // the only image in web/public; an SVG preview image shows in few chat apps (README)

const write = (rel, shell) => {
  const file = join(DIST, rel, 'index.html')
  mkdirSync(join(DIST, rel), { recursive: true })
  writeFileSync(file, shell)
}

const client = createClient({ base: BASE })
const [index, layers] = await Promise.all([client.loadIndex(), client.listLayers()])
const byCollection = new Map(layers.map((l) => [l.collection, l]))
const byId = new Map()
for (const p of index) if (!byId.has(p.place_id)) byId.set(p.place_id, p)   // the first copy is the agency's own layer

// the sanctuaries under either id form (ONMS:<CODE>, NMS:<CODE>), whichever the index holds; with neither, nothing is written
requireSanctuaries([...byId.keys()], BASE)
const [coverage, stats] = await Promise.all([
  loadCoverage(INDICATORS, { columns: ['place_id', 'last_value'] }).catch((e) => { console.warn(`prerender-shells: no computed places from coverage.parquet (${e.message})`); return [] }),
  fetch(new URL('stats/collection.json', BASE)).then((r) => (r.ok ? r.json() : null)).catch(() => null),
])
const computed = computedIds(coverage, stats)
const ids = chooseIds([...byId.keys()], EXTRA, { limit: LIMIT, computed })

// each shell is the head of the page of `id`, written at p/<at>/: a place's own folder, or the old path of its page
let nPlaces = 0, nOld = 0
for (const { folder: at, id } of shellPages(ids, [...byId.keys()])) {
  const place = byId.get(id), folder = shellFolder(at), page = shellFolder(id)
  if (!place || !folder || !page) { console.warn(`prerender-shells: skipped ${at} (${place ? 'not a usable folder name' : 'not in the index'})`); continue }
  const url = pageUrl(ORIGIN, appBase, `p/${page}/`)
  write(`p/${folder}`, renderShell(html, {
    title: placeTitle(place.name), description: placeDescription(place, byCollection.get(place.collection)), url, image, jsonld: placeJsonLd(place, url),
  }))
  if (at === id) nPlaces++; else nOld++
}

let nLayers = 0
const bySlug = new Map(layers.map((l) => [l.slug, l]))
for (const { folder: at, slug } of layerShells(layers.map((l) => l.slug))) {
  const l = bySlug.get(slug), folder = shellFolder(at), page = shellFolder(slug)
  if (!l || !folder || !page) continue
  const url = pageUrl(ORIGIN, appBase, `l/${page}/`)
  write(`l/${folder}`, renderShell(html, { title: layerPageTitle(l.title), description: layerDescription(l), url, image, jsonld: layerJsonLd(l, url) }))
  if (at === slug) nLayers++; else nOld++
}

for (const [path, name, text] of [
  ['credits', 'Credits', 'The sources, licences and credits of the layers in the marine gazetteer.'],
  ['docs', 'Docs', 'How to search, cite and reuse the Ocean Metrics marine gazetteer.'],
]) {
  write(path, renderShell(html, { title: `${name} · ${SITE_NAME} marine gazetteer`, description: `${text}`, url: pageUrl(ORIGIN, appBase, `${path}/`), image }))
}

console.log(`prerender-shells: ${nPlaces} places (${computed.length} with computed metrics or statistics), ${nLayers} layers, ${nOld} old paths, credits and docs under ${DIST} (app base ${appBase}, data ${BASE})`)

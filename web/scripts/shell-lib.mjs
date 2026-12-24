// the pure parts of the link-preview shells (scripts/prerender-shells.mjs): titles, descriptions, JSON-LD, the head rewrite.
// no I/O here, so src/lib/shells.test.ts can assert them on synthetic rows. README "Deep links and link previews".
import { canonicalColl, canonicalPlaceId, LEGACY_SANCTUARIES_COLL, LEGACY_SANCTUARIES_PREFIX, SANCTUARIES_COLL, SANCTUARIES_PREFIX } from '@oceanmetrics/places/alias'
import { isSanctuaryId } from '../src/lib/sanctuaries.mjs'

export const SITE_NAME = 'Ocean Metrics'
export const SITE_ORIGIN = 'https://oceanmetrics.io'

/** text for an HTML element or a double- or single-quoted attribute. */
export const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** the tab title of a Place page; the app sets the same string once it has mounted (Place.svelte). */
export const placeTitle = (name) => `${name} · Places · ${SITE_NAME}`
/** the tab title of a layer page. */
export const layerPageTitle = (title) => `${title} · Places · ${SITE_NAME}`

const words = (s) => String(s ?? '').replace(/_/g, ' ').trim()

/** the credit without the shared "Processed by Ocean Metrics." tail: "NOAA Office of National Marine Sanctuaries". */
export function creditOf(attribution) {
  return String(attribution ?? '').replace(/\s*Processed by Ocean Metrics\.?\s*$/i, '').replace(/\.\s*$/, '').trim()
}

/** the authority to name: the layer's, else the credit's first sentence, else the index row's code (NMS). */
export function authorityName(place, layer) {
  return layer?.authority || creditOf(place?.attribution || layer?.attribution) || place?.authority || ''
}

const kmFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

/** one sentence for the description meta and the preview card: what the place is, where it is listed, who publishes it. */
export function placeDescription(place, layer) {
  const kind = words(place.place_type) || 'place'
  const article = /^[aeiou]/i.test(kind) ? 'an' : 'a'
  const where = layer?.title ? ` in ${layer.title}` : ''
  const auth = authorityName(place, layer)
  const area = place.area_km2 != null && Number.isFinite(Number(place.area_km2)) && Number(place.area_km2) > 0 ? ` (${kmFmt.format(Number(place.area_km2))} km²)` : ''
  return `${place.name} (${place.place_id}) is ${article} ${kind}${area}${where}${auth ? `, from ${auth}` : ''}. Its boundary, metrics, species and the layers that cover it, in the ${SITE_NAME} marine gazetteer.`
}

export function layerDescription(layer) {
  const auth = layer.authority || creditOf(layer.attribution)
  const n = layer.n != null ? `${kmFmt.format(layer.n)} ${words(layer.place_type) || 'place'}${layer.n === 1 ? '' : 's'}` : 'places'
  const lic = layer.license ? `, licence ${layer.license}` : ''
  return `${layer.title}: ${n}${auth ? ` from ${auth}` : ''}${lic}. Browse the layer, its credit and its data in the ${SITE_NAME} marine gazetteer.`
}

const wrapLon = (x) => (x > 180 ? x - 360 : x < -180 ? x + 360 : x)

/** schema.org GeoShape box is "south west north east" (lat lon lat lon); an unwrapped index bbox (east beyond 180) is wrapped back. */
export function geoBox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4 || bbox.some((x) => !Number.isFinite(Number(x)))) return null
  const [w, s, e, n] = bbox.map(Number)
  return `${s} ${wrapLon(w)} ${n} ${wrapLon(e)}`
}

/** JSON-LD for a place: schema.org Place with name, identifier, url and geo as a GeoShape box. */
export function placeJsonLd(place, url) {
  const box = geoBox(place.bbox)
  return {
    '@context': 'https://schema.org',
    '@type': 'Place',
    name: place.name,
    identifier: place.place_id,
    url,
    ...(box ? { geo: { '@type': 'GeoShape', box } } : {}),
  }
}

/** JSON-LD for a layer page: a schema.org Dataset. */
export function layerJsonLd(layer, url) {
  const box = geoBox(layer.bbox)
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: layer.title,
    identifier: layer.slug,
    url,
    ...(layer.license_url || layer.license ? { license: layer.license_url || layer.license } : {}),
    ...(box ? { spatialCoverage: { '@type': 'Place', geo: { '@type': 'GeoShape', box } } } : {}),
  }
}

/** JSON inside a <script>: a "<" is escaped so no name can close the element or open a comment. */
export const jsonScript = (obj) => JSON.stringify(obj).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026')

/** the page's absolute url: origin + app base ('/places/') + path ('p/NMS:CINMS/'). */
export const pageUrl = (origin, base, path) => `${origin.replace(/\/+$/, '')}/${(base + path).replace(/^\/+/, '')}`

/**
 * the built index.html with this page's head: title, description, canonical, Open Graph, Twitter card, JSON-LD.
 * throws when index.html has no <title> or description meta (the template moved).
 * @param {string} html
 * @param {{ title: string, description: string, url: string, image: string, jsonld?: object | null, type?: string }} page
 */
export function renderShell(html, { title, description, url, image, jsonld = null, type = 'website' }) {
  const titleRe = /<title>[\s\S]*?<\/title>/
  const descRe = /<meta name="description"[^>]*>/
  if (!titleRe.test(html) || !descRe.test(html)) throw new Error('index.html has no <title> or <meta name="description">: the shell template changed')
  const tags = [
    `<link rel="canonical" href="${esc(url)}" />`,
    `<meta property="og:site_name" content="${esc(SITE_NAME)} Places" />`,
    `<meta property="og:type" content="${esc(type)}" />`,
    `<meta property="og:title" content="${esc(title)}" />`,
    `<meta property="og:description" content="${esc(description)}" />`,
    `<meta property="og:url" content="${esc(url)}" />`,
    `<meta property="og:image" content="${esc(image)}" />`,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="twitter:title" content="${esc(title)}" />`,
    `<meta name="twitter:description" content="${esc(description)}" />`,
    `<meta name="twitter:image" content="${esc(image)}" />`,
    ...(jsonld ? [`<script type="application/ld+json">${jsonScript(jsonld)}</script>`] : []),
  ].map((t) => `    ${t}`).join('\n')
  // function replacers: the text holds "$&"-like sequences a string replacement would expand
  return html
    .replace(titleRe, () => `<title>${esc(title)}</title>\n${tags}`)
    .replace(descRe, () => `<meta name="description" content="${esc(description)}" />`)
}

/** the folder name of a shell under dist/p or dist/l, or null when the id cannot be one (a slash, "..", empty). */
export function shellFolder(id) {
  const s = String(id ?? '')
  return !s || s === '.' || s === '..' || /[\/\\\0]/.test(s) ? null : s
}

/** the app base ('/places/') the built index.html was made for, read from its module script. */
export function baseOfIndex(html) {
  const m = /<script[^>]*type="module"[^>]*src="([^"]*?)assets\//.exec(html)
  return m ? m[1] : null
}

/**
 * the ids to render: the sanctuaries the index holds (`ONMS:<CODE>` and the legacy `NMS:<CODE>`, each only if it is
 * there: sanctuaries.mjs; never the long ids of noaa_sanctuaries 1.x), then every place with computed metrics or
 * statistics that the index holds (`computed`: `computedIds`; audit PLC-05: such a page answered 404 on GitHub Pages),
 * then --ids / PRERENDER_IDS; a guard against a runaway list.
 */
/**
 * @param {string[]} indexIds
 * @param {string[]} extra
 * @param {{ limit?: number, computed?: string[] }} [opts]
 * @returns {string[]}
 */
export function chooseIds(indexIds, extra, { limit = 100, computed = [] } = {}) {
  const held = new Set(indexIds)
  const all = [...new Set([...indexIds.filter((i) => isSanctuaryId(i)), ...computed.filter((i) => held.has(i)), ...extra])]
  if (all.length > limit) throw new Error(`${all.length} places to render is more than --limit ${limit}: raise --limit on purpose`)
  return all
}

/**
 * the places with something computed: every place of the metrics catalog's coverage.parquet with a value
 * (`last_value`), and every place erddap-places' statistics collection lists (`erddap-places:place_id` of its
 * summaries), each once, in that order
 */
/**
 * @param {{ place_id: string, last_value: number | null }[]} [coverageRows]
 * @param {{ summaries?: Record<string, unknown[]> } | null} [statsCollection]
 * @returns {string[]}
 */
export function computedIds(coverageRows = [], statsCollection = null) {
  const fromCoverage = coverageRows.filter((r) => r.last_value != null && r.place_id).map((r) => String(r.place_id))
  const fromStats = statsCollection?.summaries?.['erddap-places:place_id'] ?? []
  return [...new Set([...fromCoverage, ...fromStats.map(String)])]
}

/**
 * the guard of a publish: the index must hold the sanctuaries, as `ONMS:<CODE>`, as `NMS:<CODE>` or as both; an index
 * with neither (a wrong --data url, a half-published catalog, only the long ids) throws, naming where it was read.
 */
export function requireSanctuaries(indexIds, base) {
  if (!indexIds.some((i) => isSanctuaryId(i))) {
    throw new Error(`no sanctuary (ONMS:<CODE> or NMS:<CODE>) in the index at ${base}: refusing to publish without the sanctuaries`)
  }
}

/**
 * the old id of a sanctuary's page, `NMS:<CODE>` for `ONMS:<CODE>`: the id links written before the one sanctuary
 * collection carry (@oceanmetrics/places' alias reads it as the new one). null for every other id, the old one included.
 * @param {string} id
 * @returns {string | null}
 */
export function legacyIdOf(id) {
  if (!isSanctuaryId(id) || !String(id).startsWith(SANCTUARIES_PREFIX)) return null
  const old = LEGACY_SANCTUARIES_PREFIX + String(id).slice(SANCTUARIES_PREFIX.length)
  return canonicalPlaceId(old) === id ? old : null
}

/**
 * the place shells to write, as { folder, id }: the shell at p/<folder>/ carries the head of the page of `id` (title,
 * description, canonical, JSON-LD). a place's own folder is its own page. the old path of a sanctuary (p/NMS:<CODE>/)
 * is a shell of its new page (ONMS:<CODE>) as soon as the index holds the new id, whether or not it still holds the
 * old one: an old link is answered 200, loads the app, and its canonical is the new page. before that the old id is
 * its own page.
 * @param {string[]} ids
 * @param {string[]} indexIds
 * @returns {{ folder: string, id: string }[]}
 */
export function shellPages(ids, indexIds) {
  const have = new Set(indexIds), /** @type {Map<string, string>} */ pages = new Map()
  for (const id of ids) {
    const now = canonicalPlaceId(id)
    pages.set(id, have.has(now) ? now : id)
    const old = legacyIdOf(id)
    if (old && have.has(id)) pages.set(old, id)
  }
  return [...pages].map(([folder, id]) => ({ folder, id }))
}

/**
 * the layer shells to write, as { folder, slug }: one per layer of the manifest, and the old slug of the sanctuaries'
 * layer (l/places/) as a shell of the new layer's page once the manifest lists the new one alone.
 * @param {string[]} slugs
 * @returns {{ folder: string, slug: string }[]}
 */
export function layerShells(slugs) {
  const out = slugs.map((slug) => ({ folder: slug, slug }))
  if (slugs.includes(SANCTUARIES_COLL) && !slugs.includes(LEGACY_SANCTUARIES_COLL) && canonicalColl(LEGACY_SANCTUARIES_COLL) === SANCTUARIES_COLL) {
    out.push({ folder: LEGACY_SANCTUARIES_COLL, slug: SANCTUARIES_COLL })
  }
  return out
}

/** "a,b c" -> ['a', 'b', 'c'] */
export const splitIds = (s) => String(s ?? '').split(/[\s,]+/).filter(Boolean)

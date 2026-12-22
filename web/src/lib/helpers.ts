// pure helpers shared by the pages (kept free of the DOM and the map so they are unit-tested)
import { isDerived, layerLabel, viaLayer, type DerivedPiece, type Layer, type PlaceFeature } from '@oceanmetrics/places'
import { store } from './storage'

export const DEFAULT_BASE = store('gazetteer/')
export const REPO_URL     = 'https://github.com/oceanmetrics/places'
export const CALCOFI_EXPLORE = 'https://calcofi.io/explore/'
export const ERDDAP_PLACES   = 'https://oceanmetrics.io/erddap-places/'

export const slash = (b: string) => (b.endsWith('/') ? b : b + '/')

/** the path prefix the site is served under: '' at the root, '/places' on GitHub Pages (vite --base). */
export const APP_BASE = (import.meta.env?.BASE_URL ?? '/').replace(/\/+$/, '')

// routes ----
export type Route =
  | { name: 'home' }
  | { name: 'place'; id: string }
  | { name: 'layer'; slug: string }
  | { name: 'credits' }
  | { name: 'docs' }
  | { name: 'notfound' }

/**
 * the in-app url (path and query) an `om-nav-search` event should route to, or null to let the bar go there itself:
 * only a url on this origin whose path is one of this app's pages is routed in-app; any other origin falls through.
 */
export function navSearchTarget(url: string, origin: string, appBase = APP_BASE): string | null {
  let u: URL
  try { u = new URL(url, origin) } catch { return null }
  if (u.origin !== origin || matchRoute(u.pathname, appBase).name === 'notfound') return null
  return u.pathname + u.search
}

/** the text of `?q=` (the bar's place search lands on the home page with it), '' when absent. */
export function queryOf(search: string): string {
  return new URLSearchParams(search).get('q') ?? ''
}

/** which page a pathname is. Place ids carry a colon (and sometimes a slash, encoded), so the rest of the path is the id. */
export function matchRoute(pathname: string, appBase = APP_BASE): Route {
  if (appBase && pathname.startsWith(appBase)) pathname = pathname.slice(appBase.length)
  const p = pathname.replace(/\/+$/, '') || '/'
  if (p === '/') return { name: 'home' }
  if (p === '/credits') return { name: 'credits' }
  if (p === '/docs') return { name: 'docs' }
  const m = /^\/([pl])\/(.+)$/.exec(p)
  if (m) {
    let v = m[2]
    try { v = decodeURIComponent(v) } catch { /* keep the raw text */ }
    return m[1] === 'p' ? { name: 'place', id: v } : { name: 'layer', slug: v }
  }
  return { name: 'notfound' }
}

/** the path of a place page; the colon is left readable. */
/** a short position label, e.g. "24.6°N 81.4°W" (an unwrapped longitude beyond 180 is wrapped back). */
export function fmtLonLat(c: [number, number] | null | undefined): string {
  if (!c) return ''
  const lon = ((c[0] + 540) % 360) - 180, lat = c[1]
  return `${Math.abs(lat).toFixed(1)}°${lat < 0 ? 'S' : 'N'} ${Math.abs(lon).toFixed(1)}°${lon < 0 ? 'W' : 'E'}`
}

export const placePath = (id: string) => '/p/' + encodeURIComponent(id).replace(/%3A/gi, ':')
/** a place's page on this site as a full url (the bar's suggestions): the app's path, `base=` kept for a staging gazetteer */
export const placeHref = (id: string, base: string, origin: string) => new URL(withBase(placePath(id), base), origin).href
export const layerPath = (slug: string) => '/l/' + encodeURIComponent(slug)

// URLs ----
export const stacRoot       = (base: string) => `${slash(base)}catalog.json`
export const layersJsonUrl  = (base: string) => `${slash(base)}index/layers.json`
export const parquetUrl     = (base: string, slug: string) => `${slash(base)}${slug}/places.parquet`
/** the collection's browsable page: storage.oceanmetrics.io renders its README as HTML there (raw README.md stays raw). */
export const collectionDir  = (base: string, slug: string) => `${slash(base)}${slug}/`
export const collectionUrl  = (base: string, slug: string) => `${slash(base)}${slug}/collection.json`

/** the page's own links live under APP_BASE and keep a `base=` override so a staging gazetteer stays selected while browsing. */
export function withBase(path: string, base: string, defaultBase = DEFAULT_BASE, appBase = APP_BASE): string {
  path = appBase + path
  if (slash(base) === slash(defaultBase)) return path
  const [p, q = ''] = path.split('?')
  const params = new URLSearchParams(q)
  params.set('base', base)
  return `${p}?${params.toString().replace(/%3A/gi, ':').replace(/%2F/gi, '/')}`
}

// theme ----
/** the effective theme: an explicit choice ('light' | 'dark') wins, else the OS preference. */
export const effectiveDark = (choice: string | null | undefined, osDark: boolean) =>
  choice === 'dark' ? true : choice === 'light' ? false : osDark

// grouping and formatting ----
/** "12 of 340 places", "3 places", "1 place" (the place search's count) */
export function countLine(shown: number, total: number): string {
  const word = `place${total === 1 ? '' : 's'}`
  return shown < total ? `${shown.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} ${word}` : `${total.toLocaleString('en-US')} ${word}`
}

/** how many more hits a "more" press shows */
export const MORE = 12

export const fmtN = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en-US'))

export function fmtDate(d: string | null | undefined): string {
  if (!d) return '–'
  return /^\d{4}-\d{2}-\d{2}/.test(d) ? d.slice(0, 10) : d
}

/** the per-collection index file of a layer (the layer page's regions, the style's place list) */
export const collectionIndexUrl = (base: string, slug: string) => `${base}index/collections/${encodeURIComponent(slug)}.parquet`

/** the layer's own colour (fill, else line, else circle), for the layer list's swatch. */
export function defaultColour(layer: Layer | undefined): string {
  const p = layer?.paint
  const c = p?.fill?.['fill-color'] ?? p?.line?.['line-color'] ?? p?.circle?.['circle-color']
  return typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c) ? c.toLowerCase() : '#e08a1e'
}

/** the authority a place_id belongs to: the text before the first colon. */
export const authorityOf = (placeId: string) => (placeId.includes(':') ? placeId.slice(0, placeId.indexOf(':')) : '')

/**
 * the layer a place belongs to. `collection` (from a getPlace feature or a search hit) is exact and wins;
 * without it, layers whose authority matches the id prefix (the collection slug is also tried), then the one
 * whose place_type matches the row's, else the first.
 */
export function layerForPlace(layers: Layer[], placeId: string, props: Record<string, unknown> = {}, collection?: string): Layer | undefined {
  if (collection) {
    const hit = layers.find((l) => l.collection === collection)
    if (hit) return hit
  }
  const auth = authorityOf(placeId).toLowerCase()
  let c = layers.filter((l) => (l.authority ?? '').toLowerCase() === auth || l.slug.toLowerCase() === auth)
  if (!c.length) return undefined
  if (c.length > 1) {
    const t = String(props.place_type ?? '')
    const same = c.filter((l) => l.place_type === t)
    if (same.length) c = same
  }
  return c[0]
}

// "use in" deep links ----
export const calcofiLink = (slug: string) => `${CALCOFI_EXPLORE}?layers=${encodeURIComponent(slug)}`
export const erddapLink  = (placeId: string) => `${ERDDAP_PLACES}#place=${placeId}`

// download ----
const sqlQuote = (s: string) => `'${s.replace(/'/g, "''")}'`

/** DuckDB SQL that reads one place from the collection parquet and writes it as GeoJSON (until a download endpoint exists). */
export function geojsonSql(url: string, placeId: string): string {
  return [
    'INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;',
    `COPY (`,
    `  SELECT * EXCLUDE (geometry, bbox), ST_GeomFromWKB(geometry) AS geometry`,
    `  FROM read_parquet(${sqlQuote(url)})`,
    `  WHERE place_id = ${sqlQuote(placeId)}`,
    `) TO ${sqlQuote(placeId.replace(/[^\w.-]+/g, '_') + '.geojson')} WITH (FORMAT GDAL, DRIVER 'GeoJSON');`,
  ].join('\n')
}

/** the read_parquet snippets for /docs, for one parquet URL. */
export const recipes = (url: string) => ({
  duckdb: `INSTALL httpfs; LOAD httpfs; INSTALL spatial; LOAD spatial;
SELECT place_id, name, status, ST_AsText(ST_GeomFromWKB(geometry)) AS wkt
FROM read_parquet('${url}')
WHERE bbox.xmin <= -117 AND bbox.xmax >= -125     -- bbox pushdown: west, east
  AND bbox.ymin <=   42 AND bbox.ymax >=   32;    --                south, north`,
  python: `import duckdb, geopandas as gpd, shapely
con = duckdb.connect(); con.sql("INSTALL httpfs; LOAD httpfs")
df = con.sql("""
  SELECT place_id, name, status, geometry
  FROM read_parquet('${url}')
  WHERE bbox.xmin <= -117 AND bbox.xmax >= -125 AND bbox.ymin <= 42 AND bbox.ymax >= 32""").df()
gdf = gpd.GeoDataFrame(df.drop(columns="geometry"), geometry=shapely.from_wkb(df["geometry"].map(bytes)), crs=4326)`,
  r: `library(DBI); library(duckdb); library(sf)
con <- dbConnect(duckdb()); dbExecute(con, "INSTALL httpfs; LOAD httpfs")
d <- dbGetQuery(con, "
  SELECT place_id, name, status, geometry
  FROM read_parquet('${url}')
  WHERE bbox.xmin <= -117 AND bbox.xmax >= -125 AND bbox.ymin <= 42 AND bbox.ymax >= 32")
x <- st_sf(d[c("place_id", "name", "status")], geometry = st_as_sfc(structure(d$geometry, class = "WKB")), crs = 4326)`,
})

/** a property value as table text (objects as JSON, empty as an en dash). */
export function fmtValue(v: unknown): string {
  if (v == null || v === '') return '–'
  if (typeof v === 'object') return JSON.stringify(v)
  return String(v)
}

// attribution html ----
const ALLOWED_TAGS = new Set(['a', 'b', 'i', 'em', 'strong', 'br', 'span', 'cite'])
const escText = (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;')
const escAttr = (s: string) => s.replace(/&(?![a-zA-Z#0-9]+;)/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * attribution_html comes from a manifest whose base URL can be overridden (`?base=`), so it is not trusted:
 * keep a handful of inline tags, links only with an http(s) href (opened in a new tab), drop every other tag
 * and every attribute.
 */
export function sanitizeHtml(html: string): string {
  return (html ?? '').split(/(<[^>]*>)/).map((seg) => {
    if (!seg.startsWith('<')) return escText(seg)
    const m = /^<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>$/.exec(seg)
    if (!m) return escText(seg)
    const [, close, name, attrs] = m, tag = name.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) return ''
    if (close) return tag === 'br' ? '' : `</${tag}>`
    if (tag !== 'a') return `<${tag}>`
    const h = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrs)
    const href = (h?.[1] ?? h?.[2] ?? '').trim()
    return /^https?:\/\//i.test(href) ? `<a href="${escAttr(href)}" target="_blank" rel="noopener noreferrer">` : '<a>'
  }).join('')
}

// derived layers (layers.json kind "derived": pieces computed from a reference collection, drawn as another layer's features) ----
// layers read in code but not offered as files (layers.json `download: false`, the Marine Regions mr_* since 2026-12-20) ----
type Downloadable = object | undefined | null   // a manifest row; `download` is not in the client's Layer type yet

/** true unless the layer's row says `download: false`: the apps read its PMTiles and parquet in code, but no page, menu or
 *  credit may link to either file (the manifest's own `pmtiles` and `parquet` URLs stay for the map and the client). */
export const offersFiles = (layer: Downloadable) => (layer as { download?: boolean } | undefined | null)?.download !== false

/** the file links a page may show for a layer: the collection parquet and the PMTiles, each null when the layer is
 *  `download: false` (or has none). the one rule every page uses, so none builds a file link of its own. */
export function fileLinks(layer: Pick<Layer, 'pmtiles' | 'collection'> | undefined, base: string): { parquet: string | null; pmtiles: string | null } {
  if (!layer || !offersFiles(layer)) return { parquet: null, pmtiles: null }
  return { parquet: parquetUrl(base, layer.collection), pmtiles: layer.pmtiles || null }
}

/** the one line that takes the place of a file link on a `download: false` layer: where the data come from, and that the
 *  files are the publisher's to give. */
export function noFileLine(layer: { source_link?: { title?: string | null } | null; title?: string } | undefined): string {
  const from = layer?.source_link?.title || layer?.title || 'the publisher'
  return `Data from ${from}; the files are available from the publisher. This site draws and reads them in code and does not offer them as downloads.`
}

/** a layer with no copy of its geometry here: a raster (reference) layer or a derived one. */
export const keepsGeometry = (layer: Pick<Layer, 'kind'> | undefined) => layer?.kind === 'raster' || layer?.kind === 'derived'

/** can the map draw the layer? every layer but a derived one whose `via` layer is missing or has no tiles of its own. */
export const drawable = (layer: Layer, layers: Layer[]) => !isDerived(layer) || !!viaLayer(layer, layers)

/** the title of the layer that draws a derived layer (its slug while that layer is not in the manifest). */
export function viaTitle(layer: Layer, layers: Layer[]): string {
  const slug = layer.display?.via ?? ''
  const via = layers.find((l) => l.slug === slug)
  return via ? layerLabel(via) : slug
}

/** one line on a derived layer: what draws it and that its geometry stays internal, or why it is not drawn. '' for any other layer. */
export function derivedLine(layer: Layer, layers: Layer[]): string {
  if (!isDerived(layer)) return ''
  const via = viaTitle(layer, layers) || 'another layer'
  return drawable(layer, layers)
    ? `Drawn by ${via}; the geometry of these places stays internal.`
    : `Not drawn: it is drawn by ${via}, which is not published yet.`
}

/**
 * a derived place on its own page, drawn as the one `via` feature it stands for (its index row's `source_id`: FAOHS:47 was
 * drawn as FAO:47 until fao_high_seas got tiles of its own, 2026-12-22): that feature's boundary under the derived place's id, name and collection, so the map highlights the
 * one area and frames it, and the picture of the map is named for the place. the rest of the derived layer is not drawn
 * (Ben 2026-12-22: the page showed every high seas area at once, none highlighted)
 */
export function derivedHighlight(via: PlaceFeature, place: { place_id: string; name?: string | null; collection: string }): PlaceFeature {
  return { ...via, id: place.place_id, collection: place.collection, properties: { ...via.properties, place_id: place.place_id, name: place.name ?? via.properties?.name ?? place.place_id } }
}

/**
 * can another app draw a place of this layer from its geometry (CalCOFI explore's `layers=`, the Atlas's boundaries)? not
 * a layer whose geometry stays internal (a derived one) or is the publisher's own tiles (a raster one): those apps would
 * open with nothing drawn. erddap-places and this site's own map are not asked: they draw it as this site does
 */
export const drawnElsewhere = (layer: Pick<Layer, 'kind'> | undefined): boolean => !!layer && !keepsGeometry(layer)

/** the line in place of the links to CalCOFI explore and the Atlas on a layer whose geometry they cannot read */
export const NOT_ELSEWHERE = 'CalCOFI explore and the Atlas draw a place from its boundary, which stays internal for this layer, so they are not offered here.'

/** the popup / pick properties of a clicked `via` feature shown as the derived place it stands for. */
export function pieceProps(piece: DerivedPiece, layer: Layer): Record<string, unknown> {
  return { name: piece.name, place_id: piece.place_id, url: piece.url, place_type: layer.place_type }
}

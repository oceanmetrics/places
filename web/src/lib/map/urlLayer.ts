// a layer added from a URL (web 0.10.2): a person pastes the address of any ERDDAP griddap dataset or any Copernicus Marine
// product (the "Add a layer from a URL" form under the map, UrlLayerForm.svelte), picks a variable and, where the data has
// one, a depth; the time bar keeps time. the query carries the layer as before (`layer=grid:<id>:<variable>` or
// `layer=cmems:<dataset>:<variable>`) and where it is read beside it (`src=`, grammar.ts): the ERDDAP server, or the product.
// the rules are `@oceanmetrics/map`'s `parseLayerUrl` (what a paste names, refused in a sentence), its `readCmemsProduct`
// (map/cmems.ts `ensureProduct`) and `@oceanmetrics/engine`'s `readErddapDataset` (the dataset's info table, with CORS or
// as JSONP, into the gazetteer's collection shape, so the grid slot slices it as one of the gazetteer's). an ERDDAP dataset
// is read from its own server with the route that answered (`UrlLayer.fetch`: the patient fetch with CORS, else JSONP; NOAA
// CoastWatch sends no CORS header), never with the gazetteer's. what is read is someone else's text: the page shows it as
// text. a lazy chunk (the `url` size line): the control under the map loads it when the query names a source or the form
// opens, the map's grid kind and the time bar when the query names an ERDDAP server. never the first load. it imports
// nothing of the first load's own modules (navSuggest.ts: a module both reach can be split out of the entry): the page hands
// its rules in (`PageRules`), and the query is written here with URLSearchParams. the form is not in this chunk: a lazy
// root holding it split the places client out of the entry (+1.5 kB, README "Size budget").
import { LAYER_URL_HINT, parseLayerUrl } from '@oceanmetrics/map'
import { jsonpFetch, patientFetch, readErddapDataset } from '@oceanmetrics/engine'
import type { ErddapLayer, toErddapLayer } from './gridLayer'
import type { LayerChoice, variableLabel } from './layerControl'

export { LAYER_URL_HINT }

/** the first load's rules this chunk uses, handed in by its caller (gridLayer.ts, layerControl.ts): never imported here */
export interface PageRules {
  toErddapLayer: typeof toErddapLayer
  isAuxVariable: (name: string) => boolean
  variableLabel: typeof variableLabel
  hostOf: (url: string) => string
}

// ---- what `src=` names ----

/** where the layer under the map is read when it is not the gazetteer's: an ERDDAP server, or a Copernicus Marine product */
export type LayerSrc = { kind: 'erddap'; base: string } | { kind: 'cmems'; product: string }

/**
 * the source of the layer under the map (`src`: as grammar.ts `parseSrc` reads it): an ERDDAP server for a `grid:` key
 * (https, or http on this computer, as `parseLayerUrl` takes it), a product for a `cmems:` key; null for anything else, and
 * the gazetteer's catalog draws the key as before (an old link has no `src=`)
 */
export function layerSrc(layer: string | null | undefined, s: string | null | undefined): LayerSrc | null {
  const m = /^(grid|cmems):([\w.-]+)/.exec(layer ?? '')
  if (!s || !m) return null
  const web = /^https?:\/\//.test(s)
  if (m[1] === 'cmems') return web ? null : { kind: 'cmems', product: s }
  if (!web) return null
  const r = parseLayerUrl(`${s}/griddap/${m[2]}.html`)
  return r.ok && r.source.kind === 'erddap' ? { kind: 'erddap', base: r.source.base } : null
}

// ---- an ERDDAP dataset read from its own server ----

/** an ERDDAP grid read at run time: the layer as the page reads the gazetteer's, how its server is asked, and its depths */
export interface UrlLayer {
  layer: ErddapLayer
  /** the server, as `src=` carries it */
  src: string
  /** every later request to that server: the patient fetch, through JSONP when the server sends no CORS header */
  fetch: typeof fetch
  cors: boolean
  /** a fourth axis between time and latitude (a depth): its name, its values as the server lists them, and which way is down */
  z: { name: string; values: number[]; unit: string | null; up: boolean } | null
  /** the dataset's licence as its server states it (text: shown as text) */
  licence: string | null
}

interface Read { collection: Record<string, unknown>; cors: boolean; fetch: typeof fetch }
type Reader = (base: string, id: string) => Promise<Read>

const patient = (fetchFn?: typeof fetch) => ((u, i) => patientFetch(String(u), i, fetchFn ? { fetchFn } : {})) as typeof fetch
// the first request plain (a server without CORS fails at once and is asked as JSONP), the rest patient on the route that answered
const readLive: Reader = async (base, id) => {
  const r = await readErddapDataset(base, id, { fetch: (u, i) => fetch(u, i), jsonp: jsonpFetch })
  return { collection: r.collection as unknown as Record<string, unknown>, cors: r.cors, fetch: r.cors ? patient() : patient(jsonpFetch) }
}

/** the read as the page uses it (`toErddapLayer`, the depth axis, the licence) */
export function toUrlLayer(src: string, id: string, read: Read, { toErddapLayer }: Pick<PageRules, 'toErddapLayer'>): UrlLayer {
  const c = read.collection
  const dims = (c['cube:dimensions'] ?? {}) as Record<string, { axis?: string; values?: unknown; unit?: string | null; positive?: string }>
  const zName = Object.keys(dims).find((k) => dims[k].axis === 'z') ?? null
  const zd = zName ? dims[zName] : null
  const values = Array.isArray(zd?.values) ? zd.values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v)) : []
  return {
    layer: toErddapLayer(id, c as never), src, fetch: read.fetch, cors: read.cors,
    z: zName && values.length ? { name: zName, values, unit: zd?.unit ?? null, up: zd?.positive === 'up' || /^(altitude|elevation)$/i.test(zName) } : null,
    licence: typeof c['erddap:license'] === 'string' ? (c['erddap:license'] as string).trim() || null : null,
  }
}

const reads = new Map<string, Promise<UrlLayer>>()

/** an ERDDAP dataset from its server, read once a page (a failure is not kept: a retry reads again); rejects with a sentence */
export function loadUrlLayer(base: string, id: string, rules: Pick<PageRules, 'toErddapLayer'>, reader: Reader = readLive): Promise<UrlLayer> {
  const key = `${base}|${id}`
  let p = reads.get(key)
  if (!p) {
    p = reader(base, id).then((r) => toUrlLayer(base, id, r, rules))
    reads.set(key, p)
    p.catch(() => reads.delete(key))
  }
  return p
}

// ---- its depth (`lvl=`, metres down, as Copernicus Marine's layers) ----

/** a level of the axis as `lvl=` says it: metres down (an altitude axis counts up, so its level is turned round) */
export const levelDepth = (z: Pick<NonNullable<UrlLayer['z']>, 'up'>, v: number): number => Math.round((z.up ? -v : v) * 100) / 100 || 0

/** the level of the axis nearest a depth asked (metres down); the one nearest the surface when none is asked */
export function levelAt(z: Pick<NonNullable<UrlLayer['z']>, 'values' | 'up'>, depth: number | null): number {
  const target = depth == null ? 0 : depth
  return z.values.reduce((b, v) => (Math.abs(levelDepth(z, v) - target) < Math.abs(levelDepth(z, b) - target) ? v : b))
}

/** the collection the slice reads, at the level of the depth asked (`erddap-places:depth`, which `toDataset` reads) */
export function atLevel(u: UrlLayer, depth: number | null): unknown {
  return u.z ? { ...(u.layer.raw as object), 'erddap-places:depth': levelAt(u.z, depth) } : u.layer.raw
}

/** a level in the depth select: "0 m (the top level)", "5 m", "120 m" */
export const levelLabel = (d: number, top: boolean): string => `${d >= 100 ? d.toFixed(0) : String(d)} m${top ? ' (the top level)' : ''}`

/** a depth select's levels from depths in metres down, top first: the value `lvl=` takes ('' for the top) and the words; none for one level */
export function depthChoices(depths: readonly number[]): { value: string; label: string }[] {
  const ds = [...new Set(depths.map((d) => Math.round(d * 100) / 100 || 0))].sort((a, b) => a - b)
  return ds.length < 2 ? [] : ds.map((d, i) => ({ value: i ? String(d) : '', label: levelLabel(d, !i) }))
}

/** the depth select's levels of an ERDDAP dataset's fourth axis */
export const levelChoices = (z: UrlLayer['z']): { value: string; label: string }[] => (z ? depthChoices(z.values.map((v) => levelDepth(z, v))) : [])

/** the select's value for the depth asked: the level drawn ('' for the top) */
export function levelValue(z: UrlLayer['z'], depth: number | null): string {
  if (!z || z.values.length < 2 || depth == null) return ''
  const d = levelDepth(z, levelAt(z, depth))
  return d === Math.min(...z.values.map((v) => levelDepth(z, v))) ? '' : String(d)
}

// ---- the choices and the words ----

/** the variables of a dataset read from a URL as the control's choices: grouped under its title and server, each carrying its source */
export function urlChoices(u: UrlLayer, { isAuxVariable, variableLabel }: Pick<PageRules, 'isAuxVariable' | 'variableLabel'>): LayerChoice[] {
  const l = u.layer, group = `${l.title} (from ${l.host})`
  return l.variables.filter((v) => !isAuxVariable(v.name)).map((v) => ({ value: `grid:${l.id}:${v.name}`, label: variableLabel(l, v), group, code: `${l.id}:${v.name}`, src: u.src }))
}

/** the line under a layer added from a URL: where it is read and that it is not ours; its licence as its provider states it */
export function urlNote(host: string, licence?: string | null): string {
  const lic = (licence ?? '').replace(/\s+/g, ' ').trim()
  return `Added from a URL: read in your browser from ${host}. Ocean Metrics does not host or check this data; its terms are its provider's${lic ? `: ${lic.length > 280 ? `${lic.slice(0, 279)}…` : lic}` : '.'}`
}

/** the query that draws a layer added from a URL: its key, its source and its depth (none: the top level), every other key kept (`t` too: the time bar keeps time) */
export function urlQuery(search: string, v: { layer: string; src: string; lvl: number | null }): string {
  const p = new URLSearchParams(search)
  p.set('layer', v.layer)
  p.set('src', v.src)
  if (v.lvl == null) p.delete('lvl'); else p.set('lvl', String(v.lvl))
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/')
  return s ? `?${s}` : ''
}

// ---- what a paste reads ----

/** what the form shows once a paste is read: an ERDDAP dataset, or a Copernicus Marine product with its layers */
export type Pasted =
  | { kind: 'erddap'; src: string; host: string; title: string; choices: LayerChoice[]; levels: { value: string; label: string }[]; preset: string | null }
  | { kind: 'cmems'; src: string; host: string; title: string; choices: (LayerChoice & { depths?: number[] })[]; preset: string | null }

/** the reading line: what is asked of whom */
export function readingLine(text: string, { hostOf }: Pick<PageRules, 'hostOf'>): string | null {
  const r = parseLayerUrl(text)
  if (!r.ok) return null
  return r.source.kind === 'erddap' ? `Reading ${r.source.datasetId} from ${hostOf(r.source.base)}…` : `Reading ${r.source.product ?? r.source.dataset} from Copernicus Marine…`
}

/** a CMEMS dataset id names no product: the sentence that asks for one */
export const NO_PRODUCT = (dataset: string) =>
  `${dataset} is a Copernicus Marine dataset; its id does not name its product. Paste the product's page or id instead (as data.marine.copernicus.eu/product/GLOBAL_MULTIYEAR_PHY_001_030).`

/**
 * read what was pasted: refused in a sentence (`parseLayerUrl`), else the dataset or product read from its server. rejects
 * with a sentence for a dataset or product that cannot be read. `cmems` is the tile chunk (map/cmems.ts), loaded by the caller
 */
export async function readPaste(text: string, rules: PageRules, cmems: () => Promise<typeof import('./cmems')>, reader: Reader = readLive): Promise<Pasted> {
  const r = parseLayerUrl(text)
  if (!r.ok) throw new Error(r.why)
  const s = r.source
  if (s.kind === 'erddap') {
    const u = await loadUrlLayer(s.base, s.datasetId, rules, reader)
    const choices = urlChoices(u, rules)
    if (!choices.length) throw new Error(`${s.datasetId} on ${u.layer.host} has no variable to draw on the map.`)
    return { kind: 'erddap', src: s.base, host: u.layer.host, title: u.layer.title, choices, levels: levelChoices(u.z), preset: choices[0].value }
  }
  const cm = await cmems()
  const product = s.product ?? (s.dataset ? cm.productOf(s.dataset) : null)
  if (!product) throw new Error(NO_PRODUCT(s.dataset ?? text.trim()))
  const read = await cm.ensureProduct(product)
  const depthsOf = new Map(read.variables.map((v) => [`cmems:${v.dataset}:${v.variable}`, v.depths ?? []]))
  const choices = cm.productMenu(read).map((c) => ({ ...c, depths: depthsOf.get(c.value) ?? [] }))
  const want = s.dataset ? choices.find((c) => c.value === `cmems:${s.dataset}:${s.variable ?? ''}`) ?? choices.find((c) => c.value.startsWith(`cmems:${s.dataset}:`)) : null
  return { kind: 'cmems', src: product, host: 'Copernicus Marine', title: read.product.title, choices, preset: (want ?? choices[0])?.value ?? null }
}

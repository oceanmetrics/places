// the colour scale's range under the place map (web 0.10.5): what the colours of a grid layer stretch over, chosen in the
// colour bar's own chooser since web 0.10.6 (`<om-ramp>`, map 0.10.0; state.ts hands it what is read here) and carried in the link as `scale=` (`day` or none, `place`, `dataset`, `<min>:<max>`). the
// rules and words are `@oceanmetrics/map/scale`'s (map 0.8.0: the modes, the link value, the domain, what a statistics file and
// an ERDDAP info table give, the picker's and the legend's words, the custom check), shared with the Dashboards Map and the
// Atlas; this module reads what they are handed, once a page: the place's whole record from its file of the published
// statistics (the Item the time bar reads, statsItem.ts `findItem`; then only the parquet's footer by a range request, whose
// column statistics hold each column's lowest and highest value; the columns themselves only for a file written without
// them), and the dataset's range from its ERDDAP's info table (on the route a layer added from a URL answered on). a lazy
// chunk of its own (the `range` size line): the map loads it when the link names a scale, the control under the map with
// state.ts; never the first load.
import { asyncBufferFromUrl, parquetMetadataAsync, parquetReadObjects } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import {
  domainFor, erddapDatasetRange, footerExtremes, isUnavailable, parseScale, placeRange, RECORD_COLUMNS, rowExtremes, SCALE_PARAM, SCALE_WHY,
  type DatasetRange, type PlaceRange, type ScaleRead,
} from '@oceanmetrics/map/scale'
import { gridKeyParts, stepKind, toErddapLayer, unitLabel, type ErddapLayer } from '@oceanmetrics/map/layers'
import { loadErddapLayer } from '../map/erddapLayers'
import { findItem, recordUrl, STATS } from '../statsItem'

export {
  checkCustom, customPrefill, formatScale, isUnavailable, outsideLine, parseScale, providerRange, rangeText, SCALE_MODES, SCALE_PARAM, SCALE_TITLE, SCALE_WHY,
  scaleLabel, scaleLine, scaleOptions, scaleWithin, TILE_SCALE_MODES,
} from '@oceanmetrics/map/scale'
export type { DatasetRange, PlaceRange, ScaleChoice, ScaleContext, ScaleMode, ScaleOption, ScaleRead } from '@oceanmetrics/map/scale'

// ---- the link ----

/** the query with the scale set (null or '' drops it: this day's own range, the default), its `:` left readable */
export function withScale(search: string, value: string | null): string {
  const p = new URLSearchParams(search)
  if (value) p.set(SCALE_PARAM, value); else p.delete(SCALE_PARAM)
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/')
  return s ? '?' + s : ''
}

// ---- the layer ----

/** the layer under the map as the scale needs it: its dataset and variable, its server and how to ask it, its grain and unit */
export interface ScaleLayer {
  dataset: string
  variable: string
  /** the ERDDAP that serves it ('' when its entry names none) */
  baseUrl: string
  /** the variable's unit as the dataset states it (it decides a kelvin conversion) and as the legend says it */
  unit: string | null
  units: string | null
  grain: 'day' | 'month'
  /** a layer added from a URL (`src=`): no statistics are published for it */
  fromUrl: boolean
  /** the route its server answered on (a layer added from a URL may be read as JSONP) */
  fetch: typeof fetch
}

/** the layer of a `grid:` key, from the gazetteer's catalog or, with `src=`, from its own server (both read once a page) */
export async function scaleLayer(key: string, src: string | null): Promise<ScaleLayer | null> {
  const parts = gridKeyParts(key)
  if (!parts) return null
  let layer: ErddapLayer, route: typeof fetch = (u, i) => fetch(u, i)
  const fromUrl = !!src && /^https?:/.test(src)
  if (fromUrl) {
    const u = await import('../map/urlLayer').then((m) => m.loadUrlLayer(src!, parts.id, { toErddapLayer }))
    layer = u.layer
    route = u.fetch
  } else layer = await loadErddapLayer(parts.id)
  const name = parts.variable ?? layer.variables[0]?.name
  const v = layer.variables.find((x) => x.name === name)
  if (!name || !v) return null
  return { dataset: parts.id, variable: name, baseUrl: layer.baseUrl, unit: v.unit, units: unitLabel(v.unit), grain: stepKind(layer.step), fromUrl, fetch: route }
}

// ---- the place's whole record ----

/** the footer read first: a statistics file's metadata is about 1.5 kB (13 columns, one row group) */
const FOOTER_BYTES = 16_384

/** the place's range, with the place's name as its record's Item gives it (null when the Item's title does not say it) */
export type PlaceRead = PlaceRange & { name: string | null }

/**
 * the place's name as its statistics Item states it: om-extract titles an Item "<place name> — <variable> (<dataset>)", so
 * the name is the title without that ending; null for any other title
 */
export function itemPlaceName(title: unknown, dataset: string, variable: string): string | null {
  const end = ` \u2014 ${variable} (${dataset})`
  return typeof title === 'string' && title.endsWith(end) && title.length > end.length ? title.slice(0, -end.length).trim() || null : null
}

const places = new Map<string, Promise<ScaleRead<PlaceRead>>>()

/**
 * the place's range over the layer's whole record, from its published statistics (the place's own id, else its earlier one);
 * a reason when there are none (a layer added from a URL, none published, shares by class) or they hold no range. read once a
 * page; a failure to answer is not kept, so a later ask reads again
 */
export function placeRangeFor(l: Pick<ScaleLayer, 'dataset' | 'variable' | 'fromUrl'>, placeId: string, fetchFn: typeof fetch = fetch, root = STATS): Promise<ScaleRead<PlaceRead>> {
  if (l.fromUrl) return Promise.resolve({ why: SCALE_WHY.url })
  const key = `${l.dataset}|${l.variable}|${placeId}`
  let p = places.get(key)
  if (!p) {
    p = readPlaceRange(l.dataset, l.variable, placeId, fetchFn, root).catch(() => {
      places.delete(key)
      return { why: SCALE_WHY.statsFailed }
    })
    places.set(key, p)
  }
  return p
}

async function readPlaceRange(dataset: string, variable: string, placeId: string, fetchFn: typeof fetch, root: string): Promise<ScaleRead<PlaceRead>> {
  const found = await findItem(dataset, variable, placeId, fetchFn, root)
  if (!found) return { why: SCALE_WHY.noStats }
  if (found.item.properties?.['erddap-places:categorical']) return { why: SCALE_WHY.categorical }
  const url = recordUrl(root, found.url, found.item)
  const size = Number(found.item.assets?.data?.['file:size'])
  const file = await asyncBufferFromUrl({ url, byteLength: size > 0 ? size : undefined, fetch: fetchFn })
  const md = await parquetMetadataAsync(file, { initialFetchSize: FOOTER_BYTES })
  let got = footerExtremes(md)
  if (!placeRange(got) || !got.first) {
    // a file written without column statistics: its columns read (only those it holds)
    const have = new Set(md.schema.map((c) => c.name))
    const columns = ['date', ...RECORD_COLUMNS].filter((c) => have.has(c))
    const rows = await parquetReadObjects({ file, metadata: md, columns, compressors })
    got = rowExtremes(rows as Record<string, unknown>[], RECORD_COLUMNS)
  }
  const r = placeRange(got)
  return r ? { ...r, name: itemPlaceName(found.item.properties?.title, dataset, variable) } : { why: SCALE_WHY.noRecordRange }
}

// ---- the whole dataset ----

const datasets = new Map<string, Promise<ScaleRead<DatasetRange>>>()

/** the dataset's range of the variable as its ERDDAP states it (`info/<dataset>/index.json`), in the units drawn; read once a page */
export function datasetRangeFor(l: Pick<ScaleLayer, 'dataset' | 'variable' | 'baseUrl' | 'unit' | 'fetch'>): Promise<ScaleRead<DatasetRange>> {
  if (!l.baseUrl) return Promise.resolve({ why: SCALE_WHY.datasetFailed })
  const key = `${l.baseUrl}|${l.dataset}|${l.variable}`
  let p = datasets.get(key)
  if (!p) {
    p = (async () => {
      const r = await l.fetch(`${l.baseUrl.replace(/\/+$/, '')}/info/${l.dataset}/index.json`)
      if (!r.ok) throw new Error(`HTTP ${r.status}`)
      return erddapDatasetRange(await r.json(), l.variable, l.unit) ?? { why: SCALE_WHY.noDatasetRange }
    })().catch(() => {
      datasets.delete(key)
      return { why: SCALE_WHY.datasetFailed }
    })
    datasets.set(key, p)
  }
  return p
}

// ---- the domain the map draws ----

/**
 * the colour domain the link's scale holds the layer to, for the map's grid slot (`gridSlot`'s `domain`): null for this day's
 * own range (and while a fixed mode's range cannot be had: the slot then takes its slice's own, and the legend says why)
 */
export async function domainFrom(raw: string | null, key: string, src: string | null, placeId: string): Promise<[number, number] | null> {
  const choice = parseScale(raw)
  if (choice.mode === 'day') return null
  if (choice.mode === 'custom') return domainFor('custom', { custom: choice.custom })
  const l = await scaleLayer(key, src)
  if (!l) return null
  const r = choice.mode === 'place' ? await placeRangeFor(l, placeId) : await datasetRangeFor(l)
  if (!r || isUnavailable(r)) return null
  return domainFor(choice.mode, choice.mode === 'place' ? { place: r } : { dataset: r })
}

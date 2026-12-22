// the rules of the control under the place map (LayerUnder.svelte, loaded once a polygon place is shown, so none of
// this is in the page's first load): the "Layer under the map" choices, what the period control shows, the legend
// line, and where the data is. plain functions; the catalog entry, the period's words and the step's are gridLayer.ts.
import { parseLayerParam } from '../grammar'
import { DEFAULT_LAYER } from '../thenNow'
import { boxesMeet, type Box } from '../layers'
import { capital, GAZETTEER_STAC, hostOf, isAuxVariable, periodLabel, periodOf, saysDatasetMissing, stepDate, stepLabel, type ErddapLayer, type GridVariable, type StepPick } from './gridLayer'

// ---- the picker ----

export interface LayerChoice {
  value: string; label: string; group?: string; /** the code behind the words (`dataset:variable`), for a tooltip */ code?: string
  /** where a layer added from a URL is read (`src=`: its ERDDAP server or Copernicus Marine product; web 0.10.2) */
  src?: string
}

/**
 * what the picker knows of the place: its box, the variables the metrics catalog has rows for here but no value, and where
 * each measured variable has data (`gridBands`); both keyed `grid:<dataset>:<variable>`
 */
export interface PlaceFit { box: Box | null; noData?: ReadonlySet<string>; bands?: GridBands | null }

// ---- where each variable has data ----

/** the latitude bands of each measured variable (`index/grid_extents.json`, gazetteer/grid_extent.py), by `grid:<dataset>:<variable>` */
export type GridBands = Map<string, Box[]>   // also `grid:<dataset>` (no bands) for a dataset its server does not hold

const isBox = (b: unknown): b is Box => Array.isArray(b) && b.length === 4 && b.every((x) => typeof x === 'number' && Number.isFinite(x))

/** ERDDAP's answer for a dataset it does not hold */
const UNKNOWN_DATASET = /Currently unknown datasetID/

/**
 * the bands of `index/grid_extents.json` (`grids.<dataset>.variables.<variable>.bands`, [west, south, east, north] boxes):
 * only a variable whose bands are all boxes is taken, so a grid its builder could not read (no variables) or a variable it
 * did not measure is offered as before. A grid whose server answered that it does not hold the dataset (ERDDAP's 404
 * "Currently unknown datasetID", `error`) is keyed `grid:<dataset>` with no bands: it is not offered anywhere until a later
 * build reads it again (2026-12-21: ten CMEMS grids USF took down). Any other error (a timeout, a certificate) is not that.
 * null when the document is not that file
 */
export function gridBands(doc: unknown): GridBands | null {
  const grids = (doc as { grids?: unknown } | null)?.grids
  if (!grids || typeof grids !== 'object') return null
  const out: GridBands = new Map()
  for (const [id, g] of Object.entries(grids as Record<string, { error?: unknown; variables?: Record<string, { bands?: unknown }> } | null>)) {
    if (typeof g?.error === 'string' && UNKNOWN_DATASET.test(g.error)) out.set(`grid:${id}`, [])
    for (const [v, e] of Object.entries(g?.variables ?? {})) if (Array.isArray(e?.bands) && e.bands.every(isBox)) out.set(`grid:${id}:${v}`, e.bands)
  }
  return out
}

/** `index/grid_extents.json` read as `gridBands`; null when it is not published or cannot be read (the picker is then as before) */
export const readGridBands = (fetchFn: typeof fetch = fetch, url = `${GAZETTEER_STAC}index/grid_extents.json`): Promise<GridBands | null> =>
  fetchFn(url).then((r) => (r.ok ? r.json() : null)).then(gridBands).catch(() => null)

let bandsOnce: Promise<GridBands | null> | undefined
/** `readGridBands`, once a page */
export const loadGridBands = () => (bandsOnce ??= readGridBands())

/**
 * a variable in words (audit PLC-11): its description, capitalised (as the publisher wrote it: `PH` for `ph`); a variable
 * with no description, or one that is its code exactly (`siconc`), is named by its dataset's title when it is the dataset's
 * one field, else by its code and unit
 */
export function variableLabel(l: Pick<ErddapLayer, 'title' | 'variables'>, v: Pick<GridVariable, 'name' | 'description' | 'unit'>): string {
  const d = (v.description ?? '').trim()
  if (d && d !== v.name) return capital(d)
  const fields = l.variables.filter((x) => !isAuxVariable(x.name))
  if (fields.length === 1) return capital(l.title.replace(/^.*?\s[—-]\s/, '').replace(/\s*\(.*\)\s*$/, '')) || l.title
  return v.unit ? `${v.name} (${v.unit})` : v.name
}

/**
 * whether a layer can have data at the place (row "Layers that fit the place"): the dataset's own extent meets the place's
 * box, and so does the variable's when the collection states one, and one of the variable's measured bands when
 * `grid_extents.json` has them (PLC-11: sea ice is not offered at the Florida Keys); and the metrics catalog does not say
 * the place has no value of it. a place with no box keeps every layer
 */
export function fits(l: Pick<ErddapLayer, 'id' | 'bbox'>, v: Pick<GridVariable, 'name' | 'bbox'>, fit: PlaceFit | null | undefined): boolean {
  if (!fit) return true
  const key = `grid:${l.id}:${v.name}`, box = fit.box, bands = fit.bands?.get(key)
  if (fit.noData?.has(key) || fit.bands?.has(`grid:${l.id}`)) return false
  if (!box) return true
  if (l.bbox && !boxesMeet(box, l.bbox)) return false
  if (bands && !bands.some((b) => boxesMeet(box, b))) return false
  return !v.bbox || boxesMeet(box, v.bbox)
}

/**
 * "Layer under the map": none, then one entry per variable of each gridded ERDDAP collection (tabledap stations are not a
 * grid), named in words (`variableLabel`; the code is the entry's `code`), the collections by title; with `fit`, only the
 * layers that can have data at the place (`fits`). a layer the link names that is not among them comes right after none
 */
export function layerChoices(layers: readonly ErddapLayer[], current: string | null, fit?: PlaceFit | null): LayerChoice[] {
  const out: LayerChoice[] = [{ value: '', label: 'None' }]
  const grids = layers.filter((l) => l.protocol === 'griddap').sort((a, b) => a.title.localeCompare(b.title))
  const listed: LayerChoice[] = []
  for (const l of grids) {
    for (const v of l.variables) {
      if (isAuxVariable(v.name) || !fits(l, v, fit)) continue
      listed.push({ value: `grid:${l.id}:${v.name}`, label: variableLabel(l, v), group: l.title, code: `${l.id}:${v.name}` })
    }
  }
  const cur = parseLayerParam(current)
  if (cur && !listed.some((c) => c.value === cur)) {
    const [, id, name] = /^grid:([^:]+):?(.*)$/.exec(cur) ?? []
    const l = layers.find((x) => x.id === id), v = l?.variables.find((x) => x.name === name)
    out.push({ value: cur, label: l && v ? variableLabel(l, v) : cur.replace(/^grid:/, ''), group: l ? l.title : 'From the link', code: cur.replace(/^grid:/, '') })
  }
  return [...out, ...listed]
}

/** how many gridded variables the place's fit leaves out ("7 layers whose data cannot reach this place are not offered") */
export function hiddenCount(layers: readonly ErddapLayer[], fit: PlaceFit | null | undefined): number {
  let n = 0
  for (const l of layers) if (l.protocol === 'griddap') for (const v of l.variables) if (!isAuxVariable(v.name) && !fits(l, v, fit)) n++
  return n
}

/** the variables the metrics catalog has rows for at the place, all without a value (`erddap:<dataset>:<variable>:<stat>` ids) */
export function noDataLayers(rows: readonly { place_id: string; indicator: string; last_value: number | null }[], placeId: string): Set<string> {
  const seen = new Map<string, boolean>()
  for (const r of rows) {
    if (r.place_id !== placeId) continue
    const m = /^erddap:([^:]+):([^:]+):/.exec(r.indicator)
    if (!m) continue
    const k = `grid:${m[1]}:${m[2]}`
    seen.set(k, (seen.get(k) ?? false) || r.last_value != null)
  }
  return new Set([...seen].filter(([, has]) => !has).map(([k]) => k))
}

// ---- the period control ----

/**
 * what the period control shows: the period asked (`t`), else the step drawn, else the record's last step; a month
 * ("2026-11") on a monthly layer, a day on any other. '' when none is known yet
 */
export function controlValue(t: string | null, drawn: string | null, last: string | null, kind: 'month' | 'day'): string {
  const v = t ?? drawn ?? last
  if (!v) return ''
  if (kind === 'month') return /^\d{4}$/.test(v) ? `${v}-01` : v.slice(0, 7)
  return t ? (stepDate(t) ?? '') : v.slice(0, 10)
}

/**
 * "at <when>" of the legend line: the step drawn when known, "(the latest)" when no period was asked, and a period
 * without a step said so. before the step is known (the time axis is being read) it is the period asked, so a new
 * date does not read as the one still drawn; null when none was asked
 */
export function atLabel(t: string | null, step: StepPick | null, kind: 'month' | 'day'): string | null {
  if (!step) return t ? stepLabel(t, kind) : null
  const drawn = stepLabel(step.day, kind)
  if (!t) return `${drawn} (the latest)`
  return step.inPeriod ? drawn : `${drawn}, the nearest step (none in ${periodLabel(periodOf(t, kind) ?? t)})`
}

// ---- where the data is ----

export interface SourceLink { label: string; href: string }

/**
 * where a layer's data can be seen and got: the dataset's own page on the ERDDAP that serves it, the producer's page of
 * the product (`about`), and the ERDDAP it is copied from when that is another server (`via`)
 */
export function sourceLinks(l: Pick<ErddapLayer, 'id' | 'protocol' | 'baseUrl' | 'host' | 'links' | 'producers'>): SourceLink[] {
  const out: SourceLink[] = []
  if (l.baseUrl) out.push({ label: `${l.id} on ERDDAP at ${l.host}`, href: `${l.baseUrl}/${l.protocol === 'tabledap' ? 'tabledap' : 'griddap'}/${l.id}.html` })
  const about = l.links.find((x) => x.rel === 'about')
  if (about) out.push({ label: `${about.title ?? 'the product'}${l.producers[0] ? ` at ${l.producers[0]}` : ''}`, href: about.href })
  const via = l.links.find((x) => x.rel === 'via' && hostOf(x.href) !== l.host)
  if (via) out.push({ label: `its source, ERDDAP at ${hostOf(via.href)}`, href: via.href })
  return out
}

// ---- the legend line ----

const num = (v: number) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(2))

/** what the line reads of the slot's legend (`@oceanmetrics/map` LegendSpec) */
export interface LegendLike {
  title: string
  t: string | null
  via: string
  problem: string | null
  units?: string | null
  ramp?: { min: number; max: number } | null
  classes?: unknown[] | null
}

/**
 * "Layer: <title> at <period> · <via>", then its range ("12.3 to 30.1 °C") once the slice is in, "loading the slice…"
 * until then, and "· <problem>" when something went wrong. `when` is the step drawn as `atLabel` says it; without it
 * the period asked stands in. `loading` is a slice on its way (the map keeps the last one drawn until it is in): the
 * range on the map is then the step before's, so the line does not put it beside the new step's date
 */
export function legendLine(l: LegendLike, when?: string | null, loading = false): string {
  const at = when ?? (l.t ? periodLabel(l.t) : 'the latest time')
  const range = l.ramp && !loading ? ` · ${num(l.ramp.min)} to ${num(l.ramp.max)}${l.units ? ` ${l.units}` : ''}` : ''
  const state = l.problem ? ` · ${l.problem}` : !loading && (l.ramp || l.classes?.length) ? '' : ' · loading the slice…'
  return `Layer: ${l.title} at ${at} · ${l.via}${range}${state}`
}

// ---- another layer when the default's server does not hold it ----

/** the layer offered in the default's place: Coral Reef Watch SST, daily at 5 km, read from another server than MUR's */
export const FALLBACK_LAYER = 'grid:dhw_5km:CRW_SST'
export const FALLBACK_LABEL = 'Show Coral Reef Watch SST instead'

/**
 * the other layer to offer under a failed one: only for the one-click default (thenNow.ts `DEFAULT_LAYER`), only when its
 * server says it does not hold the dataset (the mirror's pointer to MUR drops out for hours, and the page's first button
 * was then a dead end), and only when the catalog lists the other one. the same rule as the indicators Map's
 */
export function fallbackLayer(layer: string | null | undefined, problem: string | null | undefined, layers: readonly Pick<ErddapLayer, 'id'>[]): string | null {
  if (layer !== DEFAULT_LAYER || !saysDatasetMissing(problem)) return null
  return layers.some((l) => FALLBACK_LAYER.startsWith(`grid:${l.id}:`)) ? FALLBACK_LAYER : null
}

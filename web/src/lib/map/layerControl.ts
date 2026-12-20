// the rules of the control under the place map (LayerUnder.svelte, loaded once a polygon place is shown, so none of
// this is in the page's first load): the "Layer under the map" choices, what the period control shows, the legend
// line, and where the data is. plain functions; the catalog entry, the period's words and the step's are gridLayer.ts.
import { parseLayerParam } from '../grammar'
import { DEFAULT_LAYER } from '../thenNow'
import { capital, hostOf, isAuxVariable, periodLabel, periodOf, saysDatasetMissing, stepDate, stepLabel, type ErddapLayer, type StepPick } from './gridLayer'

// ---- the picker ----

export interface LayerChoice { value: string; label: string; group?: string }

/**
 * "Layer under the map": none, then one entry per variable of each gridded ERDDAP collection (tabledap stations are not a
 * grid), the collections by title; a layer the link names that is not among them comes right after none
 */
export function layerChoices(layers: readonly ErddapLayer[], current: string | null): LayerChoice[] {
  const out: LayerChoice[] = [{ value: '', label: 'None' }]
  const grids = layers.filter((l) => l.protocol === 'griddap').sort((a, b) => a.title.localeCompare(b.title))
  const listed: LayerChoice[] = []
  for (const l of grids) {
    for (const v of l.variables) {
      if (isAuxVariable(v.name)) continue
      listed.push({ value: `grid:${l.id}:${v.name}`, label: `${capital(v.description || v.name)} (${v.name})`, group: l.title })
    }
  }
  const cur = parseLayerParam(current)
  if (cur && !listed.some((c) => c.value === cur)) out.push({ value: cur, label: cur.replace(/^grid:/, ''), group: 'From the link' })
  return [...out, ...listed]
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

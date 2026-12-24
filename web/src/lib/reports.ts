// the Reports section and the values download of the place page, their rules in plain functions (tested on the
// indicators fixtures): which report presets of the indicators app include the place, the SanctuaryWatch bundle of a
// sanctuary (built by the indicators app's Report view: Export, "SanctuaryWatch bundle (zip)"), the values files of the
// place's indicators, and the summary line of the Indicators section from `rollups`.
import { INDICATORS_APP, periodOf, rollups, valuesUrl } from '@oceanmetrics/catalog/indicators'
import type { CoverageRow, IndicatorsManifest, Rollup } from '@oceanmetrics/catalog/indicators'
import { SANCTUARIES_COLL, sameColl } from '@oceanmetrics/places/alias'
import { isSanctuaryId } from './sanctuaries.mjs'

/**
 * the values collection of the indicators app's default selection, the sanctuaries (`coll:noaa_sanctuaries`). values
 * still written under the legacy slug are the same selection (one collection under two slugs: `sameColl`)
 */
export const DEFAULT_SELECTION_COLL = SANCTUARIES_COLL

const enc = (s: string) => encodeURIComponent(s).replace(/%3A/gi, ':')

/** the indicators app's Report view over a selection (`pi=`, the indicators viewer's hash; none = the default selection) */
export const reportHref = (pi: string | null, app = INDICATORS_APP) => `${app}#view=report${pi ? `&pi=${enc(pi)}` : ''}`

export interface ReportPreset { title: string; note: string; href: string }

/**
 * the report presets that include the place: the place alone (whenever the catalog computed it), the default selection when
 * its values are in the sanctuaries' collection (`noaa_sanctuaries`, or its legacy slug), and each manifest place set whose groups
 * hold one of the place's gazetteer collections (`political`: mr_eez and fao_high_seas)
 */
export function reportPresets(placeId: string, name: string, rows: readonly Pick<CoverageRow, 'place_id' | 'coll'>[],
  manifest: Pick<IndicatorsManifest, 'place_sets'>, placeColls: readonly string[], app = INDICATORS_APP): ReportPreset[] {
  const mine = rows.filter((r) => r.place_id === placeId)
  if (!mine.length) return []
  const out: ReportPreset[] = [{ title: `${name} alone`, note: 'every metric of this place, as cards', href: reportHref(placeId, app) }]
  if (mine.some((r) => sameColl(r.coll, DEFAULT_SELECTION_COLL))) {
    out.push({ title: 'The sanctuaries', note: 'the Dashboards app\'s default selection, which holds this place', href: reportHref(null, app) })
  }
  for (const s of manifest.place_sets ?? []) {
    if (s.groups.some((g) => placeColls.includes(g))) out.push({ title: s.title, note: s.note ?? `the set ${s.id}`, href: reportHref(`set:${s.id}`, app) })
  }
  return out
}

/**
 * a sanctuary (`ONMS:<CODE>`, or the legacy `NMS:<CODE>`: sanctuaries.mjs) has a SanctuaryWatch bundle: the Report view of
 * the place builds it (Export, "SanctuaryWatch bundle (zip)"), under the id the page is on
 */
export const swBundleHref = (placeId: string, app = INDICATORS_APP): string | null => (isSanctuaryId(placeId) ? reportHref(placeId, app) : null)

// ---- the values files ----

export interface ValuesFile { indicator: string; coll: string; url: string }

/** the values parquet of each indicator the place has rows for, once each, in the order of the rows; one without a file is left out */
export function valuesFiles(rows: readonly Pick<CoverageRow, 'place_id' | 'coll' | 'indicator'>[], manifest: Pick<IndicatorsManifest, 'indicators'>,
  placeId: string, base: string): ValuesFile[] {
  const seen = new Set<string>()
  const out: ValuesFile[] = []
  for (const r of rows) {
    if (r.place_id !== placeId) continue
    const k = `${r.indicator}\u0001${r.coll}`
    if (seen.has(k)) continue
    seen.add(k)
    const ind = manifest.indicators.find((i) => i.id === r.indicator)
    const url = ind ? valuesUrl(base, ind, r.coll) : null
    if (url) out.push({ indicator: r.indicator, coll: r.coll, url })
  }
  return out
}

// ---- how far the data go (audit PLC-04) ----

type TimedRow = Pick<CoverageRow, 'place_id' | 'indicator' | 'time_grain' | 'last_time' | 'last_value'>

/**
 * the last day a row's period covers: a year runs to 31 Dec, a month to its last day, a decade to the end of its tenth year;
 * a day (or any finer grain) is its own day; 'all' and a row without a value or a time cover none. the roll-up of
 * @oceanmetrics/catalog orders periods by their first day, so a year (2025-01-01) read as older than its own February
 * (the summary said "latest 2025-02" on a place whose data ran to 2026-11): this orders them by their last day
 */
export function periodEnd(r: Pick<TimedRow, 'time_grain' | 'last_time' | 'last_value'>): string | null {
  if (r.last_value == null || !r.last_time || r.time_grain === 'all') return null
  const [y, m = '01', d = '01'] = r.last_time.slice(0, 10).split('-')
  const yr = Number(y)
  if (!Number.isFinite(yr)) return null
  const last = (yy: number, mm: number) => new Date(Date.UTC(yy, mm, 0)).getUTCDate()
  switch (r.time_grain) {
    case 'year': return `${y}-12-31`
    case 'decade': return `${String(yr + 9).padStart(4, '0')}-12-31`
    case 'month': return `${y}-${m}-${String(last(yr, Number(m))).padStart(2, '0')}`
    default: return `${y}-${m}-${d}`
  }
}

/** the newest period of some rows, as the cards say a period ("2026-11", "2025"): the row whose period ends last, the finer grain on a tie */
export function newestPeriod(rows: readonly TimedRow[]): string | null {
  let best: TimedRow | null = null, bestEnd = ''
  for (const r of rows) {
    const e = periodEnd(r)
    if (e && (e > bestEnd || (e === bestEnd && best && grainRank(r.time_grain) < grainRank(best.time_grain)))) { best = r; bestEnd = e }
  }
  return best ? periodOf(best as CoverageRow) : null
}
const GRAINS = ['day', 'week', 'month', 'season', 'year', 'decade']
const grainRank = (g: string) => { const i = GRAINS.indexOf(g); return i < 0 ? GRAINS.length : i }

/** each metric's "data through" period for one place: the newest over all its grains (a yearly card whose months run on says the month) */
export function dataThrough(rows: readonly TimedRow[], placeId: string): Map<string, string> {
  const by = new Map<string, TimedRow[]>()
  for (const r of rows) if (r.place_id === placeId) by.set(r.indicator, [...(by.get(r.indicator) ?? []), r])
  const out = new Map<string, string>()
  for (const [ind, rs] of by) { const p = newestPeriod(rs); if (p) out.set(ind, p) }
  return out
}

// ---- the metrics as rows grouped by section (IND-10) ----

export interface Section<C> { id: string; title: string; cards: C[] }

/** the cards grouped by their series (the manifest's `series`, titled `seriesTitle`), sections in the order their first card comes, one "Other metrics" for cards of no series */
export function sectionsOf<C extends { series?: string | null; seriesTitle?: string | null }>(cards: readonly C[]): Section<C>[] {
  const out = new Map<string, Section<C>>()
  for (const c of cards) {
    const id = c.series || '', title = c.seriesTitle || c.series || 'Other metrics'
    if (!out.has(id)) out.set(id, { id, title, cards: [] })
    out.get(id)!.cards.push(c)
  }
  const list = [...out.values()]
  return [...list.filter((s) => s.id), ...list.filter((s) => !s.id)]
}

// ---- the summary line ----

/** "44 metrics with a value: 3 above, 20 within, 5 below its own record, 16 without a status; data through 2026-11." */
export function summaryLine(r: Pick<Rollup, 'above' | 'within' | 'below' | 'none' | 'nodata' | 'cells'> | null | undefined, newest?: string | null): string | null {
  if (!r) return null
  const n = r.cells - r.nodata
  if (n <= 0) return null
  const st = [`${r.above} above`, `${r.within} within`, `${r.below} below`].join(', ')
  return `${n} ${n === 1 ? 'metric' : 'metrics'} with a value: ${st} the place's own record${r.none ? `, ${r.none} without a status` : ''}${newest ? `; the newest data are of ${newest}` : ''}.`
}

/** the place's roll-up (one place of `rollups`) */
export const placeRollup = (rows: CoverageRow[], placeId: string): Rollup | null => rollups(rows.filter((r) => r.place_id === placeId)).places[0] ?? null

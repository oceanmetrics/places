// the place page's one time cursor, as plain rules: one date for every chart of the page (the metrics' records, the OBIS
// decades, the time bar's record of the layer under the map), tied to the map's date (`t`). a cursor is a period at its own
// grain; each series reads it at its own grain: the period that holds it, or, for a cursor coarser than the series, the first
// period inside it with a value; a cursor outside a record stands on the record's nearest end and says so.
// this is a tested copy of the Dashboards viewer's rules (oceanmetrics/dashboards viewer/src/lib/cursor.ts), with the period
// helpers of @oceanmetrics/status copied in (this site does not depend on it): no platform package holds them yet, so a rule
// changed there is changed here, and the other way round. the page's own rules (where a pin goes, the sparkline's JSON) are
// at the end.

export type Grain = 'all' | 'decade' | 'year' | 'month' | 'day'

/** a cursor: the first day of a period (`2016-01-01`) and the grain of that period */
export interface Cursor { t: string; grain: Grain }

// ---- the period helpers (@oceanmetrics/status grid.ts, copied) ----

const ymd = (y: number, m: number, d: number) => `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`

/** the start of the period after `t` at a grain */
export function nextPeriod(t: string, grain: Grain): string {
  const [y, m, d] = t.split('-').map(Number)
  if (grain === 'decade') return ymd(y + 10, 1, 1)
  if (grain === 'month') return m === 12 ? ymd(y + 1, 1, 1) : ymd(y, m + 1, 1)
  if (grain === 'day') { const n = new Date(Date.UTC(y, m - 1, d + 1)); return ymd(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate()) }
  return ymd(y + 1, 1, 1)
}

/** a period start as a position in time (seconds) */
export function periodX(t: string): number {
  const [y, m, d] = t.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 1000
}

/** a period as a reader says it: 2020, 2020-03, the 2010s, 2020-03-17 */
export function periodLabel(t: string, grain: Grain): string {
  return grain === 'decade' ? `the ${t.slice(0, 4)}s` : grain === 'year' ? t.slice(0, 4) : grain === 'month' ? t.slice(0, 7) : t
}

/** a number as the status package says it: fixed decimals, a true minus sign; – for none */
export function fmt(v: number | null, decimals = 2): string {
  if (v == null || !Number.isFinite(v)) return '–'
  const s = v.toFixed(decimals)
  return s.startsWith('-') ? `−${s.slice(1)}` : s
}

// ---- the cursor (the Dashboards viewer's cursor.ts) ----

const T = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/

/** the query's `t` as a cursor: `2016` a year, `2016-07` a month, `2016-07-15` a day; null for none or anything else */
export function cursorFromT(t: string | null | undefined): Cursor | null {
  const m = T.exec(t ?? '')
  if (!m) return null
  const [, y, mo, d] = m
  if (mo && (Number(mo) < 1 || Number(mo) > 12)) return null
  if (d && (Number(d) < 1 || Number(d) > 31)) return null
  return { t: `${y}-${mo ?? '01'}-${d ?? '01'}`, grain: d ? 'day' : mo ? 'month' : 'year' }
}

/** a cursor as the query's `t`: a day `2016-07-15`, a month `2016-07`, else its year (a decade is its first year) */
export function tFromCursor(c: Cursor): string {
  return c.grain === 'day' ? c.t.slice(0, 10) : c.grain === 'month' ? c.t.slice(0, 7) : c.t.slice(0, 4)
}

/** the cursor of a series' period (a period start at the series' grain) */
export const cursorAt = (t: string, grain: Grain): Cursor => ({ t: t.slice(0, 10), grain })

/** two cursors name the same period */
export const sameCursor = (a: Cursor | null, b: Cursor | null): boolean => (!a || !b ? a === b : a.t === b.t && a.grain === b.grain)

/** a cursor as a reader says it */
export const cursorLabel = (c: Cursor): string => periodLabel(c.t, c.grain)

const spanOf = (t: string, grain: Grain): [number, number] => [periodX(t), periodX(nextPeriod(t, grain === 'all' ? 'year' : grain))]

/** where a cursor stands on a series: the cursor's period (`at`; `gap` without a value), the record's `first` or `last` period, or the `nearest` one */
export interface Resolved { i: number; kind: 'at' | 'gap' | 'first' | 'last' | 'nearest' }

/**
 * the period of a series (period starts at `grain`, in time order, `has[i]` false for a gap) a cursor stands on: of the periods
 * that overlap the cursor's span, the first with a value, else the first (a gap); a cursor outside the record stands on its
 * nearest end with a value, one inside it on no period on the nearest period with a value. null without a cursor, for the
 * `all` grain or for a series with no value
 */
export function resolve(periods: readonly string[], has: readonly boolean[], grain: Grain, c: Cursor | null): Resolved | null {
  if (!c || grain === 'all' || !periods.length) return null
  const first = has.indexOf(true), last = has.lastIndexOf(true)
  if (first < 0) return null
  const [a, b] = spanOf(c.t, c.grain)
  let gap = -1
  for (let i = 0; i < periods.length; i++) {
    const [s, e] = spanOf(periods[i], grain)
    if (s >= b || e <= a) continue
    if (has[i]) return { i, kind: 'at' }
    if (gap < 0) gap = i
  }
  if (gap >= 0) return { i: gap, kind: 'gap' }
  if (b <= periodX(periods[first])) return { i: first, kind: 'first' }
  if (a >= spanOf(periods[last], grain)[1]) return { i: last, kind: 'last' }
  return { i: nearestIndex(periods.map(periodX), has, a), kind: 'nearest' }
}

/** the period with a value nearest a pointer's x (`xs[i]` the x of period i); -1 when none has a value */
export function nearestIndex(xs: readonly number[], has: readonly boolean[], x: number): number {
  let best = -1
  for (let i = 0; i < xs.length; i++) if (has[i] && (best < 0 || Math.abs(xs[i] - x) < Math.abs(xs[best] - x))) best = i
  return best
}

/** the next period with a value from `i` (dir 1 on, -1 back), staying put at either end; from -1 a step lands on an end */
export function stepIndex(has: readonly boolean[], i: number, dir: 1 | -1): number {
  if (i < 0) return dir > 0 ? has.indexOf(true) : has.lastIndexOf(true)
  for (let j = i + dir; j >= 0 && j < has.length; j += dir) if (has[j]) return j
  return i
}

/** the first or last period with a value (Home, End); -1 when none has one */
export const edgeIndex = (has: readonly boolean[], end: 'first' | 'last'): number => (end === 'first' ? has.indexOf(true) : has.lastIndexOf(true))

/** a series' words at the cursor: its value, and its own period when that is not the cursor's (the record's first or last, the nearest) */
export function readout(r: Resolved, period: string, grain: Grain, text: string | null, c: Cursor): string {
  const own = periodLabel(period, grain)
  const note = r.kind === 'first' || r.kind === 'last' ? `${own}, the record's ${r.kind}` : r.kind === 'nearest' ? `${own}, the nearest` : own === cursorLabel(c) ? '' : own
  const v = r.kind === 'gap' || text == null ? 'no value' : text
  return note ? `${v} (${note})` : v
}

/** a value with its unit as a chart's cursor says it; null for none */
export const valueText = (v: number | null, decimals: number, unit: string): string | null => (v == null ? null : unit ? `${fmt(v, decimals)} ${unit}` : fmt(v, decimals))

// ---- the place page's own rules ----

/**
 * where a pin from a chart goes: the map's date (`t`, so the map moves) when the chart's grain is the grain of the layer under
 * the map (a monthly layer and a monthly chart, a daily one and a daily chart), else this page alone (`local`, kept while the
 * map's date is the one it was pinned under). a year on a monthly layer does not move the map: the map shows one step of its
 * layer, and a year is not one
 */
export function pinTo(c: Cursor, layerGrain: 'month' | 'day' | null): 'map' | 'page' {
  return layerGrain && c.grain === layerGrain ? 'map' : 'page'
}

/** the date the page's charts show: the one under the pointer or the keys, else the page's pin made under this map date, else the map's date */
export function shownCursor(hover: Cursor | null, local: { c: Cursor; under: string | null } | null, t: string | null): Cursor | null {
  return hover ?? (local && local.under === t ? local.c : cursorFromT(t))
}

/** a chart's value text: the date, the record's words at it, and where the date comes from ("2021: 8.035, pinned on this page") */
export function sayAt(shown: Cursor | null, words: string, from: 'pointer' | 'page' | 'map'): string {
  if (!shown) return ''
  return `${cursorLabel(shown)}: ${words}${from === 'page' ? ', pinned on this page' : from === 'map' ? ', the map date' : ''}`
}

/** a metric's record from a coverage row's `spark` (`{"t0", "g", "v": [...]}`: consecutive periods from t0, null for a gap); null for anything else */
export function parseSpark(s: string | null | undefined): { periods: string[]; values: (number | null)[]; grain: Grain } | null {
  if (!s) return null
  try {
    const a = JSON.parse(s)
    if (!a || typeof a.t0 !== 'string' || !['decade', 'year', 'month', 'day'].includes(a.g) || !Array.isArray(a.v) || !a.v.length) return null
    const periods: string[] = []
    let t: string = a.t0
    for (let i = 0; i < a.v.length; i++) { periods.push(t); t = nextPeriod(t, a.g) }
    return { periods, values: a.v.map((v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)), grain: a.g }
  } catch {
    return null
  }
}

// the time bar of the place page: the place's record of the layer under the map, tied to the map's date (`t=`). rules
// only, as pure functions: the statistics Item of a (dataset, variable, place) with the carry rule, the series, its
// steps, the record high and low, the usual for the day, the window, the chart's scales and columns, and the words.
// TimeBar.svelte draws them and statsRead.ts reads the file; neither holds a rule. statuses are statistical: a value is
// said relative to the place's own record, never as better or worse.
import { LEGACY_SANCTUARIES_PREFIX, SANCTUARIES_PREFIX } from '@oceanmetrics/places/alias'
import { stepDate } from '@oceanmetrics/map/layers'

// ---- days ----

const DAY = 864e5
/** a date as whole days since 1970-01-01 (UTC): "2026-12-18" -> 20805 */
export const dayOf = (iso: string): number => Math.round(Date.parse(`${iso.slice(0, 10)}T00:00:00Z`) / DAY)
export const isoOf = (day: number): string => new Date(day * DAY).toISOString().slice(0, 10)
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ymd = (day: number) => { const d = new Date(day * DAY); return [d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()] as const }
/** a day as the bar says it: "1 Dec 2026" (always with its day, unlike the legend's period) */
export function dateLabel(day: number): string {
  const [y, m, d] = ymd(day)
  return `${d} ${MONTHS[m]} ${y}`
}
/** `n` calendar months after `day` (before it when negative), the day of the month kept, shortened where the month is */
export function addMonths(day: number, n: number): number {
  const [y, m, d] = ymd(day)
  const last = new Date(Date.UTC(y, m + n + 1, 0)).getUTCDate()
  return Math.round(Date.UTC(y, m + n, Math.min(d, last)) / DAY)
}

// ---- the statistics Item of a unit, and the carry rule ----

/** the statistics Item id of a unit (om-extract `item_id()`): never a colon */
export const itemId = (dataset: string, variable: string, placeId: string): string => `${dataset}_${variable}_${placeId.replace(/:/g, '-')}`

/** the ids a place had before the gazetteer renamed it (ONMS:FKNMS: [NMS:FKNMS]), the inverse of `canonicalPlaceId` */
export const earlierPlaceIds = (placeId: string): string[] =>
  (placeId.startsWith(SANCTUARIES_PREFIX) ? [LEGACY_SANCTUARIES_PREFIX + placeId.slice(SANCTUARIES_PREFIX.length)] : [])

/**
 * where the record of a unit may be, in the order to ask: the Item of the place's own id, then of each earlier id. the
 * indicators adapter's carry rule, decided by what the store holds: a unit computed under the place's id has its own
 * Item; one the statistics collection still lists as pending has none, and the Item of its earlier id is read
 */
export const itemUrls = (root: string, dataset: string, variable: string, placeId: string): { url: string; placeId: string }[] =>
  [placeId, ...earlierPlaceIds(placeId)].map((p) => ({ url: `${root}items/${itemId(dataset, variable, p)}.json`, placeId: p }))

/**
 * where the Copernicus Marine series of a place may be published (the indicators' producer, om-extract's Copernicus
 * reader: `<dataset>/<variable>/<place id, ':' as '-'>/data.parquet`), the place's own id first, then each earlier id
 */
export const cmemsSeriesUrls = (root: string, dataset: string, variable: string, placeId: string): { url: string; placeId: string }[] =>
  [placeId, ...earlierPlaceIds(placeId)].map((p) => ({ url: `${root}${dataset}/${variable}/${p.replace(/:/g, '-')}/data.parquet`, placeId: p }))

/** a published Copernicus Marine file's month rows as the bar's rows (its year rows are means of them, not steps) */
export const publishedRows = (rows: readonly { time_grain?: unknown; time?: unknown; value?: unknown; sd?: unknown }[]): { date: unknown; mean: unknown; sd: unknown }[] =>
  rows.filter((r) => r.time_grain === 'month').map((r) => ({ date: r.time, mean: r.value, sd: r.sd }))

export interface StatsItem {
  properties?: Record<string, unknown>
  assets?: { data?: { href?: string } }
}

/**
 * an Item's parquet: its data asset where that stays inside the statistics folder, else the documented path
 * `<dataset>/<variable>/<place id>.parquet` of the Item's own names (as the adapter's `data_location()`)
 */
export function recordUrl(root: string, itemUrl: string, item: StatsItem): string {
  const p = item.properties ?? {}
  const href = item.assets?.data?.href
  if (href) { try { const u = new URL(href, itemUrl).href; if (u.startsWith(root)) return u } catch { /* the documented path */ } }
  return `${root}${p['erddap-places:dataset_id']}/${p['erddap-places:variable']}/${p['erddap-places:place_id']}.parquet`
}

// ---- the series ----

/** a record as parallel arrays, by ascending day; NaN = no value at that step */
export interface Series { day: Int32Array; value: Float64Array; sd: Float64Array }

// a date as a reader hands it over: a Date, an ISO string, milliseconds, or a raw parquet DATE (whole days: any number under ten million)
const toDay = (v: unknown): number => (v instanceof Date ? Math.round(v.getTime() / DAY)
  : typeof v === 'number' || typeof v === 'bigint' ? (Math.abs(Number(v)) < 1e7 ? Number(v) : Math.round(Number(v) / DAY)) : dayOf(String(v)))
const numOr = (v: unknown): number => (v === null || v === undefined || !Number.isFinite(Number(v)) ? NaN : Number(v))

/**
 * the rows of a statistics file as a series: the area-weighted mean (the indicators' value; the plain mean where a file
 * has none) and the SD across the place's cells, by day; a day given twice keeps its last row
 */
export function toSeries(rows: readonly { date: unknown; mean_wt?: unknown; mean?: unknown; sd?: unknown }[]): Series {
  const by = new Map<number, [number, number]>()
  for (const r of rows) {
    const d = toDay(r.date)
    if (!Number.isFinite(d)) continue
    const v = numOr(r.mean_wt)
    by.set(d, [Number.isNaN(v) ? numOr(r.mean) : v, numOr(r.sd)])
  }
  const days = [...by.keys()].sort((a, b) => a - b)
  const s: Series = { day: new Int32Array(days), value: new Float64Array(days.length), sd: new Float64Array(days.length) }
  days.forEach((d, i) => { [s.value[i], s.sd[i]] = by.get(d)! })
  return s
}

/** the record's step in days: the median spacing of its dates (1 with fewer than two) */
export function stepDays(s: Series): number {
  if (s.day.length < 2) return 1
  const gaps = Array.from(s.day.subarray(1), (d, i) => d - s.day[i]).sort((a, b) => a - b)
  return gaps[gaps.length >> 1]
}

export const isMonthly = (step: number) => step >= 28 && step <= 31

/** the step nearest to `day` (the earlier of two equally near); -1 for an empty record */
export function snap(s: Series, day: number): number {
  const n = s.day.length
  if (!n) return -1
  let lo = 0, hi = n - 1
  while (lo < hi) { const m = (lo + hi) >> 1; if (s.day[m] < day) lo = m + 1; else hi = m }
  return lo > 0 && day - s.day[lo - 1] <= s.day[lo] - day ? lo - 1 : lo
}

/**
 * the step the map's date stands on: `t` as a date (2024 -> 1 Jan, 2024-07 -> 1 Jul, a day as it is), else the
 * dataset's latest step when it is known, else the record's last
 */
export function cursorOf(s: Series, t: string | null, latest: number | null = null): number {
  const d = stepDate(t)
  return d ? snap(s, dayOf(d)) : latest !== null ? snap(s, latest) : s.day.length - 1
}
/**
 * the day the map is drawn at, as far as the bar can tell, and whether the record has a step there: the cursor's step,
 * unless the date asked for (`t`, or the dataset's latest step when `t` is absent) lies more than half a step outside
 * the record: then that date, and `inRecord` false (the readouts are of the record's nearest step, and say so)
 */
export function mapDay(s: Series, t: string | null, latest: number | null, step: number): { day: number; inRecord: boolean } {
  const i = cursorOf(s, t, latest), d = stepDate(t)
  const asked = d ? dayOf(d) : latest
  if (i < 0) return { day: asked ?? NaN, inRecord: false }
  return asked !== null && Math.abs(asked - s.day[i]) > step / 2 && (asked < s.day[0] || asked > s.day[s.day.length - 1])
    ? { day: asked, inRecord: false } : { day: s.day[i], inRecord: true }
}
/** the `t` of a step: its own day, so the map asks ERDDAP for exactly that step */
export const tOf = (s: Series, i: number): string => isoOf(s.day[i])

/** how far ◀ and ▶ go: the record's own step, or a longer jump */
export type Jump = 'step' | 'week' | 'month' | 'year'
/**
 * the jumps offered for a record of this step (only ones longer than the step), each as a length: "1 day", "1 month".
 * they were "by day", "by month", which read as the map averaged over a month (Ben 2026-12-20: "changing to by
 * month/year doesn't seem to update the map"); the choice is how far one press of ◀ or ▶ goes, so it is worded as that
 * and labelled "Step" where it is shown
 */
export function jumpChoices(step: number): { id: Jump; label: string }[] {
  const out: { id: Jump; label: string }[] = [{ id: 'step', label: step <= 1 ? '1 day' : isMonthly(step) ? '1 month' : `${step} days` }]
  if (step < 7) out.push({ id: 'week', label: '1 week' })
  if (step < 28) out.push({ id: 'month', label: '1 month' })
  if (step < 365) out.push({ id: 'year', label: '1 year' })
  return out
}
/** what ◀ and ▶ say they do at a jump: "Back 1 month", "On 1 month"; one step of the record is "Previous step", "Next step" */
export const moveLabel = (dir: 1 | -1, jump: Jump, choices: readonly { id: Jump; label: string }[]): string =>
  jump === 'step' ? (dir < 0 ? 'Previous step' : 'Next step') : `${dir < 0 ? 'Back' : 'On'} ${choices.find((c) => c.id === jump)?.label ?? ''}`.trim()
/**
 * the step one move from `i` (dir -1 back, 1 on): the next step of the record, or the step nearest the same day a
 * week, a calendar month or a year away; never past either end, and always another step while there is one that way
 */
export function move(s: Series, i: number, dir: 1 | -1, jump: Jump = 'step'): number {
  const one = Math.min(Math.max(i + dir, 0), s.day.length - 1)
  if (jump === 'step') return one
  const to = jump === 'week' ? s.day[i] + 7 * dir : addMonths(s.day[i], (jump === 'year' ? 12 : 1) * dir)
  const j = snap(s, to)
  return (j - i) * dir > 0 ? j : one
}

/** the steps of the record's highest and lowest value (the earliest of equals); null when it has no value */
export function extremes(s: Series): { hi: number; lo: number } | null {
  let hi = -1, lo = -1
  for (let i = 0; i < s.value.length; i++) {
    const v = s.value[i]
    if (Number.isNaN(v)) continue
    if (hi < 0 || v > s.value[hi]) hi = i
    if (lo < 0 || v < s.value[lo]) lo = i
  }
  return hi < 0 ? null : { hi, lo }
}

// ---- the usual for the day ----

/**
 * the first and last calendar years the record covers whole: a year counts when the record starts within a step of its
 * 1 January and ends within a step of its 31 December (the adapter's rule for a complete month); null when none does
 */
export function fullYears(s: Series, step = stepDays(s)): [number, number] | null {
  const n = s.day.length
  if (!n) return null
  const y0 = ymd(s.day[0])[0], y1 = ymd(s.day[n - 1])[0]
  const first = s.day[0] <= dayOf(`${y0}-01-01`) + step - 1 ? y0 : y0 + 1
  const last = s.day[n - 1] >= dayOf(`${y1}-12-31`) - (step - 1) ? y1 : y1 - 1
  return first <= last ? [first, last] : null
}

/** what "the same time of year" is for a step: the calendar day of a daily record, the month of a monthly one, else the step's slot in the year */
export function usualKey(day: number, step: number): number {
  const [y, m, d] = ymd(day)
  if (isMonthly(step)) return m
  if (step <= 1) return m * 100 + d
  return Math.floor((day - dayOf(`${y}-01-01`)) / step)
}

/**
 * the usual at every step: the mean of the values at the same time of year (`usualKey`) over the record's full years
 * alone, so a part year at either end does not weigh on it; NaN where no full year holds a value for that time
 */
export function usual(s: Series, step = stepDays(s), years = fullYears(s, step)): Float64Array {
  const out = new Float64Array(s.day.length).fill(NaN)
  if (!years) return out
  const sum = new Map<number, [number, number]>()
  const keys = Array.from(s.day, (d) => usualKey(d, step))
  for (let i = 0; i < keys.length; i++) {
    const y = ymd(s.day[i])[0], v = s.value[i]
    if (y < years[0] || y > years[1] || Number.isNaN(v)) continue
    const a = sum.get(keys[i]) ?? [0, 0]
    a[0] += v; a[1]++
    sum.set(keys[i], a)
  }
  for (let i = 0; i < keys.length; i++) { const a = sum.get(keys[i]); if (a) out[i] = a[0] / a[1] }
  return out
}

// ---- the window ----

/** the first and last day the chart shows */
export type Win = [number, number]

export const PRESETS = [
  { id: '30d', label: '30 days', days: 30 },
  { id: '1y', label: '1 year', days: 365 },
  { id: '5y', label: '5 years', days: 1826 },
  { id: 'all', label: 'All', days: Infinity },
] as const
export type PresetId = (typeof PRESETS)[number]['id']

/** the presets that say something for this record: at least twelve steps long and shorter than the record, then All */
export const presetChoices = (step: number, first: number, last: number) =>
  PRESETS.filter((p) => p.days === Infinity || (p.days >= 12 * step && p.days < last - first))
/** the window a record opens on: a year of a daily or 8-day record, five years of a monthly one, all of a shorter record */
export function defaultPreset(step: number, first: number, last: number): PresetId {
  const want: PresetId = isMonthly(step) ? '5y' : '1y'
  return presetChoices(step, first, last).some((p) => p.id === want) ? want : 'all'
}

/** a window moved inside the record with its length kept; a window longer than the record is the whole record */
export function clampWin([a, b]: Win, first: number, last: number): Win {
  const len = Math.min(b - a, last - first)
  const start = Math.min(Math.max(a, first), last - len)
  return [start, start + len]
}
/** a window of `days` centred on the cursor, moved inside the record (so at the latest step it ends there) */
export function presetWin(days: number, cursor: number, first: number, last: number): Win {
  if (!Number.isFinite(days) || days >= last - first) return [first, last]
  const a = cursor - Math.floor(days / 2)
  return clampWin([a, a + days], first, last)
}
/** the window once the cursor has moved: as it is while the cursor is inside, else the same length centred on the cursor */
export const followWin = (w: Win, cursor: number, first: number, last: number): Win =>
  (cursor >= w[0] && cursor <= w[1] ? w : presetWin(w[1] - w[0], cursor, first, last))
/**
 * the window after a drag of `delta` days on the overview: the band moves whole (length kept, stopped at the record's
 * ends); an edge moves alone, never closer than `min` days to the other and never past the record
 */
export function dragWin(w: Win, part: 'band' | 'start' | 'end', delta: number, first: number, last: number, min = 7): Win {
  if (part === 'band') return clampWin([w[0] + delta, w[1] + delta], first, last)
  if (part === 'start') return [Math.max(first, Math.min(w[0] + delta, w[1] - min)), w[1]]
  return [w[0], Math.min(last, Math.max(w[1] + delta, w[0] + min))]
}

// ---- the chart's scales ----

/** the x of a day in a window drawn `width` wide (the middle when the window is one day) */
/**
 * the days a cursor from another chart of the page covers, clipped to the window (null when it falls outside it): a day is
 * one day, a month, a year or a decade all of theirs, so a year pinned on a metric's record shades its year on this chart
 */
export function cursorSpan(c: { t: string; grain: string } | null, [a, b]: Win): Win | null {
  if (!c || c.grain === 'all') return null
  const y = +c.t.slice(0, 4), d0 = dayOf(c.t)
  const d1 = c.grain === 'day' ? d0 : c.grain === 'month' ? addMonths(d0, 1) - 1 : dayOf(`${y + (c.grain === 'decade' ? 10 : 1)}-01-01`) - 1
  return d1 < a || d0 > b ? null : [Math.max(d0, a), Math.min(d1, b)]
}

export const xOf = (day: number, [a, b]: Win, width: number): number => (b === a ? width / 2 : ((day - a) / (b - a)) * width)
/** the day at an x, the inverse of `xOf`, kept inside the window */
export const dayAt = (x: number, [a, b]: Win, width: number): number => Math.round(a + (Math.min(Math.max(x, 0), width) / (width || 1)) * (b - a))

/** round ticks over [lo, hi]: steps of 1, 2 or 5 times a power of ten, about `n` of them; the first and last bound the axis */
export function niceTicks(lo: number, hi: number, n = 4): number[] {
  if (!(hi > lo)) { lo -= 0.5; hi += 0.5 }
  const raw = (hi - lo) / n, mag = 10 ** Math.floor(Math.log10(raw)), f = raw / mag
  const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag
  const out: number[] = []
  for (let k = Math.floor(lo / step); k * step < hi + step - step * 1e-9; k++) out.push(Number((k * step).toPrecision(12)))
  return out
}

/** the value axis of the chart: the values' range with a twentieth of it added at each end, and the round ticks inside it */
export function valueAxis(lo: number, hi: number, n = 4): { min: number; max: number; ticks: number[] } {
  if (!(hi > lo)) { lo -= 0.5; hi += 0.5 }
  const pad = (hi - lo) / 20, min = lo - pad, max = hi + pad
  return { min, max, ticks: niceTicks(min, max, n).filter((t) => t >= min && t <= max) }
}

/**
 * the time axis of a window, at most `max` ticks: days ("8 Dec") up to 45 days, months up to three years (a January
 * says its year), else years, thinned to every second, fifth or tenth
 */
export function timeTicks([a, b]: Win, max = 8): { day: number; label: string }[] {
  const span = b - a, out: { day: number; label: string }[] = []
  if (span <= 45) {
    const every = Math.max(1, Math.ceil(span / max))
    for (let d = a; d <= b; d += every) { const [, m, dd] = ymd(d); out.push({ day: d, label: `${dd} ${MONTHS[m]}` }) }
    return out
  }
  const [y0, m0] = ymd(a)
  if (span <= 1100) {
    const every = [1, 2, 3, 6].find((e) => span / 30.44 / e <= max) ?? 6
    for (let k = 0; ; k++) {
      const d = Math.round(Date.UTC(y0, m0 + k, 1) / DAY)
      if (d > b) break
      const [y, m] = ymd(d)
      if (d >= a && m % every === 0) out.push({ day: d, label: m === 0 ? String(y) : MONTHS[m] })
    }
    return out
  }
  const every = [1, 2, 5, 10, 20].find((e) => span / 365.25 / e <= max) ?? 20
  for (let y = y0; ; y++) {
    const d = dayOf(`${y}-01-01`)
    if (d > b) break
    if (d >= a && y % every === 0) out.push({ day: d, label: String(y) })
  }
  return out
}

/**
 * what the chart draws, one column per step of the window, or per pixel where the window holds more than two steps a
 * pixel: the value's lowest, highest and mean, the band (the value less and plus its SD, at their widest in a pixel) and
 * the usual. a step with no value has no column; where the record then jumps more than `gap` days a column of NaN stands
 * in the hole, and the paths break there instead of drawing a line across it
 */
export interface Columns { x: number[]; lo: number[]; hi: number[]; mean: number[]; bLo: number[]; bHi: number[]; u: number[]; binned: boolean }

export function columns(s: Series, u: Float64Array | null, w: Win, width: number, gap = Infinity): Columns {
  const c: Columns = { x: [], lo: [], hi: [], mean: [], bLo: [], bHi: [], u: [], binned: false }
  let i0 = snap(s, w[0]); if (i0 >= 0 && s.day[i0] < w[0]) i0++
  let i1 = snap(s, w[1]); if (i1 >= 0 && s.day[i1] > w[1]) i1--
  if (i0 < 0 || i1 < i0) return c
  c.binned = i1 - i0 + 1 > 2 * width
  const px = (i: number) => (c.binned ? Math.min(Math.floor(xOf(s.day[i], w, width)), width - 1) : i)
  const put = (x: number, lo: number, hi: number, mean: number, bLo: number, bHi: number, us: number) => {
    c.x.push(x); c.lo.push(lo); c.hi.push(hi); c.mean.push(mean); c.bLo.push(bLo); c.bHi.push(bHi); c.u.push(us)
  }
  let before = NaN   // the day of the last value drawn
  for (let i = i0; i <= i1;) {
    const p = px(i)
    let lo = Infinity, hi = -Infinity, sum = 0, n = 0, bLo = Infinity, bHi = -Infinity, us = 0, un = 0, j = i, from = NaN, to = NaN
    for (; j <= i1 && px(j) === p; j++) {
      const v = s.value[j]
      if (Number.isNaN(v)) continue
      const sd = Number.isNaN(s.sd[j]) ? 0 : s.sd[j]
      if (!n) from = s.day[j]
      to = s.day[j]
      lo = Math.min(lo, v); hi = Math.max(hi, v); sum += v; n++
      bLo = Math.min(bLo, v - sd); bHi = Math.max(bHi, v + sd)
      if (u && !Number.isNaN(u[j])) { us += u[j]; un++ }
    }
    if (n) {
      const x = c.binned ? p + 0.5 : xOf(s.day[i], w, width)
      if (from - before > gap) put((c.x[c.x.length - 1] + x) / 2, NaN, NaN, NaN, NaN, NaN, NaN)
      put(x, lo, hi, sum / n, bLo, bHi, un ? us / un : NaN)
      before = to
    }
    i = j
  }
  return c
}

const r1 = (v: number) => Math.round(v * 10) / 10
/** an SVG path through (x, y(v)), broken where a value is NaN */
export function linePath(x: readonly number[], v: readonly number[], y: (v: number) => number): string {
  let d = '', pen = false
  for (let i = 0; i < x.length; i++) {
    if (Number.isNaN(v[i])) { pen = false; continue }
    d += `${pen ? 'L' : 'M'}${r1(x[i])} ${r1(y(v[i]))}`
    pen = true
  }
  return d
}
/** closed SVG paths between a lower and an upper line over the same x, one for each run between NaN columns */
export function areaPath(x: readonly number[], lo: readonly number[], hi: readonly number[], y: (v: number) => number): string {
  let d = ''
  for (let a = 0; a < x.length;) {
    if (Number.isNaN(hi[a])) { a++; continue }
    let b = a
    while (b + 1 < x.length && !Number.isNaN(hi[b + 1])) b++
    for (let i = a; i <= b; i++) d += `${i > a ? 'L' : 'M'}${r1(x[i])} ${r1(y(hi[i]))}`
    for (let i = b; i >= a; i--) d += `L${r1(x[i])} ${r1(y(lo[i]))}`
    d += 'Z'
    a = b + 1
  }
  return d
}

// ---- the slider inside the map: the steps of the chart's window ----

/**
 * the record's steps inside a window, as the first and the last index: what the slider over the map runs along, so
 * its two ends are the chart's two ends. a window that holds no step gives the step nearest its start, twice
 */
export function winRange(s: Series, win: Win): [number, number] {
  const n = s.day.length
  if (!n) return [-1, -1]
  let lo = 0, hi = n
  while (lo < hi) { const m = (lo + hi) >> 1; if (s.day[m] < win[0]) lo = m + 1; else hi = m }
  const a = lo
  hi = n
  while (lo < hi) { const m = (lo + hi) >> 1; if (s.day[m] <= win[1]) lo = m + 1; else hi = m }
  const b = lo - 1
  if (b < a) { const i = snap(s, win[0]); return [i, i] }
  return [a, b]
}

/**
 * how many steps back from the last the slider reaches when the place has no record (the dataset's steps are counted
 * from its extent): a year of days, or `least` steps of a longer step, further when the map's date is further back,
 * and never past the dataset's first step (`total` steps before the last)
 */
export const extentReach = (k: number, total: number, least = 365): number => Math.max(0, Math.min(total, Math.max(least, k)))

// ---- a dataset with no record of the place: its steps from its extent ----

/** the `k`-th step before the last of a dataset known by its extent alone: `step` days each, a calendar month each when it is monthly */
export const extentStep = (last: number, k: number, step: number): number => (isMonthly(step) ? addMonths(last, -k) : last - Math.round(k * step))
/** how many steps before the last a day stands: the nearest, never past the first step or the last */
export function extentIndex(day: number, first: number, last: number, step: number): number {
  const k = Math.max(0, Math.round((last - day) / (isMonthly(step) ? 30.44 : step)))
  let best = k
  for (const c of [k - 1, k, k + 1]) if (c >= 0 && Math.abs(extentStep(last, c, step) - day) < Math.abs(extentStep(last, best, step) - day)) best = c
  while (best > 0 && extentStep(last, best, step) < first) best--
  return best
}
/** a time step as ISO 8601 says it ("P1D", "P8D", "P1M") in days; 1 when it is not stated */
export function isoStepDays(step: string | null | undefined): number {
  const m = /^P(\d+)([DWMY])$/.exec(step ?? '')
  return m ? Number(m[1]) * { D: 1, W: 7, M: 30, Y: 365 }[m[2] as 'D'] : 1
}

// ---- the slice on the map ----

/** what the bar reads of the slot's legend */
export interface SliceLegend { t: string | null; problem: string | null; ramp?: unknown; classes?: unknown[] | null }
/** whether the map has drawn the slice of `t`: the legend is of that step and holds a scale (Play waits for this) */
export const sliceDrawn = (l: SliceLegend | null, t: string | null): boolean =>
  !!l && l.t === stepDate(t) && !l.problem && !!(l.ramp || l.classes?.length)

// ---- the words ----

const num = (v: number) => (Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) >= 100 ? v.toFixed(1) : v.toFixed(2))
const withUnit = (s: string, unit: string | null) => (unit ? `${s} ${unit}` : s)
/** a value with its unit ("25.34 °C") */
export const valueLabel = (v: number, unit: string | null): string => withUnit(num(v), unit)

/** the record's step as a word: daily, monthly, 8-day */
export const stepWord = (step: number): string => (step <= 1 ? 'daily' : isMonthly(step) ? 'monthly' : `${step}-day`)
/** the time of year the usual is of: "day" of a daily record, "month" of a monthly one, else "time of year" */
export const usualOf = (step: number): string => (step <= 1 ? 'day' : isMonthly(step) ? 'month' : 'time of year')

export interface Readouts { mean: string; spread: string | null; against: string | null }
/**
 * the three readouts of a step. the mean and the spread are the place's on that step; the third places the mean relative
 * to the usual for that time of year in the place's own record, with the years it is the mean of. no value, no readout
 */
export function readouts(o: { value: number; sd: number; usual: number; years: [number, number] | null; unit: string | null; step: number }): Readouts | null {
  if (Number.isNaN(o.value)) return null
  const d = o.value - o.usual
  return {
    mean: valueLabel(o.value, o.unit),
    spread: Number.isNaN(o.sd) ? null : `±${valueLabel(o.sd, o.unit)}`,
    against: Number.isNaN(o.usual) || !o.years ? null
      : `${d > 0 ? '+' : d < 0 ? '−' : ''}${valueLabel(Math.abs(d), o.unit)} relative to the usual for this ${usualOf(o.step)} in its own record (${yearsLabel(o.years)})`,
  }
}
/** the full years a usual is the mean of: "1986 to 2025", or the one year */
export const yearsLabel = ([a, b]: [number, number]): string => (a === b ? String(a) : `${a} to ${b}`)

/** what the chart's marks are, under it */
export const chartKey = (step: number, hasBand: boolean, hasUsual: boolean): string =>
  [`line: ${stepWord(step)} mean of the place`, hasBand ? 'band: spread inside the place (±1 SD across its cells)' : '', hasUsual ? `dashes: the usual for the ${usualOf(step)}` : '']
    .filter(Boolean).join(' · ')

/** the chart in words, for a reader who cannot see it */
export function chartAlt(o: { title: string; place: string; win: Win; lo: number; hi: number; unit: string | null; cursor: number; read: Readouts | null }): string {
  const at = o.read ? ` At ${dateLabel(o.cursor)} the place mean is ${o.read.mean}${o.read.against ? `, ${o.read.against}` : ''}.` : ` No value at ${dateLabel(o.cursor)}.`
  return `${o.title} in ${o.place}, ${dateLabel(o.win[0])} to ${dateLabel(o.win[1])}: the place mean runs from ${valueLabel(o.lo, o.unit)} to ${valueLabel(o.hi, o.unit)}.${at}`
}

// ---- a Copernicus Marine layer's level, and computing again on a new depth ----

/** the button that computes a Copernicus Marine layer's place mean in the browser, naming the level it reads */
export const computeLabel = (level: string): string => `Compute the place's mean${level ? ` ${level}` : ''}`

/**
 * whether the time bar computes the place's mean on its own: once one was computed on this page for this layer and place
 * (`kept`), a new depth with no series of its own (`status` 'none': none published, none computed before) is computed
 * again when the layer's months and depths are in (`ready`) and nothing is being computed (`asking`). a cancel clears `kept`
 */
export const computesAgain = (o: { kept: boolean; ready: boolean; asking: boolean; status: string }): boolean =>
  o.kept && o.ready && !o.asking && o.status === 'none'

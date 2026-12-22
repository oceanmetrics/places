// the layer under the place map, its rules in plain functions: the ERDDAP collections of the gazetteer's STAC catalog
// (`erddap/<dataset id>/collection.json`), the cell budget of one place's lobes, the date a period asks for, the words
// of a slice as it loads, the title and the credit. this module is in the page's first load, so what only the control
// under the map needs is layerControl.ts (loaded with LayerUnder.svelte: the choices, the legend line, the period
// control, the links to the data) and what only the slice needs is gridStep.ts (loaded with the engine: the step a
// period draws). the wiring (`@oceanmetrics/map` `gridSlot` over the engine's `sliceSource` in DuckDB-WASM) is
// gridKind.ts and the lazy gridSource.ts. no MapLibre, no DuckDB here.
//
// the slice is the place's own lobes (one ERDDAP request per lobe, each masked by the place itself, `placeLobes`), as the
// indicators Map slices its places: never a box over the whole map.
import { parseLayerParam } from '../grammar'
import { store } from '../storage'

/** the gazetteer's STAC root on the storage host */
export const GAZETTEER_STAC = store('gazetteer/')
export const erddapCollectionUrl = (datasetId: string, root = GAZETTEER_STAC) => `${root}erddap/${datasetId}/collection.json`

export const hostOf = (url: string) => { try { return new URL(url).host } catch { return url } }

// ---- the ERDDAP collections of the catalog ----

/** the ERDDAP children of the gazetteer's catalog.json: the dataset id (the folder name, ERDDAP's own spelling) and title */
export function erddapEntries(catalog: { links?: { rel?: string; href?: string; title?: string }[] } | null | undefined): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = []
  for (const l of catalog?.links ?? []) {
    const m = l.rel === 'child' ? /^(?:\.\/)?erddap\/([^/]+)\/collection\.json$/.exec(l.href ?? '') : null
    if (m) out.push({ id: m[1], title: l.title ?? m[1] })
  }
  return out
}

/** a data variable: its name (a code), its description in words, its unit, and its own spatial extent when the collection states one */
export interface GridVariable { name: string; description: string | null; unit: string | null; bbox?: [number, number, number, number] | null }

/** what the page reads of an ERDDAP collection: enough for the picker, the layers list and the slot */
export interface ErddapLayer {
  /** ERDDAP's dataset id, the slot key's id */
  id: string
  title: string
  protocol: 'griddap' | 'tabledap' | string
  /** the data variables, in the collection's order */
  variables: GridVariable[]
  bbox: [number, number, number, number] | null
  /** first and last time ("2002-06-16", null when open) */
  time: [string | null, string | null]
  /** the time step (P1D, P1M) and the finer axis step in degrees */
  step: string | null
  spacing: number | null
  host: string
  /** the ERDDAP that serves it ("https://erddap.oceanmetrics.io/erddap"), '' when the entry names none */
  baseUrl: string
  /** the entry's links to the data: the producer's page of the product (`about`), the server it is copied from (`via`) */
  links: { rel: string; href: string; title: string | null }[]
  producers: string[]
  pending: boolean
  /** the collection as published (the engine's `toDataset` reads it) */
  raw: unknown
}

interface StacCollection {
  title?: string
  'erddap:protocol'?: string
  'erddap:base_url'?: string
  'erddap-places:status'?: string
  'cube:variables'?: Record<string, { type?: string; description?: string; unit?: string | null; bbox?: unknown }>
  'cube:dimensions'?: Record<string, { step?: number | string | null } | undefined>
  extent?: { spatial?: { bbox?: number[][] }; temporal?: { interval?: (string | null)[][] } }
  providers?: { name?: string; roles?: string[] }[]
  links?: { rel?: string; href?: string; title?: string }[]
}

const day = (s: string | null | undefined) => (s ? s.slice(0, 10) : null)
/** a [w, s, e, n] box, or null for anything else */
const boxOf = (b: unknown): [number, number, number, number] | null =>
  Array.isArray(b) && b.length === 4 && b.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (b as [number, number, number, number]) : null

/**
 * a dataset's title as the page says it: the catalog marks an entry whose statistics are not computed with a trailing
 * "(pending)", which says nothing about the layer drawn from it (`pending` keeps the fact)
 */
export const layerTitle = (title: string) => title.replace(/\s*\(pending\)\s*$/i, '')
const web = (href: string | undefined) => (/^https?:\/\//.test(href ?? '') ? (href as string) : null)

/** an ERDDAP collection.json as the page reads it */
export function toErddapLayer(id: string, c: StacCollection): ErddapLayer {
  const b = c.extent?.spatial?.bbox?.[0]
  const iv = c.extent?.temporal?.interval?.[0] ?? []
  const d = c['cube:dimensions'] ?? {}
  const steps = [d.longitude?.step ?? d.lon?.step, d.latitude?.step ?? d.lat?.step].map(Number).filter((x) => x > 0)
  const t = d.time?.step
  return {
    id, title: layerTitle(c.title ?? id), protocol: c['erddap:protocol'] ?? 'griddap',
    variables: Object.entries(c['cube:variables'] ?? {}).filter(([, v]) => (v.type ?? 'data') === 'data')
      .map(([name, v]) => ({ name, description: v.description ?? null, unit: v.unit ?? null, bbox: boxOf(v.bbox) })),
    bbox: b && b.length === 4 && b.every(Number.isFinite) ? (b as [number, number, number, number]) : null,
    time: [day(iv[0]), day(iv[1])],
    step: typeof t === 'string' ? t : null,
    spacing: steps.length ? Math.min(...steps) : null,
    host: hostOf(c['erddap:base_url'] ?? ''),
    baseUrl: (web(c['erddap:base_url']) ?? '').replace(/\/+$/, ''),
    links: (c.links ?? []).flatMap((l) => {
      const href = web(l.href)
      return href && (l.rel === 'about' || l.rel === 'via') ? [{ rel: l.rel, href, title: l.title ?? null }] : []
    }),
    producers: producersOf(c),
    pending: c['erddap-places:status'] === 'pending',
    raw: c,
  }
}

/** the producers and licensors of a STAC collection */
export function producersOf(c: { providers?: { name?: string; roles?: string[] }[] } | null | undefined): string[] {
  return (c?.providers ?? []).filter((p) => p.name && p.roles?.some((r) => r === 'producer' || r === 'licensor')).map((p) => p.name as string)
}

// ---- the picker ----

/** variables that are not a field to look at: masks, observation counts, error and quality bands */
export const isAuxVariable = (name: string) => /^(mask|nobs)$|error$|qualityindex$/i.test(name)

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** the slot key's parts: `grid:<id>:<variable>` -> { id, variable } (null for another kind or a bad key) */
export function gridKeyParts(key: string | null): { id: string; variable: string | null } | null {
  const k = parseLayerParam(key)
  const m = k ? /^grid:([^:]+)(?::(.+))?$/.exec(k) : null
  return m ? { id: m[1], variable: m[2] ?? null } : null
}

// ---- the cell budget ----

/** one lobe's request is at most this many cells a step (as the indicators Map: PMNM's west lobe at 0.05° is about 100,000) */
export const MAX_LOBE_CELLS = 250_000
/** all lobes of the place together, a step */
export const MAX_SLICE_CELLS = 600_000

/** the cells a box covers on a grid of `step` degrees (both axes), counting a partial cell as one */
export function boxCells(bbox: readonly number[], step: readonly [number, number]): number {
  const [w, s, e, n] = bbox
  return Math.max(1, Math.ceil(Math.abs(e - w) / step[0])) * Math.max(1, Math.ceil(Math.abs(n - s) / step[1]))
}

/** why the place's lobes cannot be sliced at this grid, or null when they fit the budget */
export function overBudget(lobes: readonly { bbox: readonly number[] }[], step: readonly [number, number],
  limits = { lobe: MAX_LOBE_CELLS, total: MAX_SLICE_CELLS }): string | null {
  const each = lobes.map((l) => boxCells(l.bbox, step))
  const total = each.reduce((s, c) => s + c, 0)
  if (each.some((c) => c > limits.lobe) || total > limits.total) {
    return `the place is too large to slice at this grid (${total.toLocaleString('en-US')} cells a step, at most ${limits.lobe.toLocaleString('en-US')} a request)`
  }
  return null
}

/** a grid's axis steps in degrees [lon, lat] from its STAC `cube:dimensions` (0.05 when not stated) */
export function axisSteps(c: { 'cube:dimensions'?: Record<string, { step?: number | string | null } | undefined> } | null | undefined): [number, number] {
  const d = c?.['cube:dimensions'] ?? {}
  const num = (v: unknown) => (Number(v) > 0 ? Number(v) : 0.05)
  return [num(d.longitude?.step ?? d.lon?.step), num(d.latitude?.step ?? d.lat?.step)]
}

// ---- the time asked for ----

/** the step's date of a period (`t=`: "2024-07" -> "2024-07-01", "2024" -> "2024-01-01"); null stays null (the latest) */
export function stepDate(t: string | null | undefined): string | null {
  if (!t) return null
  const [y, m = '01', d = '01'] = t.slice(0, 10).split('-')
  return /^\d{4}$/.test(y) ? `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}` : null
}

/** how a layer's time is chosen: by month for a monthly dataset (`P1M`), else by day */
export const stepKind = (step: string | null | undefined): 'month' | 'day' => (step === 'P1M' ? 'month' : 'day')

/** the period a date asks for on a layer: its month on a monthly layer ("2026-03-01" -> "2026-03"), else the date itself */
export const periodOf = (t: string | null, kind: 'month' | 'day') => (t && kind === 'month' ? t.slice(0, 7) : t)

/** the step a period draws: its day, the instant the server holds it at, and whether it lies inside the period asked */
export interface StepPick { day: string; at: string; inPeriod: boolean }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** a period as the legend says it: "2024", "Jul 2024", "15 Jul 2024" */
export function periodLabel(t: string): string {
  const [y, m, d] = t.slice(0, 10).split('-')
  if (!m) return y
  const mon = MONTHS[Number(m) - 1] ?? m
  return d && d !== '01' ? `${Number(d)} ${mon} ${y}` : `${mon} ${y}`
}

/** a step as the page says it: its month on a monthly layer ("Nov 2026"), else its day ("16 Dec 2026") */
export function stepLabel(day: string, kind: 'month' | 'day'): string {
  const [y, m, d] = day.slice(0, 10).split('-')
  const mon = MONTHS[Number(m) - 1] ?? m
  return kind === 'month' || !d ? `${mon} ${y}` : `${Number(d)} ${mon} ${y}`
}

// ---- loading ----

/** what the slice is doing: reading the dataset's grid and time extent, finding the place's cells, reading the step */
export type GridStage = 'grid' | 'cells' | 'slice'
/** the slice's progress as the map reports it: `stage` null once drawn or failed; the step drawn and the record's last day when known */
export interface GridProgress {
  stage: GridStage | null; step: StepPick | null; latest: string | null; /** how the layer's steps are named (gridKind says it; absent reads as a day) */ kind?: 'month' | 'day'
  /** the server the slice reads (a layer added from a URL is not in the page's list) */
  host?: string
}

/** the line over the map while a layer loads */
export function stageLine(p: Pick<GridProgress, 'stage' | 'step'>, host: string | null, kind: 'month' | 'day'): string {
  const from = host ? ` from ${host}` : ''
  if (p.stage === 'cells') return 'Finding the grid cells inside the place…'
  if (p.stage === 'slice') return `Reading ${p.step ? stepLabel(p.step.day, kind) : 'the latest step'}${from}…`
  return `Reading the dataset's grid${from}…`
}

// ---- the title and the credit (the legend line is layerControl.ts) ----

/** how the slice is drawn: in the browser, from the dataset's own server */
export const gridVia = (host: string) => `grid slice in the browser (DuckDB-WASM) from ERDDAP at ${host}`

/** the layer's title: its variable as the dataset describes it, from the dataset */
export function gridTitle(title: string, v: Pick<GridVariable, 'name' | 'description'>): string {
  return `${capital(v.description || v.name)} from ${title}`
}

/** the credit line: the layer, the organisations that produce or license it, and where it is read from */
export function gridCredit(title: string, producers: readonly string[], host: string): string {
  return `${title}${producers.length ? ` (${producers.join('; ')})` : ''}, sliced in the browser from ERDDAP at ${host}`
}

/** the unit as the legend says it: Celsius in any spelling, and Kelvin (the engine converts it), as °C */
export function unitLabel(unit: string | null | undefined): string | null {
  const u = (unit ?? '').trim()
  if (!u || u === '1' || u.toLowerCase() === 'none') return null
  if (/^(c|celsius|deg(ree)?s?_?c(elsius)?|°c|k|kelvin|degree_?k(elvin)?)$/i.test(u)) return '°C'
  return u
}

// ---- a server that drops requests ----

/** what the legend says of a server that does not hold the dataset asked for, after its host */
export const MISSING_DATASET = 'does not have this dataset right now'

/**
 * whether a failure says the server does not hold the dataset: ERDDAP's 404 "Currently unknown datasetID", as it reads
 * after the engine's own tries ("HTTP 404 Not Found (unknown datasetID), 6 tries"). the mirror answers it for as long as
 * its pointer to the source ERDDAP is down (hours), so asking again from the page does not help
 */
export function datasetMissing(e: unknown): boolean {
  return /unknown datasetID/i.test(String((e as Error)?.message ?? e))
}

/** whether a legend's problem line is that one (the control then offers another layer: layerControl.ts `fallbackLayer`) */
export const saysDatasetMissing = (problem: string | null | undefined): boolean => !!problem?.includes(MISSING_DATASET)

/**
 * `fn` again after a pause when it fails, at most `tries` times in all: the ERDDAP mirror answers the same request 404 and
 * 200 by turns (two backends, one without the dataset; seen 2026-10-23), so one failure is not an answer. an aborted
 * signal stops at once, and so does a server that says it does not hold the dataset: the engine has asked it six times
 * already, and four rounds of that kept the page reading "the dataset's grid" for 60 s before it said anything (seen
 * live 2026-12-20, with the monthly MUR pointer down)
 */
export async function withRetries<T>(fn: () => Promise<T>, tries = 4, ms = 1500, signal?: AbortSignal): Promise<T> {
  let last: unknown
  for (let i = 0; i < tries; i++) {
    if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError')
    try { return await fn() } catch (e) {
      last = e
      if (signal?.aborted || datasetMissing(e)) throw e
      if (i < tries - 1 && ms > 0) await new Promise((r) => setTimeout(r, ms * (i + 1)))
    }
  }
  throw last
}

/**
 * a failure as the legend says it: the host and the status, never the whole request url; a server without the dataset is
 * said as that (`MISSING_DATASET`), not as a status and a count of tries
 */
export function problemText(e: unknown): string {
  const m = String((e as Error)?.message ?? e)
  if (datasetMissing(e)) return `${(e as { host?: string })?.host ?? /^(\S+) did not answer/.exec(m)?.[1] ?? 'the server'} ${MISSING_DATASET}`
  const url = /https?:\/\/([^/\s]+)\S*/.exec(m)
  const status = /:\s*(\d{3})\b/.exec(m)?.[1]
  return url ? `${url[1]} did not answer${status ? ` (HTTP ${status})` : ''}; try again later` : m
}

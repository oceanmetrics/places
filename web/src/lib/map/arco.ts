// a place's Copernicus Marine series computed in this browser (0.9.0): the lazy chunk (the `arco` size line) the time bar
// loads when "Compute in your browser" is pressed on a `cmems:` layer with no published series. it reads the place's
// polygon as the gazetteer publishes it (split at ±180, as the grid slice does) and hands it to the engine's
// `@oceanmetrics/engine/cmems-arco`, which finds the dataset in Copernicus Marine's STAC and reads only the chunks of its
// ARCO Zarr store that hold the place, anonymously over HTTPS. the rule is om-extract's (the published series'), so a
// series computed here and one published agree. a series computed once is kept for the page: the bar, a layer switched
// away and back, a new date, none computes it again. never the first load (entryImports.test.ts).
// the panel under the bar (`panel`) is plain DOM, not a Svelte component: a component in this chunk made the bundler
// split the places client out of the first load (+1.5 kB on the entry line, measured 2026-12-21).
import { cmemsPlaceSeries, seriesCsv, type ArcoProgress, type ArcoSeries, type PlaceGeometry } from '@oceanmetrics/engine/cmems-arco'
import { getPlace } from '@oceanmetrics/places'
import { collectionOf } from '../indexRead'
import { computedLine, csvName, failureLine, provenanceLines, stageLine, type ProvenanceLine } from './arcoWords'

export { failureLine, stageLine }

export interface ArcoAsk {
  placeId: string
  product: string
  dataset: string
  variable: string
  /** metres down (`lvl=`); null: the top level */
  depth: number | null
  /** the variable's unit in words ("PSU" for "1e-3"), for the provenance; the CSV keeps the store's own */
  unit?: string
}

/** a computed series as the time bar shows it */
export interface Computed {
  /** the bar's rows (timeBar.ts `toSeries`): the first day of each month, the mean and the SD of the cells inside */
  rows: { date: string; mean: number | null; sd: number | null }[]
  /** the line under the chart, the provenance, the unit */
  line: string
  provenance: ProvenanceLine[]
  unit: string
  /** the CSV and its file name */
  csv: string
  file: string
  series: ArcoSeries
}

/** the key of a computation: the place, the layer and the level */
export const arcoKey = (a: ArcoAsk): string => `${a.placeId}|${a.dataset}|${a.variable}|${a.depth ?? 'top'}`

/** the place's polygon as the gazetteer publishes it (not unwrapped: the engine splits a place at ±180 itself) */
async function placeGeometry(placeId: string): Promise<PlaceGeometry> {
  const slug = collectionOf(placeId)
  const f = await getPlace(placeId, slug ? { slug } : {})
  if (!f?.geometry) throw new Error(`the gazetteer holds no polygon of ${placeId}`)
  return f.geometry as PlaceGeometry
}

/** the series as the bar shows it */
export function shown(series: ArcoSeries, depth: number | null, unit?: string): Computed {
  return {
    rows: series.rows.map((r) => ({ date: r.time.slice(0, 10), mean: r.mean, sd: r.sd })),
    line: computedLine(series, depth),
    provenance: provenanceLines(series, depth, unit),
    unit: series.unit,
    csv: seriesCsv(series),
    file: csvName(series, depth),
    series,
  }
}

const kept = new Map<string, Computed>()
/** a series computed earlier on this page; null when none */
export const keptSeries = (a: ArcoAsk): Computed | null => kept.get(arcoKey(a)) ?? null

/** compute the series (or give the one computed earlier on this page); `geometry` is for tests */
export async function computeSeries(a: ArcoAsk, o: { onProgress?: (p: ArcoProgress) => void; signal?: AbortSignal; geometry?: PlaceGeometry; fetch?: typeof fetch } = {}): Promise<Computed> {
  const key = arcoKey(a)
  const had = kept.get(key)
  if (had) return had
  const series = await cmemsPlaceSeries({
    product: a.product, dataset: a.dataset, variable: a.variable, placeId: a.placeId,
    geometry: o.geometry ?? (await placeGeometry(a.placeId)),
    depth: a.depth ?? 'surface', onProgress: o.onProgress, signal: o.signal, ...(o.fetch ? { fetch: o.fetch } : {}),
  })
  const c = shown(series, a.depth, a.unit)
  kept.set(key, c)
  return c
}

/** save the CSV: a link to a Blob, clicked, then let go */
export function download(c: Pick<Computed, 'csv' | 'file'>): void {
  const href = URL.createObjectURL(new Blob([c.csv], { type: 'text/csv' }))
  const a = Object.assign(document.createElement('a'), { href, download: c.file })
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(href), 1000)
}

// ---- the panel under the time bar ----

type Kid = Node | string | null | false
function h(tag: string, props: Record<string, unknown> = {}, ...kids: Kid[]): HTMLElement {
  const el = Object.assign(document.createElement(tag), props)
  for (const k of kids) if (k) el.append(k)
  return el
}
const button = (text: string, onclick: () => void) => h('button', { type: 'button', className: 'btn secondary small', textContent: text, onclick })

/**
 * the computation under the time bar, drawn into `el`: what it is doing with a Cancel, then what failed with Try again, or
 * the series' line, its CSV and where it comes from. hands the series to the bar (`ondone`); the returned function stops
 * it (the bar's effect cleanup: another layer, place or level, or the bar gone)
 */
export function panel(el: HTMLElement, o: { ask: ArcoAsk; ondone: (c: Computed) => void; oncancel: () => void }): () => void {
  let ac = new AbortController()
  const show = (...kids: Kid[]) => el.replaceChildren(...kids.filter((k): k is Node | string => !!k))
  const run = () => {
    ac.abort()
    const mine = (ac = new AbortController())
    const live = h('span', { textContent: 'Starting…' })
    live.setAttribute('aria-live', 'polite')
    show(live, ' ', button('Cancel', o.oncancel))
    computeSeries(o.ask, { signal: mine.signal, onProgress: (p) => { if (!mine.signal.aborted) live.textContent = stageLine(p) } })
      .then((c) => {
        if (mine.signal.aborted) return
        const dl = h('dl', { style: 'display:grid;grid-template-columns:max-content 1fr;gap:2px 10px;margin:4px 0 0' })
        for (const l of c.provenance) {
          dl.append(h('dt', { textContent: l.label }), h('dd', { style: 'margin:0;overflow-wrap:anywhere' },
            l.href ? h('a', { href: l.href, target: '_blank', rel: 'noopener noreferrer', textContent: l.value }) : l.value))
        }
        show(
          h('p', { style: 'margin:0' }, h('b', { textContent: `${c.line}.` }), ' ', button('Download CSV', () => download(c))),
          h('details', { style: 'margin-top:4px;color:var(--text-muted)' }, h('summary', { textContent: 'Where it comes from' }), dl),
        )
        o.ondone(c)
      })
      .catch((e: unknown) => {
        if (mine.signal.aborted) return
        const msg = h('span', { textContent: failureLine(e) ?? '' })
        msg.setAttribute('role', 'alert')
        show(msg, ' ', button('Try again', run), ' ', button('Close', o.oncancel))
      })
  }
  run()
  return () => ac.abort()
}

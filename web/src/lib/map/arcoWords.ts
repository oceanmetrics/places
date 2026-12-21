// the words of a Copernicus Marine series computed in this browser (`@oceanmetrics/engine/cmems-arco`): the progress line,
// the line under the chart, the provenance, the file name of the CSV and what a failure says. pure, so a test holds them;
// imported only by arco.ts, the lazy chunk the time bar loads when "Compute in your browser" is pressed.
import type { ArcoProgress, ArcoSeries } from '@oceanmetrics/engine/cmems-arco'

const MB = (bytes: number) => `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB`
const count = (n: number) => n.toLocaleString('en-US')

/** what the computation is doing, in one line */
export function stageLine(p: ArcoProgress): string {
  switch (p.stage) {
    case 'catalogue': return "Finding the dataset in Copernicus Marine's catalogue…"
    case 'metadata': return "Reading the layout of Copernicus Marine's data store…"
    case 'cells': return 'Finding the cells inside the place…'
    case 'chunks': return `Reading the data: ${count(p.done)} of ${count(p.total)} ${p.total === 1 ? 'piece' : 'pieces'}${p.bytes >= 1e5 ? `, ${MB(p.bytes)}` : ''}…`
    default: return 'Averaging the cells, month by month…'
  }
}

/** the level read, in words: "the top level (0.49 m)" when no depth was asked, "47.4 m" when one was; null for a field or the sea floor */
export function levelWords(s: Pick<ArcoSeries, 'provenance'>, depth: number | null): string | null {
  const l = s.provenance.level
  if (!l) return null
  const m = `${l.metres >= 100 ? l.metres.toFixed(0) : l.metres >= 10 ? l.metres.toFixed(1) : l.metres.toFixed(2)} m`
  return depth === null ? `the top level (${m})` : m
}

/** "21 Dec 2026, 15:42 UTC" */
export function whenWords(iso: string): string {
  const d = new Date(iso)
  const day = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  return `${day}, ${d.toISOString().slice(11, 16)} UTC`
}

/** the line under the chart of a computed series */
export function computedLine(s: ArcoSeries, depth: number | null): string {
  const p = s.provenance
  const lvl = levelWords(s, depth)
  return `Computed in this browser on ${whenWords(p.readAt)} from Copernicus Marine's data store (${p.item}): the mean of the ${count(s.cells)} grid cells whose centres fall inside the place${lvl ? `, at ${lvl}` : ''}, month by month`
}

export interface ProvenanceLine { label: string; value: string; href?: string }

/** what the series was read from and how, a line each */
export function provenanceLines(s: ArcoSeries, depth: number | null, unit?: string): ProvenanceLine[] {
  const p = s.provenance
  const lvl = levelWords(s, depth)
  return [
    { label: 'Product', value: `${p.productTitle ?? p.product} (${p.product})`, ...(p.doi ? { href: `https://doi.org/${p.doi}` } : {}) },
    { label: 'Dataset', value: `${p.datasetId}, version ${p.version ?? 'none'}${p.part !== 'default' ? `, part ${p.part}` : ''}`, href: p.itemUrl },
    { label: 'Variable', value: `${p.variable}${(unit ?? s.unit) ? ` (${unit ?? s.unit})` : ''}${lvl ? ` at ${lvl}` : ''}` },
    { label: 'Store', value: p.store },
    { label: 'Store updated', value: p.storeModified ?? 'not said' },
    { label: 'Read', value: `${whenWords(p.readAt)}: ${count(p.chunks)} ${p.chunks === 1 ? 'piece' : 'pieces'}, ${MB(p.bytes)}, ${count(p.requests)} requests${p.missingChunks ? `; ${count(p.missingChunks)} not in the store (no value there)` : ''}` },
    { label: 'Cells', value: `${count(s.cells)} inside the place, on a grid of ${p.grid.lonStep.toFixed(3)}°` },
    { label: 'Steps', value: `${s.rows.length} months, ${p.timeRange[0].slice(0, 7)} to ${p.timeRange[1].slice(0, 7)}` },
    { label: 'Method', value: p.method },
    { label: 'Cite', value: p.citation },
    { label: 'Engine', value: `${p.engine.name} ${p.engine.version}` },
  ]
}

/** the CSV's file name: place, dataset and version, variable, the level when one was asked */
export function csvName(s: ArcoSeries, depth: number | null): string {
  const p = s.provenance
  const safe = (v: string) => v.replace(/[^\w.-]+/g, '-')
  return `${safe(p.placeId ?? 'place')}_${safe(p.item)}_${safe(p.variable)}${depth !== null && p.level ? `_${Math.round(p.level.metres)}m` : ''}.csv`
}

/** what a failure says, by the engine's code; an abort says nothing */
export function failureLine(e: unknown): string | null {
  const err = e as { name?: string; code?: string; message?: string }
  if (err?.name === 'AbortError') return null
  const msg = err?.message ?? String(e)
  switch (err?.code) {
    case 'no-cells': return "No cell of this layer's grid has its centre inside the place: the place is smaller than the grid, so it has no mean of its own here."
    case 'no-values': return 'The cells inside the place have no value in this layer (land, or ice).'
    case 'too-big': return `The place is too large to compute in a browser: ${msg}.`
    case 'refused': return `Copernicus Marine's data store did not give the data: ${msg}.`
    case 'not-found': return `Copernicus Marine's catalogue does not hold this layer as asked: ${msg}.`
    default: return `The series could not be computed (${msg}).`
  }
}

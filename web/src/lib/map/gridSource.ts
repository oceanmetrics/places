// the `grid` slot's data: a `SliceSource` (`@oceanmetrics/engine` `sliceSource`) over the polygon of the place the page
// shows. this module is the lazy engine chunk: gridKind.ts `import()`s it the first time the slot asks for a slice, so
// DuckDB-WASM, Apache Arrow and the mask (turf) never reach the entry or the map chunk. DuckDB runs in its own Web Worker
// on self-hosted bundles (`?url`: the mvp and eh wasm and worker files from this origin, no CDN, never a blob worker),
// booted once a page, on the first slice. the polygon comes from the gazetteer client as published (split at ±180, which
// `placeLobes` expects; the page's own copy is unwrapped for the map).
import * as duckdb from '@duckdb/duckdb-wasm'
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url'
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url'
import { Engine, connectBrowser, fetchTimeExtent, lobeAxes, lobeMasks, patientFetch, placeLobes, sliceSource, toDataset } from '@oceanmetrics/engine'
import type { SliceSource } from '@oceanmetrics/engine'
import { getPlace } from '@oceanmetrics/places'
import { collectionOf } from '../indexRead'
import { axisSteps, overBudget, type GridStage, type StepPick } from '@oceanmetrics/map/layers'
import { pickStep, stepWindow } from './gridStep'

// every ERDDAP request of the slice asks again when the mirror drops it (@oceanmetrics/engine `patientFetch`:
// a network error, a 404 "unknown datasetID", a 429 or a 5xx is asked again, six tries). the engine's requests pass a url string
const erddapFetch = ((input, init) => patientFetch(String(input), init)) as typeof fetch

let engine: Engine | null = null
const theEngine = () => (engine ??= new Engine(() => connectBrowser(duckdb, {
  mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
  eh: { mainModule: ehWasm, mainWorker: ehWorker },
})))

export interface GridSource {
  source: SliceSource
  /** cells per step the slice holds, and how many lobes ask ERDDAP for them */
  cells: number
  lobes: number
  /** the day of the record's last step as the server has it now (null when its info did not answer) */
  latest: string | null
  /** the step a period draws (gridStep.ts `pickStep` over the server's own time axis); null `t` is the last step */
  stepFor(t: string | null): Promise<StepPick | null>
}

/** a turn of the event loop that lets the browser draw what was just said, before work that holds the main thread */
const paint = () => new Promise<void>((done) => {
  const late = setTimeout(done, 120)
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => { clearTimeout(late); setTimeout(done, 0) })
})

const axes = new Map<string, Promise<string[]>>()
/** the instants of the dataset's time axis between two days, kept inside the record (ERDDAP refuses a range beyond it) */
function timeSteps(baseUrl: string, datasetId: string, from: string, to: string, extent: { start: string; end: string }, fetchFn: typeof fetch = erddapFetch): Promise<string[]> {
  const lo = from <= extent.start.slice(0, 10) ? extent.start : from > extent.end.slice(0, 10) ? extent.end : `${from}T00:00:00Z`
  const hi = to >= extent.end.slice(0, 10) ? extent.end : to < extent.start.slice(0, 10) ? extent.start : `${to}T23:59:59Z`
  const url = `${baseUrl.replace(/\/+$/, '')}/griddap/${datasetId}.json?time${encodeURIComponent(`[(${lo}):1:(${hi})]`)}`
  let got = axes.get(url)
  if (!got) {
    got = fetchFn(url).then(async (r) => {
      if (!r.ok) throw new Error(`${url}: ${r.status}`)
      return ((await r.json()) as { table: { rows: unknown[][] } }).table.rows.map((row) => String(row[0]))
    })
    axes.set(url, got)
    got.catch(() => axes.delete(url))
  }
  return got
}

/**
 * the slice over the place: its lobes (one each side of ±180 where it spans it), each lobe's axes, its mask, and the
 * live time extent. `onstage` hears what it is doing. DuckDB starts with the first request, not after the mask, so
 * its worker and wasm arrive while the axes are read. `fetchFn` asks the dataset's server: the patient fetch, or for a
 * dataset added from a URL the route its server answered on (map/urlLayer.ts: JSONP for a server without CORS)
 */
export async function prepareGridSource(collection: unknown, variableName: string, placeId: string, onstage?: (s: GridStage) => void, fetchFn: typeof fetch = erddapFetch): Promise<GridSource> {
  const engine = theEngine()
  onstage?.('grid')
  const ds = toDataset(collection)
  const variable = ds.variables.find((v) => v.name === variableName)
  if (!variable) throw new Error(`${ds.id} has no variable ${variableName}`)
  // pinned to the collection the page found the place in (indexRead.ts): an unpinned read walks the index and every layer
  const slug = collectionOf(placeId)
  const f = await getPlace(placeId, slug ? { slug } : {})
  if (!f?.geometry || !/Polygon$/.test(f.geometry.type)) throw new Error('the place has no polygon to mask the grid with')
  const lobes = placeLobes({ place_id: placeId, geometry: f.geometry })
  const over = overBudget(lobes, axisSteps(collection as Parameters<typeof axisSteps>[0]))
  if (over) throw new Error(over)
  const [lobeAx, extent] = await Promise.all([lobeAxes(ds, lobes, { fetch: fetchFn }), fetchTimeExtent(ds.baseUrl, ds.datasetId, undefined, { fetchFn }).catch(() => null)])
  onstage?.('cells')
  await paint()
  const { cells } = lobeMasks(ds, lobes, lobeAx)
  return {
    source: sliceSource({ dataset: ds, variable, axes: lobeAx, mask: cells, engine, extent, fetch: fetchFn }), cells: cells.length, lobes: lobes.length,
    latest: extent ? extent.end.slice(0, 10) : null,
    async stepFor(t) {
      if (!extent) return null
      if (!t) return { day: extent.end.slice(0, 10), at: extent.end, inPeriod: true }
      const w = stepWindow(t)
      return w ? pickStep(await timeSteps(ds.baseUrl, ds.datasetId, w[0], w[1], extent, fetchFn), t) : null
    },
  }
}

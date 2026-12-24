// the `grid` kind of the layer slot on the place page: `@oceanmetrics/map`'s `gridSlot` (one square per cell of the
// dataset's own lattice, a ramp fill, holes where the step has no data) over a slice the engine computes in the browser
// for the place's own lobes. the factory reads the gazetteer's `erddap/<id>/collection.json` (small, erddapLayers.ts), or for
// a layer added from a URL (`src=`, web 0.10.2) the dataset's info from its own server, read with the route that answered
// (map/urlLayer.ts, a lazy chunk), at the level of the query's `lvl=`; the engine, DuckDB-WASM and the place polygon arrive
// with the first slice (gridSource.ts, a lazy chunk). the rules (the choices, the budget, the title, the legend line, the
// credit) are `@oceanmetrics/map/layers`' (map 0.7.0, moved from this site's gridLayer.ts).
import { defaultRampFor, gridSlot } from '@oceanmetrics/map'
import type { LayerSlot, LayerSpec, SlotOptions } from '@oceanmetrics/map'
import { loadErddapLayer } from './erddapLayers'
import { gridCredit, gridTitle, gridVia, periodOf, problemText, stepKind, toErddapLayer, unitLabel, withRetries, type GridProgress, type GridStage, type StepPick } from '@oceanmetrics/map/layers'
import type { GridSource } from './gridSource'

/** the pause before a dropped request is asked again (grows with each try: `@oceanmetrics/map/layers` `withRetries`) */
export const RETRY_MS = 1500

/**
 * the slot factory of the `grid` kind over one place (its id, read with its antimeridian split as the engine expects).
 * `onprogress` hears each slice: what it is doing, the step it draws and the record's last day; only the newest
 * slice speaks, so one that a new period superseded says nothing more. `domain` is the colour scale's range the link
 * holds the layer to (lib/range/ `domainFrom`; null: each slice's own, as without it)
 */
export function gridKind(placeId: string, onprogress?: (p: GridProgress) => void, from?: { src: string; lvl: number | null } | null,
  domain?: () => [number, number] | null) {
  return async (spec: LayerSpec, opts: SlotOptions): Promise<LayerSlot> => {
    // a dataset added from a URL: read from its own server, and asked on the route it answered on
    const url = from ? await import('./urlLayer').then((m) => m.loadUrlLayer(from.src, spec.id, { toErddapLayer }).then((u) => ({ u, raw: m.atLevel(u, from.lvl) }))) : null
    const layer = url ? url.u.layer : await loadErddapLayer(spec.id, opts.fetch ?? fetch)
    if (layer.protocol !== 'griddap') throw new Error(`erddap/${spec.id} is not a grid (${layer.protocol})`)
    const name = spec.variable ?? layer.variables[0]?.name
    const v = layer.variables.find((x) => x.name === name)
    if (!name || !v) throw new Error(`erddap/${spec.id} has no variable ${spec.variable ?? 'to draw'}`)
    let prepared: Promise<GridSource> | null = null
    let stage: ((s: GridStage) => void) | null = null
    const prepare = () => {
      prepared ??= import('./gridSource').then((m) => m.prepareGridSource(url ? url.raw : layer.raw, name, placeId, (s) => stage?.(s), url?.u.fetch))
      prepared.catch(() => { prepared = null })
      return prepared
    }
    const source = () => withRetries(prepare, 4, RETRY_MS)
    const title = gridTitle(layer.title, v)
    const kind = stepKind(layer.step)
    let run = 0
    return gridSlot({ ...spec, variable: name }, {
      async slice(t, signal) {
        const mine = ++run
        let step: StepPick | null = null, latest: string | null = null
        const say = (s: GridStage | null) => { if (mine === run) onprogress?.({ stage: s, step, latest, kind, host: layer.host }) }
        stage = say
        say('grid')
        try {
          let g: GridSource
          try { g = await source() } catch (e) { throw new Error(problemText(e)) }
          latest = g.latest
          // the step the period draws, from the server's own time axis; when that does not answer the date is asked as it is
          step = await g.stepFor(periodOf(t, kind)).catch(() => null)
          say('slice')
          const at = t && step ? step.at : t
          const s0 = performance.now()
          const rows = await withRetries(() => g.source.slice(at, signal), 3, RETRY_MS, signal).catch((e) => { throw signal?.aborted ? e : new Error(problemText(e)) })
          console.info(`[om] grid slice ${spec.id}:${name} at ${at ?? 'latest'}: ${rows.length} cells, ${g.lobes} lobes, ${Math.round(performance.now() - s0)} ms`)
          return rows
        } finally { say(null) }
      },
    }, {
      title, credit: gridCredit(title, layer.producers, layer.host), units: unitLabel(v.unit), via: gridVia(layer.host), opacity: 0.9,
      ramp: defaultRampFor(name, { units: v.unit ?? undefined }), onchange: opts.onchange,
      // the colour scale's range (`scale=`, web 0.10.5): null is the slice's own; read at each slice and at `repaint()`
      ...(domain ? { domain } : {}),
    })
  }
}

// what the control under the place map has of its own (LayerUnder.svelte, loaded once a polygon place is shown, so none of
// this is in the page's first load): the variables this page's metrics catalog has no value of at the place, the measured
// bands read once a page from the gazetteer, and the other layer offered under the one-click default. the rest of the
// control's rules (the "Layer under the map" choices, what fits the place, the period control, the legend line, where the
// data is) are `@oceanmetrics/map/layers`' since map 0.7.0, moved from here with their tests and words so the Atlas offers
// the same layers the same way; LayerUnder.svelte imports them from there.
import { DEFAULT_LAYER } from '../thenNow'
import { gridExtentsUrl, readGridBands, saysDatasetMissing, type ErddapLayer, type GridBands } from '@oceanmetrics/map/layers'
import { GAZETTEER_STAC } from './erddapLayers'

// ---- where each variable has data ----

let bandsOnce: Promise<GridBands | null> | undefined
/** the gazetteer's `index/grid_extents.json` read as `gridBands` (`readGridBands`), once a page */
export const loadGridBands = () => (bandsOnce ??= readGridBands(gridExtentsUrl(GAZETTEER_STAC)))

// ---- the place's metrics ----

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

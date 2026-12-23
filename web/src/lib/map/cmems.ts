// the Copernicus Marine tiles under the place map (`@oceanmetrics/map/cmems`, 0.4.0: Copernicus Marine's own WMTS tiles of
// four global monthly products, drawn by its server for the whole ocean, in its own colours): the slot factory the map
// registers for `cmems:` keys, the choices the control under the map adds after the grids, the tile equivalent of a grid
// USF IMaRS's ERDDAP no longer serves (an old `grid:cmems_*` link opens it), the months and depths a layer holds (the period
// control and the time bar step over them), and the words of the Data line, the credit and the note. a lazy chunk of its
// own (the `cmems` size line): the control under the map loads it, the map when a `cmems:` key or a replaced grid is asked
// for, the time bar on a cmems layer; never the first load. a product's capabilities are read once a page, shared by the
// slot and the control and the time bar (`capsFetch`). since web 0.10.2 any product can be drawn: one a person adds from a
// URL (`src=<PRODUCT>` beside `layer=`) is read at run time (`ensureCmemsProduct`: its capabilities and its STAC, map 0.6.0's
// `readCmemsProduct`) and registered, so the slot, the control and the time bar find its layers as they find the catalog's;
// its daily layers are stepped by day (`CmemsInfo.grain`).
import {
  cmemsCredit, cmemsLayerOf, cmemsSlot, ensureCmemsProduct, pageCapsFetch,
  type CmemsInfo, type CmemsProduct, type CmemsSlot,
} from '@oceanmetrics/map/cmems'
import { LEVEL_PARAM, parseDepth } from '@oceanmetrics/map/layers'
import type { LayerSpec, LegendSpec, SlotOptions } from '@oceanmetrics/map'

// the rules this control shares with the Atlas are the package's since map 0.7.0 (`@oceanmetrics/map/cmems` cmemsControl.ts:
// moved from here with their tests and words): one capabilities read a product, a product read once and registered, its
// layers as choices, the months and depths a layer holds, the depth select, the menu after the grids and where the data is.
// re-exported here, so the chunk's callers keep one module. what is this page's own stays below: the slot at a depth and a
// product, the query's depth, the credit line and the note.
export {
  capsFetch, cmemsHidden, cmemsInfo, cmemsMenu, cmemsProductMenu, cmemsProductOf, cmemsSources, cmemsSpan, cmemsSpec, depthKey, depthLabel, depthValue, ensureCmemsProduct,
  gridToCmems, isSeaIce, SEA_ICE_NORTH, SEA_ICE_SOUTH, seaIceCanReach, withoutReplaced,
} from '@oceanmetrics/map/cmems'
export type { CmemsInfo, CmemsSlot }

/**
 * the slot of a `cmems:` key at a depth (metres down; null: the layer's top level), its capabilities read through the page's
 * one read; `product` (the query's `src=`) is read and registered first when the catalog does not hold the key
 */
export async function cmemsPlaceSlot(spec: LayerSpec, opts: SlotOptions, depth: number | null, product: string | null = null): Promise<CmemsSlot> {
  if (product && !cmemsLayerOf({ id: spec.id, variable: spec.variable ?? null })) await ensureCmemsProduct(product, opts.fetch ?? pageCapsFetch)
  return cmemsSlot(spec, { ...opts, fetch: opts.fetch ?? pageCapsFetch, depth })
}

// ---- the depth (`lvl=` in the query) ----

/** the query parameter of the level drawn and its reading (`@oceanmetrics/map/layers`, the link keys the apps share) */
export { LEVEL_PARAM, parseDepth }

/** the depth a query asks for */
export const depthOf = (search: string): number | null => parseDepth(new URLSearchParams(search).get(LEVEL_PARAM))

/** the query with `lvl=` set (null drops it), every other parameter kept; colons and commas left readable as grammar.ts writes them */
export function withDepth(search: string, depth: number | null): string {
  const p = new URLSearchParams(search)
  if (depth == null) p.delete(LEVEL_PARAM); else p.set(LEVEL_PARAM, String(depth))
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',')
  return s ? `?${s}` : ''
}

/** the legend the map hands the page (PlacesMap `onlegend`): a Copernicus Marine slot adds its own line and what its layer holds */
export type TilesLegend = LegendSpec & {
  line?: string; info?: CmemsInfo | null
  /** the level drawn in words (`CmemsSlot.level()`: "at the surface (0.49 m)", "at 6.44 m depth", "at the sea floor", '' for a 2-D field), for the time bar */
  level?: string
  /** the palette drawn, the layer's own, and those a server draws (Copernicus Marine's tiles; null: every one): the scale's menu (web 0.9.4) */
  palette?: string; defaultPalette?: string; palettes?: readonly string[] | null
  /** a grid's slice: its own range of values, and its cells beyond the range drawn under a fixed colour scale (`GridSlot`
   * `cellRange()`, `outside()`; web 0.10.5, lib/range/) */
  own?: [number, number] | null; outside?: { below: number; above: number } | null
  /** the slot can draw another palette (`setRamp`): the bar opens the palettes (web 0.10.6) */
  choosable?: boolean
  /** a tile layer's own range, its server's (`CmemsSlot.ownRange()`, map 0.10.0), shown as Whole dataset while a custom range is drawn */
  tileRange?: [number, number] | null
}

// ---- the words ----

/** the credit line of the product (the package's `cmemsCredit`; a product without a DOI by its id) */
export const cmemsCreditLine = (p: Pick<CmemsProduct, 'id' | 'title' | 'doi'>): string => cmemsCredit(p)

/** the plain note under the control: what server-drawn tiles are not */
export const CMEMS_NOTE = "Copernicus Marine draws these tiles for the whole ocean, in its own colours and range: they are not cut to the place. The place's mean is under the map: the series published for it, or one computed in your browser."

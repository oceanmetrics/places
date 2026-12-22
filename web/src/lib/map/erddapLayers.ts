// the gazetteer's ERDDAP collections, read once a page: the list the place page offers under its map, and the one
// collection the `grid` slot is made from. the rules are `@oceanmetrics/map/layers`' since map 0.7.0 (moved from this site's
// gridLayer.ts with their tests and words, so the Atlas reads the same grids): this module names the gazetteer's STAC root
// on this site's storage host. on its own, apart from gridKind.ts, because the place page asks for the list before any map is
// on screen: a module the first load imports arrives whole, and the slot factory with `@oceanmetrics/map`'s `gridSlot`
// belongs to the map's chunk, not to the first load
import { loadErddapLayer as loadOne, loadErddapLayers as loadAll, type ErddapLayer } from '@oceanmetrics/map/layers'
import { store } from '../storage'

/** the gazetteer's STAC root on the storage host */
export const GAZETTEER_STAC = store('gazetteer/')

/** an ERDDAP collection of the gazetteer, read once a page */
export const loadErddapLayer = (id: string, fetchFn: typeof fetch = fetch): Promise<ErddapLayer> => loadOne(GAZETTEER_STAC, id, fetchFn)

/** every ERDDAP collection the gazetteer's STAC catalog lists, read once a page (one that does not answer is left out) */
export const loadErddapLayers = (fetchFn: typeof fetch = fetch): Promise<ErddapLayer[]> => loadAll(GAZETTEER_STAC, fetchFn)

// the gazetteer's ERDDAP collections, read once a page: the list the place page offers under its map, and the one
// collection the `grid` slot is made from. on its own, apart from gridKind.ts, because the place page asks for the list
// before any map is on screen: a module the first load imports arrives whole, and the slot factory with
// `@oceanmetrics/map`'s `gridSlot` belongs to the map's chunk, not to the first load
import { GAZETTEER_STAC, erddapCollectionUrl, erddapEntries, toErddapLayer, type ErddapLayer } from './gridLayer'

const collections = new Map<string, Promise<ErddapLayer>>()

/** an ERDDAP collection of the gazetteer, read once a page */
export function loadErddapLayer(id: string, fetchFn: typeof fetch = fetch): Promise<ErddapLayer> {
  let p = collections.get(id)
  if (!p) {
    p = (async () => {
      const r = await fetchFn(erddapCollectionUrl(id))
      if (!r.ok) throw new Error(`erddap/${id}: HTTP ${r.status}`)
      return toErddapLayer(id, await r.json())
    })()
    collections.set(id, p)
    p.catch(() => collections.delete(id))
  }
  return p
}

let catalog: Promise<ErddapLayer[]> | null = null

/** every ERDDAP collection the gazetteer's STAC catalog lists, read once a page (one that does not answer is left out) */
export function loadErddapLayers(fetchFn: typeof fetch = fetch): Promise<ErddapLayer[]> {
  catalog ??= (async () => {
    const r = await fetchFn(`${GAZETTEER_STAC}catalog.json`)
    if (!r.ok) throw new Error(`gazetteer catalog.json: HTTP ${r.status}`)
    const got = await Promise.all(erddapEntries(await r.json()).map((e) => loadErddapLayer(e.id, fetchFn).catch(() => null)))
    return got.filter((l): l is ErddapLayer => !!l)
  })()
  catalog.catch(() => { catalog = null })
  return catalog
}

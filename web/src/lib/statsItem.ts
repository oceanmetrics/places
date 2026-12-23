// the statistics Item of a unit (dataset, variable, place) and where its file is (web 0.10.5, moved from timeBar.ts and
// statsRead.ts, rules unchanged): the Item id, the carry rule (the place's own id, then each earlier one), the Item read from the
// store and its parquet's address. the time bar reads the record through them (statsRead.ts), the colour scale's range the
// record's extremes (range/index.ts); a module of its own, so neither lazy chunk takes the other's code.
import { LEGACY_SANCTUARIES_PREFIX, SANCTUARIES_PREFIX } from '@oceanmetrics/places/alias'
import { store } from './storage'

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

export interface StatsItem {
  properties?: Record<string, unknown>
  assets?: { data?: { href?: string; 'file:size'?: number } }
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

// ---- the Item read ----

/** the precomputed place statistics on the storage host */
export const STATS = store('gazetteer/stats/')

export interface FoundItem { item: StatsItem; url: string; placeId: string }

/**
 * the statistics Item of a unit: the place's own, else that of its earlier id (`itemUrls`); null when the
 * store holds neither (404; a bucket host answers 403). any other failure is thrown: an Item that is there and cannot
 * be read is never taken for one that is not
 */
export async function findItem(dataset: string, variable: string, placeId: string, fetchFn: typeof fetch = fetch, root = STATS): Promise<FoundItem | null> {
  for (const c of itemUrls(root, dataset, variable, placeId)) {
    const r = await fetchFn(c.url)
    if (r.status === 404 || r.status === 403) continue
    if (!r.ok) throw new Error(`the statistics item did not answer (HTTP ${r.status})`)
    return { item: (await r.json()) as StatsItem, url: c.url, placeId: c.placeId }
  }
  return null
}

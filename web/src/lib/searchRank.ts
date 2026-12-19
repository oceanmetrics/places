// search ranking: a place with computed indicators comes before its twin. the same sanctuary is in the gazetteer twice
// (`places`, NMS:* ids, computed; `noaa_sanctuaries`, ONMS:* ids, nothing computed), and the index orders hits by name
// match then area, so the larger, empty twin used to come first. plain rules, no imports (the home page's entry chunk).
import type { IndexPlace } from '@oceanmetrics/places'

/** the gazetteer collections whose places have computed indicators (the indicators app's default selection, `coll:places`) */
export const COMPUTED_COLLECTIONS: readonly string[] = ['places']

export const isComputedPlace = (p: Pick<IndexPlace, 'collection'>, computed: readonly string[] = COMPUTED_COLLECTIONS): boolean =>
  computed.includes(p.collection)

const nameKey = (p: Pick<IndexPlace, 'name'>) => 'n:' + p.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()

/**
 * hits with the computed places ahead of their twins: a twin is a hit of the same `group_id`, or with no group the same
 * name. each twin set stays where its first member was, its computed members first; every other order is kept.
 */
export function computedFirst<T extends Pick<IndexPlace, 'name' | 'collection' | 'group_id'>>(
  hits: readonly T[], isComputed: (p: T) => boolean = (p) => isComputedPlace(p),
): T[] {
  const key = (p: T) => (p.group_id ? 'g:' + p.group_id : nameKey(p))
  const sets = new Map<string, T[]>()
  const order: string[] = []
  for (const h of hits) {
    const k = key(h)
    if (!sets.has(k)) { sets.set(k, []); order.push(k) }
    sets.get(k)!.push(h)
  }
  return order.flatMap((k) => {
    const hs = sets.get(k)!
    return [...hs.filter(isComputed), ...hs.filter((h) => !isComputed(h))]
  })
}

// which copy of a place leads: in search, and on the pages of its twins. the same sanctuary can be in the gazetteer in
// two computed collections (`noaa_sanctuaries`, ids ONMS:<CODE>, and the legacy `places`, ids NMS:<CODE>) and in layers
// that re-use its lines (the MPA Inventory ...), and the index orders hits by name match then area. plain rules: no
// client is imported (the home page's entry chunk), the search takes the client it runs on. the two slugs are
// @oceanmetrics/places' alias (0.6.0), never spelled here.
//
// three states of the index, one rule:
//   before     noaa_sanctuaries 1.x holds 47 long ids (ONMS:florida-keys-national-marine-sanctuary) with nothing computed,
//              places holds the 18 NMS:<CODE>: the NMS place leads, its page says nothing
//   stage 1    noaa_sanctuaries 2.0.0 (18 ONMS:<CODE>) beside places: the ONMS place leads, the NMS page says it is replaced
//   the cut    noaa_sanctuaries alone: the ONMS place leads, no twin is left to say anything
import type { IndexPlace, SearchOptions } from '@oceanmetrics/places'
import { LEGACY_SANCTUARIES_COLL, SANCTUARIES_COLL } from '@oceanmetrics/places/alias'
import { isSanctuaryId } from './sanctuaries.mjs'

/** the gazetteer collections whose places have computed statistics and indicators, the preferred first */
export const COMPUTED_COLLECTIONS: readonly string[] = [SANCTUARIES_COLL, LEGACY_SANCTUARIES_COLL]

type Row = Pick<IndexPlace, 'collection' | 'place_id'>

/**
 * a place counts as computed when its collection is one of COMPUTED_COLLECTIONS AND its id is a sanctuary's code id
 * (ONMS:<CODE> or NMS:<CODE>: sanctuaries.mjs), the form every statistic and indicator is keyed by. the collection alone
 * is not enough: the 47 long-id rows of `noaa_sanctuaries` 1.x are in a listed collection and have nothing computed.
 * the index has no "computed" column, and the indicators catalog that does know (coverage.parquet, 1.9 MB) is not read
 * to rank a search; the id form is what the index itself can tell.
 */
export const isComputedPlace = (p: Row, computed: readonly string[] = COMPUTED_COLLECTIONS): boolean =>
  computed.includes(p.collection) && isSanctuaryId(p.place_id)

/** where a place stands among the copies of one place: its collection's position in the list when it is computed, after every computed copy when it is not */
export const computedRank = (p: Row, computed: readonly string[] = COMPUTED_COLLECTIONS): number =>
  (isComputedPlace(p, computed) ? computed.indexOf(p.collection) : computed.length)

/**
 * the collections to prefer when copies of one place are grouped (the client's `search({ group, prefer })`): the computed
 * collections the index holds a computed place of, the preferred first. before 2.0.0 that is `places` alone, so no long-id row
 * of `noaa_sanctuaries` is shown ahead of its NMS twin.
 */
export function computedPrefer(rows: readonly Row[], computed: readonly string[] = COMPUTED_COLLECTIONS): string[] {
  const have = new Set<string>()
  for (const r of rows) if (!have.has(r.collection) && isComputedPlace(r, computed)) have.add(r.collection)
  return computed.filter((c) => have.has(c))
}

const nameKey = (p: Pick<IndexPlace, 'name'>) => 'n:' + p.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase()

/**
 * hits with the computed places ahead of their twins, the preferred collection first: a twin is a hit of the same
 * `group_id`, or with no group the same name. each twin set stays where its first member was; every other order is kept.
 */
export function computedFirst<T extends Pick<IndexPlace, 'name' | 'collection' | 'group_id' | 'place_id'>>(
  hits: readonly T[], rank: (p: T) => number = (p) => computedRank(p),
): T[] {
  const key = (p: T) => (p.group_id ? 'g:' + p.group_id : nameKey(p))
  const sets = new Map<string, T[]>()
  const order: string[] = []
  for (const h of hits) {
    const k = key(h)
    if (!sets.has(k)) { sets.set(k, []); order.push(k) }
    sets.get(k)!.push(h)
  }
  return order.flatMap((k) => byPreference(sets.get(k)!, rank))
}

/** copies of one place, the preferred first (a stable sort: copies of one rank keep their order) */
export const byPreference = <T extends Row>(copies: readonly T[], rank: (p: T) => number = (p) => computedRank(p)): T[] =>
  copies.map((c, i) => [c, i] as const).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0])

/**
 * the twin notice: of two places of one dedup group (the index's `group_id`; `copies` are the place's other copies), the
 * page of the one in the less preferred computed collection says it has been replaced and links to the preferred one.
 * so: the computed copy in the most preferred collection, when this place is itself computed in a later one
 * (NMS:<CODE> of `places` once ONMS:<CODE> of `noaa_sanctuaries` is published); null for the preferred place, when no
 * copy is computed, and for a place that is not computed itself (a long-id row, a copy in the MPA Inventory): that page
 * is not replaced, and its Indicators section names the twin that holds the indicators (indicators.ts `twinWithMore`).
 */
export function replacedBy<C extends Row>(me: Row, copies: readonly C[], computed: readonly string[] = COMPUTED_COLLECTIONS): C | null {
  if (!isComputedPlace(me, computed)) return null
  const best = byPreference(copies, (c) => computedRank(c, computed))[0]
  return best && computedRank(best, computed) < computedRank(me, computed) ? best : null
}

/** the part of the places client a search runs on */
export interface SearchClient {
  loadIndex(): Promise<IndexPlace[]>
  search(q: string, opts?: SearchOptions): Promise<IndexPlace[]>
}

/**
 * the search of the pages: one hit per place (its copies in other layers in the hit's `also`), the copy shown being the
 * computed one of the preferred collection, and computed places ahead of the twins that share no group with them.
 */
export async function searchComputedFirst(client: SearchClient, q: string, opts: Pick<SearchOptions, 'limit' | 'collection'> = {}): Promise<IndexPlace[]> {
  const prefer = computedPrefer(await client.loadIndex())
  return computedFirst(await client.search(q, { ...opts, group: true, prefer }))
}

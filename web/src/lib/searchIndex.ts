// the place search of the home page and the bar (audit PLC-08): match quality first, one typo allowed, the place's size
// only to order equal matches, the copies of one place grouped under it, the computed place ahead of its twins, and a
// count of every hit so the page can say "12 of N" and show more. the rows are the index's search columns read by range
// (indexRead.ts `SEARCH_COLUMNS`, about 1.5 of the 5.26 MB). plain functions, tested in searchIndex.test.ts and, for the
// computed copy first, searchRank.test.ts.
// the ranking is the client's (`@oceanmetrics/places/search` 0.7.0: `rankRows`, `groupHits`; the page's own rules moved
// there), run over the rows this page reads by range, not through the client; a hit's words are the place picker's
// (`@oceanmetrics/places-ui` `hitWords`, audit PLT-01): one rule in every app. this module is a lazy chunk (data.svelte.ts
// imports it on the search box's focus or the first search), with its own size line (README "Size budget"); the two rules
// only the search uses (`computedPrefer`, `computedFirst`) live here, not in searchRank.ts, which the first load imports.
import type { IndexPlace } from '@oceanmetrics/places'
import { canonicalColl } from '@oceanmetrics/places/alias'
import { groupHits, rankRows, searchQuery } from '@oceanmetrics/places/search'
import { hitWords, type HitWords } from '@oceanmetrics/places-ui'
import { byPreference, COMPUTED_COLLECTIONS, computedRank, isComputedPlace } from './searchRank'

// ---- the computed copy first (searchRank.ts has the rules the pages share) ----

type Row = Pick<IndexPlace, 'collection' | 'place_id'>

/**
 * the collections to prefer when copies of one place are grouped: the computed collections the index holds a computed
 * place of, the preferred first. before 2.0.0 that is `places` alone, so no long-id row of `noaa_sanctuaries` is shown
 * ahead of its NMS twin.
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

// ---- the search ----

/** a hit as the page lists it: the index row (its copies in other layers in `also`) and its words */
export type SearchHit = IndexPlace & { words: HitWords }

export interface SearchResult {
  /** the hits shown, one per place (its copies in other layers in `also`) */
  hits: SearchHit[]
  /** every place that matches, the shown included */
  total: number
}

/**
 * a hit's words, as every app's place list says them (`@oceanmetrics/places-ui` `hitWords`): "protected area · 3,800 km² ·
 * <its layer's title>", and "Also in N other collections" counted by collection. a place whose area is 0 (a station, a
 * line) says no area, as before.
 */
export const wordsOf = (h: IndexPlace, titleOf: (slug: string) => string | undefined = () => undefined): HitWords =>
  hitWords({ placeType: h.place_type ?? '', collection: h.collection, areaKm2: h.area_km2 || null, also: (h.also ?? []).map((a) => ({ id: a.place_id, collection: a.collection })) }, titleOf)

/**
 * the search: every row that matches, in the collections asked (a legacy slug the index no longer holds stands for its
 * canonical one), best match first and, for equal matches, the larger place first (the client's `rankRows`); the copies
 * of one place (`group_id`) folded into one hit by the client's `groupHits` (the computed one of the preferred collection
 * shown: `computedPrefer`, `computedFirst`), the first `limit` returned with their words (`titleOf` names a collection)
 * and the total. an empty query finds nothing (`rankRows` would list every row).
 */
export function searchRows(rows: readonly IndexPlace[], q: string, opts: { limit?: number; collection?: readonly string[]; rank?: (p: IndexPlace) => number; titleOf?: (slug: string) => string | undefined } = {}): SearchResult {
  const sq = searchQuery(q)
  if (!sq.words.length) return { hits: [], total: 0 }
  const limit = opts.limit ?? 12
  // a layer asked for by a slug the index no longer holds (the legacy sanctuary slug after the cut) is its canonical layer
  const held = (c: string) => canonicalColl(c) === c || rows.some((r) => r.collection === c)
  const colls = opts.collection?.length ? new Set(opts.collection.map((c) => (held(c) ? c : canonicalColl(c)))) : null
  const ranked = rankRows(rows, sq, colls ? (p) => colls.has(p.collection) : undefined)
  const prefer = computedPrefer(rows)
  const rank = opts.rank ?? (() => 0)
  const copyRank = (p: IndexPlace) => { const i = prefer.indexOf(p.collection); return (i < 0 ? prefer.length : i) * 100 + rank(p) }
  const grouped = computedFirst(groupHits(ranked, copyRank))
  return { hits: grouped.slice(0, limit).map((h) => ({ ...h, words: wordsOf(h, opts.titleOf) })), total: grouped.length }
}

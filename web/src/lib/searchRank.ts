// which copy of a place leads: in search, and on the pages of its twins. the same sanctuary can be in the gazetteer in
// two computed collections (`noaa_sanctuaries`, ids ONMS:<CODE>, and the legacy `places`, ids NMS:<CODE>) and in layers
// that re-use its lines (the MPA Inventory ...). plain rules: no client is imported (the home page's entry chunk); the
// search that applies them is searchIndex.ts `searchRows`, which holds the two rules only the search uses
// (`computedPrefer`, `computedFirst`: in the search's lazy chunk, out of the first load). the two slugs are
// @oceanmetrics/places' alias (0.6.0), never spelled here.
//
// three states of the index, one rule:
//   before     noaa_sanctuaries 1.x holds 47 long ids (ONMS:florida-keys-national-marine-sanctuary) with nothing computed,
//              places holds the 18 NMS:<CODE>: the NMS place leads, its page says nothing
//   stage 1    noaa_sanctuaries 2.0.0 (18 ONMS:<CODE>) beside places: the ONMS place leads, the NMS page says it is replaced
//   the cut    noaa_sanctuaries alone: the ONMS place leads, no twin is left to say anything
import type { IndexPlace } from '@oceanmetrics/places'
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

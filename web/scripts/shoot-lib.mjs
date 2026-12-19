// which place pages scripts/shoot.mjs shoots. no browser here, so src/lib/shoot.test.ts can assert it.
import { samePlaceId } from '../src/lib/alias.mjs'

// the CPO task force's two sanctuaries (2026-11-16); CINMS with the layer under the map at a period. the ids are in the
// form the gazetteer holds today (NMS:<CODE>); the next commit ("the cut") moves them to ONMS:<CODE>
export const PLACES = [
  { id: 'NMS:CINMS', query: '?layer=grid:jplMURSST41mday:sst&t=2024-07', filtered: true },
  { id: 'NMS:FGBNMS', query: '' },
]

/**
 * the places to shoot: all of them, none for `--only home`, or the one `--only <id>` names. the id may be in either form
 * of a sanctuary (NMS:CINMS, ONMS:CINMS) and the page shot is the page of the id as given, so both pages of a sanctuary
 * can be shot while both are published.
 * @param {string} only
 * @param {{ id: string, query: string, filtered?: boolean }[]} [places]
 */
export function shotPlaces(only, places = PLACES) {
  if (!only) return places
  return places.filter((p) => samePlaceId(p.id, only)).map((p) => ({ ...p, id: only }))
}

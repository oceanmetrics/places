// which place pages scripts/shoot.mjs shoots. no browser here, so src/lib/shoot.test.ts can assert it.
import { samePlaceId, SANCTUARIES_PREFIX } from '@oceanmetrics/places/alias'

// the CPO task force's two sanctuaries (2026-11-16), by NOAA's site code; CINMS with the layer under the map at a period
export const PLACES = [
  { id: `${SANCTUARIES_PREFIX}CINMS`, query: '?layer=grid:jplMURSST41mday:sst&t=2024-07', filtered: true },
  { id: `${SANCTUARIES_PREFIX}FGBNMS`, query: '' },
]

/**
 * the places to shoot: all of them, none for `--only home`, or the one `--only <id>` names. the id may be in either form
 * of a sanctuary (ONMS:CINMS, or the old NMS:CINMS) and the page shot is the page of the id as given: while both are
 * published they are two pages, and after the cut the old one is the redirect to shoot.
 * @param {string} only
 * @param {{ id: string, query: string, filtered?: boolean }[]} [places]
 */
export function shotPlaces(only, places = PLACES) {
  if (!only) return places
  return places.filter((p) => samePlaceId(p.id, only)).map((p) => ({ ...p, id: only }))
}

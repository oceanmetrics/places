// which ids are a sanctuary's, for every rule that needs to know without reading a catalog: the search rank and the
// twin notice (searchRank.ts), the prerendered pages (scripts/shell-lib.mjs), the SanctuaryWatch bundle (reports.ts) and
// Then vs Now (thenNow.ts). plain .mjs: the prerender script reads it in Node. the two prefixes and their alias are
// @oceanmetrics/places' (its `alias` module has no imports, so no parquet client comes with it)
import { canonicalPlaceId, SANCTUARIES_PREFIX } from '@oceanmetrics/places/alias'

// `ONMS:<CODE>`: NOAA's site code, capitals only (ONMS:FKNMS). the 47 rows of `noaa_sanctuaries` before its 2.0.0 have
// long lower-case ids (ONMS:florida-keys-national-marine-sanctuary[:<unit>]) that this never matches: nothing was computed
// for them, and 2.0.0 retires them without an alias
const CODE_ID = new RegExp(`^${SANCTUARIES_PREFIX}[A-Z]+$`)

/**
 * is the id a sanctuary's in its code form, under either prefix: `ONMS:<CODE>`, or the legacy `NMS:<CODE>` (the same code)?
 * the code form is what every statistic, indicator and prerendered page of a sanctuary is keyed by.
 * @param {string | null | undefined} id
 * @returns {boolean}
 */
export const isSanctuaryId = (id) => CODE_ID.test(canonicalPlaceId(String(id ?? '')))

// A LOCAL STAND-IN, REPLACED IN THE NEXT COMMIT ("the cut"): the names of `@oceanmetrics/places/alias` (0.6.0, in
// oceanmetrics/platform, not on npm yet), stated here so this commit builds on the packages npm has today. when 0.6.0 is
// released, delete this file and alias.test.ts and import the same names from '@oceanmetrics/places/alias'; nothing else
// in the app spells the two slugs or the two prefixes out.
//
// the gazetteer's one sanctuary collection and the names it replaces: the 18 places of NOAA's Office of National Marine
// Sanctuaries are `noaa_sanctuaries`, ids `ONMS:<CODE>` (since its 2.0.0); before it they were the legacy collection
// `places`, ids `NMS:<CODE>`, the same 18 codes. plain .mjs with no imports: the prerender script reads it in Node too.

/** the one sanctuary collection of the gazetteer */
export const SANCTUARIES_COLL = 'noaa_sanctuaries'
/** the prefix of its place ids: `ONMS:<CODE>` */
export const SANCTUARIES_PREFIX = 'ONMS:'
/** the legacy collection it replaces: the same 18 places */
export const LEGACY_SANCTUARIES_COLL = 'places'
/** the prefix of the legacy ids: `NMS:<CODE>`, the same codes */
export const LEGACY_SANCTUARIES_PREFIX = 'NMS:'

/**
 * a place id as the gazetteer writes it now: `NMS:<CODE>` becomes `ONMS:<CODE>` (the prefix alone); every other id is unchanged
 * @param {string} id
 * @returns {string}
 */
export const canonicalPlaceId = (id) =>
  (id.startsWith(LEGACY_SANCTUARIES_PREFIX) ? SANCTUARIES_PREFIX + id.slice(LEGACY_SANCTUARIES_PREFIX.length) : id)

/**
 * a collection slug as the gazetteer writes it now: `places` becomes `noaa_sanctuaries`; every other slug is unchanged
 * @param {string} slug
 * @returns {string}
 */
export const canonicalColl = (slug) => (slug === LEGACY_SANCTUARIES_COLL ? SANCTUARIES_COLL : slug)

/**
 * whether two place ids name one place (`NMS:FKNMS` and `ONMS:FKNMS`)
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export const samePlaceId = (a, b) => canonicalPlaceId(a) === canonicalPlaceId(b)

/**
 * whether two collection slugs name one collection (`places` and `noaa_sanctuaries`)
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
export const sameColl = (a, b) => canonicalColl(a) === canonicalColl(b)

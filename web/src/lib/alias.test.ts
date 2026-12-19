// the local stand-in for @oceanmetrics/places/alias (alias.mjs) and the app's own id rule on top of it (sanctuaries.mjs).
// the stand-in's cases are the package's (oceanmetrics/platform packages/places/test/alias.test.ts): when the package
// replaces alias.mjs, the first describe goes with it and the second stays.
import { describe, expect, it } from 'vitest'
import {
  canonicalColl, canonicalPlaceId, LEGACY_SANCTUARIES_COLL, LEGACY_SANCTUARIES_PREFIX, sameColl, samePlaceId, SANCTUARIES_COLL, SANCTUARIES_PREFIX,
} from './alias.mjs'
import { isSanctuaryId } from './sanctuaries.mjs'

describe('the stand-in for @oceanmetrics/places/alias', () => {
  it('names the one sanctuary collection and the legacy one', () => {
    expect([SANCTUARIES_COLL, SANCTUARIES_PREFIX, LEGACY_SANCTUARIES_COLL, LEGACY_SANCTUARIES_PREFIX]).toEqual(['noaa_sanctuaries', 'ONMS:', 'places', 'NMS:'])
  })

  it('rewrites the prefix of an old id alone, and leaves every other id as it is', () => {
    expect(canonicalPlaceId('NMS:FKNMS')).toBe('ONMS:FKNMS')
    for (const id of ['ONMS:FKNMS', 'MRGID:8371', 'ONMS:florida-keys-national-marine-sanctuary', 'MPAINV:NMS4', 'nms:fknms', ''])
      expect(canonicalPlaceId(id), id).toBe(id)
  })

  it('rewrites the old slug alone', () => {
    expect(canonicalColl('places')).toBe('noaa_sanctuaries')
    for (const s of ['noaa_sanctuaries', 'mr_eez', 'Places', '']) expect(canonicalColl(s), s).toBe(s)
  })

  it('two ids or slugs are the same once both are canonical', () => {
    expect(samePlaceId('NMS:CINMS', 'ONMS:CINMS')).toBe(true)
    expect(samePlaceId('NMS:CINMS', 'ONMS:FKNMS')).toBe(false)
    expect(sameColl('places', 'noaa_sanctuaries')).toBe(true)
    expect(sameColl('places', 'mr_eez')).toBe(false)
  })
})

describe('a sanctuary id', () => {
  it('is a site code under either prefix', () => {
    for (const id of ['ONMS:FKNMS', 'NMS:FKNMS', 'ONMS:MBPR', 'NMS:PMNM']) expect(isSanctuaryId(id), id).toBe(true)
  })

  it('is never a long id of noaa_sanctuaries 1.x, another authority, or nothing', () => {
    for (const id of ['ONMS:florida-keys-national-marine-sanctuary', 'ONMS:flower-garden-banks-national-marine-sanctuary:stetson', 'MPAINV:NMS4', 'ONMS:', 'NMS:', 'XONMS:FKNMS', 'ONMS:FKNMS/x', null, undefined])
      expect(isSanctuaryId(id), String(id)).toBe(false)
  })
})

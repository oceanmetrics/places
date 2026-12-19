// the app's own id rule on top of @oceanmetrics/places' alias (sanctuaries.mjs)
import { describe, expect, it } from 'vitest'
import { isSanctuaryId } from './sanctuaries.mjs'

describe('a sanctuary id', () => {
  it('is a site code under either prefix', () => {
    for (const id of ['ONMS:FKNMS', 'NMS:FKNMS', 'ONMS:MBPR', 'NMS:PMNM']) expect(isSanctuaryId(id), id).toBe(true)
  })

  it('is never a long id of noaa_sanctuaries 1.x, another authority, or nothing', () => {
    for (const id of ['ONMS:florida-keys-national-marine-sanctuary', 'ONMS:flower-garden-banks-national-marine-sanctuary:stetson', 'MPAINV:NMS4', 'ONMS:', 'NMS:', 'XONMS:FKNMS', 'ONMS:FKNMS/x', null, undefined])
      expect(isSanctuaryId(id), String(id)).toBe(false)
  })
})

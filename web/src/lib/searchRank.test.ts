import { describe, expect, it } from 'vitest'
import { computedFirst, COMPUTED_COLLECTIONS, isComputedPlace } from './searchRank'

const hit = (place_id: string, collection: string, name: string, group_id: string | null = null) => ({ place_id, collection, name, group_id })

describe('computedFirst', () => {
  const twin = hit('ONMS:florida-keys', 'noaa_sanctuaries', 'Florida Keys National Marine Sanctuary', 'g1')   // larger, listed first by area
  const real = hit('NMS:FKNMS', 'places', 'Florida Keys National Marine Sanctuary', 'g1')

  it('regression PLC-01: the computed place is first although its twin is larger and came first', () => {
    expect(computedFirst([twin, real]).map((h) => h.place_id)).toEqual(['NMS:FKNMS', 'ONMS:florida-keys'])
  })

  it('twins of one group_id are kept together at the position of the first, computed first', () => {
    const other = hit('MRGID:1', 'mr_eez', 'Florida Straits')
    expect(computedFirst([twin, other, real]).map((h) => h.place_id)).toEqual(['NMS:FKNMS', 'ONMS:florida-keys', 'MRGID:1'])
  })

  it('without a group_id, the same name is a twin (case and accent insensitive)', () => {
    const a = hit('X:1', 'noaa_sanctuaries', 'Flower Garden Banks')
    const b = hit('NMS:FGBNMS', 'places', 'flower garden banks')
    expect(computedFirst([a, b]).map((h) => h.place_id)).toEqual(['NMS:FGBNMS', 'X:1'])
  })

  it('leaves unrelated hits in their order, and an empty list empty', () => {
    const hs = [hit('A', 'x', 'Alpha'), hit('B', 'places', 'Beta'), hit('C', 'x', 'Gamma')]
    expect(computedFirst(hs).map((h) => h.place_id)).toEqual(['A', 'B', 'C'])
    expect(computedFirst([])).toEqual([])
  })

  it('takes the computed test as an argument', () => {
    expect(computedFirst([twin, real], (h) => h.collection === 'noaa_sanctuaries').map((h) => h.place_id)).toEqual(['ONMS:florida-keys', 'NMS:FKNMS'])
    expect(isComputedPlace({ collection: 'places' })).toBe(true)
    expect(COMPUTED_COLLECTIONS).toEqual(['places'])
  })
})

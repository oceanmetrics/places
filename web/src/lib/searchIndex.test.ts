import { describe, expect, it } from 'vitest'
import { LEGACY_SANCTUARIES_COLL, SANCTUARIES_COLL } from '@oceanmetrics/places/alias'
import { groupHits, type IndexPlace } from '@oceanmetrics/places'
import { countLine } from './helpers'
import { matchScore, nearWord, oneEdit, searchRows, wordsOf } from './searchIndex'

const P = (place_id: string, name: string, collection: string, area_km2: number | null = null, extra: Partial<IndexPlace> = {}) =>
  ({ place_id, name, collection, area_km2, group_id: null, keywords: null, ...extra }) as IndexPlace

describe('one typo', () => {
  it('one letter added, dropped, changed or two neighbours swapped; not two edits', () => {
    expect(['montery', 'monterrey', 'montarey', 'montreey', 'monterey'].map((w) => oneEdit(w, 'monterey'))).toEqual([true, true, true, true, true])
    expect(oneEdit('mntry', 'monterey')).toBe(false)
    expect(oneEdit('montrye', 'monterey')).toBe(false)
  })

  it('a typed word of four letters or more against a word or its start', () => {
    expect(nearWord('flroida', 'florida')).toBe(true)
    expect(nearWord('flor', 'florida')).toBe(true)
    expect(nearWord('flro', 'florida')).toBe(true)
    expect(nearWord('fla', 'florida')).toBe(false)       // too short to forgive
    expect(nearWord('glorid', 'florida')).toBe(true)
  })
})

describe('the match tiers (PLC-08: the best match first, not the largest place)', () => {
  const keys = P('ONMS:FKNMS', 'Florida Keys', SANCTUARIES_COLL, 9900)
  it('exact, name prefix, every word a word start, substring, keyword, one typo, none', () => {
    expect(matchScore(keys, 'florida keys')).toBe(0)
    expect(matchScore(keys, 'ONMS:FKNMS')).toBe(0)
    expect(matchScore(keys, 'flor')).toBe(1)
    expect(matchScore(keys, 'keys flo')).toBe(2)
    expect(matchScore(keys, 'eys')).toBe(3)
    expect(matchScore(P('X:1', 'Gulf', 'l', null, { keywords: 'coral reef · lagoon' }), 'reef')).toBe(4)
    expect(matchScore(P('X:1', 'Gulf', 'l', null, { keywords: 'coral reef · lagoon' }), 'lagoon')).toBe(1)
    expect(matchScore(keys, 'florda keys')).toBe(5)
    expect(matchScore(keys, 'fknm')).toBe(3)
    expect(matchScore(keys, 'fknsm')).toBe(5)              // a swapped pair in the id's code
    expect(matchScore(keys, 'georgia')).toBeNull()
  })

  it('regression: a huge EEZ that only contains the text no longer leads a small exact match', () => {
    const rows = [P('MR:1', 'United States Exclusive Economic Zone (Monterey section)', 'eez', 3_000_000), P('ONMS:MBNMS', 'Monterey Bay', SANCTUARIES_COLL, 15_000)]
    expect(searchRows(rows, 'monterey bay').hits.map((h) => h.place_id)).toEqual(['ONMS:MBNMS'])
    expect(searchRows(rows, 'monterey').hits.map((h) => h.place_id)).toEqual(['ONMS:MBNMS', 'MR:1'])
  })

  it('equal matches: the larger place first, then by name', () => {
    const rows = [P('A', 'Reef small', 'l', 5), P('B', 'Reef big', 'l', 500), P('C', 'Reef none', 'l', null)]
    expect(searchRows(rows, 'reef').hits.map((h) => h.place_id)).toEqual(['B', 'A', 'C'])
  })
})

describe('"12 of N" and more', () => {
  const rows = Array.from({ length: 30 }, (_, i) => P(`R:${i}`, `Reef ${i}`, 'l', 100 - i))
  it('the first `limit` hits and the count of all of them', () => {
    const r = searchRows(rows, 'reef')
    expect([r.hits.length, r.total]).toEqual([12, 30])
    expect(searchRows(rows, 'reef', { limit: 24 }).hits).toHaveLength(24)
    expect(countLine(12, 30)).toBe('12 of 30 places')
    expect(countLine(3, 3)).toBe('3 places')
    expect(countLine(1, 1)).toBe('1 place')
    expect(countLine(12, 1340)).toBe('12 of 1,340 places')
  })

  it('a layer scope keeps its layer only; the legacy sanctuary slug reads as the canonical one once the index no longer holds it', () => {
    const rs = [P('ONMS:A', 'Reef A', SANCTUARIES_COLL), P('B', 'Reef B', 'other')]
    expect(searchRows(rs, 'reef', { collection: [LEGACY_SANCTUARIES_COLL] }).hits.map((h) => h.place_id)).toEqual(['ONMS:A'])
    const both = [...rs, P('NMS:A', 'Reef A', LEGACY_SANCTUARIES_COLL)]
    expect(searchRows(both, 'reef', { collection: [LEGACY_SANCTUARIES_COLL] }).hits.map((h) => h.place_id)).toEqual(['NMS:A'])
  })
})

describe('copies of one place', () => {
  it('one hit per group, the computed copy shown and the rest in `also`, counted once', () => {
    const rows = [
      P('MPA:1', 'Channel Islands', 'mpa', 4000, { group_id: 'g' }),
      P('ONMS:CINMS', 'Channel Islands', SANCTUARIES_COLL, 3800, { group_id: 'g' }),
      P('X:9', 'Channel Islands Harbor', 'harbors', 1),
    ]
    const r = searchRows(rows, 'channel islands')
    expect(r.total).toBe(2)
    expect(r.hits[0].place_id).toBe('ONMS:CINMS')
    expect((r.hits[0] as IndexPlace & { also?: IndexPlace[] }).also?.map((a) => a.place_id)).toEqual(['MPA:1'])
  })

  it('the client\'s groupHits (which replaced the page\'s own copy of it) keeps the first copy\'s position and the lowest rank shown', () => {
    const h = [P('a', 'n', 'x', 0, { group_id: 'g' }), P('b', 'o', 'x'), P('c', 'n', 'y', 0, { group_id: 'g' })]
    expect(groupHits(h, (p) => (p.collection === 'y' ? 0 : 1)).map((p) => p.place_id)).toEqual(['c', 'b'])
  })
})

describe('a hit\'s words: the place picker\'s (@oceanmetrics/places-ui hitWords, audit PLT-01)', () => {
  const titles: Record<string, string> = { [SANCTUARIES_COLL]: 'National Marine Sanctuaries', mpa: 'MPA Inventory', psg: 'ProtectedSeas MPAs' }
  const titleOf = (c: string) => titles[c]
  it('kind of place in words, area, the layer\'s title; "Also in N other collections" counted by collection', () => {
    const rows = [
      P('ONMS:CINMS', 'Channel Islands', SANCTUARIES_COLL, 3800.4, { group_id: 'g', place_type: 'protected_area' }),
      P('MPA:1', 'Channel Islands', 'mpa', 4000, { group_id: 'g', place_type: 'mpa' }),
      P('MPA:2', 'Channel Islands', 'mpa', 4000, { group_id: 'g', place_type: 'mpa' }),
      P('PSG:1', 'Channel Islands', 'psg', 4000, { group_id: 'g', place_type: 'mpa' }),
    ]
    const [h] = searchRows(rows, 'channel islands', { titleOf }).hits
    expect(h.words).toEqual({ meta: 'protected area · 3,800 km² · National Marine Sanctuaries', also: 'Also in 2 other collections', alsoTitles: ['MPA Inventory', 'ProtectedSeas MPAs'] })
    expect(h.also?.map((a) => a.place_id)).toEqual(['MPA:1', 'MPA:2', 'PSG:1'])   // every copy is still listed, to open its page
  })
  it('a place with no other copy has no "also"; a layer the manifest does not name is its slug in words; a place of no area says none', () => {
    expect(wordsOf(P('C:1', 'Station 1', 'calcofi_stations', 0, { place_type: 'station' }))).toEqual({ meta: 'station · calcofi stations', also: null, alsoTitles: [] })
    expect(wordsOf(P('C:2', 'Line 2', 'calcofi_lines', null, { place_type: 'transect' }), titleOf).meta).toBe('transect · calcofi lines')
  })
})

import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { LEGACY_SANCTUARIES_COLL, SANCTUARIES_COLL } from '@oceanmetrics/places/alias'
import { groupHits } from '@oceanmetrics/places/search'
import type { IndexPlace } from '@oceanmetrics/places'
import { countLine } from './helpers'
import { openIndexFile, readColumns, SEARCH_COLUMNS, toIndexPlace } from './indexRead'
import { searchRows, wordsOf } from './searchIndex'

// the match rules themselves (the tiers, one typo, the order of equal matches) are `@oceanmetrics/places/search`'s and
// are tested there; these tests hold what the page lists for a query

const P = (place_id: string, name: string, collection: string, area_km2: number | null = null, extra: Partial<IndexPlace> = {}) =>
  ({ place_id, name, collection, area_km2, group_id: null, keywords: null, ...extra }) as IndexPlace
const ids = (rows: readonly IndexPlace[], q: string, opts: Parameters<typeof searchRows>[2] = {}) => searchRows(rows, q, opts).hits.map((h) => h.place_id)

describe('the match tiers (PLC-08: the best match first, not the largest place)', () => {
  it('exact, name prefix, every word a word start, substring, keyword, one typo, none: in that order, whatever their size', () => {
    const rows = [
      P('T:5', 'Floridia Keys', 'l', 10_000_000),                                      // one typo ("florida" ~ "floridia")
      P('T:4', 'Southeast Shelf', 'l', 1_000_000, { keywords: 'florida keys region · reef' }),   // a keyword, not the whole query
      P('T:florida-keys', 'Gulf Zone', 'l', 100_000),                                  // inside the id
      P('T:2', 'Keys of Florida', 'l', 1_000),                                         // every word starts a word of the name
      P('T:1', 'Florida Keys Reef Tract', 'l', 100),                                   // the name's start
      P('T:0', 'Florida Keys', 'l', 10),                                               // the name itself
      P('T:x', 'Georgia', 'l', 1),
    ]
    expect(ids(rows, 'florida keys')).toEqual(['T:0', 'T:1', 'T:2', 'T:florida-keys', 'T:4', 'T:5'])
  })

  it('an id exactly, inside an id, and one typo in an id\'s code; a keyword that is the whole query is a name\'s start', () => {
    const keys = P('ONMS:FKNMS', 'Florida Keys', SANCTUARIES_COLL, 9900)
    const big = P('MR:1', 'Florida Keys Shelf', 'eez', 3_000_000)
    expect(ids([big, keys], 'ONMS:FKNMS')).toEqual(['ONMS:FKNMS'])
    expect(ids([big, keys], 'fknm')).toEqual(['ONMS:FKNMS'])
    expect(ids([big, keys], 'fknsm')).toEqual(['ONMS:FKNMS'])              // a swapped pair in the id's code
    const lagoon = P('X:1', 'Gulf', 'l', 1, { keywords: 'coral reef · lagoon' })
    expect(ids([P('X:2', 'Bluelagoon', 'l', 1000), lagoon], 'lagoon')).toEqual(['X:1', 'X:2'])
    expect(ids([lagoon, P('X:3', 'Reef Point', 'l', 1)], 'reef')).toEqual(['X:3', 'X:1'])
  })

  it('a word starts after a space, - _ / , . ( ) \' ’ or :', () => {
    const rows = [P('A', 'Oneill Bank', 'l', 1000), P('B', 'O\'Neill Reef', 'l', 1), P('C', 'Bank.Neill', 'l', 2), P('D', 'Cape O’Neill', 'l', 3), P('E', 'Zone:Neill', 'l', 0.5)]
    expect(ids(rows, 'neill')).toEqual(['D', 'C', 'B', 'E', 'A'])
  })

  it('regression: "montery" finds Monterey Bay (one typo; the place picker\'s 0.6.0 client found nothing)', () => {
    const rows = [P('ONMS:MBNMS', 'Monterey Bay', SANCTUARIES_COLL, 15_783), P('X:1', 'Montara Point', 'l', 50)]
    expect(ids(rows, 'montery')).toEqual(['ONMS:MBNMS'])
    expect(ids(rows, 'montery bay')).toEqual(['ONMS:MBNMS'])
    expect(ids(rows, 'mntry')).toEqual([])                                  // two edits are not forgiven
  })

  it('an empty query finds nothing (the shared rankRows would list every row)', () => {
    const rows = [P('A', 'Reef', 'l', 1)]
    expect(searchRows(rows, '')).toEqual({ hits: [], total: 0 })
    expect(searchRows(rows, '   ', { collection: ['l'] })).toEqual({ hits: [], total: 0 })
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

describe('end to end: a synthetic index read as the page reads it (indexRead.ts SEARCH_COLUMNS), then searched', () => {
  // made-up rows in the gazetteer's shape: the sanctuaries under their code ids, copies of them in other layers (one
  // group_id each), a few other places that share words, and a large EEZ with keywords. sorted by collection.
  const C = SANCTUARIES_COLL
  const ROWS: Partial<IndexPlace>[] = [
    { place_id: 'MR:8456', name: 'United States Exclusive Economic Zone', place_type: 'eez', collection: 'eez', area_km2: 8_000_000, keywords: 'united states · usa' },
    { place_id: 'HB:1', name: 'Monterey Harbor', place_type: 'harbor', collection: 'harbors', area_km2: 2 },
    { place_id: 'HB:2', name: 'Channel Islands Harbor', place_type: 'harbor', collection: 'harbors', area_km2: 1 },
    { place_id: 'MPAINV:1', name: 'Monterey Bay National Marine Sanctuary', place_type: 'mpa', collection: 'mpa_inventory', area_km2: 15_800, group_id: 'g1' },
    { place_id: 'MPAINV:2', name: 'Channel Islands National Marine Sanctuary', place_type: 'mpa', collection: 'mpa_inventory', area_km2: 4_000, group_id: 'g2' },
    { place_id: 'MPAINV:3', name: 'Florida Keys National Marine Sanctuary', place_type: 'mpa', collection: 'mpa_inventory', area_km2: 9_800, group_id: 'g3' },
    { place_id: 'NP:CHIS', name: 'Channel Islands National Park', place_type: 'park', collection: 'national_parks', area_km2: 1_000 },
    { place_id: 'NP:DRTO', name: 'Dry Tortugas', place_type: 'park', collection: 'national_parks', area_km2: 260, keywords: 'florida keys · tortugas' },
    { place_id: 'ONMS:CINMS', name: 'Channel Islands', place_type: 'sanctuary', collection: C, area_km2: 3_800, group_id: 'g2' },
    { place_id: 'ONMS:FKNMS', name: 'Florida Keys', place_type: 'sanctuary', collection: C, area_km2: 9_900, group_id: 'g3' },
    { place_id: 'ONMS:MBNMS', name: 'Monterey Bay', place_type: 'sanctuary', collection: C, area_km2: 15_783, group_id: 'g1' },
    { place_id: 'RF:1', name: 'Florida Keys Reef Tract', place_type: 'reef', collection: 'reefs', area_km2: 300 },
    { place_id: 'SM:1', name: 'Point Monterey Marine Reserve', place_type: 'mpa', collection: 'state_mpas', area_km2: 30 },
  ]
  const col = (name: string, type: 'STRING' | 'DOUBLE') => ({ name, type, data: ROWS.map((r) => (r as Record<string, unknown>)[name] ?? null), nullable: true })
  const FILE = parquetWriteBuffer({
    columnData: [col('place_id', 'STRING'), col('name', 'STRING'), col('place_type', 'STRING'), col('collection', 'STRING'), col('area_km2', 'DOUBLE'), col('group_id', 'STRING'), col('keywords', 'STRING')],
    rowGroupSize: 5, codec: 'UNCOMPRESSED',
  })
  // a host that ignores ranges: the reader keeps the whole file it is sent
  const fetchFn = (async () => new Response(new Uint8Array(FILE).slice(), { status: 200 })) as typeof fetch
  const read = async () => {
    const f = await openIndexFile('https://t/index/places_index.parquet', fetchFn)
    return (await readColumns(f, SEARCH_COLUMNS, undefined, fetchFn)).map(toIndexPlace)
  }
  const top5 = (rows: IndexPlace[], q: string) => searchRows(rows, q, { limit: 5 }).hits.map((h) => [h.place_id, ...(h.also ?? []).map((a) => a.place_id)].join(' + '))

  it('the first five hits of the queries checked against the live site', async () => {
    const rows = await read()
    expect(rows).toHaveLength(ROWS.length)
    expect(top5(rows, 'monterey')).toEqual(['ONMS:MBNMS + MPAINV:1', 'HB:1', 'SM:1'])
    expect(top5(rows, 'montery')).toEqual(['ONMS:MBNMS + MPAINV:1', 'SM:1', 'HB:1'])   // all one typo away: by size
    expect(top5(rows, 'channel islands')).toEqual(['ONMS:CINMS + MPAINV:2', 'NP:CHIS', 'HB:2'])
    expect(top5(rows, 'florida keys')).toEqual(['ONMS:FKNMS + MPAINV:3', 'RF:1', 'NP:DRTO'])
    expect(top5(rows, 'ONMS:FKNMS')).toEqual(['ONMS:FKNMS'])                           // its copies hold other ids
    expect(searchRows(rows, 'national marine sanctuary').total).toBe(3)
  })
})

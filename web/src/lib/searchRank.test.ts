import { createClient } from '@oceanmetrics/places'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { describe, expect, it } from 'vitest'
import { byPreference, computedFirst, computedPrefer, computedRank, COMPUTED_COLLECTIONS, isComputedPlace, replacedBy, searchComputedFirst } from './searchRank'

const hit = (place_id: string, collection: string, name: string, group_id: string | null = null, area_km2 = 1) => ({ place_id, collection, name, group_id, area_km2 })
const ids = (hs: readonly { place_id: string }[]) => hs.map((h) => h.place_id)

// one sanctuary as the index holds it in each state of the rollout (synthetic rows; the group is the index's dedup group)
const FK = 'Florida Keys National Marine Sanctuary', G = 'mpa_inventory/MPAINV:NMS4'
const LONG = hit('ONMS:florida-keys-national-marine-sanctuary', 'noaa_sanctuaries', FK, G, 11773)   // 1.x: larger, so first by area
const UNIT = hit('ONMS:flower-garden-banks-national-marine-sanctuary:stetson', 'noaa_sanctuaries', 'Flower Garden Banks National Marine Sanctuary - Stetson', null, 2)
const NMS = hit('NMS:FKNMS', 'places', FK, G, 9875)
const ONMS = hit('ONMS:FKNMS', 'noaa_sanctuaries', FK, G, 11773)
const MPA = hit('MPAINV:NMS4', 'mpa_inventory', FK, G, 9800)
const STATES = { today: [LONG, UNIT, NMS, MPA], stage1: [ONMS, NMS, MPA], cut: [ONMS, MPA] }

/** the places client over a synthetic gazetteer: an index parquet of `rows` and a layers.json of their collections */
function clientOf(rows: ReturnType<typeof hit>[]) {
  const col = (name: keyof ReturnType<typeof hit>, type: 'STRING' | 'DOUBLE') => ({ name, data: rows.map((r) => r[name]), type, nullable: true })
  const index = parquetWriteBuffer({ columnData: [col('place_id', 'STRING'), col('name', 'STRING'), col('collection', 'STRING'), col('group_id', 'STRING'), col('area_km2', 'DOUBLE')] })
  const rank: Record<string, number> = { noaa_sanctuaries: 0, mpa_inventory: 1, places: 2 }   // gazetteer/dedup.py SEARCH_RANK
  const layers = [...new Set(rows.map((r) => r.collection))].map((slug) => ({ slug, collection: slug, title: slug, kind: 'vector', access: 'public', search_rank: rank[slug] ?? 0 }))
  const fetch = (async (u: RequestInfo | URL) => {
    const url = String(u)
    if (url.endsWith('index/places_index.parquet')) return new Response(index.slice(0))
    if (url.endsWith('index/layers.json')) return new Response(JSON.stringify(layers))
    return new Response('', { status: 404 })
  }) as typeof globalThis.fetch
  return createClient({ base: 'https://gaz.test/', fetch })
}

describe('which place counts as computed', () => {
  it('the computed collections are noaa_sanctuaries then places, in that order of preference', () => {
    expect(COMPUTED_COLLECTIONS).toEqual(['noaa_sanctuaries', 'places'])
  })

  it('a listed collection is not enough: the id must be a sanctuary code id, so no long-id row of noaa_sanctuaries 1.x is computed', () => {
    expect([ONMS, NMS].map((p) => isComputedPlace(p))).toEqual([true, true])
    expect([LONG, UNIT, MPA].map((p) => isComputedPlace(p))).toEqual([false, false, false])
    expect(isComputedPlace({ collection: 'mpa_inventory', place_id: 'NMS:FKNMS' })).toBe(false)   // a code id outside the computed collections
  })

  it('ranks a computed place by its collection, and every other copy after them', () => {
    expect([ONMS, NMS, LONG, MPA].map((p) => computedRank(p))).toEqual([0, 1, 2, 2])
    expect(ids(byPreference([MPA, LONG, NMS, ONMS]))).toEqual(['ONMS:FKNMS', 'NMS:FKNMS', 'MPAINV:NMS4', LONG.place_id])   // equal ranks keep their order
  })
})

describe('the search in the three states of the index', () => {
  it('today (47 long ONMS ids with nothing computed, 18 NMS computed): the NMS place leads, no long-id row does', async () => {
    expect(computedPrefer(STATES.today)).toEqual(['places'])
    const [first, ...rest] = await searchComputedFirst(clientOf(STATES.today), 'florida keys')
    expect(first.place_id).toBe('NMS:FKNMS')
    expect(ids(first.also ?? [])).toEqual([LONG.place_id, 'MPAINV:NMS4'])
    expect(rest).toEqual([])
  })

  it('stage 1 (18 ONMS:<CODE> beside the 18 NMS:<CODE>): the ONMS place leads, its NMS twin first among the copies', async () => {
    expect(computedPrefer(STATES.stage1)).toEqual(['noaa_sanctuaries', 'places'])
    const [first] = await searchComputedFirst(clientOf(STATES.stage1), 'florida keys')
    expect(first.place_id).toBe('ONMS:FKNMS')
    expect(ids(first.also ?? [])).toEqual(['NMS:FKNMS', 'MPAINV:NMS4'])
  })

  it('after the cut (ONMS:<CODE> alone): the ONMS place leads and no slug of the retired collection is asked for', async () => {
    expect(computedPrefer(STATES.cut)).toEqual(['noaa_sanctuaries'])
    const [first] = await searchComputedFirst(clientOf(STATES.cut), 'florida keys')
    expect(first.place_id).toBe('ONMS:FKNMS')
    expect(ids(first.also ?? [])).toEqual(['MPAINV:NMS4'])
  })

  it('a search by id finds the place in every state, and the limit and the collections are passed on', async () => {
    expect(ids(await searchComputedFirst(clientOf(STATES.stage1), 'NMS:FKNMS'))).toEqual(['ONMS:FKNMS'])   // "nms:fknms" is in both ids: one grouped hit
    expect(ids(await searchComputedFirst(clientOf(STATES.stage1), 'florida keys', { collection: ['places'] }))).toEqual(['NMS:FKNMS'])
    expect(await searchComputedFirst(clientOf(STATES.today), 'sanctuary', { limit: 1 })).toHaveLength(1)
  })
})

describe('computedFirst', () => {
  it('regression PLC-01: the computed place is first although its twin is larger and came first', () => {
    expect(ids(computedFirst([LONG, NMS]))).toEqual(['NMS:FKNMS', LONG.place_id])
  })

  it('twins of one group_id are kept together at the position of the first, the preferred collection first', () => {
    const other = hit('MRGID:1', 'mr_eez', 'Florida Straits')
    expect(ids(computedFirst([MPA, other, NMS, ONMS]))).toEqual(['ONMS:FKNMS', 'NMS:FKNMS', 'MPAINV:NMS4', 'MRGID:1'])
  })

  it('without a group_id, the same name is a twin (case and accent insensitive): a pair the index did not group still leads with ONMS', () => {
    const a = hit('NMS:PMNM', 'places', 'Papahānaumokuākea Marine National Monument')
    const b = hit('ONMS:PMNM', 'noaa_sanctuaries', 'papahanaumokuakea marine national monument')
    expect(ids(computedFirst([a, b]))).toEqual(['ONMS:PMNM', 'NMS:PMNM'])
  })

  it('leaves unrelated hits in their order, and an empty list empty', () => {
    const hs = [hit('A', 'x', 'Alpha'), hit('NMS:B', 'places', 'Beta'), hit('C', 'x', 'Gamma')]
    expect(ids(computedFirst(hs))).toEqual(['A', 'NMS:B', 'C'])
    expect(computedFirst([])).toEqual([])
  })

  it('takes the rank as an argument', () => {
    expect(ids(computedFirst([ONMS, NMS], (h) => (h.collection === 'places' ? 0 : 1)))).toEqual(['NMS:FKNMS', 'ONMS:FKNMS'])
  })
})

describe('the twin notice: which page says it is replaced, in the three states', () => {
  it('today: nobody is replaced (the long-id twin is not computed, and is not replaced either: its Indicators section names the NMS place)', () => {
    expect(replacedBy(NMS, [LONG, MPA])).toBeNull()
    expect(replacedBy(LONG, [NMS, MPA])).toBeNull()
  })

  it('stage 1: the NMS page is replaced by its ONMS twin; the ONMS page and the copies in other layers are not', () => {
    expect(replacedBy(NMS, [MPA, ONMS])).toBe(ONMS)
    expect(replacedBy(ONMS, [NMS, MPA])).toBeNull()
    expect(replacedBy(MPA, [ONMS, NMS])).toBeNull()
  })

  it('after the cut: nothing is left to say', () => {
    expect(replacedBy(ONMS, [MPA])).toBeNull()
    expect(replacedBy(ONMS, [])).toBeNull()
  })

  it('is general: the order of the list decides, not the names in it', () => {
    const order = ['b', 'a']
    const a = { collection: 'a', place_id: 'NMS:X' }, b = { collection: 'b', place_id: 'ONMS:X' }
    expect(replacedBy(a, [b], order)).toBe(b)
    expect(replacedBy(b, [a], order)).toBeNull()
  })
})

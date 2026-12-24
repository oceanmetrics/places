import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import {
  GROUP_PAGE, NO_REGION, OPEN_ALL_MAX, collectionIndexUrl, countLine, groupByRegion, readRegions, repeatedNames, shown, startOpen, type RegionGroup,
} from './layerRegions'

// synthetic rows of a per-collection index file (ids, names and regions made up; the region names are FAO's form)
const ROWS = [
  { place_id: 'T:3', name: 'Charlie', region: 'Pacific, Northeast' },
  { place_id: 'T:1', name: 'alpha', region: 'Atlantic, Northwest' },
  { place_id: 'T:4', name: 'Delta', region: null },
  { place_id: 'T:2', name: 'Bravo', region: 'Atlantic, Northwest' },
  { place_id: 'T:5', name: 'Echo', region: '' },
  { place_id: 'T:6', name: null, region: 'Pacific, Northeast' },
]

const fileOf = (rows: Record<string, unknown>[], cols = ['place_id', 'name', 'region'], rowGroupSize = 100) => parquetWriteBuffer({
  columnData: [
    ...cols.map((c) => ({ name: c, type: 'STRING' as const, data: rows.map((r) => (r[c] ?? null) as string | null), nullable: true })),
    { name: 'attribution', type: 'STRING' as const, data: rows.map((r) => `an attribution line for ${r.place_id} `.repeat(40)), nullable: true },
  ],
  rowGroupSize, codec: 'UNCOMPRESSED',
})

/** a storage host that answers ranges (206 with content-range) or a status, counting the bytes it sends */
function host(file: ArrayBuffer | null, status = 200) {
  const log = { bytes: 0, requests: 0 }
  const fetchFn = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    log.requests++
    if (!file) return new Response('{"error":"not found"}', { status })
    const all = new Uint8Array(file)
    const range = new Headers(init?.headers).get('range')
    if (!range) { log.bytes += all.byteLength; return new Response(all.slice(), { status: 200 }) }
    const [, a, b] = /bytes=(\d*)-(\d*)/.exec(range)!
    const start = Math.max(0, a === '' ? all.byteLength - Number(b) : Number(a)), end = a === '' ? all.byteLength : Number(b) + 1
    const part = all.slice(start, end)
    log.bytes += part.byteLength
    return new Response(part, { status: 206, headers: { 'content-range': `bytes ${start}-${end - 1}/${all.byteLength}` } })
  }) as typeof fetch
  return { fetchFn, log }
}

describe('groupByRegion', () => {
  it('one group per region, regions A-Z', () => {
    expect(groupByRegion(ROWS).map((g) => g.label)).toEqual(['Atlantic, Northwest', 'Pacific, Northeast', NO_REGION])
  })
  it('the places of a group A-Z by name, case aside, then by id', () => {
    expect(groupByRegion(ROWS)[0].places).toEqual([{ id: 'T:1', name: 'alpha' }, { id: 'T:2', name: 'Bravo' }])
    expect(groupByRegion([{ place_id: 'B:2', name: 'Same', region: 'R' }, { place_id: 'B:10', name: 'Same', region: 'R' }, { place_id: 'B:1', name: 'Same', region: 'R' }])[0].places.map((p) => p.id))
      .toEqual(['B:1', 'B:2', 'B:10'])
  })
  it('a null or blank region goes to "No region", the last group, with region null', () => {
    const last = groupByRegion(ROWS).at(-1)!
    expect(last).toEqual({ region: null, label: NO_REGION, places: [{ id: 'T:4', name: 'Delta' }, { id: 'T:5', name: 'Echo' }] })
    expect(groupByRegion([{ place_id: 'Z:1', name: 'Zulu', region: null }, { place_id: 'A:1', name: 'Able', region: 'Zz last by name' }]).map((g) => g.label))
      .toEqual(['Zz last by name', NO_REGION])
  })
  it('a place without a name is named by its id; a row without an id is left out', () => {
    expect(groupByRegion(ROWS)[1].places).toEqual([{ id: 'T:3', name: 'Charlie' }, { id: 'T:6', name: 'T:6' }])
    expect(groupByRegion([{ place_id: null, name: 'Ghost', region: 'R' }, { place_id: '  ', name: 'Ghost', region: 'R' }])).toEqual([])
  })
})

describe('the words and the folding', () => {
  const g = groupByRegion(ROWS)
  it('counts places, regions and the places with no region', () => {
    expect(countLine(g)).toBe('6 places in 2 regions; 2 have no region.')
    expect(countLine(groupByRegion([{ place_id: 'A', name: 'A', region: 'R' }]))).toBe('1 place in 1 region.')
    expect(countLine(groupByRegion([{ place_id: 'A', name: 'A', region: 'R' }, { place_id: 'B', name: 'B', region: null }]))).toBe('2 places in 1 region; 1 has no region.')
    expect(countLine(groupByRegion([{ place_id: 'A', name: 'A', region: null }]))).toBe('1 place; it has no region.')
    expect(countLine(groupByRegion([{ place_id: 'A', name: 'A', region: null }, { place_id: 'B', name: 'B', region: null }]))).toBe('2 places; none has a region.')
  })
  it('a small layer opens every group, a big one none', () => {
    const many = (n: number): RegionGroup[] => [{ region: 'R', label: 'R', places: Array.from({ length: n }, (_, i) => ({ id: `P:${i}`, name: `P ${i}` })) }]
    expect(startOpen(many(OPEN_ALL_MAX))).toBe(true)
    expect(startOpen(many(OPEN_ALL_MAX + 1))).toBe(false)
  })
  it('a group lists its first GROUP_PAGE places until "Show all"', () => {
    const big: RegionGroup = { region: 'R', label: 'R', places: Array.from({ length: GROUP_PAGE + 5 }, (_, i) => ({ id: `P:${i}`, name: `P ${i}` })) }
    expect(shown(big, false)).toHaveLength(GROUP_PAGE)
    expect(shown(big, true)).toHaveLength(GROUP_PAGE + 5)
    expect(shown(g[0], false)).toHaveLength(2)
  })
  it('a name that occurs twice in a group is marked, so its places also show their ids', () => {
    expect([...repeatedNames([{ id: 'A', name: 'Bay' }, { id: 'B', name: 'Cove' }, { id: 'C', name: 'Bay' }])]).toEqual(['Bay'])
    expect(repeatedNames(g[0].places).size).toBe(0)
  })
  it('the file of a layer is index/collections/<slug>.parquet under the data root', () => {
    expect(collectionIndexUrl('https://storage.oceanmetrics.io/gazetteer/', 'mr_eez')).toBe('https://storage.oceanmetrics.io/gazetteer/index/collections/mr_eez.parquet')
  })
})

describe('readRegions', () => {
  const URL_ = 'https://t/gazetteer/index/collections/test_layer.parquet'
  it('reads the file into groups', async () => {
    const { fetchFn } = host(fileOf(ROWS))
    expect((await readRegions(URL_, fetchFn))?.map((x) => [x.label, x.places.length])).toEqual([['Atlantic, Northwest', 2], ['Pacific, Northeast', 2], [NO_REGION, 2]])
  })
  it('a big file: only the footer and the three columns are read, not the rest', async () => {
    const rows = Array.from({ length: 600 }, (_, i) => ({ place_id: `B:${i}`, name: `Place ${i}`, region: i % 3 ? 'Atlantic, Northwest' : null }))
    const file = fileOf(rows, undefined, 200)
    const { fetchFn, log } = host(file)
    const got = await readRegions(URL_, fetchFn)
    expect(got?.map((x) => x.places.length)).toEqual([400, 200])
    expect(log.bytes).toBeLessThan(file.byteLength / 2)
  })
  it('a missing file (404) is null: the page draws nothing', async () => {
    const { fetchFn } = host(null, 404)
    expect(await readRegions(URL_, fetchFn)).toBeNull()
  })
  it('a failed read is null', async () => {
    const fetchFn = (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch
    expect(await readRegions(URL_, fetchFn)).toBeNull()
    const { fetchFn: junk } = host(new TextEncoder().encode('not a parquet file at all, just bytes PAR1').buffer as ArrayBuffer)
    expect(await readRegions(URL_, junk)).toBeNull()
  })
  it('a file of index 1.0 (no region column) is null', async () => {
    const { fetchFn } = host(fileOf(ROWS, ['place_id', 'name']))
    expect(await readRegions(URL_, fetchFn)).toBeNull()
  })
  it('a file with no rows is null', async () => {
    const { fetchFn } = host(fileOf([{ place_id: null, name: 'x', region: 'R' }]))
    expect(await readRegions(URL_, fetchFn)).toBeNull()
  })
})

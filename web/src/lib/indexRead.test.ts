import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import {
  columnSpans, copiesOf, groupsHoldingText, groupStarts, indexFetch, lookupPlace, mergeSpans, missingSpans, openIndexFile, readColumns, toIndexPlace,
} from './indexRead'
import { pickRow, rankCopies, readPlace, searchText } from './placeRead'

// a synthetic places index as the gazetteer writes it: sorted by collection, row groups of 10. ids and names are made up
const ROWS = [
  ...Array.from({ length: 10 }, (_, i) => ({ place_id: `LA:${String(i).padStart(2, '0')}`, name: `Alpha ${i}`, collection: 'layer_a', group_id: i === 3 ? 'g1' : null, area_km2: 10 + i })),
  ...Array.from({ length: 10 }, (_, i) => ({ place_id: `LB:${String(i).padStart(2, '0')}`, name: `Beta ${i}`, collection: 'layer_b', group_id: i === 7 ? 'g1' : null, area_km2: 20 + i })),
  // a sanctuary under its canonical id, and a long-id row of a second layer
  { place_id: 'ONMS:AAA', name: 'Aaa Sanctuary', collection: 'layer_s', group_id: 'g1', area_km2: 99 },
  ...Array.from({ length: 9 }, (_, i) => ({ place_id: `ONMS:Z${i}`, name: `Zed ${i}`, collection: 'layer_s', group_id: null, area_km2: 1 })),
]
const col = (name: string, type: 'STRING' | 'DOUBLE') => ({ name, type, data: ROWS.map((r) => (r as Record<string, unknown>)[name] ?? null), nullable: true })
const FILE = parquetWriteBuffer({
  columnData: [col('place_id', 'STRING'), col('name', 'STRING'), col('collection', 'STRING'), col('area_km2', 'DOUBLE'), col('group_id', 'STRING'),
    { name: 'attribution', type: 'STRING', data: ROWS.map((r) => `a long attribution line for ${r.place_id} `.repeat(200)), nullable: true }],
  rowGroupSize: 10, codec: 'UNCOMPRESSED',
})
const URL_ = 'https://t/index/places_index.parquet'

/** a storage host that answers ranges (206 with content-range), counting what it sends */
function host(file = FILE, ranges = true) {
  const log = { bytes: 0, requests: 0 }
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    log.requests++
    const range = new Headers(init?.headers).get('range')
    const all = new Uint8Array(file)
    if (!range || !ranges) { log.bytes += all.byteLength; return new Response(all.slice(), { status: 200 }) }
    const [, a, b] = /bytes=(\d*)-(\d*)/.exec(range)!
    const start = a === '' ? all.byteLength - Number(b) : Number(a), end = a === '' ? all.byteLength : Number(b) + 1
    const part = all.slice(Math.max(0, start), end)
    log.bytes += part.byteLength
    return new Response(part, { status: 206, headers: { 'content-range': `bytes ${Math.max(0, start)}-${end - 1}/${all.byteLength}` } })
  }) as typeof fetch
  return { fetchFn, log }
}

describe('byte spans', () => {
  it('merges spans that touch or lie within the gap, sorted', () => {
    expect(mergeSpans([{ start: 10, end: 20 }, { start: 0, end: 5 }, { start: 20, end: 25 }, { start: 30, end: 31 }])).toEqual([{ start: 0, end: 5 }, { start: 10, end: 25 }, { start: 30, end: 31 }])
    expect(mergeSpans([{ start: 0, end: 5 }, { start: 8, end: 9 }], 3)).toEqual([{ start: 0, end: 9 }])
    expect(mergeSpans([{ start: 4, end: 4 }])).toEqual([])
  })

  it('the parts of a want that the bytes read do not cover', () => {
    expect(missingSpans([{ start: 0, end: 100 }], [{ start: 10, end: 20 }, { start: 50, end: 120 }])).toEqual([{ start: 0, end: 10 }, { start: 20, end: 50 }])
    expect(missingSpans([{ start: 0, end: 10 }], [{ start: 0, end: 10 }])).toEqual([])
  })

  it('a column\'s chunks by its top-level name: a struct\'s leaves come with it, from the dictionary page when there is one', () => {
    const cc = (path: string[], data: number, size: number, dict?: number) => ({ meta_data: { path_in_schema: path, data_page_offset: BigInt(data), dictionary_page_offset: dict === undefined ? undefined : BigInt(dict), total_compressed_size: BigInt(size) } })
    const md = { row_groups: [
      { num_rows: 5n, columns: [cc(['place_id'], 4, 10), cc(['bbox', 'xmin'], 14, 8), cc(['bbox', 'ymin'], 22, 8), cc(['name'], 40, 6, 30)] },
      { num_rows: 3n, columns: [cc(['place_id'], 100, 10), cc(['bbox', 'xmin'], 110, 8), cc(['bbox', 'ymin'], 118, 8), cc(['name'], 126, 6)] },
    ] } as never
    expect(columnSpans(md, ['bbox'])).toEqual([{ start: 14, end: 30 }, { start: 110, end: 126 }])
    expect(columnSpans(md, ['name'], [0])).toEqual([{ start: 30, end: 36 }])
    expect(groupStarts(md)).toEqual([0, 5, 8])
  })
})

describe('the index read by range (PLC-07)', () => {
  it('the footer comes with one suffix range, the file\'s size from content-range', async () => {
    const { fetchFn, log } = host()
    const f = await openIndexFile(URL_, fetchFn, 4096)
    expect([f.size, f.metadata.row_groups.length, log.requests]).toEqual([FILE.byteLength, 3, 1])
    expect([...f.columns]).toEqual(['place_id', 'name', 'collection', 'area_km2', 'group_id', 'attribution'])
  })

  it('the row groups whose place_id statistics can hold an id', async () => {
    const f = await openIndexFile(URL_, host().fetchFn, 4096)
    expect(groupsHoldingText(f.metadata, 'place_id', ['LB:04'])).toEqual([1])
    expect(groupsHoldingText(f.metadata, 'place_id', ['ONMS:AAA', 'LA:09'])).toEqual([0, 2])
    expect(groupsHoldingText(f.metadata, 'place_id', ['QQ:1'])).toEqual([])
  })

  it('reads only the column chunks asked for, each byte once', async () => {
    const { fetchFn, log } = host()
    const f = await openIndexFile(URL_, fetchFn, 4096)
    const rows = await readColumns(f, ['place_id', 'name'], [1], fetchFn)
    expect(rows.map((r) => [r.place_id, r._row]).slice(0, 2)).toEqual([['LB:00', 10], ['LB:01', 11]])
    const after = log.bytes
    await readColumns(f, ['name'], [1], fetchFn)
    expect(log.bytes).toBe(after)                       // nothing read twice
    expect(log.bytes).toBeLessThan(FILE.byteLength / 3)
  })

  it('a server that ignores ranges: the whole file once, then nothing more', async () => {
    const { fetchFn, log } = host(FILE, false)
    const f = await openIndexFile(URL_, fetchFn, 4096)
    const rows = await readColumns(f, ['place_id'], undefined, fetchFn)
    expect(rows).toHaveLength(30)
    expect(log.requests).toBe(1)
  })
})

describe('one id looked up first (PLC-06)', () => {
  it('a known id: its row with every column, from the one group that holds it, a fraction of the file read', async () => {
    const { fetchFn, log } = host()
    const f = await openIndexFile(URL_, fetchFn, 4096)
    const lk = await lookupPlace(f, 'LB:04', fetchFn)
    expect(lk.id).toBe('LB:04')
    expect(lk.rows.map((r) => [r.place_id, r.name, r.collection, r.area_km2])).toEqual([['LB:04', 'Beta 4', 'layer_b', 24]])
    expect(log.bytes).toBeLessThan(FILE.byteLength * 0.5)
  })

  it('an old id is read as the canonical one the index holds (NMS: -> ONMS:)', async () => {
    const f = await openIndexFile(URL_, host().fetchFn, 4096)
    const lk = await lookupPlace(f, 'NMS:AAA', host().fetchFn)
    expect([lk.id, lk.rows[0]?.name]).toEqual(['ONMS:AAA', 'Aaa Sanctuary'])
  })

  it('a wrong id is known at once: no row, no group read beyond place_id and collection, no layer asked', async () => {
    const { fetchFn, log } = host()
    const f = await openIndexFile(URL_, fetchFn, 4096)
    const before = log.requests
    expect(await lookupPlace(f, 'QQ:404', fetchFn)).toEqual({ rows: [], id: '' })
    expect(log.requests).toBe(before)                   // no group's statistics hold it: nothing read
    const got = await readPlace('LB:99', { file: async () => f, layers: [], base: 'https://t/', fetch: fetchFn, getPlace: () => { throw new Error('a layer was read') } })
    expect(got).toEqual({ id: '', row: null, feature: null })
  })

  it('the copies of a place in other layers by group_id, itself left out', async () => {
    const f = await openIndexFile(URL_, host().fetchFn, 4096)
    const copies = await copiesOf(f, { place_id: 'ONMS:AAA', collection: 'layer_s', group_id: 'g1' }, host().fetchFn)
    expect(copies.map((c) => c.place_id)).toEqual(['LA:03', 'LB:07'])
    expect(await copiesOf(f, { place_id: 'LA:00', collection: 'layer_a', group_id: null })).toEqual([])
  })

  it('the client\'s whole-file read is answered from the sparse file with only its columns', async () => {
    const { fetchFn, log } = host()
    const wrapped = indexFetch('https://t/index/x.parquet', ['place_id', 'collection'], fetchFn)
    const r = await wrapped('https://t/index/x.parquet')
    expect([r.status, (await r.arrayBuffer()).byteLength]).toEqual([200, FILE.byteLength])
    expect(log.bytes).toBeLessThan(FILE.byteLength / 2)  // not the attribution column
    const other = await wrapped('https://t/other.json').catch(() => null)
    expect(other?.status).toBe(200)                      // anything else passes through
  })
})

describe('the row a page shows', () => {
  const layers = [{ collection: 'layer_b', authority: 'X' }, { collection: 'layer_a', authority: 'LA' }]
  const r = (collection: string) => toIndexPlace({ place_id: 'LA:01', name: 'n', collection })

  it('the layer whose authority is the id\'s own first, then the manifest\'s order, an unlisted layer last', () => {
    expect(pickRow([r('layer_b'), r('layer_a')], 'LA:01', layers)?.collection).toBe('layer_a')
    expect(pickRow([r('zzz'), r('layer_b')], 'LA:01', layers)?.collection).toBe('layer_b')
    expect(pickRow([], 'LA:01', layers)).toBeNull()
  })

  it('a not-found page searches for the id without its authority', () => {
    expect(searchText('ONMS:FKNMX')).toBe('FKNMX')
    expect(searchText('plain')).toBe('plain')
    expect(searchText('X:')).toBe('X:')
  })

  it('copies in the layers\' search_rank order, then the index order', () => {
    const cs = [{ collection: 'b', id: 1 }, { collection: 'a', id: 2 }, { collection: 'c', id: 3 }]
    expect(rankCopies(cs, [{ collection: 'a', search_rank: 1 }, { collection: 'b', search_rank: 5 }]).map((c) => c.id)).toEqual([3, 2, 1])
  })
})

import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { placesOf, rowsOf } from './placeRows'

// synthetic rows of a per-collection index file (ids and names made up)
const ROWS = [
  { place_id: 'T:2', name: ' Bravo ' },
  { place_id: 'T:1', name: 'Alpha' },
  { place_id: '', name: 'No id' },
  { place_id: 'T:3', name: null },
]
const fileOf = (rows: Record<string, unknown>[]) => parquetWriteBuffer({
  columnData: ['place_id', 'name', 'region'].map((c) => ({ name: c, type: 'STRING' as const, data: rows.map((r) => (r[c] ?? null) as string | null), nullable: true })),
  codec: 'UNCOMPRESSED',
})
/** a storage host that answers ranges, or a status; it counts the requests */
function host(file: ArrayBuffer | null, status = 404) {
  const log = { requests: 0, urls: [] as string[] }
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    log.requests++
    log.urls.push(String(input))
    if (!file) return new Response('{"error":"not found"}', { status })
    const all = new Uint8Array(file)
    const range = new Headers(init?.headers).get('range')
    if (!range) return new Response(all.slice(), { status: 200 })
    const [, a, b] = /bytes=(\d*)-(\d*)/.exec(range)!
    const start = Math.max(0, a === '' ? all.byteLength - Number(b) : Number(a)), end = a === '' ? all.byteLength : Number(b) + 1
    return new Response(all.slice(start, end), { status: 206, headers: { 'content-range': `bytes ${start}-${end - 1}/${all.byteLength}` } })
  }) as typeof fetch
  return { fetchFn, log }
}

describe('a layer\'s places for its style', () => {
  it('keeps the rows with an id, names trimmed, none as ""', () => {
    expect(rowsOf(ROWS)).toEqual([{ id: 'T:2', name: 'Bravo' }, { id: 'T:1', name: 'Alpha' }, { id: 'T:3', name: '' }])
  })

  it('reads the layer\'s index file once a page', async () => {
    const h = host(fileOf(ROWS))
    const a = await placesOf('one', 'https://x.test/g/', h.fetchFn)
    const b = await placesOf('one', 'https://x.test/g/', h.fetchFn)
    expect(a).toBe(b)
    expect(a.map((r) => r.id)).toEqual(['T:2', 'T:1', 'T:3'])
    expect(h.log.urls.every((u) => u === 'https://x.test/g/index/collections/one.parquet')).toBe(true)
    const n = h.log.requests
    await placesOf('one', 'https://x.test/g/', h.fetchFn)
    expect(h.log.requests).toBe(n)
  })

  it('forgets a failed read, so the next ask reads again', async () => {
    const bad = host(null)
    await expect(placesOf('two', 'https://x.test/g/', bad.fetchFn)).rejects.toThrow()
    const good = host(fileOf(ROWS))
    expect((await placesOf('two', 'https://x.test/g/', good.fetchFn)).length).toBe(3)
  })
})

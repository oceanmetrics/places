// the edge cache for large immutable objects: aligned blocks, the arithmetic, hit/miss/fill, the limits, the gates ----
import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { handle } from '../src/index'
import {
  BLOCK_ENCODING_HEADER, BLOCK_HEADER, EDGE_BLOCK_BYTES, EDGE_BLOCK_MAX_BLOCKS, EDGE_CACHE_MAX_BYTES, IMMUTABLE_CACHE_CONTROL,
  SIZE_HEADER, blockable, blockBounds, blockCacheKey, blockRuns, blockSpan, edgeCacheKey,
} from '../src/edge'
import { GOOD_KEY, ORIGIN, UNLISTED_PARQUET, edgeRig, get, now, rig, seed } from './helpers'

const B    = EDGE_BLOCK_BYTES
const BIG  = 'basemap/gebco/v20261023/far.pmtiles'
const GZ   = 'basemap/gebco/v20261023/names.pmtiles'
const SIZE = 10 * B + B / 2 + 7            // eleven blocks, the last one short
const BODY = new Uint8Array(SIZE).map((_, i) => (i * 31 + 7) % 251)
const GZ_BODY = new Uint8Array(9 * B + 3).map((_, i) => (i * 13 + 5) % 239)
const LAST = Math.floor((SIZE - 1) / B)    // 10
const T = 60_000

beforeAll(async () => {
  await seed()
  await env.BUCKET.put(BIG, BODY, { httpMetadata: { contentType: 'application/vnd.pmtiles' } })
  await env.BUCKET.put(GZ, GZ_BODY, { httpMetadata: { contentType: 'application/vnd.pmtiles', contentEncoding: 'gzip' } })
})

const bytes = async (res: Response) => new Uint8Array(await res.arrayBuffer())
/** byte-for-byte equality without vitest's element-wise deep equal (seconds and a large heap on megabyte arrays):
 *  the length and the first differing offset (-1 when none) */
function same(got: Uint8Array, want: Uint8Array): { length: number, firstDiff: number } {
  let d = -1
  const n = Math.min(got.length, want.length)
  for (let i = 0; i < n; i++) if (got[i] !== want[i]) { d = i; break }
  if (d < 0 && got.length !== want.length) d = n
  return { length: got.length, firstDiff: d }
}
const expectBytes = (got: Uint8Array, want: Uint8Array, label = '') =>
  expect(same(got, want), label).toEqual({ length: want.length, firstDiff: -1 })
const range = (a: number, b: number) => ({ headers: { range: `bytes=${a}-${b}` } })
/** is block i of an object in the cache (the body is read and dropped) */
async function cached(cache: Cache, key: string, i: number): Promise<Response | null> {
  const r = await cache.match(blockCacheKey(key, i))
  if (!r) return null
  await r.arrayBuffer()
  return r
}
/** fill every block of BIG with bounded ranges of at most EDGE_BLOCK_MAX_BLOCKS blocks */
async function warm(e: Awaited<ReturnType<typeof edgeRig>>): Promise<void> {
  for (let i = 0; i <= LAST; i += EDGE_BLOCK_MAX_BLOCKS) {
    const res = await e.run(get(`/${BIG}`, range(i * B, Math.min(SIZE, (i + EDGE_BLOCK_MAX_BLOCKS) * B) - 1)))
    await res.arrayBuffer()
  }
  await e.settle()
}

describe('block arithmetic (pure)', () => {
  it('blockSpan: first block, a range ending on a boundary, one byte, three blocks, the last short block', () => {
    expect(blockSpan(0, 0)).toEqual({ first: 0, last: 0 })
    expect(blockSpan(0, B - 1)).toEqual({ first: 0, last: 0 })          // ends on the boundary: one block
    expect(blockSpan(B - 1, B)).toEqual({ first: 0, last: 1 })          // two bytes across it: two
    expect(blockSpan(B, B)).toEqual({ first: 1, last: 1 })
    expect(blockSpan(B - 1, 2 * B)).toEqual({ first: 0, last: 2 })      // three blocks
    expect(blockSpan(10 * B + 5, 20 * B, SIZE)).toEqual({ first: 10, last: 10 })   // clamped to the size
    expect(blockSpan(SIZE - 1, SIZE - 1, SIZE)).toEqual({ first: LAST, last: LAST })
  })
  it('blockBounds: full blocks are B long, the last holds what is left', () => {
    expect(blockBounds(0, SIZE)).toEqual({ offset: 0, length: B })
    expect(blockBounds(9, SIZE)).toEqual({ offset: 9 * B, length: B })
    expect(blockBounds(LAST, SIZE)).toEqual({ offset: 10 * B, length: B / 2 + 7 })
    expect(blockBounds(LAST + 1, SIZE).length).toBe(0)
  })
  it('blockRuns: consecutive indices make one run (one R2 read)', () => {
    expect(blockRuns([4, 1, 2, 7, 8])).toEqual([[1, 2], [4, 4], [7, 8]])
    expect(blockRuns([3])).toEqual([[3, 3]])
    expect(blockRuns([])).toEqual([])
  })
  it('blockable: a GET with one bounded range of at most 8 blocks; never suffix, open-ended, absent or HEAD', () => {
    expect(EDGE_BLOCK_MAX_BLOCKS).toBe(8)
    expect(blockable('GET', { offset: 5, length: 10 })).toEqual({ start: 5, end: 14 })
    expect(blockable('GET', { offset: 0, length: 8 * B })).toEqual({ start: 0, end: 8 * B - 1 })   // eight blocks
    expect(blockable('GET', { offset: 1, length: 8 * B })).toBeNull()                           // nine
    expect(blockable('GET', { offset: B - 1, length: 7 * B + 2 })).toBeNull()                   // nine, unaligned
    expect(blockable('GET', { suffix: 100 })).toBeNull()
    expect(blockable('GET', { offset: 100 })).toBeNull()
    expect(blockable('GET', null)).toBeNull()
    expect(blockable('HEAD', { offset: 0, length: 10 })).toBeNull()
  })
  it('the block key: the public URL plus the block marker, never the request query', () => {
    expect(B).toBe(1024 * 1024)
    expect(blockCacheKey(BIG, 3).url).toBe(`https://storage.oceanmetrics.io/${BIG}?om-block=1048576-3`)
    expect(blockCacheKey(BIG, 3).url).not.toContain('key=')
    // an object whose name has a `?` keeps it escaped, so no object URL can equal a block URL
    expect(blockCacheKey('basemap/a/v1/x?om-block=1048576-3.pmtiles', 0).url)
      .toBe('https://storage.oceanmetrics.io/basemap/a/v1/x%3Fom-block=1048576-3.pmtiles?om-block=1048576-0')
    expect(edgeCacheKey(BIG).url).not.toContain('?')
  })
})

describe('blocks: miss, fill, hit', () => {
  it('a two-block range misses (from R2), one aligned read stores both blocks, then hits with no R2 call', async () => {
    const e = await edgeRig()
    const [a, b] = [B - 100, B + 99]
    const req = () => get(`/${BIG}`, { headers: { range: `bytes=${a}-${b}`, 'cf-connecting-ip': '203.0.113.9' } })
    const miss = await e.run(req())
    expect(miss.status).toBe(206)
    expect(miss.headers.get('x-om-cache')).toBe('miss')
    expect(miss.headers.get('content-range')).toBe(`bytes ${a}-${b}/${SIZE}`)
    expectBytes(await bytes(miss), BODY.slice(a, b + 1))
    await e.settle()
    expect(e.calls.get).toEqual([BIG, BIG])
    expect(e.calls.opts[1]?.range).toEqual({ offset: 0, length: 2 * B })   // blocks 0 and 1 in one read
    const b0 = await cached(e.cache, BIG, 0), b1 = await cached(e.cache, BIG, 1)
    expect(b0?.headers.get(SIZE_HEADER)).toBe(String(SIZE))
    expect(b0?.headers.get(BLOCK_HEADER)).toBe(`${B}-0`)
    expect(b1?.headers.get('content-length')).toBe(String(B))
    expect(b0?.headers.get('content-range')).toBeNull()
    expect(await cached(e.cache, BIG, 2)).toBeNull()
    expect(await e.cache.match(edgeCacheKey(BIG))).toBeUndefined()   // never kept whole

    const hit = await e.run(req())
    expect(hit.status).toBe(206)
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expect(hit.headers.get('content-range')).toBe(`bytes ${a}-${b}/${SIZE}`)
    expect(hit.headers.get('content-length')).toBe('200')
    expect(hit.headers.get('content-type')).toBe('application/vnd.pmtiles')
    expect(hit.headers.get('cache-control')).toBe(IMMUTABLE_CACHE_CONTROL)
    expect(hit.headers.get('accept-ranges')).toBe('bytes')
    expect(hit.headers.get('etag')).toBe(miss.headers.get('etag'))
    expect(hit.headers.get('last-modified')).toBe(miss.headers.get('last-modified'))
    for (const h of [SIZE_HEADER, BLOCK_HEADER, BLOCK_ENCODING_HEADER, 'content-encoding']) expect(hit.headers.get(h), h).toBeNull()
    expectBytes(await bytes(hit), BODY.slice(a, b + 1))
    expect(e.calls.get).toHaveLength(2)   // no R2 read on the hit
    expect(e.calls.head.filter(k => k === BIG)).toHaveLength(0)
    // metering unchanged: a row per request with the range's bytes, the anonymous limiter saw both
    expect(e.points).toHaveLength(2)
    expect(e.points[1].blobs.slice(2, 5)).toEqual(['pmtiles', '', 'anonymous'])
    expect(e.points[1].doubles).toEqual([200, 206])
    expect(e.limited.anon).toEqual(['203.0.113.9', '203.0.113.9'])
  }, T)

  it('on a warm cache every range shape equals the R2 answer byte for byte, with no R2 call', async () => {
    const e = await edgeRig()
    await warm(e)
    const before = e.calls.get.length
    const cases: [string, number, number, number, number][] = [
      // label, requested a, b, served start, end
      ['first byte', 0, 0, 0, 0],
      ['the PMTiles header', 0, 16383, 0, 16383],
      ['ends on a boundary', 0, B - 1, 0, B - 1],
      ['starts on a boundary', B, B + 9, B, B + 9],
      ['one byte mid-block', 5 * B + 77, 5 * B + 77, 5 * B + 77, 5 * B + 77],
      ['two bytes across a boundary', 3 * B - 1, 3 * B, 3 * B - 1, 3 * B],
      ['three blocks', B - 1, 2 * B + 1, B - 1, 2 * B + 1],
      ['eight blocks', 2 * B, 10 * B - 1, 2 * B, 10 * B - 1],
      ['the last short block', 10 * B, SIZE - 1, 10 * B, SIZE - 1],
      ['the last byte', SIZE - 1, SIZE - 1, SIZE - 1, SIZE - 1],
      ['past the end (clamped)', 10 * B + 5, 11 * B + 100, 10 * B + 5, SIZE - 1],
    ]
    for (const [label, a, b, s, t] of cases) {
      const res = await e.run(get(`/${BIG}`, range(a, b)))
      expect(res.status, label).toBe(206)
      expect(res.headers.get('x-om-cache'), label).toBe('hit')
      expect(res.headers.get('content-range'), label).toBe(`bytes ${s}-${t}/${SIZE}`)
      expect(res.headers.get('content-length'), label).toBe(String(t - s + 1))
      expectBytes(await bytes(res), BODY.slice(s, t + 1), label)
      const direct = await handle(get(`/${BIG}`, range(a, b)), rig().env, now)
      expect(direct.headers.get('content-range'), label).toBe(res.headers.get('content-range'))
      expectBytes(await bytes(direct), BODY.slice(s, t + 1), label)
    }
    expect(e.calls.get.length).toBe(before)
    // a range that starts past the end is a 416 (from R2, as before; the local R2 simulator logs a 500 and an
    // AssertionError for it, which serve() catches as it always has)
    const past = await e.run(get(`/${BIG}`, range(SIZE, SIZE + 10)))
    expect(past.status).toBe(416)
    expect(past.headers.get('content-range')).toBe(`bytes */${SIZE}`)
  }, T)

  it('a range ending on a block boundary fills one block only, read aligned', async () => {
    const e = await edgeRig()
    await (await e.run(get(`/${BIG}`, range(B / 2, B - 1)))).arrayBuffer()
    await e.settle()
    expect(e.calls.opts[1]?.range).toEqual({ offset: 0, length: B })
    expect(await cached(e.cache, BIG, 0)).not.toBeNull()
    expect(await cached(e.cache, BIG, 1)).toBeNull()
  }, T)

  it('the last short block is stored at its own length and serves a hit', async () => {
    const e = await edgeRig()
    await (await e.run(get(`/${BIG}`, range(SIZE - 10, SIZE + 1000)))).arrayBuffer()
    await e.settle()
    expect(e.calls.opts[1]?.range).toEqual({ offset: 10 * B, length: B / 2 + 7 })
    expect((await cached(e.cache, BIG, LAST))?.headers.get('content-length')).toBe(String(B / 2 + 7))
    const hit = await e.run(get(`/${BIG}`, range(SIZE - 10, SIZE + 1000)))
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expect(hit.headers.get('content-range')).toBe(`bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`)
    expectBytes(await bytes(hit), BODY.slice(SIZE - 10))
  }, T)

  it('partial hit: one block cached, one not, is a miss from R2 that reads only the missing block', async () => {
    const e = await edgeRig()
    await (await e.run(get(`/${BIG}`, range(0, 99)))).arrayBuffer()
    await e.settle()
    expect(e.calls.get).toHaveLength(2)
    const part = await e.run(get(`/${BIG}`, range(B - 10, B + 9)))
    expect(part.headers.get('x-om-cache')).toBe('miss')
    expectBytes(await bytes(part), BODY.slice(B - 10, B + 10))
    await e.settle()
    expect(e.calls.get).toHaveLength(4)
    expect(e.calls.opts[3]?.range).toEqual({ offset: B, length: B })   // block 1 alone
    const hit = await e.run(get(`/${BIG}`, range(B - 10, B + 9)))
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expectBytes(await bytes(hit), BODY.slice(B - 10, B + 10))
    expect(e.calls.get).toHaveLength(4)
  }, T)

  it('regression: a block of another ETag is a miss and is stored again from the current object', async () => {
    const e = await edgeRig()
    await (await e.run(get(`/${BIG}`, range(0, 99)))).arrayBuffer()
    await e.settle()
    const good = (await cached(e.cache, BIG, 0))!
    const h = new Headers(good.headers); h.set('etag', '"stale"'); h.set(BLOCK_HEADER, `${B}-1`)
    await e.cache.put(blockCacheKey(BIG, 1), new Response(new Uint8Array(B).fill(9), { headers: h }))
    const res = await e.run(get(`/${BIG}`, range(B - 10, B + 9)))
    expect(res.headers.get('x-om-cache')).toBe('miss')
    expectBytes(await bytes(res), BODY.slice(B - 10, B + 10))
    await e.settle()
    expect((await cached(e.cache, BIG, 1))?.headers.get('etag')).toBe(good.headers.get('etag'))
    const hit = await e.run(get(`/${BIG}`, range(B - 10, B + 9)))
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expectBytes(await bytes(hit), BODY.slice(B - 10, B + 10))
  }, T)

  it('regression: a block shorter than its place in the object is a miss, never served short', async () => {
    const e = await edgeRig()
    await (await e.run(get(`/${BIG}`, range(0, 99)))).arrayBuffer()
    await e.settle()
    const good = (await cached(e.cache, BIG, 0))!
    await e.cache.put(blockCacheKey(BIG, 0), new Response(BODY.slice(0, 1000), { headers: good.headers }))
    const res = await e.run(get(`/${BIG}`, range(0, 99)))
    expect(res.headers.get('x-om-cache')).toBe('miss')
    expectBytes(await bytes(res), BODY.slice(0, 100))
    await e.settle()
    expect((await e.cache.match(blockCacheKey(BIG, 0)))?.headers.get('content-length')).toBe(String(B))   // stored again
    const hit = await e.run(get(`/${BIG}`, range(0, 99)))
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expectBytes(await bytes(hit), BODY.slice(0, 100))
  }, T)

  it('a burst of misses on one isolate stores each block once', async () => {
    const e = await edgeRig()
    const rs = await Promise.all([0, 1, 2].map(() => e.run(get(`/${BIG}`, range(10, 20)))))
    for (const r of rs) expectBytes(await bytes(r), BODY.slice(10, 21))
    await e.settle()
    expect(e.calls.get).toHaveLength(4)   // three ranges, one fill
  }, T)

  it('a failing put only skips the copy: the answer is right and the next one is a miss again', async () => {
    const e = await edgeRig()
    const broken = { match: async () => undefined, put: async () => { throw new Error('full') }, delete: async () => false } as unknown as Cache
    const pending: Promise<unknown>[] = []
    const run = () => handle(get(`/${BIG}`, range(10, 20)), e.env, now, { ctx: { waitUntil: p => { pending.push(p) } }, cache: broken })
    for (let i = 0; i < 2; i++) {
      const res = await run()
      expect(res.headers.get('x-om-cache')).toBe('miss')
      expectBytes(await bytes(res), BODY.slice(10, 21))
      await Promise.all(pending)
    }
  }, T)
})

describe('blocks: what still passes', () => {
  it('a range over eight blocks passes to R2 every time and stores nothing', async () => {
    const e = await edgeRig()
    for (let i = 0; i < 2; i++) {
      const res = await e.run(get(`/${BIG}`, range(1, 8 * B)))
      expect(res.headers.get('x-om-cache')).toBe('pass')
      expectBytes(await bytes(res), BODY.slice(1, 8 * B + 1))
      await e.settle()
    }
    expect(e.calls.get).toHaveLength(2)
    expect(await cached(e.cache, BIG, 0)).toBeNull()
  }, T)

  it('suffix and open-ended ranges, HEAD and an un-ranged GET pass to R2 even on a warm cache', async () => {
    const e = await edgeRig()
    await warm(e)
    const before = e.calls.get.length
    const suffix = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=-100' } }))
    expect(suffix.headers.get('x-om-cache')).toBe('pass')
    expect(suffix.headers.get('content-range')).toBe(`bytes ${SIZE - 100}-${SIZE - 1}/${SIZE}`)
    expectBytes(await bytes(suffix), BODY.slice(SIZE - 100))
    const open = await e.run(get(`/${BIG}`, { headers: { range: `bytes=${SIZE - 50}-` } }))
    expect(open.headers.get('x-om-cache')).toBe('pass')
    expectBytes(await bytes(open), BODY.slice(SIZE - 50))
    expect(e.calls.get.length).toBe(before + 2)
    const head = await e.run(get(`/${BIG}`, { method: 'HEAD', headers: { range: 'bytes=0-99' } }))
    expect(head.status).toBe(206)
    expect(head.headers.get('x-om-cache')).toBe('pass')
    expect(e.calls.head.filter(k => k === BIG)).toHaveLength(1)
    const whole = await e.run(get(`/${BIG}`))
    expect(whole.status).toBe(200)
    expect(whole.headers.get('x-om-cache')).toBe('pass')
    expectBytes(await bytes(whole), BODY)
    // multi-range is not parsed (RFC 9110: the whole 200), as before
    const multi = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-9,20-29' } }))
    expect(multi.status).toBe(200)
    expect(multi.headers.get('x-om-cache')).toBe('pass')
    await multi.arrayBuffer()
    expect(e.calls.get.length).toBe(before + 4)
  }, T)

  it('the workers.dev preview never reads or stores blocks', async () => {
    const e = await edgeRig()
    await warm(e)
    const before = e.calls.get.length
    const res = await e.run(new Request(`https://om-gazetteer.ben-f07.workers.dev/${BIG}`, range(0, 99)))
    expect(res.headers.get('x-om-cache')).toBe('pass')
    expectBytes(await bytes(res), BODY.slice(0, 100))
    expect(e.calls.get.length).toBe(before + 1)
  }, T)

  it('a mutable large key never enters the cache', async () => {
    const e = await edgeRig()
    const mutable = 'basemap/gebco/core.pmtiles'
    await env.BUCKET.put(mutable, new Uint8Array(EDGE_CACHE_MAX_BYTES + 1).fill(4))
    const res = await e.run(get(`/${mutable}`, range(0, 99)))
    expect(res.headers.get('x-om-cache')).toBeNull()
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    await res.arrayBuffer()
    await e.settle()
    expect(await cached(e.cache, mutable, 0)).toBeNull()
    expect(e.calls.get).toHaveLength(1)
  }, T)
})

describe('blocks: validators', () => {
  it('on a block hit: If-None-Match 304, If-Match mismatch 412, If-Range match 206, If-Range mismatch the whole 200', async () => {
    const e = await edgeRig()
    const first = await e.run(get(`/${BIG}`, range(0, 99)))
    const etag = first.headers.get('etag')!, lm = first.headers.get('last-modified')!
    await first.arrayBuffer()
    await e.settle()
    const before = e.calls.get.length
    const nm = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', 'if-none-match': etag } }))
    expect(nm.status).toBe(304)
    expect(nm.headers.get('x-om-cache')).toBe('hit')
    expect(nm.headers.get('etag')).toBe(etag)
    expect(nm.body).toBeNull()
    const im = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', 'if-match': '"nope"' } }))
    expect(im.status).toBe(412)
    const ok = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', 'if-match': etag, 'if-range': etag } }))
    expect(ok.status).toBe(206)
    expect(ok.headers.get('x-om-cache')).toBe('hit')
    expectBytes(await bytes(ok), BODY.slice(0, 100))
    const okDate = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', 'if-range': lm } }))
    expect(okDate.status).toBe(206)
    await okDate.arrayBuffer()
    expect(e.calls.get.length).toBe(before)
    const full = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', 'if-range': '"other"' } }))
    expect(full.status).toBe(200)
    expect(full.headers.get('x-om-cache')).toBe('pass')
    expect(full.headers.get('content-range')).toBeNull()
    expectBytes(await bytes(full), BODY)
  }, T)
})

describe('blocks: the gates run before the cache', () => {
  it('on a warm cache: a bad key and a foreign origin are 403, the anonymous limit 429; a key echoes its origin', async () => {
    const e = await edgeRig()
    // a keyed miss stores the blocks under the same keys a keyless read looks up
    const keyedMiss = await e.run(get(`/${BIG}?key=${GOOD_KEY}`, { headers: { range: 'bytes=0-99', origin: ORIGIN } }))
    expect(keyedMiss.headers.get('x-om-cache')).toBe('miss')
    await keyedMiss.arrayBuffer()
    await e.settle()
    const stored = (await cached(e.cache, BIG, 0))!
    expect(stored.headers.get('access-control-allow-origin')).toBeNull()
    expect(stored.headers.get('link')).toBeNull()
    const anon = await e.run(get(`/${BIG}`, { headers: { range: 'bytes=0-99', origin: ORIGIN } }))
    expect(anon.headers.get('x-om-cache')).toBe('hit')
    expect(anon.headers.get('access-control-allow-origin')).toBe('*')
    await anon.arrayBuffer()
    const keyed = await e.run(get(`/${BIG}?key=${GOOD_KEY}`, { headers: { range: 'bytes=0-99', origin: ORIGIN } }))
    expect(keyed.headers.get('x-om-cache')).toBe('hit')
    expect(keyed.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(keyed.headers.get('access-control-expose-headers')).toContain('x-om-cache')
    expect(e.points.at(-1)!.blobs.slice(0, 5)).toEqual([GOOD_KEY, 'erddap-places', 'pmtiles', ORIGIN, 'free'])
    expect(e.limited.key).toEqual([GOOD_KEY, GOOD_KEY])
    expectBytes(await bytes(keyed), BODY.slice(0, 100))
    expect((await e.run(get(`/${BIG}?key=WRONGKEY123456`, range(0, 99)))).status).toBe(403)
    expect((await e.run(get(`/${BIG}?key=${GOOD_KEY}`, { headers: { range: 'bytes=0-99', origin: 'https://evil.example.com' } }))).status).toBe(403)
    // the anonymous limit on the same warm cache
    const limited = await edgeRig({ anonOk: false })
    const res = await handle(get(`/${BIG}`, range(0, 99)), limited.env, now, { ctx: { waitUntil: () => {} }, cache: e.cache })
    expect(res.status).toBe(429)
  }, T)

  it('regression: a keyless unlisted read is 403 even with blocks planted at its URLs; a keyed one reads the unlisted bucket', async () => {
    const e = await edgeRig()
    const k = 'gazetteer/mr_eez/places.parquet'
    for (const key of [k, `unlisted/${k}`]) {
      await e.cache.put(blockCacheKey(key, 0), new Response('POISON', {
        headers: { [SIZE_HEADER]: String(SIZE), [BLOCK_HEADER]: `${B}-0`, etag: '"p"', 'cache-control': IMMUTABLE_CACHE_CONTROL } }))
    }
    const anon = await e.run(get(`/unlisted/${k}`, range(0, 9)))
    expect(anon.status).toBe(403)
    expect((await anon.json() as { error: string }).error).toBe('key_required')
    const keyed = await e.run(get(`/unlisted/${k}?key=${GOOD_KEY}`, range(0, 9)))
    expect(keyed.status).toBe(206)
    expect(keyed.headers.get('x-om-cache')).toBeNull()
    expectBytes(await bytes(keyed), UNLISTED_PARQUET.slice(0, 10))
  }, T)
})

describe('blocks: encoded objects', () => {
  it('a range of a gzip-encoded object is a range of the stored bytes with its header, on the miss and on the hit', async () => {
    const e = await edgeRig()
    const miss = await e.run(get(`/${GZ}`, range(B - 5, B + 4)))
    expect(miss.headers.get('x-om-cache')).toBe('miss')
    expect(miss.headers.get('content-encoding')).toBe('gzip')
    expectBytes(await bytes(miss), GZ_BODY.slice(B - 5, B + 5))
    await e.settle()
    // the Cache API never holds an encoded body: the header is kept under another name
    const b0 = (await cached(e.cache, GZ, 0))!
    expect(b0.headers.get('content-encoding')).toBeNull()
    expect(b0.headers.get(BLOCK_ENCODING_HEADER)).toBe('gzip')
    const hit = await e.run(get(`/${GZ}`, range(B - 5, B + 4)))
    expect(hit.headers.get('x-om-cache')).toBe('hit')
    expect(hit.headers.get('content-encoding')).toBe('gzip')
    expect(hit.headers.get('content-range')).toBe(`bytes ${B - 5}-${B + 4}/${GZ_BODY.length}`)
    expect(hit.headers.get(BLOCK_ENCODING_HEADER)).toBeNull()
    expectBytes(await bytes(hit), GZ_BODY.slice(B - 5, B + 5))
  }, T)
})

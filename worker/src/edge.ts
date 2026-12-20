// edge cache for immutable objects (Cache API, per Cloudflare data center) ----

/** objects at or under this size are kept whole in the edge cache and every Range is sliced from the copy; larger
 *  immutable objects are kept as aligned blocks (EDGE_BLOCK_BYTES) that answer bounded ranges, and their other reads
 *  (suffix, open-ended, long or no range, HEAD) pass through to R2 with the immutable header, so a browser keeps them */
export const EDGE_CACHE_MAX_BYTES = 8 * 1024 * 1024

/** the response header of an immutable key (`isImmutable` in paths.ts) */
export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'

/** the init of a Response that serves object bytes: `encodeBody` is a workerd extension of ResponseInit */
export type ObjectInit = ResponseInit & { encodeBody?: 'automatic' | 'manual' }

/** a Response over stored object bytes. When the headers carry Content-Encoding (an object put with gzip metadata, such
 *  as marine-atlas/v7/app/boot.json) the bytes are already encoded, so the runtime must send them as they are
 *  (`encodeBody: 'manual'`); left automatic it gzips them again and the client gets gzip inside gzip. Every Response
 *  that carries object bytes or object headers goes through here: R2 answers, edge-cache copies (stored and served),
 *  and the final CORS copy in `handle`. A Range of an encoded object is a range of the stored (encoded) bytes and keeps
 *  the stored header, as R2 and S3 serve it. */
export function objectResponse(body: BodyInit | null, init: { status?: number, statusText?: string, headers?: HeadersInit } = {}): Response {
  const headers = new Headers(init.headers)
  const out: ObjectInit = { status: init.status ?? 200, headers }
  if (init.statusText) out.statusText = init.statusText
  if (headers.has('content-encoding')) out.encodeBody = 'manual'
  return new Response(body, out)
}

/** cache keys live on the production host whatever host served the request, so a purge by URL is the public URL */
export const EDGE_ORIGIN = 'https://storage.oceanmetrics.io'

/** stored with each cached copy: the object's size (the body length, which a cached Response may not declare) */
export const SIZE_HEADER = 'x-om-size'

/** what the edge cache did for a response: `hit` served from the copy, `miss` from R2 (a copy is being stored),
 *  `pass` from R2 (over the cap, or no copy stored); absent on mutable keys */
export const CACHE_STATUS_HEADER = 'x-om-cache'

/** the Cache API key of an object: its public URL, without the query (so `?key=` never splits or leaks into it) */
export function edgeCacheKey(objKey: string): Request {
  const path = encodeURI(objKey).replace(/\?/g, '%3F').replace(/#/g, '%23')
  return new Request(`${EDGE_ORIGIN}/${path}`)
}

/** the cache and the request's waitUntil; null turns the edge cache off (no ctx, no Cache API, the workers.dev host) */
export interface Edge {
  cache: Cache
  waitUntil: (p: Promise<unknown>) => void
}

/** per-isolate set of keys whose copy is being stored, so a burst of misses fetches the object once */
const filling = new Set<string>()

/** store a whole object (status 200) under its key after the response has gone; errors only skip the copy */
export function storeCopy(edge: Edge, objKey: string, headers: Headers, size: number,
  body: ReadableStream | (() => Promise<ReadableStream | null>)): void {
  if (filling.has(objKey) || size > EDGE_CACHE_MAX_BYTES) {
    if (typeof body !== 'function') body.cancel().catch(() => {})
    return
  }
  filling.add(objKey)
  const h = new Headers(headers)
  for (const k of ['content-range', 'link', 'x-om-warn', 'x-om-usage', CACHE_STATUS_HEADER]) h.delete(k)
  h.set('content-length', String(size))
  h.set(SIZE_HEADER, String(size))
  h.set('cache-control', IMMUTABLE_CACHE_CONTROL)
  const job = (async () => {
    const stream = typeof body === 'function' ? await body() : body
    if (!stream) return
    await edge.cache.put(edgeCacheKey(objKey), objectResponse(stream, { status: 200, headers: h }))
  })().catch(e => console.log('edge cache put', objKey, String(e))).finally(() => filling.delete(objKey))
  edge.waitUntil(job)
}

// blocks of large immutable objects ----
// An immutable object over EDGE_CACHE_MAX_BYTES is cached as aligned blocks of EDGE_BLOCK_BYTES (block i holds the
// bytes [i*B, min((i+1)*B, size))), and a bounded single range `bytes=a-b` is answered from the blocks it touches.
// 1 MiB: the basemap's ranges are 16 KiB (the PMTiles header) and 90 to 280 kB (tiles); a range of L bytes crosses a
// block boundary with probability about L/B, so it reads 1.1 to 1.3 blocks on a hit, and a miss fills at most two
// blocks (2 MiB) from R2 in the background, while a filled block holds about five such ranges of neighbouring tiles
// (PMTiles stores tiles in Hilbert order). 256 KiB blocks would mean 1.4 to 2.1 lookups per range and fewer neighbours
// per block; 4 MiB blocks a 4 to 8 MiB R2 read per miss and a 4 MiB cache read to slice 200 kB. Far under the Cache
// API's per-object limit (512 MB) and the isolate's memory (128 MB) at EDGE_BLOCK_MAX_BLOCKS.

/** the block size of a large immutable object in the edge cache */
export const EDGE_BLOCK_BYTES = 1024 * 1024

/** the most blocks a range may touch and still be served from blocks (8 MiB at most); a longer range is a bulk read
 *  and passes through to R2 */
export const EDGE_BLOCK_MAX_BLOCKS = 8

/** stored with each block: its index and the block size, so a block of another size is never read as this one */
export const BLOCK_HEADER = 'x-om-block'

/** stored with each block in place of Content-Encoding (restored when served): the Cache API never sees an encoded body */
export const BLOCK_ENCODING_HEADER = 'x-om-content-encoding'

/** the query marker of a block key. An object's own key never has a query (`edgeCacheKey` escapes `?`), so a block key
 *  cannot collide with an object, and the request's query (`?key=`) never reaches a cache key */
export const BLOCK_PARAM = 'om-block'

/** the Cache API key of block `index` of an object: its public URL plus `?om-block=<block size>-<index>` */
export function blockCacheKey(objKey: string, index: number, blockBytes = EDGE_BLOCK_BYTES): Request {
  return new Request(`${edgeCacheKey(objKey).url}?${BLOCK_PARAM}=${blockBytes}-${index}`)
}

/** the inclusive block indices [first, last] that hold bytes start..end (inclusive), clamped to the object size when
 *  it is known */
export function blockSpan(start: number, end: number, size?: number, blockBytes = EDGE_BLOCK_BYTES): { first: number, last: number } {
  const e = size === undefined ? end : Math.min(end, size - 1)
  return { first: Math.floor(start / blockBytes), last: Math.floor(e / blockBytes) }
}

/** the byte range [offset, offset + length) of block `index` of an object of `size` bytes (the last block is short) */
export function blockBounds(index: number, size: number, blockBytes = EDGE_BLOCK_BYTES): { offset: number, length: number } {
  const offset = index * blockBytes
  return { offset, length: Math.max(0, Math.min(blockBytes, size - offset)) }
}

/** consecutive runs of block indices, e.g. [1, 2, 4] -> [[1, 2], [4, 4]] (one R2 read per run) */
export function blockRuns(indices: number[]): [number, number][] {
  const out: [number, number][] = []
  for (const i of [...indices].sort((a, b) => a - b)) {
    const last = out.at(-1)
    if (last && i === last[1] + 1) last[1] = i
    else out.push([i, i])
  }
  return out
}

/** may this request be answered from blocks? A GET whose Range is one bounded `bytes=a-b` touching at most
 *  EDGE_BLOCK_MAX_BLOCKS blocks; suffix, open-ended, multi-range and absent ranges are not (their size is unknown) */
export function blockable(method: string, range: { offset: number, length?: number } | { suffix: number } | null): { start: number, end: number } | null {
  if (method !== 'GET' || !range || 'suffix' in range || range.length === undefined) return null
  const start = range.offset, end = range.offset + range.length - 1
  const { first, last } = blockSpan(start, end)
  return last - first + 1 <= EDGE_BLOCK_MAX_BLOCKS ? { start, end } : null
}

/** the outcome of looking up the blocks of a range: all there (`hit`, with the object's size, the stored headers and
 *  the bytes of each block in order), or some missing (`found` maps the index of each cached block to its ETag) */
export type BlockLookup =
  | { hit: true, size: number, start: number, end: number, headers: Headers, blocks: Uint8Array[] }
  | { hit: false, found: Map<number, string> }

/** look up the blocks of bytes start..end. Each block's body is read as soon as it matches, so a lookup never holds
 *  Cache API connections open (a Worker has six; one held open per block of an 8-block range could stall it), at most
 *  EDGE_BLOCK_MAX_BLOCKS MiB in memory. The size comes from the cached blocks themselves (a range running past the end
 *  needs only the blocks that exist); every block must carry the same size and ETag and its full length; a failed
 *  lookup is a miss */
export async function lookupBlocks(edge: Edge, objKey: string, start: number, end: number): Promise<BlockLookup> {
  const { first, last } = blockSpan(start, end)
  const idx = Array.from({ length: last - first + 1 }, (_, k) => first + k)
  const got = await Promise.all(idx.map(async i => {
    try {
      const r = await edge.cache.match(blockCacheKey(objKey, i))
      if (!r) return null
      if (r.status !== 200 || r.headers.get(BLOCK_HEADER) !== `${EDGE_BLOCK_BYTES}-${i}` || !r.headers.has(SIZE_HEADER)) {
        await r.body?.cancel().catch(() => {}); return null
      }
      const buf = new Uint8Array(await r.arrayBuffer())
      // a block shorter or longer than its place in the object is not a block (it is stored again on the miss)
      return buf.byteLength === blockBounds(i, Number(r.headers.get(SIZE_HEADER))).length ? { headers: r.headers, buf } : null
    } catch { return null }
  }))
  const found = new Map<number, string>()
  got.forEach((r, k) => { if (r) found.set(idx[k], r.headers.get('etag') ?? '') })
  const any = got.find(r => r !== null)
  if (!any) return { hit: false, found }
  const size = Number(any.headers.get(SIZE_HEADER))
  const etag = any.headers.get('etag') ?? ''
  if (!(size > EDGE_CACHE_MAX_BYTES) || start >= size) return { hit: false, found }
  const need = blockSpan(start, end, size)
  const blocks: Uint8Array[] = []
  for (let k = 0; k < idx.length && idx[k] <= need.last; k++) {
    const r = got[k]
    if (!r || Number(r.headers.get(SIZE_HEADER)) !== size || r.headers.get('etag') !== etag) return { hit: false, found }
    blocks.push(r.buf)
  }
  return { hit: true, size, start, end: Math.min(end, size - 1), headers: new Headers(any.headers), blocks }
}

/** the bytes start..end of a hit, one chunk per block */
export function blockBody(hit: Extract<BlockLookup, { hit: true }>): ReadableStream<Uint8Array> {
  const first = Math.floor(hit.start / EDGE_BLOCK_BYTES)
  let k = 0
  return new ReadableStream<Uint8Array>({
    pull(ctl) {
      const i = first + k
      const buf = hit.blocks[k++]
      ctl.enqueue(buf.subarray(Math.max(0, hit.start - i * EDGE_BLOCK_BYTES), Math.min(buf.byteLength, hit.end - i * EDGE_BLOCK_BYTES + 1)))
      if (k >= hit.blocks.length) ctl.close()
    },
  })
}

/** read `length` bytes at `offset` of the object, only if its ETag is still `etag`; null skips the copy */
export type BlockReader = (offset: number, length: number) => Promise<ArrayBuffer | null>

/** store the blocks of bytes start..end that the cache lacks (not `found` with this ETag, not being stored by this
 *  isolate) after the response has gone: one aligned read per run of missing blocks, one put per block. The headers are
 *  the R2 answer's; errors only skip the copy */
export function storeBlocks(edge: Edge, objKey: string, headers: Headers, size: number, start: number, end: number,
  found: Map<number, string>, read: BlockReader): void {
  if (size <= EDGE_CACHE_MAX_BYTES || start >= size) return
  const etag = headers.get('etag') ?? ''
  const { first, last } = blockSpan(start, end, size)
  const missing: number[] = []
  for (let i = first; i <= last; i++) {
    const id = blockCacheKey(objKey, i).url
    if (found.get(i) === etag || filling.has(id)) continue
    filling.add(id)
    missing.push(i)
  }
  if (missing.length === 0) return
  const h = new Headers(headers)
  for (const k of ['content-range', 'link', 'x-om-warn', 'x-om-usage', CACHE_STATUS_HEADER, 'accept-ranges']) h.delete(k)
  const enc = h.get('content-encoding')
  if (enc) { h.delete('content-encoding'); h.set(BLOCK_ENCODING_HEADER, enc) }
  h.set(SIZE_HEADER, String(size))
  h.set('cache-control', IMMUTABLE_CACHE_CONTROL)
  const job = Promise.all(blockRuns(missing).map(async ([i0, i1]) => {
    const offset = blockBounds(i0, size).offset
    const length = blockBounds(i1, size).offset + blockBounds(i1, size).length - offset
    try {
      const buf = await read(offset, length)
      if (!buf || buf.byteLength !== length) return
      for (let i = i0; i <= i1; i++) {
        const b = blockBounds(i, size)
        const bh = new Headers(h)
        bh.set(BLOCK_HEADER, `${EDGE_BLOCK_BYTES}-${i}`)
        bh.set('content-length', String(b.length))
        await edge.cache.put(blockCacheKey(objKey, i), new Response(buf.slice(b.offset - offset, b.offset - offset + b.length), { status: 200, headers: bh }))
      }
    } catch (e) {
      console.log('edge cache block put', objKey, i0, i1, String(e))
    } finally {
      for (let i = i0; i <= i1; i++) filling.delete(blockCacheKey(objKey, i).url)
    }
  }))
  edge.waitUntil(job)
}

/** the cached copy of an object, or null (a failed lookup is a miss) */
export async function lookup(edge: Edge, objKey: string): Promise<Response | null> {
  try {
    const r = await edge.cache.match(edgeCacheKey(objKey))
    if (!r || r.status !== 200 || !r.headers.has(SIZE_HEADER)) { await r?.body?.cancel(); return null }
    return r
  } catch {
    return null
  }
}

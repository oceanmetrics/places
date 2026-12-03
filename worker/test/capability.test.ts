// capability paths: `atlas-restricted/<ULID>/<file path>` is served without a key, by type; everything else under a
// restricted prefix (every folder URL and listing, a non-ULID folder, the ULID alone) and the unlisted bucket keep the key ----
import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { handle } from '../src/index'
import { classify, isCapabilityPath, isImmutable, ROBOTS_NOINDEX, SERVED_MESSAGE, type Gate } from '../src/paths'
import { GOOD_KEY, ORIGIN, PARQUET, PMTILES, counting, get, now, rig, seed } from './helpers'

// made-up ULIDs (26 characters of Crockford base32); never a real share-link folder
const U       = '0123456789ABCDEFGHJKMNPQRS'
const U_LOWER = '7zzzzzzzzzzzzzzzzzzzzzzzzz'
const R       = 'atlas-restricted'
const COLL    = `${R}/${U}/demo_coll`
const IP      = '203.0.113.21'
const TIF     = new Uint8Array(20_000).map((_, i) => (i * 5 + 2) % 239)

const run  = (r: ReturnType<typeof rig>, req: Request) => handle(req, r.env, now)
const anon = (init: RequestInit = {}) => ({ ...init, headers: { 'cf-connecting-ip': IP, ...(init.headers ?? {}) } })

/** an R2 bucket that records every call the Worker makes */
function counted(r: ReturnType<typeof rig>): string[] {
  const calls: string[] = []
  const real = r.env.BUCKET
  r.env.BUCKET = new Proxy(real, { get: (t, k) => {
    const fn = t[k as keyof R2Bucket] as unknown
    if (typeof fn !== 'function') return fn
    return (...a: unknown[]) => { calls.push(String(k)); return (fn as (...x: unknown[]) => unknown).apply(t, a) }
  } }) as R2Bucket
  return calls
}

beforeAll(async () => {
  await seed()
  const put = (k: string, v: Uint8Array | string) => env.BUCKET.put(k, v)
  await put(`${COLL}/collection.json`, JSON.stringify({ type: 'Collection', id: 'demo_coll' }))
  await put(`${COLL}/items/a_density.json`, JSON.stringify({ type: 'Feature', id: 'a_density' }))
  await put(`${COLL}/README.md`, '# demo')
  await put(`${COLL}/models.csv`, 'a,b\n1,2\n')
  await put(`${COLL}/thumbnail.png`, 'png')
  await put(`${COLL}/values.parquet`, PARQUET)
  await put(`${COLL}/hex.pmtiles`, PMTILES)
  await put(`${COLL}/cog/a_density.tif`, TIF)
  await put(`${COLL}/v1/values.parquet`, PARQUET)                 // a version folder: still never immutable
  await put(`${R}/${U_LOWER}/other_coll/collection.json`, JSON.stringify({ type: 'Collection', id: 'other_coll' }))
  await put(`${R}/${U}/top.json`, '{}')                            // one segment below the ULID is enough
  // not capability paths
  await put(`${R}/_history/2026-10-24/${U}/demo_coll/collection.json`, JSON.stringify({ type: 'Collection', id: 'old' }))
  await put(`${R}/coll/collection.json`, JSON.stringify({ type: 'Collection' }))
  await put(`${R}/coll/data.parquet`, PARQUET)
  await env.UNLISTED.put(`gazetteer/${U}/places.parquet`, PARQUET)  // a ULID-shaped slug in the unlisted bucket
  await put('atlas/catalog.json', JSON.stringify({ type: 'Catalog' }))
})

describe('isCapabilityPath(): atlas-restricted/<ULID>/<at least one more segment>, a file', () => {
  const yes = [
    `${COLL}/collection.json`, `${COLL}/items/a_density.json`, `${COLL}/values.parquet`, `${COLL}/index.html`,
    `${R}/${U}/top.json`, `${R}/${U_LOWER}/other_coll/collection.json`, `${R}/${U.toLowerCase()}/x`,
  ]
  const no = [
    `${R}/${U}`,                                        // the ULID alone
    `${R}/${U}/`, `${COLL}/`, `${COLL}/items/`,          // folders, at any depth
    `${R}/_history/2026-10-24/${U}/demo_coll/collection.json`,
    `${R}/coll/collection.json`, `${R}/x`,
    `${R}/${U.slice(0, 25)}/demo_coll/collection.json`,  // 25 characters
    `${R}/${U}0/demo_coll/collection.json`,              // 27 characters
    `${R}/${U.slice(0, 25)}I/demo_coll/collection.json`, // I, L, O and U are not Crockford base32
    `${R}/${U.slice(0, 25)}L/demo_coll/collection.json`,
    `${R}/${U.slice(0, 25)}O/demo_coll/collection.json`,
    `${R}/${U.slice(0, 25)}U/demo_coll/collection.json`,
    `${R}/${U.slice(0, 25)}-/demo_coll/collection.json`,
    `${R}/${U}//collection.json`,
    `atlas/${U}/collection.json`, `gazetteer/${U}/places.parquet`, `backups/${U}/db.dump`, `${U}/x/y.json`, '',
  ]
  for (const k of yes) it(`${k} -> capability`, () => expect(isCapabilityPath(k)).toBe(true))
  for (const k of no) it(`${k || '(empty)'} -> not a capability`, () => expect(isCapabilityPath(k)).toBe(false))
})

describe('classify(): a capability path takes the gate of its type, class unlisted', () => {
  const cases: [string, Gate][] = [
    [`${COLL}/collection.json`,         'open'],
    [`${COLL}/items/a_density.json`,    'open'],
    [`${COLL}/README.md`,               'open'],
    [`${COLL}/models.csv`,              'open'],
    [`${COLL}/thumbnail.png`,           'open'],
    [`${COLL}/notes.txt`,               'open'],
    [`${COLL}/values.parquet`,          'anonymous'],
    [`${COLL}/hex.pmtiles`,             'anonymous'],
    [`${COLL}/cog/a_density.TIF`,       'anonymous'],
    [`${COLL}/unknown.nc`,              'anonymous'],
    [`${COLL}/noextension`,             'anonymous'],
    // not capability paths: the key, whatever the type
    [`${R}/_history/2026-10-24/${U}/demo_coll/collection.json`, 'key'],
    [`${R}/coll/collection.json`,       'key'],
    [`${R}/${U}`,                       'key'],
  ]
  for (const [key, gate] of cases) it(`${key} -> unlisted/${gate}`, () => expect(classify(key)).toEqual({ cls: 'unlisted', gate }))
  it('the unlisted bucket has no capability paths: a ULID-shaped slug still needs the key', () => {
    expect(classify(`gazetteer/${U}/places.parquet`, 'unlisted')).toEqual({ cls: 'unlisted', gate: 'key' })
    expect(classify(`gazetteer/${U}/README.md`, 'unlisted')).toEqual({ cls: 'unlisted', gate: 'key' })
  })
})

describe('capability files through handle(): keyless by exact path, gated by type as a public file', () => {
  interface Case { path: string, key?: boolean, range?: string, origin?: string, status: number, tier: string, type?: string }
  const cases: Case[] = [
    // metadata types: open, never the limiter
    { path: `/${COLL}/collection.json`,      status: 200, tier: 'open', type: 'application/json' },
    { path: `/${COLL}/items/a_density.json`, status: 200, tier: 'open', type: 'application/json' },
    { path: `/${COLL}/README.md`,            status: 200, tier: 'open', type: 'text/markdown; charset=utf-8' },
    { path: `/${COLL}/models.csv`,           status: 200, tier: 'open', type: 'text/csv; charset=utf-8' },
    { path: `/${COLL}/thumbnail.png`,        status: 200, tier: 'open', type: 'image/png' },
    { path: `/${R}/${U}/top.json`,           status: 200, tier: 'open' },
    { path: `/${R}/${U_LOWER}/other_coll/collection.json`, status: 200, tier: 'open' },
    // data types: the anonymous tier through the limiter
    { path: `/${COLL}/values.parquet`,       range: 'bytes=0-99', status: 206, tier: 'anonymous', type: 'application/vnd.apache.parquet' },
    { path: `/${COLL}/hex.pmtiles`,          range: 'bytes=0-16383', status: 206, tier: 'anonymous', type: 'application/vnd.pmtiles' },
    { path: `/${COLL}/cog/a_density.tif`,    range: 'bytes=0-99', status: 206, tier: 'anonymous', type: 'image/tiff' },
    { path: `/${COLL}/cog/a_density.tif`,    status: 200, tier: 'anonymous' },
    // a key still works and still gets its tier
    { path: `/${COLL}/values.parquet`,       key: true, range: 'bytes=0-99', origin: ORIGIN, status: 206, tier: 'free' },
    { path: `/${COLL}/collection.json`,      key: true, origin: ORIGIN, status: 200, tier: 'free' },
  ]
  for (const c of cases) {
    it(`${c.key ? 'keyed' : 'keyless'} ${c.path}${c.range ? ` (${c.range})` : ''} -> ${c.status}, tier ${c.tier}, class unlisted`, async () => {
      const r = rig()
      const headers: Record<string, string> = { 'cf-connecting-ip': IP }
      if (c.range) headers.range = c.range
      if (c.origin) headers.origin = c.origin
      const res = await run(r, get(`${c.path}${c.key ? `?key=${GOOD_KEY}` : ''}`, { headers }))
      expect(res.status).toBe(c.status)
      await res.arrayBuffer()
      if (c.type) expect(res.headers.get('content-type')).toBe(c.type)
      expect(res.headers.get('access-control-allow-origin')).toBe(c.key && c.origin ? c.origin : '*')
      expect(res.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
      expect(res.headers.get('link')).toBeNull()
      expect(r.limited.anon).toEqual(c.tier === 'anonymous' ? [IP] : [])
      expect(r.limited.key).toEqual(c.key && c.tier !== 'open' && c.range ? [GOOD_KEY] : [])
      expect(r.points).toHaveLength(1)
      expect(r.points[0].blobs[2]).toBe('unlisted')
      expect(r.points[0].blobs[4]).toBe(c.tier)
      expect(r.points[0].blobs[7]).toBe(R)
    })
  }

  it('the bytes are the object\'s: a keyless ranged parquet read and the whole collection.json', async () => {
    const r = rig()
    const part = await run(r, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=100-199' } })))
    expect(part.headers.get('content-range')).toBe('bytes 100-199/40000')
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(PARQUET.slice(100, 200))
    const coll = await run(r, get(`/${COLL}/collection.json`, anon()))
    expect(await coll.json()).toEqual({ type: 'Collection', id: 'demo_coll' })
  })

  it('a percent-encoded path is the same capability path', async () => {
    const res = await run(rig(), get(`/${R}/${U}/demo%5Fcoll/collection%2Ejson`, anon()))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ type: 'Collection', id: 'demo_coll' })
  })

  it('the anonymous limiter applies to data and never to metadata: 429 for the parquet, 200 for the json', async () => {
    const r = rig({ anonOk: false })
    const data = await run(r, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=0-9' } })))
    expect(data.status).toBe(429)
    expect(data.headers.get('retry-after')).toBe('60')
    expect(data.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
    expect((await data.json() as { error: string, tier: string })).toMatchObject({ error: 'rate_limited', tier: 'anonymous' })
    const meta = await run(r, get(`/${COLL}/collection.json`, anon()))
    expect(meta.status).toBe(200)
    await meta.arrayBuffer()
    expect(r.limited.anon).toEqual([IP])
  })

  it('a wrong key: ignored on metadata (200), 403 invalid_key on data; a key from a wrong origin 403 origin_not_allowed', async () => {
    const r = rig()
    const meta = await run(r, get(`/${COLL}/collection.json?key=WRONGKEY123456`, anon()))
    expect(meta.status).toBe(200)
    await meta.arrayBuffer()
    const data = await run(r, get(`/${COLL}/values.parquet?key=WRONGKEY123456`, anon({ headers: { range: 'bytes=0-9' } })))
    expect(data.status).toBe(403)
    expect((await data.json() as { error: string }).error).toBe('invalid_key')
    const wo = await run(r, get(`/${COLL}/values.parquet?key=${GOOD_KEY}`, { headers: { range: 'bytes=0-9', origin: 'https://evil.example.com' } }))
    expect(wo.status).toBe(403)
    expect((await wo.json() as { error: string }).error).toBe('origin_not_allowed')
  })

  it('an un-ranged read of a big parquet: 200 with the warning, class stays unlisted, and it draws on the full-file budget', async () => {
    const r = rig({ FULLFILE_BYTES: '10000', ANON_FULLFILE_LIMITER: counting(1) as never })
    const first = await run(r, get(`/${COLL}/values.parquet`, anon()))
    expect(first.status).toBe(200)
    expect(first.headers.get('x-om-warn')).toContain('full-file-read')
    await first.arrayBuffer()
    expect(r.points[0].blobs[2]).toBe('unlisted')
    const second = await run(r, get(`/${COLL}/values.parquet`, anon()))
    expect(second.status).toBe(429)
    expect((await second.json() as { error: string }).error).toBe('rate_limited')
    // a ranged read and a keyed full read are outside that budget
    const ranged = await run(r, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=0-9' } })))
    expect(ranged.status).toBe(206)
    await ranged.arrayBuffer()
    const keyed = await run(r, get(`/${COLL}/values.parquet?key=${GOOD_KEY}`))
    expect(keyed.status).toBe(200)
    await keyed.arrayBuffer()
  })

  it('a file that is not there under a ULID folder: 404 not_found, nothing of the path in the body', async () => {
    const r = rig()
    for (const p of [`/${COLL}/nope.json`, `/${COLL}/nope.parquet`, `/${R}/${'Z'.repeat(26)}/demo_coll/collection.json`]) {
      const res = await run(r, get(p, anon()))
      expect(res.status, p).toBe(404)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(res.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
      expect(await res.text(), p).toBe('{"error":"not_found"}')
    }
  })
})

describe('capability files: CORS, Range, HEAD, ETag and the edge cache as on a public file', () => {
  it('preflight 204 and the CORS headers of a keyless read (allow *, range allowed, content-range exposed)', async () => {
    const pre = await run(rig(), get(`/${COLL}/values.parquet`, { method: 'OPTIONS', headers: { origin: ORIGIN, 'access-control-request-headers': 'range' } }))
    expect(pre.status).toBe(204)
    expect(pre.headers.get('access-control-allow-origin')).toBe('*')
    expect(pre.headers.get('access-control-allow-headers')).toBe('range, if-match, if-none-match')
    expect(pre.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
    const res = await run(rig(), get(`/${COLL}/values.parquet`, anon({ headers: { origin: ORIGIN, range: 'bytes=0-9' } })))
    expect(res.status).toBe(206)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect(res.headers.get('vary') ?? '').not.toContain('Origin')
    expect(res.headers.get('access-control-expose-headers')).toContain('content-range')
    await res.arrayBuffer()
  })

  it('Range: open-ended, suffix, 416; HEAD and HEAD + Range: bytes=0- (the duckdb-wasm check), no body', async () => {
    const r = rig()
    const p = `/${COLL}/values.parquet`
    const open = await run(r, get(p, anon({ headers: { range: 'bytes=39990-' } })))
    expect(open.status).toBe(206)
    expect(open.headers.get('content-range')).toBe('bytes 39990-39999/40000')
    expect(new Uint8Array(await open.arrayBuffer())).toEqual(PARQUET.slice(39990))
    const suffix = await run(r, get(p, anon({ headers: { range: 'bytes=-16' } })))
    expect(suffix.status).toBe(206)
    expect(new Uint8Array(await suffix.arrayBuffer())).toEqual(PARQUET.slice(-16))
    const bad = await run(r, get(p, anon({ headers: { range: 'bytes=50000-' } })))
    expect(bad.status).toBe(416)
    expect(bad.headers.get('content-range')).toBe('bytes */40000')
    expect(bad.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
    const head = await run(r, get(p, anon({ method: 'HEAD' })))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-length')).toBe('40000')
    expect(head.headers.get('accept-ranges')).toBe('bytes')
    expect(await head.text()).toBe('')
    const headRange = await run(r, get(p, anon({ method: 'HEAD', headers: { range: 'bytes=0-' } })))
    expect(headRange.status).toBe(206)
    expect(headRange.headers.get('content-range')).toBe('bytes 0-39999/40000')
    expect(r.points.map(x => x.doubles[1])).toEqual([206, 206, 416, 200, 206])
    expect(r.points.every(x => x.blobs[2] === 'unlisted' && x.blobs[4] === 'anonymous')).toBe(true)
  })

  it('ETag: If-None-Match 304 (GET and HEAD), If-Match mismatch 412, If-Range mismatch the whole 200', async () => {
    const r = rig()
    const p = `/${COLL}/collection.json`
    const etag = (await run(r, get(p, anon({ method: 'HEAD' })))).headers.get('etag')!
    expect(etag).toMatch(/^"[0-9a-f]+"$/)
    const nm = await run(r, get(p, anon({ headers: { 'if-none-match': etag } })))
    expect(nm.status).toBe(304)
    expect(nm.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
    expect((await run(r, get(p, anon({ method: 'HEAD', headers: { 'if-none-match': etag } })))).status).toBe(304)
    const pf = await run(r, get(p, anon({ headers: { 'if-match': '"nope"' } })))
    expect(pf.status).toBe(412)
    const ir = await run(r, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=0-9', 'if-range': '"nope"' } })))
    expect(ir.status).toBe(200)
    expect((await ir.arrayBuffer()).byteLength).toBe(40000)
  })

  it('never immutable and never in the edge cache, a version folder included; the headers of a mutable public file', async () => {
    expect(isImmutable(`${COLL}/values.parquet`)).toBe(false)
    expect(isImmutable(`${COLL}/v1/values.parquet`)).toBe(false)
    const r = rig()
    const cache = await caches.open('capability-test')
    const pending: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) } }
    for (const p of [`/${COLL}/v1/values.parquet`, `/${COLL}/collection.json`]) {
      for (let i = 0; i < 2; i++) {
        const res = await handle(get(p, anon()), r.env, now, { ctx, cache })
        expect(res.status).toBe(200)
        await res.arrayBuffer()
        expect(res.headers.get('x-om-cache'), p).toBeNull()
        expect(res.headers.get('cache-control'), p).toBe(p.endsWith('.json') ? 'public, max-age=60' : 'public, max-age=300')
      }
      expect(await cache.match(`https://storage.oceanmetrics.io${p}`), p).toBeUndefined()
    }
    expect(pending).toEqual([])
  })
})

describe('still key-only under a restricted prefix: nothing keyless enumerates ULIDs or the files below one', () => {
  const FOLDERS = [`/${R}/`, `/${R}/${U}/`, `/${COLL}/`, `/${COLL}/items/`, `/${COLL}/cog/`, `/${R}/_history/`, `/${R}/coll/`]
  const FORMS: [string, (p: string) => Request][] = [
    ['HTML',                          p => get(p, anon())],
    ['HTML (a browser Accept)',       p => get(p, anon({ headers: { accept: 'text/html,application/xhtml+xml' } }))],
    ['?format=html',                  p => get(`${p}?format=html`, anon())],
    ['?format=json',                  p => get(`${p}?format=json`, anon())],
    ['Accept: application/json',      p => get(p, anon({ headers: { accept: 'application/json' } }))],
    ['?format=json&recursive=1',      p => get(`${p}?format=json&recursive=1`, anon())],
    ['?format=json&recursive=1&limit=5', p => get(`${p}?format=json&recursive=1&limit=5`, anon())],
    ['?format=json&cursor=x',         p => get(`${p}?format=json&cursor=x`, anon())],
    ['HEAD',                          p => get(p, anon({ method: 'HEAD' }))],
    ['HEAD ?format=json&recursive=1', p => get(`${p}?format=json&recursive=1`, anon({ method: 'HEAD' }))],
  ]
  for (const folder of FOLDERS) {
    it(`${folder} keyless: 403 key_required for every form of folder request, before any R2 call or limiter`, async () => {
      for (const [name, req] of FORMS) {
        const r = rig()
        const calls = counted(r)
        const res = await run(r, req(folder))
        expect(res.status, name).toBe(403)
        expect(res.headers.get('x-robots-tag'), name).toBe(ROBOTS_NOINDEX)
        expect(res.headers.get('cache-control'), name).toBe('no-store')
        const body = await res.text()
        if (!name.startsWith('HEAD')) expect(JSON.parse(body).error, name).toBe('key_required')
        for (const leak of [U, 'demo_coll', 'collection.json', 'parquet', 'items']) expect(body, name).not.toContain(leak)
        expect(calls, name).toEqual([])
        expect(r.limited.anon, name).toEqual([])
        expect(r.points[0].blobs[2], name).toBe('unlisted')
        expect(r.points[0].blobs[6], name).toBe(folder.slice(1))
      }
    })
  }

  it('the folder of a ULID with a stored index.html: the folder URL stays 403 keyless (the index.html fallback is keyed too)', async () => {
    await env.BUCKET.put(`${R}/${U}/index.html`, '<html>ulid folder</html>')
    await env.BUCKET.put(`${COLL}/index.html`, '<html>collection folder</html>')
    try {
      for (const folder of [`/${R}/${U}/`, `/${COLL}/`]) {
        for (const init of [anon(), anon({ headers: { accept: 'text/html' } }), anon({ method: 'HEAD' })]) {
          const r = rig()
          const calls = counted(r)
          const res = await run(r, get(folder, init))
          expect(res.status, folder).toBe(403)
          expect(await res.text(), folder).not.toContain('folder</html>')
          expect(calls, folder).toEqual([])
        }
        // with the key the folder URL answers as anywhere else: the stored page for HTML, the listing for JSON
        const page = await run(rig(), get(`${folder}?key=${GOOD_KEY}`))
        expect(page.status).toBe(200)
        expect(await page.text()).toContain('folder</html>')
      }
      // the exact path of the stored page is a file like any other under the ULID
      const file = await run(rig(), get(`/${COLL}/index.html`, anon()))
      expect(file.status).toBe(200)
      expect(await file.text()).toBe('<html>collection folder</html>')
    } finally {
      await env.BUCKET.delete(`${R}/${U}/index.html`)
      await env.BUCKET.delete(`${COLL}/index.html`)
    }
  })

  it('the ULID alone, a folder name without its slash and a path that only looks like a file of the prefix: 403 keyless', async () => {
    for (const p of [`/${R}/${U}`, `/${R}/x`, `/${R}/collection.json`, `/${R}/${U}.json`]) {
      const r = rig()
      const res = await run(r, get(p, anon()))
      expect(res.status, p).toBe(403)
      expect((await res.json() as { error: string }).error, p).toBe('key_required')
      expect(r.limited.anon).toEqual([])
    }
  })

  it('atlas-restricted/<not a ULID>/...: _history and a named folder stay 403 keyless, 200 with the key', async () => {
    const paths = [
      `/${R}/_history/2026-10-24/${U}/demo_coll/collection.json`,
      `/${R}/coll/collection.json`,
      `/${R}/coll/data.parquet`,
    ]
    for (const p of paths) {
      const r = rig()
      const no = await run(r, get(p, anon({ headers: { range: 'bytes=0-9' } })))
      expect(no.status, p).toBe(403)
      expect((await no.json() as { error: string }).error, p).toBe('key_required')
      expect(no.headers.get('x-robots-tag')).toBe(ROBOTS_NOINDEX)
      expect(r.limited.anon).toEqual([])
      const yes = await run(rig(), get(`${p}?key=${GOOD_KEY}`))
      expect(yes.status, p).toBe(200)
      await yes.arrayBuffer()
    }
  })

  it('a second segment that is almost a ULID (25 or 27 characters, an I, L, O or U, a dash): 403 keyless', async () => {
    const almost = [U.slice(0, 25), `${U}0`, `${U.slice(0, 25)}I`, `${U.slice(0, 25)}l`, `${U.slice(0, 25)}O`, `${U.slice(0, 25)}u`, `${U.slice(0, 25)}-`]
    for (const a of almost) {
      await env.BUCKET.put(`${R}/${a}/demo_coll/collection.json`, '{}')
      const res = await run(rig(), get(`/${R}/${a}/demo_coll/collection.json`, anon()))
      expect(res.status, a).toBe(403)
      expect((await res.json() as { error: string }).error, a).toBe('key_required')
      await env.BUCKET.delete(`${R}/${a}/demo_coll/collection.json`)
    }
  })

  it('the /unlisted/ bucket is unchanged: a ULID-shaped slug is 403 keyless (file and folder), 206 with the key, no robots header', async () => {
    const r = rig()
    const file = await run(r, get(`/unlisted/gazetteer/${U}/places.parquet`, anon({ headers: { range: 'bytes=0-9' } })))
    expect(file.status).toBe(403)
    expect((await file.json() as { error: string }).error).toBe('key_required')
    expect(file.headers.get('x-robots-tag')).toBeNull()
    const folder = await run(r, get(`/unlisted/gazetteer/${U}/?format=json`, anon()))
    expect(folder.status).toBe(403)
    await folder.arrayBuffer()
    expect(r.limited.anon).toEqual([])
    const yes = await run(r, get(`/unlisted/gazetteer/${U}/places.parquet?key=${GOOD_KEY}`, { headers: { range: 'bytes=0-9' } }))
    expect(yes.status).toBe(206)
    await yes.arrayBuffer()
  })

  it('the bucket root and /atlas/ never show the restricted prefix; the root is still not listed recursively', async () => {
    const root = await run(rig(), get('/?format=json', anon()))
    expect(await root.text()).not.toContain(R)
    const flat = await run(rig(), get('/?format=json&recursive=1', anon()))
    expect(flat.status).toBe(400)
    expect(await flat.text()).not.toContain(R)
    const atlas = await run(rig(), get('/atlas/?format=json&recursive=1', anon()))
    expect(atlas.status).toBe(200)
    expect(await atlas.text()).not.toContain(R)
  })

  it('with a key the folders list as before (the ULID folder, a collection, recursively); a wrong key is 403 invalid_key', async () => {
    const top = await (await run(rig(), get(`/${R}/?format=json&key=${GOOD_KEY}`))).json() as { folders: string[] }
    expect(top.folders).toContain(`${U}/`)
    const coll = await (await run(rig(), get(`/${COLL}/?format=json&key=${GOOD_KEY}`))).json() as { folders: string[], objects: { key: string }[] }
    expect(coll.folders).toEqual(['cog/', 'items/', 'v1/'])
    expect(coll.objects.map(o => o.key)).toContain(`${COLL}/collection.json`)
    const flat = await (await run(rig(), get(`/${COLL}/?format=json&recursive=1&key=${GOOD_KEY}`))).json() as { objects: { key: string }[] }
    expect(flat.objects.map(o => o.key)).toContain(`${COLL}/items/a_density.json`)
    const bad = await run(rig(), get(`/${COLL}/?format=json&key=WRONGKEY123456`))
    expect(bad.status).toBe(403)
    expect((await bad.json() as { error: string }).error).toBe('invalid_key')
  })
})

describe('what a capability request leaves behind', () => {
  it('one metric row, the same columns as any read: class unlisted, the tier, the object path in blob7, prefix atlas-restricted', async () => {
    const r = rig()
    const res = await run(r, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=0-99', origin: ORIGIN } })))
    await res.arrayBuffer()
    expect(r.points).toEqual([{
      indexes: ['anon'],
      blobs:   ['', '', 'unlisted', ORIGIN, 'anonymous', 'GET', `${COLL}/values.parquet`, R],
      doubles: [100, 206],
    }])
    // the keyless 403 of a path that is not a capability writes the same columns (as before this rule existed)
    const no = rig()
    await (await run(no, get(`/${R}/coll/data.parquet`, anon({ headers: { origin: ORIGIN } })))).arrayBuffer()
    expect(no.points[0].blobs).toEqual(['', '', 'unlisted', ORIGIN, 'open', 'GET', `${R}/coll/data.parquet`, R])
  })

  it('no error body under a restricted prefix names the path, the ULID or a file: 403, 404, 405, 416, 429', async () => {
    const bodies: string[] = []
    const push = async (res: Response) => { bodies.push(await res.text()) }
    await push(await run(rig(), get(`/${R}/${U}/`, anon())))
    await push(await run(rig(), get(`/${COLL}/nope.json`, anon())))
    await push(await run(rig(), get(`/${COLL}/collection.json`, anon({ method: 'POST' }))))
    await push(await run(rig(), get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=50000-' } }))))
    await push(await run(rig({ anonOk: false }), get(`/${COLL}/values.parquet`, anon())))
    await push(await run(rig(), get(`/${COLL}/values.parquet?key=WRONGKEY123456`, anon())))
    for (const b of bodies) for (const leak of [U, 'demo_coll', 'values', 'collection.json']) expect(b).not.toContain(leak)
  })

  it('the 404 message of an unserved path says how the restricted prefix is read, and names no folder', () => {
    expect(SERVED_MESSAGE).toContain('/atlas-restricted/ (key, or the exact path of a file in a shared folder)')
    expect(SERVED_MESSAGE).toContain('/unlisted/gazetteer/ (key)')
    expect(SERVED_MESSAGE).not.toMatch(/[0-9A-HJKMNP-TV-Z]{26}/)
  })
})

describe('X-Robots-Tag: noindex, nofollow on every response under a restricted prefix, and only there', () => {
  it('200, 206, 304, 403, 404, 405, 416, 429, a preflight and an unresolved path all carry it', async () => {
    const etag = (await run(rig(), get(`/${COLL}/collection.json`, { method: 'HEAD' }))).headers.get('etag')!
    const reqs: [number, Request, Parameters<typeof rig>[0]?][] = [
      [200, get(`/${COLL}/collection.json`, anon())],
      [206, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=0-9' } }))],
      [304, get(`/${COLL}/collection.json`, anon({ headers: { 'if-none-match': etag } }))],
      [403, get(`/${COLL}/`, anon())],
      [403, get(`/${R}/coll/data.parquet`, anon())],
      [403, get(`/${COLL}/values.parquet?key=WRONGKEY123456`, anon())],
      [200, get(`/${R}/coll/collection.json?key=${GOOD_KEY}`)],
      [200, get(`/${R}/coll/?format=json&key=${GOOD_KEY}`)],
      [404, get(`/${COLL}/nope.json`, anon())],
      [404, get(`/${R}`, anon())],
      [404, get(`/${R}/${U}//collection.json`, anon())],
      [404, get(`/${R}/../backups/db.dump`, anon())],
      [405, get(`/${COLL}/collection.json`, anon({ method: 'POST' }))],
      [416, get(`/${COLL}/values.parquet`, anon({ headers: { range: 'bytes=50000-' } }))],
      [429, get(`/${COLL}/values.parquet`, anon()), { anonOk: false }],
      [204, get(`/${COLL}/values.parquet`, { method: 'OPTIONS' })],
    ]
    for (const [status, req, over] of reqs) {
      const res = await run(rig(over ?? {}), req)
      const where = `${req.method} ${new URL(req.url).pathname.replace(U, '<ULID>')}`
      expect(res.status, where).toBe(status)
      await res.arrayBuffer()
      // `/atlas-restricted/../backups/db.dump` is normalised by the URL parser to /backups/db.dump: not under the prefix
      const under = new URL(req.url).pathname.startsWith(`/${R}`)
      expect(res.headers.get('x-robots-tag'), where).toBe(under ? ROBOTS_NOINDEX : null)
    }
  })

  it('public prefixes, the root and the unlisted bucket do not carry it', async () => {
    for (const p of ['/gazetteer/catalog.json', '/atlas/catalog.json', '/', '/backups/db.dump', '/atlas-restricted-x/a.json',
      `/unlisted/gazetteer/mr_eez/README.md?key=${GOOD_KEY}`, '/unlisted/gazetteer/mr_eez/README.md']) {
      const res = await run(rig(), get(p, anon()))
      await res.arrayBuffer()
      expect(res.headers.get('x-robots-tag'), p).toBeNull()
    }
  })
})

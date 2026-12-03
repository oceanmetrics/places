// folder listings: a folder URL lists the bucket under it when JSON is asked for or no index.html is stored ----
import { beforeAll, describe, expect, it } from 'vitest'
import { env } from 'cloudflare:test'
import { handle } from '../src/index'
import { isImmutable } from '../src/paths'
import { LIST_LIMIT, LISTING_CACHE_CONTROL, ListRefused, nextPath, pageLimit, type FlatListing, type Listing } from '../src/listing'
import { GOOD_KEY, ORIGIN, PARQUET, get, now, rig, seed } from './helpers'

const run = (r: ReturnType<typeof rig>, req: Request, listLimit?: number) =>
  handle(req, r.env, now, listLimit ? { listLimit } : {})
const IP = '203.0.113.9'
const anon = (init: RequestInit = {}) => ({ ...init, headers: { 'cf-connecting-ip': IP, ...(init.headers ?? {}) } })
const JSON_ACCEPT = { headers: { accept: 'application/json' } }

const T = 'marine-atlas/v11/tables/'
const SMALL = 'a,b\n1,2\n'

beforeAll(async () => {
  await seed()
  const put = (k: string, v: Uint8Array | string) => env.BUCKET.put(k, v)
  // put out of order on purpose: the listing sorts
  await put(`${T}zeta.parquet`, PARQUET)
  await put(`${T}alpha.csv`, SMALL)
  await put(`${T}sub_b/x.parquet`, PARQUET)
  await put(`${T}sub_a/y.parquet`, PARQUET)
  await put(`${T}sub_a/deeper/z.parquet`, PARQUET)
  await put(`${T}place=NMS:CINMS.xml`, '<feed/>')
  await put(`${T}<b>&odd.csv`, SMALL)
  await put(T, '')                                            // a folder marker object: never a row
  // a folder whose stored index.html wins
  await put('marine-atlas/v11/index.html', '<html>v11 page</html>')
  await put('marine-atlas/v11/release.json', '{}')
  // paging: five files
  for (const n of ['p1', 'p2', 'p3', 'p4', 'p5']) await put(`indicators/paged/${n}.csv`, SMALL)
  // an immutable-looking folder
  await put('obis-h3/v20261012/species_flat/res=3/p=81283ffffffffff.parquet', PARQUET)
  // restricted and unserved
  await put('atlas-restricted/coll/data.parquet', PARQUET)
  await put('backups/db.dump', 'SECRET')
  await put('backups/index.html', '<html>backups</html>')
  // the root: served prefixes and root files appear, nothing else
  await put('README.md', '# root')
  await put('nc.parquet', PARQUET)
})

describe('HTML listing (default)', () => {
  it('folders first (sorted), then files sorted by key with size, uploaded and etag; relative links, .., title, footer', async () => {
    const r = rig()
    const res = await run(r, get(`/${T}`, anon()))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
    expect(res.headers.get('vary')).toContain('Accept')
    const html = await res.text()
    expect(res.headers.get('content-length')).toBe(String(new TextEncoder().encode(html).byteLength))
    expect(html).toContain(`<title>/${T}</title>`)
    expect(html).toContain(`<h1>/${T}</h1>`)
    const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map(m => m[1])
    expect(hrefs).toEqual(['../', 'sub_a/', 'sub_b/', '%3Cb%3E%26odd.csv', 'alpha.csv', 'place%3DNMS%3ACINMS.xml', 'zeta.parquet'])
    const zeta = (await env.BUCKET.head(`${T}zeta.parquet`))!
    expect(html).toContain(`<a href="zeta.parquet">zeta.parquet</a></td><td class="n">40,000</td><td>${zeta.uploaded.toISOString()}</td><td><code>${zeta.etag}</code></td>`)
    expect(html).toContain('<td class="n">8</td>')                                // alpha.csv, 8 bytes
    expect(html).toContain('&lt;b&gt;&amp;odd.csv')                               // escaped, never raw markup
    expect(html).not.toContain('<b>&odd')
    expect(html).toMatch(/<footer>listed by the om-gazetteer Worker \(storage\.oceanmetrics\.io\) · page cursor: first page<\/footer>/)
    expect(html).not.toContain('next page')
    expect(html).not.toContain('<script')
  })

  it('metered like a read: class listing, the anonymous tier through the limiter, the folder path and the bytes', async () => {
    const r = rig()
    const res = await run(r, get(`/${T}`, anon()))
    const n = (await res.arrayBuffer()).byteLength
    expect(r.limited.anon).toEqual([IP])
    expect(r.points).toHaveLength(1)
    expect(r.points[0].blobs).toEqual(['', '', 'listing', '', 'anonymous', 'GET', T, 'marine-atlas'])
    expect(r.points[0].doubles).toEqual([n, 200])
  })

  it('a folder marker object (key = the prefix) is not a row', async () => {
    const res = await run(rig(), get(`/${T}?format=json`))
    const l = await res.json() as Listing
    expect(l.objects.map(o => o.key)).not.toContain(T)
    expect(l.folders).not.toContain('/')
  })
})

describe('JSON listing', () => {
  it('Accept: application/json gives { prefix, folders, objects, cursor } exactly', async () => {
    const res = await run(rig(), get(`/${T}`, JSON_ACCEPT))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('cache-control')).toBe('public, max-age=60')
    const l = await res.json() as Listing
    const meta = async (k: string) => { const o = (await env.BUCKET.head(k))!; return { key: k, size: o.size, uploaded: o.uploaded.toISOString(), etag: o.etag } }
    expect(l).toEqual({
      prefix:  T,
      folders: ['sub_a/', 'sub_b/'],
      objects: [await meta(`${T}<b>&odd.csv`), await meta(`${T}alpha.csv`), await meta(`${T}place=NMS:CINMS.xml`), await meta(`${T}zeta.parquet`)],
      cursor:  null,
    })
    expect(Object.keys(l.objects[0])).toEqual(['key', 'size', 'uploaded', 'etag'])
  })

  it('?format=json gives the same body; a browser Accept (text/html, */*) and ?format=html give the page', async () => {
    const a = await (await run(rig(), get(`/${T}`, JSON_ACCEPT))).text()
    const b = await (await run(rig(), get(`/${T}?format=json`))).text()
    expect(b).toBe(a)
    const browser = await run(rig(), get(`/${T}`, { headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } }))
    expect(browser.headers.get('content-type')).toBe('text/html; charset=utf-8')
    await browser.arrayBuffer()
    const forced = await run(rig(), get(`/${T}?format=html`, JSON_ACCEPT))
    expect(forced.headers.get('content-type')).toBe('text/html; charset=utf-8')
    await forced.arrayBuffer()
  })
})

describe('paging by ?cursor=', () => {
  it('a truncated page carries the cursor; the next page by ?cursor= finishes the folder, nothing twice', async () => {
    const r = rig()
    const keys: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
      const res = await run(r, get(`/indicators/paged/?format=json${q}`), 2)
      expect(res.status).toBe(200)
      const l = await res.json() as Listing
      expect(l.objects.length).toBeLessThanOrEqual(2)
      keys.push(...l.objects.map(o => o.key))
      cursor = l.cursor
      pages++
    } while (cursor && pages < 10)
    expect(pages).toBe(3)
    expect(keys).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'].map(n => `indicators/paged/${n}.csv`))
  })

  it('HTML: a next-page link with only ?cursor=, and the footer names the page cursor', async () => {
    const first = await (await run(rig(), get('/indicators/paged/'), 2)).text()
    const m = first.match(/<a href="\?cursor=([^"]+)">next page<\/a>/)
    expect(m).not.toBeNull()
    const cursor = decodeURIComponent(m![1].replace(/&amp;/g, '&'))
    const second = await (await run(rig(), get(`/indicators/paged/?cursor=${encodeURIComponent(cursor)}`), 2)).text()
    expect(second).toContain('p3.csv')
    expect(second).not.toContain('p1.csv')
    expect(second).toContain(`page cursor: <code>${cursor}</code>`)
  })

  it('fault: a cursor R2 refuses is a 400 bad_cursor with CORS, not a 500', async () => {
    // local R2 accepts any cursor, so a bucket that refuses one stands in for the real R2 error
    const r = rig()
    const real = r.env.BUCKET
    r.env.BUCKET = new Proxy(real, { get: (t, k) => k === 'list'
      ? (o: R2ListOptions) => o.cursor ? Promise.reject(new Error('list: invalid cursor')) : t.list(o)
      : (t[k as keyof R2Bucket] as Function).bind(t) }) as R2Bucket
    const res = await run(r, get('/indicators/paged/?cursor=not-a-real-cursor!!'))
    expect(res.status).toBe(400)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect((await res.json() as { error: string }).error).toBe('bad_cursor')
  })
})

describe('the root and a stored index.html', () => {
  it('the root lists only the served prefixes and root files (never backups/ or nc.parquet) when no index.html is stored', async () => {
    await env.BUCKET.delete('index.html')
    const res = await run(rig(), get('/?format=json'))
    expect(res.status).toBe(200)
    const l = await res.json() as Listing
    expect(l.prefix).toBe('')
    expect(l.folders).toEqual(['gazetteer/', 'indicators/', 'marine-atlas/', 'obis-h3/'])
    expect(l.objects.map(o => o.key)).toEqual(['README.md'])
    const html = await (await run(rig(), get('/'))).text()
    expect(html).toContain('<title>/</title>')
    expect(html).not.toContain('href="../"')                                     // no .. at the root
    expect(html).not.toContain('backups')
    expect(html).not.toContain('atlas-restricted')
  })

  it('a stored index.html still wins for HTML: the root, a browser Accept and ?format=html serve it (class other, open tier)', async () => {
    await env.BUCKET.put('index.html', '<html>root page</html>')
    const r = rig()
    const root = await run(r, get('/', anon()))
    expect(root.status).toBe(200)
    expect(await root.text()).toBe('<html>root page</html>')
    const browser = await run(r, get('/marine-atlas/v11/', anon({ headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } })))
    expect(browser.status).toBe(200)
    expect(await browser.text()).toBe('<html>v11 page</html>')
    const forced = await run(r, get('/marine-atlas/v11/?format=html', anon({ headers: { accept: 'application/json' } })))
    expect(await forced.text()).toBe('<html>v11 page</html>')
    expect(r.points.map(p => p.blobs[2])).toEqual(['other', 'other', 'other'])
    expect(r.points.map(p => p.blobs[4])).toEqual(['open', 'open', 'open'])
    expect(r.limited.anon).toEqual([])
  })

  it('an explicit JSON request lists a folder even when index.html is stored (Accept and ?format=json), index.html a row', async () => {
    const r = rig()
    const v11 = (await env.BUCKET.head('marine-atlas/v11/index.html'))!
    const want = (await env.BUCKET.head('marine-atlas/v11/release.json'))!
    const row = (o: R2Object) => ({ key: o.key, size: o.size, uploaded: o.uploaded.toISOString(), etag: o.etag })
    const body = { prefix: 'marine-atlas/v11/', folders: ['tables/'], objects: [row(v11), row(want)], cursor: null }
    for (const req of [get('/marine-atlas/v11/', anon(JSON_ACCEPT)), get('/marine-atlas/v11/?format=json', anon())]) {
      const res = await run(r, req)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
      expect(res.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
      expect(await res.json()).toEqual(body)
    }
    expect(r.points.map(p => p.blobs[2])).toEqual(['listing', 'listing'])
    expect(r.limited.anon).toEqual([IP, IP])                                     // listings go through the limiter
    // the root too: JSON lists it, the page still serves the stored index.html
    const root = await run(rig(), get('/?format=json'))
    expect((await root.json() as Listing).objects.map(o => o.key)).toEqual(['README.md', 'index.html'])
  })

  it('HEAD follows the same rule: the stored page for HTML, the listing headers for JSON', async () => {
    const page = await run(rig(), get('/marine-atlas/v11/', { method: 'HEAD' }))
    expect(page.status).toBe(200)
    expect(page.headers.get('content-length')).toBe(String('<html>v11 page</html>'.length))
    expect(page.headers.get('cache-control')).toBe('public, max-age=60')
    expect(page.headers.get('etag')).toBeTruthy()                                 // the object's headers
    const json = await run(rig(), get('/marine-atlas/v11/', { method: 'HEAD', headers: { accept: 'application/json' } }))
    expect(json.status).toBe(200)
    expect(json.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(json.headers.get('etag')).toBeNull()
    expect(await json.text()).toBe('')
  })

  it('fault: a JSON listing of a folder with a stored index.html keeps the listing tiers (429 over the anonymous limit, 400 bad cursor), the page does not', async () => {
    const r = rig({ anonOk: false })
    const json = await run(r, get('/marine-atlas/v11/?format=json', anon()))
    expect(json.status).toBe(429)
    expect((await json.json() as { error: string }).error).toBe('rate_limited')
    const page = await run(r, get('/marine-atlas/v11/', anon()))
    expect(page.status).toBe(200)
    expect(await page.text()).toBe('<html>v11 page</html>')
    const r2 = rig()
    const real = r2.env.BUCKET
    r2.env.BUCKET = new Proxy(real, { get: (t, k) => k === 'list'
      ? (o: R2ListOptions) => o.cursor ? Promise.reject(new Error('list: invalid cursor')) : t.list(o)
      : (t[k as keyof R2Bucket] as Function).bind(t) }) as R2Bucket
    const bad = await run(r2, get('/marine-atlas/v11/?format=json&cursor=nope'))
    expect(bad.status).toBe(400)
    expect((await bad.json() as { error: string }).error).toBe('bad_cursor')
  })

  it('fault: a folder with nothing under it is a 404, as before', async () => {
    const res = await run(rig(), get('/marine-atlas/no-such-folder/'))
    expect(res.status).toBe(404)
    expect((await res.json() as { error: string }).error).toBe('not_found')
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
  })
})

describe('tiers: unlisted, restricted, backups', () => {
  it('/unlisted/gazetteer/ without a key: 403 key_required; with the key: 200, keys in request-path form, class unlisted', async () => {
    const r = rig()
    const no = await run(r, get('/unlisted/gazetteer/?format=json', anon()))
    expect(no.status).toBe(403)
    expect((await no.json() as { error: string }).error).toBe('key_required')
    const deep = await run(r, get('/unlisted/gazetteer/mr_eez/', anon()))
    expect(deep.status).toBe(403)
    await deep.arrayBuffer()
    expect(r.limited.anon).toEqual([])
    const yes = await run(r, get(`/unlisted/gazetteer/?format=json&key=${GOOD_KEY}`))
    expect(yes.status).toBe(200)
    const l = await yes.json() as Listing
    expect(l).toEqual({ prefix: 'unlisted/gazetteer/', folders: ['index/', 'mr_eez/'], objects: [], cursor: null })
    const sub = await run(r, get(`/unlisted/gazetteer/mr_eez/?format=json&key=${GOOD_KEY}`))
    expect((await sub.json() as Listing).objects.map(o => o.key)).toEqual(
      ['README.md', 'places.parquet', 'places.pmtiles'].map(n => `unlisted/gazetteer/mr_eez/${n}`))
    expect(r.points.map(p => p.blobs[2])).toEqual(['unlisted', 'unlisted', 'unlisted', 'unlisted'])
    expect(r.points[2].blobs.slice(0, 2)).toEqual([GOOD_KEY, 'erddap-places'])
    expect(r.points[2].blobs[6]).toBe('unlisted/gazetteer/')
  })

  it('/atlas-restricted/ with a stored index.html: JSON without a key 403, with the key the listing', async () => {
    await env.BUCKET.put('atlas-restricted/coll/index.html', '<html>restricted</html>')
    const no = await run(rig(), get('/atlas-restricted/coll/?format=json'))
    expect(no.status).toBe(403)
    expect((await no.json() as { error: string }).error).toBe('key_required')
    const yes = await run(rig(), get(`/atlas-restricted/coll/?format=json&key=${GOOD_KEY}`))
    expect((await yes.json() as Listing).objects.map(o => o.key)).toEqual(['atlas-restricted/coll/data.parquet', 'atlas-restricted/coll/index.html'])
    await env.BUCKET.delete('atlas-restricted/coll/index.html')
  })

  it('/atlas-restricted/ without a key: 403; with the key: 200', async () => {
    const no = await run(rig(), get('/atlas-restricted/coll/'))
    expect(no.status).toBe(403)
    expect((await no.json() as { error: string }).error).toBe('key_required')
    const yes = await run(rig(), get(`/atlas-restricted/coll/?format=json&key=${GOOD_KEY}`))
    expect(yes.status).toBe(200)
    expect((await yes.json() as Listing).objects.map(o => o.key)).toEqual(['atlas-restricted/coll/data.parquet'])
  })

  it('regression: backups/ is a 404 listing or not, key or not, json or not', async () => {
    for (const p of ['/backups/', '/backups/?format=json', `/backups/?key=${GOOD_KEY}`, '/backups//', '/%62ackups/']) {
      const res = await run(rig(), get(p))
      expect(res.status, p).toBe(404)
      const body = await res.text()
      expect(body, p).not.toContain('db.dump')
      expect(body, p).not.toContain('SECRET')
    }
  })

  it('fault: a wrong key on a listing is 403 invalid_key; a wrong Origin for a good key 403 origin_not_allowed', async () => {
    const bad = await run(rig(), get('/marine-atlas/v11/tables/?key=WRONGKEY123456'))
    expect(bad.status).toBe(403)
    expect((await bad.json() as { error: string }).error).toBe('invalid_key')
    const wo = await run(rig(), get(`/marine-atlas/v11/tables/?key=${GOOD_KEY}`, { headers: { origin: 'https://evil.example.com' } }))
    expect(wo.status).toBe(403)
    expect((await wo.json() as { error: string }).error).toBe('origin_not_allowed')
  })

  it('fault: over the anonymous limit a listing is a 429 with Retry-After; a keyed listing skips that limiter', async () => {
    const r = rig({ anonOk: false })
    const res = await run(r, get(`/${T}`, anon()))
    expect(res.status).toBe(429)
    expect(res.headers.get('retry-after')).toBe('60')
    expect((await res.json() as { tier: string }).tier).toBe('anonymous')
    const keyed = await run(r, get(`/${T}?key=${GOOD_KEY}`, anon()))
    expect(keyed.status).toBe(200)
    await keyed.arrayBuffer()
    expect(r.limited.anon).toEqual([IP])
    expect(r.limited.key).toEqual([GOOD_KEY])
  })
})

describe('HEAD, CORS, keys', () => {
  it('HEAD: the GET headers (type, length, cache-control) with no body, metered as 0 bytes', async () => {
    const r = rig()
    const getRes = await run(r, get(`/${T}`))
    const body = await getRes.text()
    const head = await run(r, get(`/${T}`, { method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(head.headers.get('content-length')).toBe(String(new TextEncoder().encode(body).byteLength))
    expect(head.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
    expect(await head.text()).toBe('')
    expect(r.points[1].blobs[5]).toBe('HEAD')
    expect(r.points[1].doubles).toEqual([0, 200])
  })

  it('CORS as on objects: * keyless; a valid key with its Origin echoes it with Vary Accept and Origin', async () => {
    const open = await run(rig(), get(`/${T}`))
    expect(open.headers.get('access-control-allow-origin')).toBe('*')
    expect(open.headers.get('access-control-allow-methods')).toBe('GET, HEAD, OPTIONS')
    expect(open.headers.get('access-control-expose-headers')).toContain('etag')
    await open.arrayBuffer()
    const keyed = await run(rig(), get(`/${T}?key=${GOOD_KEY}`, { headers: { origin: ORIGIN } }))
    expect(keyed.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    expect(keyed.headers.get('vary')).toBe('Accept, Origin')
    await keyed.arrayBuffer()
    const pre = await run(rig(), get(`/${T}`, { method: 'OPTIONS', headers: { origin: ORIGIN } }))
    expect(pre.status).toBe(204)
  })

  it('regression: ?key= is never echoed into the page, its links or the JSON', async () => {
    for (const path of [`/indicators/paged/?key=${GOOD_KEY}`, `/indicators/paged/?key=${GOOD_KEY}&format=json`,
      `/unlisted/gazetteer/mr_eez/?key=${GOOD_KEY}`]) {
      const res = await run(rig(), get(path), 2)
      expect(res.status, path).toBe(200)
      const text = await res.text()
      expect(text, path).not.toContain(GOOD_KEY)
      expect(text, path).not.toContain('key=')
    }
  })
})

describe('isImmutable never matches a folder', () => {
  for (const k of ['obis-h3/v20261012/', 'marine-atlas/cog_3857/', 'atlas/aquamaps_native/registry/v2/', '']) {
    it(`${k || '(root)'} -> mutable`, () => expect(isImmutable(k)).toBe(false))
  }

  it('a listing of an immutable-looking folder gets the listing cache header, never the immutable one or the edge cache', async () => {
    const res = await run(rig(), get('/obis-h3/v20261012/species_flat/res=3/'))
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
    expect(res.headers.get('x-om-cache')).toBeNull()
    expect(await res.text()).toContain('p%3D81283ffffffffff.parquet')
  })
})

// ---- recursive (flat) listings: ?format=json&recursive=1 ----
/** a bucket that counts its `list` calls (and their options), so a test can say how many R2 calls a page cost */
function counted(r: ReturnType<typeof rig>): R2ListOptions[] {
  const calls: R2ListOptions[] = []
  const real = r.env.BUCKET
  r.env.BUCKET = new Proxy(real, { get: (t, k) => k === 'list'
    ? (o: R2ListOptions) => { calls.push(o); return t.list(o) }
    : (t[k as keyof R2Bucket] as Function).bind(t) }) as R2Bucket
  return calls
}
/** every page of a flat listing, following `next` exactly as given (plus `extra`, a client's own `&key=`) */
async function flatPages(r: ReturnType<typeof rig>, first: string, listLimit?: number, extra = ''): Promise<FlatListing[]> {
  const pages: FlatListing[] = []
  let path: string | null = first
  while (path && pages.length < 50) {
    const res: Response = await run(r, get(path + extra), listLimit)
    expect(res.status, path).toBe(200)
    const l = await res.json() as FlatListing
    pages.push(l)
    path = l.next
  }
  return pages
}
/** every object key a walk of the non-recursive listings reaches from `folder` (a request path ending in `/`) */
async function walk(folder: string, extra = ''): Promise<string[]> {
  const keys: string[] = []
  const todo = [folder]
  while (todo.length) {
    const f = todo.pop()!
    let cursor: string | null = null
    do {
      const res: Response = await run(rig(), get(`/${f}?format=json${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}${extra}`))
      expect(res.status, f).toBe(200)
      const l = await res.json() as Listing
      keys.push(...l.objects.map(o => o.key))
      todo.push(...l.folders.map(n => l.prefix + n))
      cursor = l.cursor
    } while (cursor)
  }
  return keys.sort()
}
const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b))

describe('recursive JSON listing (?format=json&recursive=1)', () => {
  const MANY = 2500
  beforeAll(async () => {
    // 2,500 objects in 25 folders, three levels deep, put in batches
    const names = Array.from({ length: MANY }, (_, i) => `indicators/many/d${String(i % 25).padStart(2, '0')}/sub/f${String(i).padStart(4, '0')}.csv`)
    for (let i = 0; i < names.length; i += 100) await Promise.all(names.slice(i, i + 100).map(k => env.BUCKET.put(k, SMALL)))
    await env.BUCKET.put('indicators/many/d00/', '')            // a folder marker below the prefix: never a row
    await env.BUCKET.put('atlas/coll/collection.json', '{}')
    await env.BUCKET.put('atlas/coll/v2/data.parquet', PARQUET)
    await env.BUCKET.put('atlas-restricted/coll/deep/more.parquet', PARQUET)
  }, 120_000)

  it('every object under the prefix at any depth, flat, in key order: { prefix, recursive, folders: [], objects, cursor, truncated, next } exactly', async () => {
    const res = await run(rig(), get(`/${T}?format=json&recursive=1`))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('vary')).toContain('Accept')
    const text = await res.text()
    expect(res.headers.get('content-length')).toBe(String(new TextEncoder().encode(text).byteLength))
    const l = JSON.parse(text) as FlatListing
    const meta = async (k: string) => { const o = (await env.BUCKET.head(k))!; return { key: k, size: o.size, uploaded: o.uploaded.toISOString(), etag: o.etag } }
    expect(l).toEqual({
      prefix:    T,
      recursive: true,
      folders:   [],
      objects:   [await meta(`${T}<b>&odd.csv`), await meta(`${T}alpha.csv`), await meta(`${T}place=NMS:CINMS.xml`),
        await meta(`${T}sub_a/deeper/z.parquet`), await meta(`${T}sub_a/y.parquet`), await meta(`${T}sub_b/x.parquet`), await meta(`${T}zeta.parquet`)],
      cursor:    null,
      truncated: false,
      next:      null,
    })
    expect(Object.keys(l)).toEqual(['prefix', 'recursive', 'folders', 'objects', 'cursor', 'truncated', 'next'])
    expect(Object.keys(l.objects[0])).toEqual(['key', 'size', 'uploaded', 'etag'])    // the rows of the folder listing
    expect(l.objects.map(o => o.key)).not.toContain(T)                                 // the folder marker is not a row
    // Accept: application/json and recursive=true ask for the same thing
    const b = await (await run(rig(), get(`/${T}?recursive=true`, JSON_ACCEPT))).text()
    expect(b).toBe(text)
  })

  it('paging: ?limit= pages, truncated and next on every page but the last, next followed as given finishes the prefix, nothing twice', async () => {
    const r = rig()
    const pages = await flatPages(r, '/indicators/paged/?format=json&recursive=1&limit=2')
    expect(pages.map(p => p.objects.length)).toEqual([2, 2, 1])
    expect(pages.map(p => p.truncated)).toEqual([true, true, false])
    expect(pages.map(p => p.cursor === null)).toEqual([false, false, true])
    expect(pages[2].next).toBeNull()
    expect(pages[0].next).toBe(`/indicators/paged/?format=json&recursive=1&limit=2&cursor=${encodeURIComponent(pages[0].cursor!)}`)
    expect(pages.flatMap(p => p.objects.map(o => o.key))).toEqual(['p1', 'p2', 'p3', 'p4', 'p5'].map(n => `indicators/paged/${n}.csv`))
    expect(r.points.map(p => p.blobs[2])).toEqual(['listing', 'listing', 'listing'])
  })

  it('the cursor: ?cursor= of a page starts the next one; without ?limit= next names none', async () => {
    const first = await (await run(rig(), get('/indicators/paged/?format=json&recursive=1'), 3)).json() as FlatListing
    expect(first.objects.map(o => o.key)).toEqual(['p1', 'p2', 'p3'].map(n => `indicators/paged/${n}.csv`))
    expect(first.truncated).toBe(true)
    expect(first.next).toBe(`/indicators/paged/?format=json&recursive=1&cursor=${encodeURIComponent(first.cursor!)}`)
    const second = await (await run(rig(), get(`/indicators/paged/?format=json&recursive=1&cursor=${encodeURIComponent(first.cursor!)}`), 3)).json() as FlatListing
    expect(second.objects.map(o => o.key)).toEqual(['p4', 'p5'].map(n => `indicators/paged/${n}.csv`))
    expect(second).toMatchObject({ cursor: null, truncated: false, next: null })
  })

  it('fault: a cursor R2 refuses is a 400 bad_cursor, not a 500', async () => {
    const r = rig()
    const real = r.env.BUCKET
    r.env.BUCKET = new Proxy(real, { get: (t, k) => k === 'list'
      ? (o: R2ListOptions) => o.cursor ? Promise.reject(new Error('list: invalid cursor')) : t.list(o)
      : (t[k as keyof R2Bucket] as Function).bind(t) }) as R2Bucket
    const res = await run(r, get('/indicators/paged/?format=json&recursive=1&cursor=not-a-real-cursor!!'))
    expect(res.status).toBe(400)
    expect(res.headers.get('access-control-allow-origin')).toBe('*')
    expect((await res.json() as { error: string }).error).toBe('bad_cursor')
  })

  it('the page size: capped at R2\'s 1000 a call whatever ?limit= says; a bad ?limit= is a 400 bad_limit; one R2 list call a page, no delimiter', async () => {
    expect(LIST_LIMIT).toBe(1000)
    const r = rig()
    const calls = counted(r)
    const big = await (await run(r, get('/indicators/many/?format=json&recursive=1&limit=999999'))).json() as FlatListing
    expect(big.objects.length).toBe(999)                                            // 1000 keys from R2, one of them the marker d00/
    expect(big.truncated).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ prefix: 'indicators/many/', limit: 1000 })
    for (const bad of ['0', '-1', 'abc', '1.5', '1e3', ' 5']) {
      const res = await run(rig(), get(`/indicators/paged/?format=json&recursive=1&limit=${encodeURIComponent(bad)}`))
      expect(res.status, bad).toBe(400)
      expect((await res.json() as { error: string }).error, bad).toBe('bad_limit')
    }
    // the folder listing does not read ?limit=
    const plain = await (await run(rig(), get('/indicators/paged/?format=json&limit=2'))).json() as Listing
    expect(plain.objects.length).toBe(5)
  })

  it('a prefix of 2,500 objects: three pages (R2 pages of 1000), every key once, in key order, three R2 calls; a marker takes a slot of its page', async () => {
    const r = rig()
    const calls = counted(r)
    const pages = await flatPages(r, '/indicators/many/?format=json&recursive=1')
    // R2 pages by key, the folder marker indicators/many/d00/ included: it is the first key, dropped from page one, so
    // the rows are 999 + 1000 + 501 (a client pages by truncated/cursor, never by the row count)
    expect(pages.map(p => p.objects.length)).toEqual([999, 1000, 501])
    expect(pages.every(p => p.objects.length <= LIST_LIMIT)).toBe(true)
    expect(pages.map(p => p.truncated)).toEqual([true, true, false])
    const keys = pages.flatMap(p => p.objects.map(o => o.key))
    expect(keys.length).toBe(MANY)
    expect(new Set(keys).size).toBe(MANY)
    expect(keys).toEqual([...keys].sort(bytewise))
    expect(keys[0]).toBe('indicators/many/d00/sub/f0000.csv')
    expect(keys.every(k => k.startsWith('indicators/many/') && !k.endsWith('/'))).toBe(true)   // the marker indicators/many/d00/ is no row
    expect(pages.every(p => p.prefix === 'indicators/many/' && p.folders.length === 0)).toBe(true)
    expect(calls).toHaveLength(3)
    expect(r.limited.anon).toHaveLength(3)                                          // every page goes through the limiter
  }, 60_000)

  it('an empty prefix: nothing under the folder is a 404, as the folder listing', async () => {
    for (const p of ['/marine-atlas/no-such-folder/?format=json&recursive=1', '/marine-atlas/v11/tables/zeta.parquet/?format=json&recursive=1']) {
      const res = await run(rig(), get(p))
      expect(res.status, p).toBe(404)
      expect((await res.json() as { error: string }).error).toBe('not_found')
      expect(res.headers.get('cache-control')).toBe('no-store')
    }
  })

  it('the bucket root is refused (400 recursive_root) before any R2 call: backups/ and atlas-restricted/ are never walked', async () => {
    for (const p of ['/?format=json&recursive=1', `/?format=json&recursive=1&key=${GOOD_KEY}`, '/?recursive=1&limit=5']) {
      const r = rig()
      const calls = counted(r)
      const res = await run(r, get(p, JSON_ACCEPT))
      expect(res.status, p).toBe(400)
      const body = await res.text()
      expect(JSON.parse(body).error).toBe('recursive_root')
      expect(body).not.toContain('backups')
      expect(body).not.toContain('db.dump')
      expect(body).not.toContain('atlas-restricted')
      expect(calls).toEqual([])
    }
    // the non-recursive root is as before
    const root = await (await run(rig(), get('/?format=json'))).json() as Listing
    expect(root.folders).not.toContain('backups/')
  })

  it('restricted prefixes stay key-only: /atlas-restricted/ and /unlisted/gazetteer/ are 403 without a key, before any R2 call or limiter', async () => {
    for (const p of ['/atlas-restricted/?format=json&recursive=1', '/atlas-restricted/coll/?format=json&recursive=1',
      '/unlisted/gazetteer/?format=json&recursive=1', '/unlisted/gazetteer/mr_eez/?format=json&recursive=1']) {
      const r = rig()
      const calls = counted(r)
      const res = await run(r, get(p, anon()))
      expect(res.status, p).toBe(403)
      const body = await res.text()
      expect(JSON.parse(body).error, p).toBe('key_required')
      expect(body).not.toContain('parquet')
      expect(calls, p).toEqual([])
      expect(r.limited.anon).toEqual([])
      expect(r.points[0].blobs[2]).toBe('unlisted')
    }
    const bad = await run(rig(), get('/atlas-restricted/coll/?format=json&recursive=1&key=WRONGKEY123456'))
    expect(bad.status).toBe(403)
    expect((await bad.json() as { error: string }).error).toBe('invalid_key')
  })

  it('with the key: the restricted and unlisted prefixes list flat, keys in request-path form, the key never in next', async () => {
    const r = rig()
    const res = await run(r, get(`/atlas-restricted/coll/?format=json&recursive=1&key=${GOOD_KEY}`))
    expect(res.status).toBe(200)
    expect((await res.json() as FlatListing).objects.map(o => o.key)).toEqual(['atlas-restricted/coll/data.parquet', 'atlas-restricted/coll/deep/more.parquet'])
    const pages = await flatPages(r, '/unlisted/gazetteer/?format=json&recursive=1&limit=2', undefined, `&key=${GOOD_KEY}`)
    expect(pages.flatMap(p => p.objects.map(o => o.key))).toEqual(
      ['index/unlisted.json', 'mr_eez/README.md', 'mr_eez/places.parquet', 'mr_eez/places.pmtiles'].map(n => `unlisted/gazetteer/${n}`))
    expect(pages[0].prefix).toBe('unlisted/gazetteer/')
    expect(pages[0].next).toBe(`/unlisted/gazetteer/?format=json&recursive=1&limit=2&cursor=${encodeURIComponent(pages[0].cursor!)}`)
    for (const p of pages) expect(JSON.stringify(p)).not.toContain(GOOD_KEY)
    expect(r.points.every(p => p.blobs[2] === 'unlisted')).toBe(true)
    // without the key the second page is as closed as the first
    const no = await run(rig(), get(pages[0].next!))
    expect(no.status).toBe(403)
  })

  it('regression: a recursive listing never holds a key the folder listings do not reach (every served prefix, walked)', async () => {
    const root = await (await run(rig(), get('/?format=json'))).json() as Listing
    expect(root.folders.length).toBeGreaterThan(3)
    for (const f of root.folders) {
      const flat = (await flatPages(rig(), `/${f}?format=json&recursive=1`)).flatMap(p => p.objects.map(o => o.key)).sort()
      expect(flat, f).toEqual(await walk(f))
      expect(flat.every(k => k.startsWith(f)), f).toBe(true)
    }
    // /atlas/ is a sibling of atlas-restricted/, not its parent
    const atlas = (await flatPages(rig(), '/atlas/?format=json&recursive=1')).flatMap(p => p.objects.map(o => o.key))
    expect(atlas).toEqual(['atlas/coll/collection.json', 'atlas/coll/v2/data.parquet'])
    // the key-only prefixes too, with the key
    const k = `&key=${GOOD_KEY}`
    expect((await flatPages(rig(), '/atlas-restricted/?format=json&recursive=1', undefined, k)).flatMap(p => p.objects.map(o => o.key)).sort())
      .toEqual(await walk('atlas-restricted/', k))
    expect((await flatPages(rig(), '/unlisted/gazetteer/?format=json&recursive=1', undefined, k)).flatMap(p => p.objects.map(o => o.key)).sort())
      .toEqual(await walk('unlisted/gazetteer/', k))
  }, 60_000)

  it('regression: backups/ and every unserved path stay 404 with recursive=1, key or not', async () => {
    for (const p of ['/backups/?format=json&recursive=1', `/backups/?format=json&recursive=1&key=${GOOD_KEY}`, '/%62ackups/?recursive=1&format=json',
      '/gazetteer/../backups/?format=json&recursive=1', '/unlisted/backups/?format=json&recursive=1', '/unlisted/?format=json&recursive=1',
      '/nc.parquet/?format=json&recursive=1']) {
      const r = rig()
      const calls = counted(r)
      const res = await run(r, get(p))
      expect(res.status, p).toBe(404)
      const body = await res.text()
      expect(body, p).not.toContain('db.dump')
      expect(body, p).not.toContain('SECRET')
      expect(calls, p).toEqual([])
    }
  })

  it('HEAD: the GET headers (type, length, cache-control) with no body, metered as 0 bytes; a refusal is the same status', async () => {
    const r = rig()
    const body = await (await run(r, get(`/${T}?format=json&recursive=1`))).text()
    const head = await run(r, get(`/${T}?format=json&recursive=1`, { method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(head.headers.get('content-length')).toBe(String(new TextEncoder().encode(body).byteLength))
    expect(head.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
    expect(head.headers.get('etag')).toBeNull()
    expect(await head.text()).toBe('')
    expect(r.points[1].blobs[5]).toBe('HEAD')
    expect(r.points[1].doubles).toEqual([0, 200])
    expect((await run(rig(), get('/?format=json&recursive=1', { method: 'HEAD' }))).status).toBe(400)
    expect((await run(rig(), get('/atlas-restricted/coll/?format=json&recursive=1', { method: 'HEAD' }))).status).toBe(403)
    expect((await run(rig(), get('/marine-atlas/no-such-folder/?format=json&recursive=1', { method: 'HEAD' }))).status).toBe(404)
  })

  it('recursive=1 without JSON keeps today\'s behaviour: the same page, the stored index.html, the same folder JSON', async () => {
    // the generated page: byte for byte the one without the parameter, folders as links, nothing from below them
    const plain = await (await run(rig(), get(`/${T}`))).text()
    const withR = await run(rig(), get(`/${T}?recursive=1`))
    expect(withR.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const html = await withR.text()
    expect(html).toBe(plain)
    expect(html).not.toContain('deeper')
    expect(html).not.toContain('recursive')
    // a browser's Accept and ?format=html too
    const browser = await (await run(rig(), get(`/${T}?recursive=1`, { headers: { accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8' } }))).text()
    expect(browser).toBe(plain)
    expect(await (await run(rig(), get(`/${T}?recursive=1&format=html`, JSON_ACCEPT))).text()).toBe(plain)
    // a stored index.html still wins, served as the object it is
    const r = rig()
    const page = await run(r, get('/marine-atlas/v11/?recursive=1', anon()))
    expect(await page.text()).toBe('<html>v11 page</html>')
    expect(r.points[0].blobs[2]).toBe('other')
    expect(r.limited.anon).toEqual([])
    // the folder JSON without recursive, or with recursive=0, is the four keys it was
    for (const q of ['?format=json', '?format=json&recursive=0', '?format=json&recursive=']) {
      const l = await (await run(rig(), get(`/${T}${q}`))).json() as Listing
      expect(Object.keys(l), q).toEqual(['prefix', 'folders', 'objects', 'cursor'])
      expect(l.folders, q).toEqual(['sub_a/', 'sub_b/'])
    }
  })

  it('cached no longer than the folder listing, never immutable or at the edge; metered and limited like it', async () => {
    const r = rig()
    const res = await handle(get('/obis-h3/v20261012/?format=json&recursive=1', anon()), r.env, now,
      { ctx: { waitUntil: () => {} }, cache: { match: async () => { throw new Error('the edge cache was read') }, put: async () => { throw new Error('the edge cache was written') } } as unknown as Cache })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe(LISTING_CACHE_CONTROL)
    expect(LISTING_CACHE_CONTROL).toBe('public, max-age=60')
    expect(res.headers.get('x-om-cache')).toBeNull()
    const n = (await res.arrayBuffer()).byteLength
    expect(r.limited.anon).toEqual([IP])
    expect(r.points[0].blobs).toEqual(['', '', 'listing', '', 'anonymous', 'GET', 'obis-h3/v20261012/', 'obis-h3'])
    expect(r.points[0].doubles).toEqual([n, 200])
    const limited = await run(rig({ anonOk: false }), get(`/${T}?format=json&recursive=1`, anon()))
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')
  })

  it('pageLimit() and nextPath(): the rules alone', () => {
    const u = (q: string) => new URL(`https://storage.oceanmetrics.io/x/${q}`)
    expect(pageLimit(u(''))).toBe(1000)
    expect(pageLimit(u('?limit='))).toBe(1000)
    expect(pageLimit(u('?limit=1'))).toBe(1)
    expect(pageLimit(u('?limit=1000'))).toBe(1000)
    expect(pageLimit(u('?limit=1001'))).toBe(1000)
    expect(pageLimit(u('?limit=50'), 20)).toBe(20)
    expect(() => pageLimit(u('?limit=0'))).toThrow(ListRefused)
    expect(() => pageLimit(u('?limit=1x'))).toThrow(ListRefused)
    expect(nextPath('marine-atlas/v11/tables/', 'c/+ =', null)).toBe('/marine-atlas/v11/tables/?format=json&recursive=1&cursor=c%2F%2B%20%3D')
    expect(nextPath('indicators/values/place=NMS:CINMS/a b/', 'c', 7)).toBe('/indicators/values/place%3DNMS%3ACINMS/a%20b/?format=json&recursive=1&limit=7&cursor=c')
  })
})

describe('through the real worker entrypoint (wrangler.toml bindings)', () => {
  it('a listing on the wire: HTML, JSON and HEAD', async () => {
    const { SELF } = await import('cloudflare:test')
    const url = `https://storage.oceanmetrics.io/${T}`
    const html = await SELF.fetch(url)
    expect(html.status).toBe(200)
    expect(await html.text()).toContain('zeta.parquet')
    const json = await SELF.fetch(url, JSON_ACCEPT)
    expect((await json.json() as Listing).folders).toEqual(['sub_a/', 'sub_b/'])
    const head = await SELF.fetch(url, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(Number(head.headers.get('content-length'))).toBeGreaterThan(0)
    const flat = await SELF.fetch(`${url}?format=json&recursive=1&limit=3`)
    const l = await flat.json() as FlatListing
    expect(l.recursive).toBe(true)
    expect(l.objects.map(o => o.key)).toEqual([`${T}<b>&odd.csv`, `${T}alpha.csv`])   // three keys from R2, the first the folder marker
    expect(l.truncated).toBe(true)
    const rest = await (await SELF.fetch(`https://storage.oceanmetrics.io${l.next}`)).json() as FlatListing
    expect(rest.objects.map(o => o.key)).toEqual([`${T}place=NMS:CINMS.xml`, `${T}sub_a/deeper/z.parquet`, `${T}sub_a/y.parquet`])
  })
})

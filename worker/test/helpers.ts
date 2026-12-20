import { env } from 'cloudflare:test'
import type { Env, KeyConfig } from '../src/env'
import { handle } from '../src/index'

export const ORIGIN = 'https://apps.example.org'
export const HOST   = 'https://storage.oceanmetrics.io'

export const GOOD_KEY = 'goodkey_12345678'
export const CAP_KEY  = 'capkey_123456789'

export const PARQUET = new Uint8Array(40_000).map((_, i) => (i * 7 + 3) % 251)
export const PMTILES = new Uint8Array(10_000).map((_, i) => (i * 13 + 1) % 253)
export const UNLISTED_PARQUET = new Uint8Array(30_000).map((_, i) => (i * 11 + 5) % 241)

export interface Point { indexes: string[], blobs: string[], doubles: number[] }

export interface Rig { env: Env, points: Point[], limited: { anon: string[], key: string[], full: string[] } }

/** a fake rate-limit binding: `limit` calls per key are allowed, the next ones fail (no window reset inside a test) */
export function counting(limit: number, log: string[] = []) {
  const n = new Map<string, number>()
  return { limit: async ({ key }: { key: string }) => {
    log.push(key); const c = (n.get(key) ?? 0) + 1; n.set(key, c); return { success: c <= limit } } }
}

/** a worker env over the real (miniflare) R2 + KV with fake metrics and limiters */
export function rig(over: Partial<Env> & { anonOk?: boolean } = {}): Rig {
  const points: Point[] = []
  const limited = { anon: [] as string[], key: [] as string[], full: [] as string[] }
  const { anonOk = true, ...rest } = over
  const e = {
    BUCKET:  env.BUCKET,
    UNLISTED: env.UNLISTED,
    KEYS:    env.KEYS,
    METRICS: { writeDataPoint: (p: Point) => { points.push(p) } },
    ANON_LIMITER: { limit: async ({ key }: { key: string }) => { limited.anon.push(key); return { success: anonOk } } },
    ANON_FULLFILE_LIMITER: { limit: async ({ key }: { key: string }) => { limited.full.push(key); return { success: true } } },
    KEY_LIMITER:  { limit: async ({ key }: { key: string }) => { limited.key.push(key); return { success: true } } },
    ...rest,
  } as unknown as Env
  return { env: e, points, limited }
}

export async function seed(): Promise<void> {
  const put = (k: string, v: ArrayBuffer | Uint8Array | string) => env.BUCKET.put(k, v)
  await put('gazetteer/catalog.json', JSON.stringify({ type: 'Catalog' }))
  await put('gazetteer/layers.json', JSON.stringify([]))
  await put('gazetteer/README.md', '# gazetteer')
  await put('gazetteer/credits', 'credits')
  await put('gazetteer/mpa/places.parquet', PARQUET)
  await put('gazetteer/mpa/places.pmtiles', PMTILES)
  await put('gazetteer/index/crosswalk.parquet', PARQUET)
  // unlisted bucket: same key layout, different objects (so a test can tell which bucket answered)
  const putU = (k: string, v: ArrayBuffer | Uint8Array | string) => env.UNLISTED.put(k, v)
  await putU('gazetteer/mr_eez/places.parquet', UNLISTED_PARQUET)
  await putU('gazetteer/mr_eez/places.pmtiles', PMTILES)
  await putU('gazetteer/mr_eez/README.md', '# unlisted copy')
  await putU('gazetteer/index/unlisted.json', JSON.stringify({ collections: [{ slug: 'mr_eez' }] }))
  const keys: Record<string, KeyConfig> = {
    [GOOD_KEY]: { app: 'erddap-places', origins: [ORIGIN, 'http://localhost:*'], monthly_cap_bytes: 1_000_000, tier: 'free' },
    [CAP_KEY]:  { app: 'capped-app', origins: [], monthly_cap_bytes: 1000, soft_pct: 0.5, tier: 'free' },
    disabledkey_1234: { app: 'old-app', disabled: true },
  }
  for (const [k, v] of Object.entries(keys)) await env.KEYS.put(`key:${k}`, JSON.stringify(v))
}

export const get = (path: string, init: RequestInit = {}) => new Request(`${HOST}${path}`, init)

export const now = new Date('2026-10-15T12:00:00Z')

// a fresh cache, a ctx whose waitUntil promises can be awaited, and an R2 bucket that counts reads (with their options)
export async function edgeRig(over: Parameters<typeof rig>[0] = {}) {
  const r = rig(over)
  const calls = { get: [] as string[], head: [] as string[], opts: [] as (R2GetOptions | undefined)[] }
  const real = r.env.BUCKET
  r.env.BUCKET = {
    get:  (k: string, o?: R2GetOptions) => { calls.get.push(k); calls.opts.push(o); return real.get(k, o) },
    head: (k: string) => { calls.head.push(k); return real.head(k) },
  } as unknown as R2Bucket
  const cache = await caches.open(`edge-test-${crypto.randomUUID()}`)
  const pending: Promise<unknown>[] = []
  const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p) } }
  const run = async (req: Request) => handle(req, r.env, now, { ctx, cache })
  const settle = async () => { while (pending.length) await pending.shift() }
  return { ...r, calls, cache, run, settle }
}

#!/usr/bin/env node
// edge-probe: the basemap's range pattern against a storage host, twice, to see whether the edge cache answers it ----
//
//   node worker/scripts/edge-probe.mjs [site] [--wait <s>] [--parallel <n>] [--version <vYYYYMMDD>]
//   node worker/scripts/edge-probe.mjs https://storage.oceanmetrics.io
//
// GET only, nothing is written. One map load (measured 2026-12-20) made 26 range requests over the six basemap
// PMTiles: a first `bytes=0-16383` per archive, then tile ranges of roughly 90 to 280 kB. This issues the same shape:
// the six header reads, then 20 bounded ranges inside each archive's tile data (offsets from its PMTiles v3 header,
// fixed so the second pass asks for exactly the same bytes). Pass 2 runs after `--wait` seconds (default 5), the time
// the Worker's background fill (waitUntil) needs; it prints x-om-cache counts, cf-cache-status and time to headers.
// The cache is per Cloudflare data center: a second run from the same place should be all hits.

const args = process.argv.slice(2)
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : dflt }
const wait     = Number(opt('wait', '5'))
const parallel = Math.max(1, Number(opt('parallel', '1')))
const version  = opt('version', 'v20261023')
const site     = (args[0] ?? 'https://storage.oceanmetrics.io').replace(/\/+$/, '')

// archive -> how many tile ranges after its header read (6 + 20 = 26 requests)
const ARCHIVES = [
  [`basemap/gebco/${version}/contours.pmtiles`, 3],
  [`basemap/gebco/${version}/far.pmtiles`, 4],
  [`basemap/gebco/${version}/core.pmtiles`, 4],
  [`basemap/gebco/${version}/core-sanctuaries.pmtiles`, 3],
  [`basemap/gebco/${version}/names.pmtiles`, 3],
  [`basemap/osm/${version}/land.pmtiles`, 3],
]
const SIZES = [90_000, 140_000, 200_000, 280_000]   // the measured spread of tile ranges
const HEADER = 16_384

async function timed(url, range) {
  const t0 = performance.now()
  const res = await fetch(url, { headers: { range: `bytes=${range[0]}-${range[1]}` }, cache: 'no-store' })
  const ttfb = performance.now() - t0
  const body = new Uint8Array(await res.arrayBuffer())
  return { url, range, status: res.status, ttfb, total: performance.now() - t0, bytes: body.byteLength, body,
    om: res.headers.get('x-om-cache') ?? '(none)', cf: res.headers.get('cf-cache-status') ?? '(none)' }
}

/** the tile data section of a PMTiles v3 archive from its first 127 bytes (little-endian u64 fields) */
function tileData(buf) {
  const magic = new TextDecoder().decode(buf.subarray(0, 7))
  if (magic !== 'PMTiles' || buf[7] !== 3) return null
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const u64 = o => Number(dv.getBigUint64(o, true))
  return { offset: u64(56), length: u64(64) }
}

/** the fixed, deterministic tile ranges of one archive: n ranges spread over its tile data */
function tileRanges(data, n) {
  const out = []
  for (let k = 0; k < n; k++) {
    const len = Math.min(SIZES[k % SIZES.length], data.length)
    const start = data.offset + Math.floor(((k + 1) * (data.length - len)) / (n + 1))
    out.push([start, start + len - 1])
  }
  return out
}

async function pool(jobs, n) {
  const out = new Array(jobs.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, async () => {
    while (next < jobs.length) { const i = next++; out[i] = await jobs[i]() }
  }))
  return out
}

async function pass(plan) {
  const heads = await pool(ARCHIVES.map(([key]) => () => timed(`${site}/${key}`, [0, HEADER - 1])), parallel)
  if (!plan) {
    plan = []
    ARCHIVES.forEach(([key, n], i) => {
      const h = heads[i]
      const data = h.status === 206 ? tileData(h.body) : null
      if (!data) { console.log(`  ${key}: ${h.status}, not a PMTiles v3 header; no tile ranges`); return }
      for (const r of tileRanges(data, n)) plan.push([key, r])
    })
  }
  const tiles = await pool(plan.map(([key, r]) => () => timed(`${site}/${key}`, r)), parallel)
  return { plan, rows: [...heads, ...tiles] }
}

const q = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
function report(label, rows) {
  const count = k => Object.entries(rows.reduce((m, r) => (m[r[k]] = (m[r[k]] ?? 0) + 1, m), {})).map(([v, c]) => `${v} ${c}`).join(', ')
  const t = rows.map(r => r.ttfb)
  const fmt = x => `${x.toFixed(0)} ms`
  console.log(`${label}: ${rows.length} requests, ${(rows.reduce((s, r) => s + r.bytes, 0) / 1e6).toFixed(2)} MB`)
  console.log(`  status         ${count('status')}`)
  console.log(`  x-om-cache     ${count('om')}`)
  console.log(`  cf-cache-status ${count('cf')}`)
  console.log(`  time to headers: median ${fmt(q(t, 0.5))}, p90 ${fmt(q(t, 0.9))}, max ${fmt(Math.max(...t))}, sum ${fmt(t.reduce((a, b) => a + b, 0))}`)
}

console.log(`edge-probe ${site} (basemap ${version}, ${parallel} at a time; GET only)`)
const one = await pass(null)
report('pass 1', one.rows)
console.log(`waiting ${wait} s for the background fill`)
await new Promise(ok => setTimeout(ok, wait * 1000))
const two = await pass(one.plan)
report('pass 2', two.rows)
if (process.env.EDGE_PROBE_VERBOSE) for (const r of two.rows) console.log(`  ${r.status} ${r.om.padEnd(6)} ${r.ttfb.toFixed(0).padStart(5)} ms  ${r.range.join('-')}  ${r.url}`)

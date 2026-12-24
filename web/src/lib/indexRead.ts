// the places index read by range, not whole (audit PLC-07, PLC-06). `index/places_index.parquet` is 5.26 MB (49,489 rows,
// 10 row groups of 5,000, sorted by collection; 2026-12-19) and the client reads it with one GET: every page that touched
// the index paid 5.26 MB, and a wrong id walked every collection's parquet for ~100 s before "not found". here the file is
// read as a sparse buffer: its footer once (one suffix range), then only the column chunks a caller asks for, each byte
// once a page load. three readers sit on it:
//   lookupPlace   the rows of one id: the row groups whose place_id statistics hold it, their place_id and collection,
//                 then every column of the group that holds a match (the Place page; a wrong id is known at once)
//   copiesOf      the same place in other layers (the index's group_id): one small column, then the copies' rows
//   indexFetch    the client's own whole-file read (`configure({ fetch, indexColumns })`) answered with only the columns
//                 the client still reads itself (identify, a derived layer's pieces, the bbox that narrows a big layer)
// plain functions over a fetch, tested on a synthetic file written with hyparquet-writer (indexRead.test.ts).
import { parquetMetadata, parquetReadObjects, type FileMetaData } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import type { IndexPlace } from '@oceanmetrics/places'
import { canonicalPlaceId } from '@oceanmetrics/places/alias'

export interface Span { start: number; end: number }

/** every column of the index the pages read, in file order (the client's INDEX_COLUMNS) */
export const ALL_COLUMNS = [
  'place_id', 'name', 'authority', 'place_type', 'geom_type', 'collection', 'bbox', 'centroid_lon', 'centroid_lat', 'centroid',
  'area_km2', 'license', 'attribution', 'version', 'updated', 'group_id', 'source_id', 'url', 'keywords',
] as const

/**
 * the columns the client still reads through its own `loadIndex` once the pages use this module: `bbox` narrows the row
 * groups of a big, spatially sorted layer (`getPlace`), `source_id`, `name` and `url` draw a derived layer's pieces and
 * name a reference layer's place under a click (`identify`). about 3.1 of the 5.26 MB, read only on those paths
 */
export const CLIENT_COLUMNS = ['place_id', 'name', 'collection', 'bbox', 'source_id', 'url']

/** the columns of the place search (searchIndex.ts): name, id, layer, keywords, area for the order, group for the copies */
export const SEARCH_COLUMNS = ['place_id', 'name', 'place_type', 'collection', 'area_km2', 'group_id', 'keywords']

// ---- spans ----

/** spans sorted and merged where they touch or lie within `gap` bytes of each other */
export function mergeSpans(spans: readonly Span[], gap = 0): Span[] {
  const out: Span[] = []
  for (const s of [...spans].filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = out.at(-1)
    if (last && s.start <= last.end + gap) last.end = Math.max(last.end, s.end)
    else out.push({ ...s })
  }
  return out
}

/** the parts of `want` that `have` (merged) does not cover */
export function missingSpans(want: readonly Span[], have: readonly Span[]): Span[] {
  const out: Span[] = []
  for (const w of mergeSpans(want)) {
    let at = w.start
    for (const h of have) {
      if (h.end <= at || h.start >= w.end) continue
      if (h.start > at) out.push({ start: at, end: h.start })
      at = Math.max(at, h.end)
    }
    if (at < w.end) out.push({ start: at, end: w.end })
  }
  return out
}

const colName = (path: string[]) => path[0]

/**
 * the byte spans of the column chunks of `columns` (top-level names: a struct's leaves come with it) in the row groups
 * `groups` (all when absent), merged where adjacent
 */
export function columnSpans(md: Pick<FileMetaData, 'row_groups'>, columns: readonly string[], groups?: readonly number[]): Span[] {
  const want = new Set(columns), spans: Span[] = []
  md.row_groups.forEach((rg, i) => {
    if (groups && !groups.includes(i)) return
    for (const c of rg.columns) {
      const m = c.meta_data
      if (!m || !want.has(colName(m.path_in_schema))) continue
      const start = Number(m.dictionary_page_offset ?? m.data_page_offset)
      spans.push({ start, end: start + Number(m.total_compressed_size) })
    }
  })
  return mergeSpans(spans)
}

/** the first row of each row group, and the row count after the last */
export function groupStarts(md: Pick<FileMetaData, 'row_groups'>): number[] {
  const out = [0]
  for (const rg of md.row_groups) out.push(out.at(-1)! + Number(rg.num_rows))
  return out
}

const asText = (v: unknown) => (v == null ? undefined : v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v))

/** the row groups whose `column` min/max statistics can hold one of `values` (a group without statistics always can) */
export function groupsHoldingText(md: Pick<FileMetaData, 'row_groups'>, column: string, values: readonly string[]): number[] {
  const out: number[] = []
  md.row_groups.forEach((rg, i) => {
    const st = rg.columns.find((c) => c.meta_data?.path_in_schema.join('.') === column)?.meta_data?.statistics
    const lo = asText(st?.min_value ?? st?.min), hi = asText(st?.max_value ?? st?.max)
    if (lo === undefined || hi === undefined || values.some((v) => v >= lo && v <= hi)) out.push(i)
  })
  return out
}

// ---- the file ----

/** the index file of a page load: its size, footer and the bytes read so far, in one buffer the size of the file */
export interface IndexFile {
  url: string
  size: number
  metadata: FileMetaData
  buffer: ArrayBuffer
  have: Span[]
  /** bytes and requests so far (the footer's included) */
  bytes: number
  requests: number
  /** the columns the file has */
  columns: Set<string>
}

/**
 * ranges skip the browser's HTTP cache: Chrome lets one request of a url use the cache entry at a time, so 30 ranges of
 * the one file in flight ran one after another (9.7 s for the search's columns, 2026-12-20; 0.6 s outside the browser)
 */
const NO_LOCK: RequestCache = 'no-store'

/** the footer is about 30 kB: one suffix range of this size brings it and the file's size */
export const TAIL = 64 * 1024
/**
 * at most this many ranges in flight: the storage host speaks HTTP/2, so they share one connection; in batches of 6 the
 * search's 52 ranges took 16 s on 2026-12-20, each uncached range costing a round trip to the bucket
 */
const PARALLEL = 32
/** column chunks closer than this are read as one range (the small columns between the search's: authority, geom_type) */
export const GAP = 8 * 1024

const totalOf = (r: Response): number | null => {
  const m = /\/(\d+)\s*$/.exec(r.headers.get('content-range') ?? '')
  return m ? Number(m[1]) : null
}

/** open the index at `url`: one suffix range for the footer (a server that ignores ranges sends the whole file, kept as it is) */
export async function openIndexFile(url: string, fetchFn: typeof fetch = fetch, tail = TAIL): Promise<IndexFile> {
  const r = await fetchFn(url, { headers: { Range: `bytes=-${tail}` }, cache: NO_LOCK })
  if (!r.ok) throw new Error(`places_index.parquet: HTTP ${r.status} (${url})`)
  const got = new Uint8Array(await r.arrayBuffer())
  const size = r.status === 206 ? totalOf(r) ?? got.byteLength : got.byteLength
  const buffer = new ArrayBuffer(size)
  new Uint8Array(buffer).set(got, size - got.byteLength)
  const f: IndexFile = { url, size, metadata: null as unknown as FileMetaData, buffer, have: [{ start: size - got.byteLength, end: size }], bytes: got.byteLength, requests: 1, columns: new Set() }
  // a footer longer than the tail: read the rest of it first
  const footLen = new DataView(buffer).getUint32(size - 8, true) + 8
  if (footLen > got.byteLength) await ensureSpans(f, [{ start: size - footLen, end: size }], fetchFn)
  f.metadata = parquetMetadata(buffer)
  f.columns = new Set(f.metadata.row_groups[0]?.columns.map((c) => colName(c.meta_data?.path_in_schema ?? [])) ?? [])
  return f
}

/** fetch the parts of `spans` the file has not read yet, a few ranges at a time */
export async function ensureSpans(f: IndexFile, spans: readonly Span[], fetchFn: typeof fetch = fetch): Promise<void> {
  const todo = missingSpans(spans, f.have)
  const view = new Uint8Array(f.buffer)
  const one = async (s: Span) => {
    const r = await fetchFn(f.url, { headers: { Range: `bytes=${s.start}-${s.end - 1}` }, cache: NO_LOCK })
    if (!r.ok) throw new Error(`places_index.parquet: HTTP ${r.status} (${f.url})`)
    const b = new Uint8Array(await r.arrayBuffer())
    // a server that ignores the range sends the whole file: take the part asked for
    view.set(r.status === 206 ? b.subarray(0, s.end - s.start) : b.subarray(s.start, s.end), s.start)
    f.bytes += b.byteLength
    f.requests++
  }
  for (let i = 0; i < todo.length; i += PARALLEL) await Promise.all(todo.slice(i, i + PARALLEL).map(one))
  f.have = mergeSpans([...f.have, ...todo])
}

/** the rows of `columns` (those the file has) in the row groups `groups` (all when absent), each with its row number `_row` */
export async function readColumns(f: IndexFile, columns: readonly string[], groups?: readonly number[], fetchFn: typeof fetch = fetch): Promise<Record<string, unknown>[]> {
  const cols = columns.filter((c) => f.columns.has(c))
  const gs = groups ?? f.metadata.row_groups.map((_, i) => i)
  await ensureSpans(f, mergeSpans(columnSpans(f.metadata, cols, gs), GAP), fetchFn)
  const starts = groupStarts(f.metadata), out: Record<string, unknown>[] = []
  for (const g of gs) {
    const rows = await parquetReadObjects({ file: f.buffer, metadata: f.metadata, columns: cols, rowStart: starts[g], rowEnd: starts[g + 1], compressors })
    rows.forEach((r, i) => out.push({ ...r, _row: starts[g] + i }))
  }
  return out
}

// ---- rows as the client gives them ----

const num = (v: unknown) => (v == null ? null : Number(v))
const box = (b: unknown): [number, number, number, number] | null => {
  if (!b) return null
  const o = b as Record<string, unknown>
  return Array.isArray(b) ? [Number(b[0]), Number(b[1]), Number(b[2]), Number(b[3])] : [Number(o.xmin), Number(o.ymin), Number(o.xmax), Number(o.ymax)]
}
const plain = (v: unknown) => (v == null ? null : typeof v === 'bigint' ? Number(v) : v instanceof Date ? v.toISOString() : String(v))

/** an index row as the client's `loadIndex` maps it (a column not read is null) */
export function toIndexPlace(r: Record<string, unknown>): IndexPlace {
  const c = r.centroid as unknown
  const centroid: [number, number] | null = r.centroid_lon != null && r.centroid_lat != null ? [Number(r.centroid_lon), Number(r.centroid_lat)]
    : Array.isArray(c) ? [Number(c[0]), Number(c[1])] : null
  return {
    place_id: String(r.place_id), name: String(r.name ?? ''), authority: String(r.authority ?? ''), place_type: String(r.place_type ?? ''),
    geom_type: r.geom_type == null ? null : String(r.geom_type), collection: String(r.collection ?? ''), bbox: box(r.bbox), centroid,
    area_km2: num(r.area_km2), license: (r.license as string | null) ?? null, attribution: (r.attribution as string | null) ?? null,
    version: (r.version as string | null) ?? null, updated: plain(r.updated), group_id: r.group_id == null ? null : String(r.group_id),
    source_id: r.source_id == null ? null : String(r.source_id), url: r.url == null ? null : String(r.url), keywords: r.keywords == null ? null : String(r.keywords),
  } as IndexPlace
}

// ---- the readers ----

export interface Lookup {
  /** the index rows of the id as asked, else of its canonical form (`NMS:FKNMS` -> `ONMS:FKNMS`), every column read */
  rows: IndexPlace[]
  /** the id those rows carry ('' when none) */
  id: string
}

/**
 * the rows of one place id: the row groups whose place_id statistics hold it (or its canonical form), their place_id and
 * collection columns, then every column of the groups that hold a match. no row: the id is in no published collection,
 * said at once, with no collection's parquet read. the canonical form wins when the index holds it (oldLinks.ts `readAliased`)
 */
export async function lookupPlace(f: IndexFile, id: string, fetchFn: typeof fetch = fetch): Promise<Lookup> {
  const want = [...new Set([canonicalPlaceId(id), id])]
  const keys = await readColumns(f, ['place_id', 'collection'], groupsHoldingText(f.metadata, 'place_id', want), fetchFn)
  for (const w of want) {
    const hits = keys.filter((r) => r.place_id === w)
    if (!hits.length) continue
    const starts = groupStarts(f.metadata)
    const groups = [...new Set(hits.map((h) => starts.findIndex((s, i) => (h._row as number) >= s && (h._row as number) < starts[i + 1])))]
    const rows = new Set(hits.map((h) => h._row))
    const full = await readColumns(f, ALL_COLUMNS, groups, fetchFn)
    return { rows: full.filter((r) => rows.has(r._row)).map(toIndexPlace), id: w }
  }
  return { rows: [], id: '' }
}

/** the place's copies in other layers (same `group_id`, other rows), with their name, layer and version; [] when it has none */
export async function copiesOf(f: IndexFile, me: Pick<IndexPlace, 'place_id' | 'collection' | 'group_id'>, fetchFn: typeof fetch = fetch): Promise<IndexPlace[]> {
  if (!me.group_id) return []
  const ids = await readColumns(f, ['group_id'], undefined, fetchFn)
  const rows = new Set(ids.filter((r) => r.group_id === me.group_id).map((r) => r._row))
  if (!rows.size) return []
  const starts = groupStarts(f.metadata)
  const groups = [...new Set([...rows].map((n) => starts.findIndex((s, i) => (n as number) >= s && (n as number) < starts[i + 1])))]
  const got = await readColumns(f, ['place_id', 'name', 'place_type', 'collection', 'version', 'group_id', 'url'], groups, fetchFn)
  return got.filter((r) => rows.has(r._row)).map(toIndexPlace).filter((p) => !(p.place_id === me.place_id && p.collection === me.collection))
}

// ---- one file a page load ----

const opened = new Map<string, Promise<IndexFile>>()

/** the index at `url`, opened once a page load (a failure is not kept) */
export function indexFile(url: string, fetchFn: typeof fetch = fetch): Promise<IndexFile> {
  let p = opened.get(url)
  if (!p) {
    p = openIndexFile(url, fetchFn)
    opened.set(url, p)
    p.catch(() => opened.delete(url))
  }
  return p
}

/**
 * a fetch for the client (`configure({ fetch })`): a plain GET of the index url is answered from the sparse file with only
 * `columns` read (the client is configured with the same `indexColumns`, so it decodes no other); every other request
 * goes through as it is
 */
export function indexFetch(indexUrl: string, columns: readonly string[], inner: typeof fetch = (...a) => fetch(...a)): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const ranged = new Headers(init?.headers).has('range')
    if (url !== indexUrl || ranged || (init?.method && init.method !== 'GET')) return inner(input, init)
    const f = await indexFile(indexUrl, inner)
    await ensureSpans(f, columnSpans(f.metadata, columns.filter((c) => f.columns.has(c))), inner)
    return new Response(f.buffer.slice(0), { status: 200, headers: { 'content-type': 'application/vnd.apache.parquet' } })
  }) as typeof fetch
}

// ---- where a place was found ----

const known = new Map<string, string>()
/** remember the collection a page found a place in, so a later read of it (the grid slice) is pinned to it */
export const rememberPlace = (id: string, collection: string) => { known.set(id, collection) }
/** the collection a page found the place in, if it did */
export const collectionOf = (id: string): string | undefined => known.get(id)

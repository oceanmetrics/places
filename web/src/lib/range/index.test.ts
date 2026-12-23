import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { SCALE_WHY } from '@oceanmetrics/map/scale'
import { datasetRangeFor, domainFrom, itemPlaceName, placeRangeFor, withScale } from './index'

const ROOT = 'https://storage.example/gazetteer/stats/'
const FILE = `${ROOT}dhw_5km/CRW_SST/ONMS:FKNMS.parquet`
const ITEM = `${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`

// a statistics file as om-extract writes it (a DATE, the daily lowest and highest cell, the two means), with its footer's
// column statistics or without them (`statistics: false`: the columns are then read)
const DATES = ['1985-04-01', '2003-08-14', '2026-12-20']
function file(statistics = true, cols: Record<string, number[]> = { min: [18.2, 14.47, 22.2], max: [27.9, 33.6, 27.1], mean_wt: [23.1, 29.9, 25.0], mean: [23.0, 30.1, 25.1] }): ArrayBuffer {
  const col = (name: string, type: 'INT32' | 'DOUBLE', extra: Record<string, unknown> = {}) => ({ name, type, repetition_type: 'REQUIRED' as const, ...extra })
  const names = Object.keys(cols)
  const schema = [col('date', 'INT32', { converted_type: 'DATE' }), ...names.map((n) => col(n, 'DOUBLE'))]
  // the days as day numbers: the writer then states the date column's statistics too, as DuckDB does in the published files
  const columnData = [{ name: 'date', data: DATES.map((d) => Date.parse(`${d}T00:00:00Z`) / 864e5) }, ...names.map((n) => ({ name: n, data: cols[n] }))]
  return parquetWriteBuffer({ columnData, schema: [{ name: 'root', num_children: schema.length }, ...schema] as never, codec: 'UNCOMPRESSED', statistics })
}
const item = (place: string, extra: { categorical?: boolean; size?: number; title?: string } = {}) => ({
  properties: {
    title: extra.title ?? 'Florida Keys National Marine Sanctuary \u2014 CRW_SST (dhw_5km)',
    'erddap-places:dataset_id': 'dhw_5km', 'erddap-places:variable': 'CRW_SST', 'erddap-places:place_id': place, 'erddap-places:categorical': !!extra.categorical,
  },
  assets: { data: { href: `../dhw_5km/CRW_SST/${place}.parquet`, ...(extra.size ? { 'file:size': extra.size } : {}) } },
})
/** a store of url -> JSON or bytes (a byte range honoured, as the storage host does); anything else 404. `asked` lists what was asked */
function store(files: Record<string, unknown>) {
  const asked: string[] = []
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const range = new Headers(init?.headers).get('Range')
    asked.push(range ? `${url} ${range}` : url)
    const v = files[url]
    if (v === undefined) return new Response('{"error":"not found"}', { status: 404 })
    if (typeof v === 'number') return new Response('', { status: v })
    if (v instanceof ArrayBuffer) {
      const m = range?.match(/^bytes=(\d+)-(\d*)$/)
      return m ? new Response(v.slice(Number(m[1]), m[2] ? Number(m[2]) + 1 : undefined), { status: 206 }) : new Response(v)
    }
    return new Response(JSON.stringify(v))
  }) as unknown as typeof fetch
  return { fetchFn, asked }
}
const LAYER = { dataset: 'dhw_5km', variable: 'CRW_SST', fromUrl: false }
// each test asks for another place, so the page's cache of what was read does not answer for it
let n = 0
const fresh = () => `ONMS:T${++n}`
const at = (place: string) => ({ item: `${ROOT}items/dhw_5km_CRW_SST_${place.replace(':', '-')}.json`, file: `${ROOT}dhw_5km/CRW_SST/${place}.parquet` })

describe('the scale in the link', () => {
  it('is set, its colon left readable, and the other keys kept', () => {
    expect(withScale('?layer=grid:dhw_5km:CRW_SST&t=2026-12-20', '20:30')).toBe('?layer=grid:dhw_5km:CRW_SST&t=2026-12-20&scale=20:30')
    expect(withScale('', 'place')).toBe('?scale=place')
  })
  it('is dropped for this day, the default', () => {
    expect(withScale('?layer=grid:dhw_5km:CRW_SST&scale=dataset', null)).toBe('?layer=grid:dhw_5km:CRW_SST')
    expect(withScale('?scale=place', '')).toBe('')
  })
})

describe('the place\'s name from its statistics Item', () => {
  it('is the title without the variable and dataset', () => expect(itemPlaceName('Florida Keys National Marine Sanctuary \u2014 CRW_SST (dhw_5km)', 'dhw_5km', 'CRW_SST')).toBe('Florida Keys National Marine Sanctuary'))
  it('is none for another title or another unit\'s', () => {
    expect(itemPlaceName('CRW_SST statistics', 'dhw_5km', 'CRW_SST')).toBeNull()
    expect(itemPlaceName('Florida Keys \u2014 sst (jplMURSST41)', 'dhw_5km', 'CRW_SST')).toBeNull()
    expect(itemPlaceName(undefined, 'dhw_5km', 'CRW_SST')).toBeNull()
  })
})

describe('the place\'s whole record', () => {
  it('is the lowest and highest daily cell value, from the footer alone', async () => {
    const f = file(), s = store({ [ITEM]: item('ONMS:FKNMS', { size: f.byteLength }), [FILE]: f })
    const r = await placeRangeFor(LAYER, 'ONMS:FKNMS', s.fetchFn, ROOT)
    expect(r).toEqual({ min: 14.47, max: 33.6, basis: 'cell', first: '1985-04-01', last: '2026-12-20', name: 'Florida Keys National Marine Sanctuary' })
    // the Item, then one range request: the file's tail (its size from the Item, no HEAD request)
    expect(s.asked).toEqual([ITEM, `${FILE} bytes=0-${f.byteLength - 1}`])
  })
  it('reads the columns of a file written without column statistics', async () => {
    const p = fresh(), u = at(p), f = file(false), s = store({ [u.item]: item(p, { size: f.byteLength }), [u.file]: f })
    expect(await placeRangeFor(LAYER, p, s.fetchFn, ROOT)).toMatchObject({ min: 14.47, max: 33.6, basis: 'cell', first: '1985-04-01', last: '2026-12-20' })
  })
  it('falls back to the area-weighted daily mean when the file has no cell columns', async () => {
    const p = fresh(), u = at(p), f = file(true, { mean_wt: [23.1, 29.9, 25.0], mean: [23.0, 30.1, 25.1] }), s = store({ [u.item]: item(p, { size: f.byteLength }), [u.file]: f })
    expect(await placeRangeFor(LAYER, p, s.fetchFn, ROOT)).toMatchObject({ min: 23.1, max: 29.9, basis: 'mean_wt' })
  })
  it('is carried from the place\'s earlier id', async () => {
    const f = file(), s = store({ [`${ROOT}items/dhw_5km_CRW_SST_NMS-FGBNMS.json`]: item('NMS:FGBNMS', { size: f.byteLength, title: 'Flower Garden Banks \u2014 CRW_SST (dhw_5km)' }), [`${ROOT}dhw_5km/CRW_SST/NMS:FGBNMS.parquet`]: f })
    expect(await placeRangeFor(LAYER, 'ONMS:FGBNMS', s.fetchFn, ROOT)).toMatchObject({ min: 14.47, max: 33.6, name: 'Flower Garden Banks' })
  })
  it('is not had for a layer added from a URL, without asking the store', async () => {
    const s = store({})
    expect(await placeRangeFor({ ...LAYER, fromUrl: true }, 'ONMS:FKNMS', s.fetchFn, ROOT)).toEqual({ why: SCALE_WHY.url })
    expect(s.asked).toEqual([])
  })
  it('is not had when no statistics are published for the place', async () => {
    const s = store({})
    expect(await placeRangeFor(LAYER, fresh(), s.fetchFn, ROOT)).toEqual({ why: SCALE_WHY.noStats })
  })
  it('is not had for a categorical layer (shares by class)', async () => {
    const p = fresh(), s = store({ [at(p).item]: item(p, { categorical: true }) })
    expect(await placeRangeFor(LAYER, p, s.fetchFn, ROOT)).toEqual({ why: SCALE_WHY.categorical })
  })
  it('says the statistics did not answer, and asks again the next time', async () => {
    const p = fresh(), u = at(p), s = store({ [u.item]: 500 })
    expect(await placeRangeFor(LAYER, p, s.fetchFn, ROOT)).toEqual({ why: SCALE_WHY.statsFailed })
    const f = file(), t = store({ [u.item]: item(p, { size: f.byteLength }), [u.file]: f })
    expect(await placeRangeFor(LAYER, p, t.fetchFn, ROOT)).toMatchObject({ min: 14.47, max: 33.6 })
  })
  it('is read once a page', async () => {
    const p = fresh(), u = at(p), f = file(), s = store({ [u.item]: item(p, { size: f.byteLength }), [u.file]: f })
    await placeRangeFor(LAYER, p, s.fetchFn, ROOT)
    await placeRangeFor(LAYER, p, s.fetchFn, ROOT)
    expect(s.asked.filter((x) => x === u.item)).toHaveLength(1)
  })
})

describe('the whole dataset', () => {
  const info = (rows: string[][]) => ({ table: { columnNames: ['Row Type', 'Variable Name', 'Attribute Name', 'Data Type', 'Value'], rows } })
  // each test on its own server, so the page's cache of what was read does not answer for it
  const layer = (over: Partial<Parameters<typeof datasetRangeFor>[0]> = {}) =>
    ({ l: { dataset: 'dhw_5km', variable: 'CRW_SST', baseUrl: `https://erddap.example/erddap${++n}`, unit: 'Celsius', fetch: store({}).fetchFn, ...over } })
  it('is ERDDAP\'s display range for the variable', async () => {
    const { l } = layer()
    const t = store({ [`${l.baseUrl}/info/dhw_5km/index.json`]: info([['attribute', 'CRW_SST', 'colorBarMinimum', 'double', '-2.0'], ['attribute', 'CRW_SST', 'colorBarMaximum', 'double', '34.0']]) })
    expect(await datasetRangeFor({ ...l, fetch: t.fetchFn })).toEqual({ min: -2, max: 34, source: 'colorBar', converted: false })
    expect(t.asked).toEqual([`${l.baseUrl}/info/dhw_5km/index.json`])
  })
  it('is the actual range converted from kelvin when that is all it states', async () => {
    const { l } = layer({ variable: 'analysed_sst', dataset: 'jplMURSST41', unit: 'kelvin' })
    const t = store({ [`${l.baseUrl}/info/jplMURSST41/index.json`]: info([['attribute', 'analysed_sst', 'actual_range', 'double', '271.35, 305.15']]) })
    const r = await datasetRangeFor({ ...l, fetch: t.fetchFn })
    expect(r).toMatchObject({ source: 'actual_range', converted: true })
    expect([(r as { min: number }).min, (r as { max: number }).max].map((x) => +x.toFixed(2))).toEqual([-1.8, 32])
  })
  it('says the server did not answer, and asks again the next time', async () => {
    const { l } = layer()
    const t = store({ [`${l.baseUrl}/info/dhw_5km/index.json`]: 503 })
    expect(await datasetRangeFor({ ...l, fetch: t.fetchFn })).toEqual({ why: SCALE_WHY.datasetFailed })
    const u = store({ [`${l.baseUrl}/info/dhw_5km/index.json`]: info([['attribute', 'CRW_SST', 'actual_range', 'float', '-2.0, 35.0']]) })
    expect(await datasetRangeFor({ ...l, fetch: u.fetchFn })).toMatchObject({ min: -2, max: 35, source: 'actual_range' })
  })
  it('is not had when the info states no range for the variable', async () => {
    const { l } = layer()
    const t = store({ [`${l.baseUrl}/info/dhw_5km/index.json`]: info([['attribute', 'CRW_SST', 'units', 'String', 'Celsius']]) })
    expect(await datasetRangeFor({ ...l, fetch: t.fetchFn })).toEqual({ why: SCALE_WHY.noDatasetRange })
  })
  it('is not had for a layer whose entry names no server', async () => {
    const { l } = layer({ baseUrl: '' })
    expect(await datasetRangeFor(l)).toEqual({ why: SCALE_WHY.datasetFailed })
  })
})

describe('the domain the map draws', () => {
  it('is none for this day and for no key', async () => {
    expect(await domainFrom(null, 'grid:dhw_5km:CRW_SST', null, 'ONMS:FKNMS')).toBeNull()
    expect(await domainFrom('day', 'grid:dhw_5km:CRW_SST', null, 'ONMS:FKNMS')).toBeNull()
  })
  it('is the custom pair without reading anything', async () => expect(await domainFrom('20:30', 'grid:dhw_5km:CRW_SST', null, 'ONMS:FKNMS')).toEqual([20, 30]))
  it('is none for a key that is not a grid layer\'s', async () => expect(await domainFrom('place', 'cmems:x', null, 'ONMS:FKNMS')).toBeNull())
})

import { describe, expect, it } from 'vitest'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { findItem, latestStep, readCmemsSeries, readRecord } from './statsRead'
import { dayOf, isoOf } from './timeBar'

const ROOT = 'https://storage.example/gazetteer/stats/'

// a statistics file as om-extract writes it: a DATE, the two means and the SD (here without `sd` when asked)
const DATES = ['2026-12-16', '2026-12-17', '2026-12-18']
function file(withSd = true): ArrayBuffer {
  const col = (name: string, type: 'INT32' | 'DOUBLE' | 'BYTE_ARRAY', extra: Record<string, unknown> = {}) => ({ name, type, repetition_type: 'REQUIRED' as const, ...extra })
  const schema = [
    col('date', 'INT32', { converted_type: 'DATE' }), col('mean', 'DOUBLE'), col('mean_wt', 'DOUBLE'), ...(withSd ? [col('sd', 'DOUBLE')] : []),
    col('place_id', 'BYTE_ARRAY', { converted_type: 'UTF8' }),
  ]
  const columnData = [
    { name: 'date', data: DATES.map((d) => new Date(`${d}T00:00:00Z`)) },
    { name: 'mean', data: [25.4, 25.2, 25.15] },
    { name: 'mean_wt', data: [25.3, 25.1, 25.06] },
    ...(withSd ? [{ name: 'sd', data: [0.7, 0.8, 0.91] }] : []),
    { name: 'place_id', data: DATES.map(() => 'ONMS:FKNMS') },
  ]
  return parquetWriteBuffer({ columnData, schema: [{ name: 'root', num_children: schema.length }, ...schema] as never, codec: 'UNCOMPRESSED' })
}
const item = (place: string, categorical = false) => ({
  properties: { 'erddap-places:dataset_id': 'dhw_5km', 'erddap-places:variable': 'CRW_SST', 'erddap-places:place_id': place, 'erddap-places:categorical': categorical },
  assets: { data: { href: `../dhw_5km/CRW_SST/${place}.parquet` } },
})
/** a store of url -> JSON or bytes; anything else is 404. `asked` lists the urls in the order they were asked */
function store(files: Record<string, unknown>) {
  const asked: string[] = []
  const fetchFn = (async (url: string) => {
    asked.push(url)
    const v = files[url]
    if (v === undefined) return new Response('{"error":"not found"}', { status: 404 })
    if (typeof v === 'number') return new Response('', { status: v })
    return v instanceof ArrayBuffer ? new Response(v) : new Response(JSON.stringify(v))
  }) as unknown as typeof fetch
  return { fetchFn, asked }
}

describe('the record of a unit', () => {
  it('is read from the place\'s own Item and file', async () => {
    const s = store({ [`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`]: item('ONMS:FKNMS'), [`${ROOT}dhw_5km/CRW_SST/ONMS:FKNMS.parquet`]: file() })
    const r = await readRecord('dhw_5km', 'CRW_SST', 'ONMS:FKNMS', s.fetchFn, ROOT)
    if (typeof r === 'string') throw new Error(r)
    expect(Array.from(r.series.day, isoOf)).toEqual(DATES)
    expect(Array.from(r.series.value)).toEqual([25.3, 25.1, 25.06])   // the area-weighted mean
    expect(Array.from(r.series.sd)).toEqual([0.7, 0.8, 0.91])
    expect([r.placeId, r.carried, r.url]).toEqual(['ONMS:FKNMS', false, `${ROOT}dhw_5km/CRW_SST/ONMS:FKNMS.parquet`])
    expect(s.asked).toEqual([`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`, `${ROOT}dhw_5km/CRW_SST/ONMS:FKNMS.parquet`])
  })
  it('is carried from the Item of the place\'s earlier id when it has none of its own', async () => {
    const s = store({ [`${ROOT}items/dhw_5km_CRW_SST_NMS-FKNMS.json`]: item('NMS:FKNMS'), [`${ROOT}dhw_5km/CRW_SST/NMS:FKNMS.parquet`]: file() })
    const r = await readRecord('dhw_5km', 'CRW_SST', 'ONMS:FKNMS', s.fetchFn, ROOT)
    if (typeof r === 'string') throw new Error(r)
    expect([r.placeId, r.carried]).toEqual(['NMS:FKNMS', true])
    expect(s.asked.slice(0, 2)).toEqual([`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`, `${ROOT}items/dhw_5km_CRW_SST_NMS-FKNMS.json`])
  })
  it('reads a file written before the SD was added', async () => {
    const s = store({ [`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`]: item('ONMS:FKNMS'), [`${ROOT}dhw_5km/CRW_SST/ONMS:FKNMS.parquet`]: file(false) })
    const r = await readRecord('dhw_5km', 'CRW_SST', 'ONMS:FKNMS', s.fetchFn, ROOT)
    if (typeof r === 'string') throw new Error(r)
    expect(Array.from(r.series.sd).every(Number.isNaN)).toBe(true)
    expect(Array.from(r.series.value)).toEqual([25.3, 25.1, 25.06])
  })
  it('is none when the store holds no Item under any id of the place', async () => {
    const s = store({})
    expect(await readRecord('jplMURSST41mday', 'sst', 'ONMS:FKNMS', s.fetchFn, ROOT)).toBe('none')
    expect(s.asked).toEqual([`${ROOT}items/jplMURSST41mday_sst_ONMS-FKNMS.json`, `${ROOT}items/jplMURSST41mday_sst_NMS-FKNMS.json`])
    expect(await findItem('dhw_5km', 'CRW_SST', 'MRGID:8371', s.fetchFn, ROOT)).toBeNull()
  })
  it('is categorical for shares by class, and its file is not read', async () => {
    const s = store({ [`${ROOT}items/dhw_5km_CRW_BAA_ONMS-FKNMS.json`]: item('ONMS:FKNMS', true) })
    expect(await readRecord('dhw_5km', 'CRW_BAA', 'ONMS:FKNMS', s.fetchFn, ROOT)).toBe('categorical')
    expect(s.asked.length).toBe(1)
  })
  it('throws when an Item or a file is there and does not answer: never taken for none', async () => {
    const down = store({ [`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`]: 503 })
    await expect(readRecord('dhw_5km', 'CRW_SST', 'ONMS:FKNMS', down.fetchFn, ROOT)).rejects.toThrow('HTTP 503')
    const noFile = store({ [`${ROOT}items/dhw_5km_CRW_SST_ONMS-FKNMS.json`]: item('ONMS:FKNMS') })
    await expect(readRecord('dhw_5km', 'CRW_SST', 'ONMS:FKNMS', noFile.fetchFn, ROOT)).rejects.toThrow('HTTP 404')
  })
})

describe('a dataset\'s latest step', () => {
  const URL_ = 'https://erddap.example/erddap/griddap/dhw_5km.json?time%5Blast%5D'
  it('is the day of `time[last]` from its own server', async () => {
    const s = store({ [URL_]: { table: { columnNames: ['time'], rows: [['2026-12-18T12:00:00Z']] } } })
    expect(isoOf((await latestStep('https://erddap.example/erddap/', 'dhw_5km', s.fetchFn))!)).toBe('2026-12-18')
    expect(s.asked).toEqual([URL_])
  })
  it('is null when the server does not say', async () => {
    expect(await latestStep('https://erddap.example/erddap', 'dhw_5km', store({}).fetchFn)).toBeNull()
    expect(await latestStep('https://erddap.example/erddap', 'dhw_5km', store({ [URL_]: { table: { rows: [] } } }).fetchFn)).toBeNull()
    expect(await latestStep('https://erddap.example/erddap', 'dhw_5km', (async () => { throw new TypeError('network') }) as unknown as typeof fetch)).toBeNull()
  })
})

// a published Copernicus Marine file as the indicators' producer writes it (om-extract): a TIMESTAMP, the grain, the value
// and the SD, year rows beside the month rows
function cmemsFile(): ArrayBuffer {
  const col = (name: string, type: 'INT64' | 'DOUBLE' | 'BYTE_ARRAY', extra: Record<string, unknown> = {}) => ({ name, type, repetition_type: 'OPTIONAL' as const, ...extra })
  const schema = [
    col('place_id', 'BYTE_ARRAY', { converted_type: 'UTF8' }), col('time_grain', 'BYTE_ARRAY', { converted_type: 'UTF8' }),
    col('time', 'INT64', { converted_type: 'TIMESTAMP_MILLIS' }), col('value', 'DOUBLE'), col('sd', 'DOUBLE'),
  ]
  const at = (d: string) => new Date(`${d}T00:00:00Z`)
  const columnData = [
    { name: 'place_id', data: ['ONMS:FKNMS', 'ONMS:FKNMS', 'ONMS:FKNMS'] },
    { name: 'time_grain', data: ['year', 'month', 'month'] },
    { name: 'time', data: [at('2025-01-01'), at('2025-01-01'), at('2025-02-01')] },
    { name: 'value', data: [26.5, 24.1, 23.8] },
    { name: 'sd', data: [null, 0.6, 0.7] },
  ]
  return parquetWriteBuffer({ columnData, schema: [{ name: 'root', num_children: schema.length }, ...schema] as never, codec: 'UNCOMPRESSED' })
}

describe('the published Copernicus Marine series of a place', () => {
  const CM = 'https://storage.example/indicators/producers/cmems/'
  const DS = 'cmems_mod_glo_phy_my_0.083deg_P1M-m'
  it('reads the month rows of the place\'s file (the year rows are not steps)', async () => {
    const s = store({ [`${CM}${DS}/thetao/ONMS-FKNMS/data.parquet`]: cmemsFile() })
    const r = await readCmemsSeries(DS, 'thetao', 'ONMS:FKNMS', s.fetchFn, CM)
    expect(r && [Array.from(r.series.day, isoOf), Array.from(r.series.value), Array.from(r.series.sd)]).toEqual([['2025-01-01', '2025-02-01'], [24.1, 23.8], [0.6, 0.7]])
    expect(r).toMatchObject({ placeId: 'ONMS:FKNMS', carried: false, url: `${CM}${DS}/thetao/ONMS-FKNMS/data.parquet` })
  })
  it('then under the place\'s earlier id; null when neither is published, so the browser can compute it', async () => {
    const s = store({ [`${CM}${DS}/thetao/NMS-FKNMS/data.parquet`]: cmemsFile() })
    expect(await readCmemsSeries(DS, 'thetao', 'ONMS:FKNMS', s.fetchFn, CM)).toMatchObject({ placeId: 'NMS:FKNMS', carried: true })
    expect(s.asked).toEqual([`${CM}${DS}/thetao/ONMS-FKNMS/data.parquet`, `${CM}${DS}/thetao/NMS-FKNMS/data.parquet`])
    expect(await readCmemsSeries(DS, 'thetao', 'MRGID:8371', store({}).fetchFn, CM)).toBeNull()
    expect(await readCmemsSeries(DS, 'thetao', 'MRGID:8371', store({ [`${CM}${DS}/thetao/MRGID-8371/data.parquet`]: 403 }).fetchFn, CM)).toBeNull()
  })
  it('a store that fails is an error, never "not published"', async () => {
    await expect(readCmemsSeries(DS, 'thetao', 'MRGID:8371', store({ [`${CM}${DS}/thetao/MRGID-8371/data.parquet`]: 503 }).fetchFn, CM)).rejects.toThrow('HTTP 503')
  })
})

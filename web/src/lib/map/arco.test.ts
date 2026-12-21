// the browser's Copernicus Marine computation (map/arco.ts, arcoWords.ts): the words on a series shaped as the engine gives
// it, and the computation's own rules (the rows the bar charts, the series kept for the page, the polygon asked of the
// gazetteer only when none is given) on a stubbed engine. the engine's rule and its tests are in @oceanmetrics/engine
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArcoSeries } from '@oceanmetrics/engine/cmems-arco'

const engine = vi.hoisted(() => ({ calls: [] as unknown[], series: null as unknown }))
vi.mock('@oceanmetrics/engine/cmems-arco', () => ({
  cmemsPlaceSeries: async (o: unknown) => { engine.calls.push(o); return engine.series },
  seriesCsv: () => 'place_id,mean\nMRGID:8371,23.1\n',
}))
const places = vi.hoisted(() => ({ asked: [] as string[] }))
vi.mock('@oceanmetrics/places', () => ({ getPlace: async (id: string) => { places.asked.push(id); return { geometry: { type: 'Polygon', coordinates: [] } } } }))
vi.mock('../indexRead', () => ({ collectionOf: () => 'mr_eez' }))

const { arcoKey, computeSeries, keptSeries } = await import('./arco')
const { computedLine, csvName, failureLine, levelWords, provenanceLines, stageLine, whenWords } = await import('./arcoWords')

/** a series as the engine gives it: Senegal's EEZ, sea water temperature at the top level, two months */
const SERIES: ArcoSeries = {
  rows: [
    { period: '1993-01', time: '1993-01-01T00:00:00.000Z', mean: 23.1, sd: 1.44, n: 1849 },
    { period: '1993-02', time: '1993-02-01T00:00:00.000Z', mean: null, sd: null, n: 0 },
  ],
  grain: 'month', unit: 'degrees_C', cells: 1867,
  provenance: {
    product: 'GLOBAL_MULTIYEAR_PHY_001_030', productTitle: 'Global Ocean Physics Reanalysis', doi: '10.48670/moi-00021',
    citation: 'E.U. Copernicus Marine Service Information; Global Ocean Physics Reanalysis; https://doi.org/10.48670/moi-00021',
    datasetId: 'cmems_mod_glo_phy_my_0.083deg_P1M-m', item: 'cmems_mod_glo_phy_my_0.083deg_P1M-m_202311', version: '202311', part: 'default',
    variable: 'thetao', itemUrl: 'https://stac.marine.copernicus.eu/metadata/GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1M-m_202311/dataset.stac.json',
    store: 'https://s3.waw3-1.cloudferro.com/mdl-arco-geo-025/arco/GLOBAL_MULTIYEAR_PHY_001_030/cmems_mod_glo_phy_my_0.083deg_P1M-m_202311/geoChunked.zarr',
    asset: 'geoChunked', storeModified: 'Mon, 14 Dec 2026 03:07:49 GMT', readAt: '2026-12-21T15:42:07.000Z', placeId: 'MRGID:8371',
    windows: [[-20.3, 10.5, -16.3, 17.2]], grid: { lonStep: 0.08333, latStep: 0.08333 }, level: { index: 49, metres: 0.494025 },
    timeRange: ['1993-01-01T00:00:00.000Z', '1993-02-01T00:00:00.000Z'], chunks: 18, requests: 26, bytes: 12_400_000, missingChunks: 0,
    method: 'Mean of the cells …', engine: { name: '@oceanmetrics/engine/cmems-arco', version: '0.3.0' },
  },
}
const ASK = { placeId: 'MRGID:8371', product: 'GLOBAL_MULTIYEAR_PHY_001_030', dataset: 'cmems_mod_glo_phy_my_0.083deg_P1M-m', variable: 'thetao', depth: null }

beforeEach(() => { engine.calls = []; places.asked = []; engine.series = SERIES })

describe('computeSeries', () => {
  it('asks the engine for the place\'s polygon from the gazetteer, the layer and the top level; the bar\'s rows are the first days of the months', async () => {
    const c = await computeSeries(ASK)
    expect(places.asked).toEqual(['MRGID:8371'])
    expect(engine.calls).toEqual([expect.objectContaining({ product: ASK.product, dataset: ASK.dataset, variable: 'thetao', placeId: 'MRGID:8371', depth: 'surface' })])
    expect(c.rows).toEqual([{ date: '1993-01-01', mean: 23.1, sd: 1.44 }, { date: '1993-02-01', mean: null, sd: null }])
    expect([c.unit, c.file, c.csv]).toEqual(['degrees_C', 'MRGID-8371_cmems_mod_glo_phy_my_0.083deg_P1M-m_202311_thetao.csv', 'place_id,mean\nMRGID:8371,23.1\n'])
  })
  it('keeps a series for the page: asked again (a new date, a layer switched back), it is not computed again', async () => {
    const ask = { ...ASK, variable: 'so' }
    expect(keptSeries(ask)).toBeNull()
    const a = await computeSeries(ask)
    expect(await computeSeries(ask)).toBe(a)
    expect(keptSeries({ ...ask, product: '' })).toBe(a)      // the key is the place, the dataset, the variable and the level
    expect(engine.calls.length).toBe(1)
  })
  it('a level asked is the level read, and a level is its own computation', async () => {
    await computeSeries({ ...ASK, variable: 'no3', depth: 47.37 }, { geometry: { type: 'Polygon', coordinates: [] } })
    expect(engine.calls).toEqual([expect.objectContaining({ depth: 47.37 })])
    expect(places.asked).toEqual([])                         // a polygon given is not asked of the gazetteer
    expect(arcoKey({ ...ASK, depth: 47.37 })).not.toBe(arcoKey(ASK))
  })
  it('a failure is not kept: asked again, it is computed again', async () => {
    engine.series = Promise.reject(new Error('down'))
    const ask = { ...ASK, variable: 'chl' }
    await expect(computeSeries(ask)).rejects.toThrow('down')
    engine.series = SERIES
    await expect(computeSeries(ask)).resolves.toMatchObject({ unit: 'degrees_C' })
  })
})

describe('the words', () => {
  it('the progress, a stage at a time', () => {
    const p = (stage: 'catalogue' | 'metadata' | 'cells' | 'chunks' | 'done', done = 0, total = 0, bytes = 0) => stageLine({ stage, done, total, bytes })
    expect([p('catalogue'), p('metadata'), p('cells'), p('chunks', 7, 18, 4_620_000), p('chunks', 0, 1, 40_000), p('done', 18, 18)]).toEqual([
      "Finding the dataset in Copernicus Marine's catalogue…", "Reading the layout of Copernicus Marine's data store…", 'Finding the cells inside the place…',
      'Reading the data: 7 of 18 pieces, 4.6 MB…', 'Reading the data: 0 of 1 piece…', 'Averaging the cells, month by month…',
    ])
  })
  it('the line under the chart says where, when, how many cells and which level', () => {
    expect(computedLine(SERIES, null)).toBe("Computed in this browser on 21 Dec 2026, 15:42 UTC from Copernicus Marine's data store (cmems_mod_glo_phy_my_0.083deg_P1M-m_202311): the mean of the 1,867 grid cells whose centres fall inside the place, at the top level (0.49 m), month by month")
    expect(levelWords(SERIES, 47.37)).toBe('0.49 m')
    expect(levelWords({ provenance: { ...SERIES.provenance, level: null } }, null)).toBeNull()
    expect(whenWords('2026-01-05T09:03:00Z')).toBe('5 Jan 2026, 09:03 UTC')
  })
  it('the provenance: product by DOI, dataset version by its catalogue item, the store, the read, cells, steps, method, citation, engine', () => {
    const l = provenanceLines(SERIES, null)
    expect(l.map((x) => x.label)).toEqual(['Product', 'Dataset', 'Variable', 'Store', 'Store updated', 'Read', 'Cells', 'Steps', 'Method', 'Cite', 'Engine'])
    expect(l[0]).toEqual({ label: 'Product', value: 'Global Ocean Physics Reanalysis (GLOBAL_MULTIYEAR_PHY_001_030)', href: 'https://doi.org/10.48670/moi-00021' })
    expect(l[1]).toEqual({ label: 'Dataset', value: 'cmems_mod_glo_phy_my_0.083deg_P1M-m, version 202311', href: SERIES.provenance.itemUrl })
    expect(l[2].value).toBe('thetao (degrees_C) at the top level (0.49 m)')
    expect(provenanceLines(SERIES, null, '°C')[2].value).toBe('thetao (°C) at the top level (0.49 m)')   // the unit in words when the bar has them
    expect(l[3]).toEqual({ label: 'Store', value: SERIES.provenance.store })     // not a link: the store's root answers no page
    expect(l[5].value).toBe('21 Dec 2026, 15:42 UTC: 18 pieces, 12 MB, 26 requests')
    expect(l[6].value).toBe('1,867 inside the place, on a grid of 0.083°')
    expect(l[7].value).toBe('2 months, 1993-01 to 1993-02')
  })
  it('the CSV\'s name says the place, the dataset version, the variable and a level asked', () => {
    expect(csvName(SERIES, null)).toBe('MRGID-8371_cmems_mod_glo_phy_my_0.083deg_P1M-m_202311_thetao.csv')
    expect(csvName(SERIES, 0.5)).toBe('MRGID-8371_cmems_mod_glo_phy_my_0.083deg_P1M-m_202311_thetao_0m.csv')
  })
  it('a failure in words by the engine\'s code; an abort says nothing', () => {
    const e = (code: string, message = 'x') => Object.assign(new Error(message), { name: 'ArcoError', code })
    expect(failureLine(e('no-cells'))).toMatch(/smaller than the grid/)
    expect(failureLine(e('no-values'))).toBe('The cells inside the place have no value in this layer (land, or ice).')
    expect(failureLine(e('too-big', '420 chunks hold this place'))).toBe('The place is too large to compute in a browser: 420 chunks hold this place.')
    expect(failureLine(e('refused', 'HTTP 403'))).toBe("Copernicus Marine's data store did not give the data: HTTP 403.")
    expect(failureLine(Object.assign(new Error('aborted'), { name: 'AbortError' }))).toBeNull()
    expect(failureLine(new TypeError('Failed to fetch'))).toBe('The series could not be computed (Failed to fetch).')
  })
})

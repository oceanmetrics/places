// a layer added from a URL (web 0.10.2): what `src=` names, the dataset as the page reads it, its depths, its choices and
// words, the query that draws it, and what a paste reads. the ERDDAP dataset is a hand-written info table in NOAA
// CoastWatch's form run through the engine's own `parseErddapInfo` (as `readErddapDataset` gives it), with no network; the
// Copernicus Marine product is a stand-in for the tile chunk. the page's rules are handed in, as the page does.
import { parseErddapInfo } from '@oceanmetrics/engine'
import { describe, expect, it } from 'vitest'
import { hostOf, isAuxVariable, toErddapLayer } from './gridLayer'
import { variableLabel } from './layerControl'
import {
  atLevel, depthChoices, layerSrc, levelAt, levelChoices, levelDepth, levelValue, loadUrlLayer, NO_PRODUCT, readingLine, readPaste, toUrlLayer, urlChoices, urlNote, urlQuery,
} from './urlLayer'

const BASE = 'https://coastwatch.example.org/erddap'
const rules = { toErddapLayer, isAuxVariable, variableLabel, hostOf }
const G = (a: string, v: string) => ['attribute', 'NC_GLOBAL', a, 'String', v]
const dim = (name: string, info: string, range: string, extra: string[][] = []) => [['dimension', name, '', 'double', info], ['attribute', name, 'actual_range', 'double', range], ...extra]
const v = (name: string, dims: string, units: string, long: string) => [['variable', name, '', 'float', dims], ['attribute', name, 'long_name', 'String', long], ['attribute', name, 'units', 'String', units]]
const info = (rows: string[][]) => ({ table: { columnNames: ['Row Type', 'Variable Name', 'Attribute Name', 'Data Type', 'Value'], rows } })
const TIME = dim('time', 'nValues=24, evenlySpaced=false, averageSpacing=30 days 10h 30m 0s', '1.6094592E9, 1.6699968E9')
const MODEL = info([
  G('title', 'Synthetic ocean model, monthly'), G('institution', 'Synthetic Ocean Centre'), G('license', 'Free to use, with acknowledgement.'),
  ...TIME,
  ...dim('depth', 'nValues=3, evenlySpaced=false, averageSpacing=49.5', '0.5, 99.5', [['attribute', 'depth', 'units', 'String', 'm'], ['attribute', 'depth', 'positive', 'String', 'down']]),
  ...dim('latitude', 'nValues=100, evenlySpaced=true, averageSpacing=0.25', '10.125, 34.875'),
  ...dim('longitude', 'nValues=100, evenlySpaced=true, averageSpacing=0.25', '-90.125, -65.375'),
  ...v('thetao', 'time, depth, latitude, longitude', 'degrees_C', 'Temperature'),
  ...v('thetao_error', 'time, depth, latitude, longitude', 'degrees_C', 'Temperature error'),
])
const viaJsonp = (async () => new Response('{}')) as unknown as typeof fetch
const reader = (cors: boolean, levels?: number[]) => async (base: string, id: string) =>
  ({ collection: parseErddapInfo(MODEL, { base, datasetId: id, cors, levels }) as unknown as Record<string, unknown>, cors, fetch: viaJsonp })

describe('what src= names (the query)', () => {
  it('an ERDDAP server for a grid key, a product for a tile key; any other pair is the gazetteer\'s, as before', () => {
    expect(layerSrc('grid:jplMURSST41:analysed_sst', 'https://coastwatch.pfeg.noaa.gov/erddap')).toEqual({ kind: 'erddap', base: 'https://coastwatch.pfeg.noaa.gov/erddap' })
    expect(layerSrc('cmems:cmems_mod_glo_phy_my_0.083deg_P1D-m:thetao', 'GLOBAL_MULTIYEAR_PHY_001_030')).toEqual({ kind: 'cmems', product: 'GLOBAL_MULTIYEAR_PHY_001_030' })
    expect([
      layerSrc('grid:jplMURSST41mday:sst', null),                                        // an old link
      layerSrc('grid:x:y', 'GLOBAL_MULTIYEAR_PHY_001_030'),                              // a product beside a grid
      layerSrc('cmems:a:b', 'https://coastwatch.pfeg.noaa.gov/erddap'),                  // a server beside tiles
      layerSrc('grid:x:y', 'http://erddap.example.org/erddap'),                          // http, not from this computer
      layerSrc(null, 'GLOBAL_MULTIYEAR_PHY_001_030'),
    ]).toEqual([null, null, null, null, null])
    expect(layerSrc('grid:x:y', 'http://localhost:8080/erddap')).toEqual({ kind: 'erddap', base: 'http://localhost:8080/erddap' })
  })
})

describe('the dataset as the page reads it', () => {
  it('the layer the control and the time bar read, its depth axis and its licence (text)', async () => {
    const u = await loadUrlLayer(BASE, 'model_a', rules, reader(false, [0.5, 10, 99.5]))
    expect([u.layer.id, u.layer.title, u.layer.host, u.layer.baseUrl, u.layer.step, u.layer.time, u.layer.producers, u.layer.spacing])
      .toEqual(['model_a', 'Synthetic ocean model, monthly', 'coastwatch.example.org', BASE, 'P1M', ['2021-01-01', '2022-12-02'], ['Synthetic Ocean Centre'], 0.25])
    expect(u.layer.variables.map((x) => [x.name, x.unit, x.description])).toEqual([['thetao', 'degrees_C', 'Temperature'], ['thetao_error', 'degrees_C', 'Temperature error']])
    expect([u.z, u.licence, u.cors, u.fetch === viaJsonp, u.src]).toEqual([{ name: 'depth', values: [0.5, 10, 99.5], unit: 'm', up: false }, 'Free to use, with acknowledgement.', false, true, BASE])
  })
  it('is read once a page; a failure is not kept, so a retry reads again', async () => {
    let n = 0
    const once = async (base: string, id: string) => { n++; return reader(true)(base, id) }
    await Promise.all([loadUrlLayer(BASE, 'model_b', rules, once), loadUrlLayer(BASE, 'model_b', rules, once)])
    expect(n).toBe(1)
    const fail = async () => { n++; throw new Error('coastwatch.example.org has no dataset model_c.') }
    await expect(loadUrlLayer(BASE, 'model_c', rules, fail)).rejects.toThrow('has no dataset model_c')
    await loadUrlLayer(BASE, 'model_c', rules, once)
    expect(n).toBe(3)
  })
  it('a dataset with no fourth axis has no depth', () => {
    const flat = info([...TIME, ...dim('latitude', 'nValues=2, averageSpacing=0.5', '0, 0.5'), ...dim('longitude', 'nValues=2, averageSpacing=0.5', '0, 0.5'), ...v('sst', 'time, latitude, longitude', 'K', 'SST')])
    const u = toUrlLayer(BASE, 'flat', { collection: parseErddapInfo(flat, { base: BASE, datasetId: 'flat', cors: true }) as never, cors: true, fetch: viaJsonp }, rules)
    expect([u.z, levelChoices(u.z), atLevel(u, 50)]).toEqual([null, [], u.layer.raw])
  })
})

describe('its depth (lvl=, metres down)', () => {
  const down = { values: [0.5, 10, 99.5], up: false }, up = { values: [0, -10, -100], up: true }
  it('the level nearest the depth asked, the one nearest the surface when none is asked; an altitude axis is turned round', () => {
    expect([levelAt(down, null), levelAt(down, 8), levelAt(down, 60), levelAt(down, 5000)]).toEqual([0.5, 10, 99.5, 99.5])
    expect([levelAt(up, null), levelAt(up, 12), levelDepth(up, -100), levelDepth(down, 99.5)]).toEqual([0, -10, 100, 99.5])
  })
  it('the select: the levels top first, the top one writing no lvl=; the value is the level drawn', () => {
    expect(levelChoices({ name: 'depth', unit: 'm', ...down })).toEqual([
      { value: '', label: '0.5 m (the top level)' }, { value: '10', label: '10 m' }, { value: '99.5', label: '99.5 m' },
    ])
    expect(levelChoices({ name: 'altitude', unit: 'm', ...up }).map((l) => l.value)).toEqual(['', '10', '100'])
    expect([levelValue({ name: 'depth', unit: 'm', ...down }, null), levelValue({ name: 'depth', unit: 'm', ...down }, 12), levelValue({ name: 'depth', unit: 'm', ...down }, 0)]).toEqual(['', '10', ''])
  })
  it('the collection the slice reads is at that level (`erddap-places:depth`, which toDataset reads)', async () => {
    const u = await loadUrlLayer(BASE, 'model_a', rules, reader(false, [0.5, 10, 99.5]))
    expect([(atLevel(u, 60) as Record<string, unknown>)['erddap-places:depth'], (atLevel(u, null) as Record<string, unknown>)['erddap-places:depth']]).toEqual([99.5, 0.5])
  })
  it('a Copernicus Marine variable\'s depths, to the centimetre; one level is no select', () => {
    expect(depthChoices([0.494, 47.37, 1062.44])).toEqual([
      { value: '', label: '0.49 m (the top level)' }, { value: '47.37', label: '47.37 m' }, { value: '1062.44', label: '1062 m' },
    ])
    expect(depthChoices([0.494])).toEqual([])
  })
})

describe('its choices and its words', () => {
  it('the variables under the dataset\'s title and server, each carrying its source; error bands left out', async () => {
    const u = await loadUrlLayer(BASE, 'model_a', rules, reader(false, [0.5, 10, 99.5]))
    expect(urlChoices(u, rules)).toEqual([{ value: 'grid:model_a:thetao', label: 'Temperature', group: 'Synthetic ocean model, monthly (from coastwatch.example.org)', code: 'model_a:thetao', src: BASE }])
  })
  it('says where it is read and that Ocean Metrics does not host it, with its licence cut to a line', () => {
    expect(urlNote('coastwatch.pfeg.noaa.gov', 'Free.')).toBe("Added from a URL: read in your browser from coastwatch.pfeg.noaa.gov. Ocean Metrics does not host or check this data; its terms are its provider's: Free.")
    expect(urlNote('Copernicus Marine', null)).toBe("Added from a URL: read in your browser from Copernicus Marine. Ocean Metrics does not host or check this data; its terms are its provider's.")
    const long = urlNote('x.org', `a\n\n${'b'.repeat(400)}`)
    expect(long.endsWith('…')).toBe(true)
    expect(long).toContain(": a bbb")
  })
  it('the query that draws it: the key, the source readable, the depth; t and the rest kept, an old depth dropped for the top', () => {
    expect(urlQuery('?t=2024-07&lvl=47&proj=mercator', { layer: 'grid:jplMURSST41:analysed_sst', src: 'https://coastwatch.pfeg.noaa.gov/erddap', lvl: null }))
      .toBe('?t=2024-07&proj=mercator&layer=grid:jplMURSST41:analysed_sst&src=https://coastwatch.pfeg.noaa.gov/erddap')
    expect(urlQuery('', { layer: 'cmems:cmems_mod_glo_phy_my_0.083deg_P1D-m:thetao', src: 'GLOBAL_MULTIYEAR_PHY_001_030', lvl: 47.37 }))
      .toBe('?layer=cmems:cmems_mod_glo_phy_my_0.083deg_P1D-m:thetao&src=GLOBAL_MULTIYEAR_PHY_001_030&lvl=47.37')
  })
})

describe('what a paste reads', () => {
  const P = 'SYNTH_MULTIYEAR_PHY_997_001'
  const read = {
    product: { id: P, title: 'Synthetic Physics', doi: '', page: '', licence: null, producer: null, role: 'my' },
    variables: [{ product: P, dataset: 'cmems_synth_P1M-m', variable: 'thetao', name: 'Temperature', standardName: null, units: 'degrees_C', level: 'surface', grain: 'month', depths: [0.5, 10] }],
  }
  const cmems = async () => ({
    productOf: (d: string) => (d === 'cmems_synth_P1M-m' ? P : null),
    ensureProduct: async (p: string) => { if (p !== P) throw new Error(`Copernicus Marine has no product ${p}`); return read },
    productMenu: () => [{ value: 'cmems:cmems_synth_P1M-m:thetao', label: 'Temperature (°C)', group: 'Synthetic Physics: cmems_synth_P1M-m, monthly', code: 'cmems_synth_P1M-m:thetao', src: P }],
  }) as unknown as typeof import('./cmems')

  it('an ERDDAP dataset: its title and server, its variables, its depths, the first variable chosen', async () => {
    const p = await readPaste('https://coastwatch.example.org/erddap/griddap/model_d.html?thetao', rules, cmems, reader(false, [0.5, 10, 99.5]))
    expect(p).toEqual({
      kind: 'erddap', src: BASE, host: 'coastwatch.example.org', title: 'Synthetic ocean model, monthly',
      choices: [{ value: 'grid:model_d:thetao', label: 'Temperature', group: 'Synthetic ocean model, monthly (from coastwatch.example.org)', code: 'model_d:thetao', src: BASE }],
      levels: [{ value: '', label: '0.5 m (the top level)' }, { value: '10', label: '10 m' }, { value: '99.5', label: '99.5 m' }], preset: 'grid:model_d:thetao',
    })
  })
  it('a Copernicus Marine product page, its dataset id once a product of the page holds it, each with the variable\'s depths', async () => {
    const p = await readPaste(`https://data.marine.copernicus.eu/product/${P}/description`, rules, cmems)
    expect(p).toMatchObject({ kind: 'cmems', src: P, host: 'Copernicus Marine', title: 'Synthetic Physics', preset: 'cmems:cmems_synth_P1M-m:thetao' })
    expect(p.choices[0]).toMatchObject({ src: P, depths: [0.5, 10] })
    expect((await readPaste('cmems_synth_P1M-m_202311', rules, cmems)).src).toBe(P)
  })
  it('refused in a sentence: a table, another host, a dataset id whose product is not known, a product Copernicus Marine does not have', async () => {
    await expect(readPaste('https://coastwatch.example.org/erddap/tabledap/buoys.html', rules, cmems)).rejects.toThrow(/buoys is a tabledap dataset, a table of points/)
    await expect(readPaste('https://example.org/data.nc', rules, cmems)).rejects.toThrow(/is not an address of an ERDDAP griddap dataset/)
    await expect(readPaste('cmems_mod_other_P1D-m', rules, cmems)).rejects.toThrow(NO_PRODUCT('cmems_mod_other_P1D-m'))
    await expect(readPaste('NOPE_MULTIYEAR_PHY_000_000', rules, cmems)).rejects.toThrow('Copernicus Marine has no product NOPE_MULTIYEAR_PHY_000_000')
  })
  it('says what it is reading, and from whom', () => {
    expect(readingLine('https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41.html', rules)).toBe('Reading jplMURSST41 from coastwatch.pfeg.noaa.gov…')
    expect(readingLine('https://data.marine.copernicus.eu/product/GLOBAL_MULTIYEAR_PHY_001_030/description', rules)).toBe('Reading GLOBAL_MULTIYEAR_PHY_001_030 from Copernicus Marine…')
    expect(readingLine('ftp://x', rules)).toBeNull()
  })
})

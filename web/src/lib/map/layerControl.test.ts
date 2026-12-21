import { describe, expect, it } from 'vitest'
import { toErddapLayer } from './gridLayer'
import { MISSING_DATASET } from './gridLayer'
import { DEFAULT_LAYER } from '../thenNow'
import { atLabel, controlValue, FALLBACK_LAYER, fallbackLayer, fits, gridBands, hiddenCount, layerChoices, legendLine, noDataLayers, readGridBands, sourceLinks, variableLabel } from './layerControl'

const MUR = toErddapLayer('jplMURSST41mday', {
  title: 'JPL MUR SST v4.1 — monthly mean', 'erddap:protocol': 'griddap', 'erddap:base_url': 'https://erddap.oceanmetrics.io/erddap',
  'cube:variables': { sst: { type: 'data', description: 'sea surface temperature monthly mean', unit: 'degree_C' }, nobs: { type: 'data' }, mask: { type: 'data' } },
})
const BOTTLE = toErddapLayer('calcofi_bottle', { title: 'CalCOFI Bottle', 'erddap:protocol': 'tabledap', 'cube:variables': { temperature: { type: 'data' } } })
const DHW = toErddapLayer('dhw_5km', { title: 'Coral Reef Watch', 'cube:variables': { CRW_SST: { type: 'data', description: 'sea surface temperature' } } })

describe('the layer picker', () => {
  it('offers none, then each field of the gridded collections by title, in words (the code only behind them); no tabledap, no masks or counts', () => {
    expect(layerChoices([MUR, BOTTLE, DHW], null)).toEqual([
      { value: '', label: 'None' },
      { value: 'grid:dhw_5km:CRW_SST', label: 'Sea surface temperature', group: 'Coral Reef Watch', code: 'dhw_5km:CRW_SST' },
      { value: 'grid:jplMURSST41mday:sst', label: 'Sea surface temperature monthly mean', group: 'JPL MUR SST v4.1 — monthly mean', code: 'jplMURSST41mday:sst' },
    ])
  })

  it('keeps a layer the link names that the catalog does not list, right after none', () => {
    expect(layerChoices([DHW], 'erddap:other:v').slice(0, 2)).toEqual([{ value: '', label: 'None' }, { value: 'grid:other:v', label: 'other:v', group: 'From the link', code: 'other:v' }])
  })

  it('names a variable in words: its description; one whose description is its code by the dataset when it is the only field, else code and unit (PLC-11)', () => {
    const one = toErddapLayer('ds1', { title: 'Global Ocean OSTIA — Sea Ice Concentration (daily)', 'cube:variables': { siconc: { type: 'data', description: 'siconc' }, mask: { type: 'data' } } })
    const two = toErddapLayer('ds2', { title: 'Two', 'cube:variables': { so: { type: 'data', unit: '1e-3' }, zos: { type: 'data', description: 'sea surface height above geoid' } } })
    expect(variableLabel(one, one.variables[0])).toBe('Sea Ice Concentration')
    expect(variableLabel(two, two.variables[0])).toBe('so (1e-3)')
    expect(variableLabel(two, two.variables[1])).toBe('Sea surface height above geoid')
    // regression: 'ph' described 'PH' was offered as "ph (1)"
    const co2 = toErddapLayer('co2', { title: 'Carbon', 'cube:variables': { ph: { type: 'data', unit: '1', description: 'PH' }, talk: { type: 'data', description: 'Total Alkalinity' } } })
    expect(variableLabel(co2, co2.variables[0])).toBe('PH')
  })
})

describe('the layers that fit the place', () => {
  const ARCTIC = toErddapLayer('ice', { title: 'Arctic ice', extent: { spatial: { bbox: [[-180, 60, 180, 90]] } }, 'cube:variables': { siconc: { type: 'data', description: 'sea ice concentration' } } })
  const GLOBAL = toErddapLayer('glob', { title: 'Global', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } }, 'cube:variables': {
    thetao: { type: 'data', description: 'temperature' },
    // a variable whose own extent the collection states (the sea ice of a global dataset)
    sithick: { type: 'data', description: 'sea ice thickness', bbox: [-180, 45, 180, 90] },
  } })
  const KEYS: [number, number, number, number] = [-83.1, 24.2, -80.1, 25.8]

  it('a dataset whose extent cannot reach the place box is not offered, nor a variable whose own extent cannot (no hand list)', () => {
    expect(fits(ARCTIC, ARCTIC.variables[0], { box: KEYS })).toBe(false)
    expect(fits(GLOBAL, GLOBAL.variables[0], { box: KEYS })).toBe(true)
    expect(fits(GLOBAL, GLOBAL.variables[1], { box: KEYS })).toBe(false)
    expect(fits(GLOBAL, GLOBAL.variables[1], { box: [-10, 50, 10, 70] })).toBe(true)
    expect(layerChoices([ARCTIC, GLOBAL], null, { box: KEYS }).map((c) => c.value)).toEqual(['', 'grid:glob:thetao'])
    expect(hiddenCount([ARCTIC, GLOBAL], { box: KEYS })).toBe(2)
  })

  it('a place with no box keeps every layer; one the metrics catalog has rows for but no value at the place is dropped', () => {
    expect(layerChoices([ARCTIC], null, { box: null }).map((c) => c.value)).toEqual(['', 'grid:ice:siconc'])
    expect(layerChoices([GLOBAL], null, { box: KEYS, noData: new Set(['grid:glob:thetao']) }).map((c) => c.value)).toEqual([''])
  })

  it('the variables without a value at the place: rows for it, none with a value', () => {
    const rows = [
      { place_id: 'P', indicator: 'erddap:glob:thetao:mean', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:thetao:max', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:so:mean', last_value: null },
      { place_id: 'P', indicator: 'erddap:glob:so:max', last_value: 35.1 },
      { place_id: 'Q', indicator: 'erddap:ice:siconc:mean', last_value: null },
      { place_id: 'P', indicator: 'sst_mean', last_value: null },
    ]
    expect([...noDataLayers(rows, 'P')]).toEqual(['grid:glob:thetao'])
  })
})

describe('where each variable has data (index/grid_extents.json, PLC-11)', () => {
  // a synthetic global grid with sea surface temperature and a sea-ice field: one extent for the dataset, none per variable,
  // as the published MUR collection states them (no real data)
  const SST = toErddapLayer('mur', { title: 'MUR SST, daily', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } }, 'cube:variables': {
    analysed_sst: { type: 'data', description: 'analysed sea surface temperature' },
    sea_ice_fraction: { type: 'data', description: 'sea ice area fraction' },
  } })
  const KEYS: [number, number, number, number] = [-83.1, 24.2, -80.1, 25.8]          // a box at the Florida Keys
  // the file's shape (gazetteer/grid_extent.py): ice near both poles, sst over the whole ocean
  const DOC = { generated: '2026-12-21T07:43:00Z', target_deg: 2, samples: 4, grids: {
    mur: { title: 'MUR SST, daily', dataset_id: 'mur', stale: false, error: null, variables: {
      analysed_sst: { bands: [[-180, -79, 180, 89]] },
      sea_ice_fraction: { bands: [[-180, -79, 180, -53], [-180, 45, 180, 89]] },
    } },
    down: { title: 'Down', dataset_id: 'down', stale: false, error: 'HTTP 404', variables: {} },
  } }
  const bands = gridBands(DOC)!

  it('the Florida Keys are not offered sea ice: its measured bands miss the place box; sea surface temperature stays', () => {
    expect(layerChoices([SST], null, { box: KEYS, bands }).map((c) => c.value)).toEqual(['', 'grid:mur:analysed_sst'])
    expect(hiddenCount([SST], { box: KEYS, bands })).toBe(1)
    // today's rule alone (the dataset's one global extent) offers both
    expect(layerChoices([SST], null, { box: KEYS }).map((c) => c.value)).toEqual(['', 'grid:mur:analysed_sst', 'grid:mur:sea_ice_fraction'])
  })

  it('a place a band meets is offered the variable: a polar place has its sea ice', () => {
    expect(fits(SST, SST.variables[1], { box: [-20, 62, -10, 68], bands })).toBe(true)
    expect(fits(SST, SST.variables[1], { box: [160, -78, 170, -70], bands })).toBe(true)
  })

  it('a band meets a place box across ±180, whether the box crosses it (west > east) or is unwrapped (east beyond 180)', () => {
    const ice = new Map([['grid:mur:sea_ice_fraction', [[-180, 45, -150, 89]] as [number, number, number, number][]]])
    expect(fits(SST, SST.variables[1], { box: [175, 50, -175, 55], bands: ice })).toBe(true)
    expect(fits(SST, SST.variables[1], { box: [177.8, 50, 199, 55], bands: ice })).toBe(true)
    expect(fits(SST, SST.variables[1], { box: [100, 50, 120, 55], bands: ice })).toBe(false)         // the band's latitudes, not its longitudes
    expect(fits(SST, SST.variables[1], { box: [177.8, 19.2, 199, 31.8], bands: ice })).toBe(false)   // a box like PMNM's, south of the band
  })

  it('a variable measured with no band had no data where it was read: not offered', () => {
    const none = new Map([['grid:mur:sea_ice_fraction', [] as [number, number, number, number][]]])
    expect(fits(SST, SST.variables[1], { box: [-20, 62, -10, 68], bands: none })).toBe(false)
  })

  it('a grid the file does not hold, a grid it could not read, and a variable it did not measure are offered as before', () => {
    const other = toErddapLayer('other', { title: 'Other', 'cube:variables': { siconc: { type: 'data', description: 'sea ice concentration' } } })
    const down = toErddapLayer('down', { title: 'Down', 'cube:variables': { siconc: { type: 'data', description: 'sea ice concentration' } } })
    const more = toErddapLayer('mur', { title: 'MUR SST, daily', 'cube:variables': { sst_anomaly: { type: 'data', description: 'anomaly' } } })
    expect(fits(other, other.variables[0], { box: KEYS, bands })).toBe(true)
    expect(fits(down, down.variables[0], { box: KEYS, bands })).toBe(true)
    expect(fits(more, more.variables[0], { box: KEYS, bands })).toBe(true)
  })

  it('a layer the link names is kept, at the top, even where its data never reach', () => {
    expect(layerChoices([SST], 'grid:mur:sea_ice_fraction', { box: KEYS, bands }).slice(0, 2).map((c) => c.value)).toEqual(['', 'grid:mur:sea_ice_fraction'])
  })

  it('reads the file by grid and variable; a variable whose bands are not all boxes is left out; anything else is no file', () => {
    expect([...bands]).toEqual([
      ['grid:mur:analysed_sst', [[-180, -79, 180, 89]]],
      ['grid:mur:sea_ice_fraction', [[-180, -79, 180, -53], [-180, 45, 180, 89]]],
    ])
    expect([...gridBands({ grids: { g: { variables: { a: { bands: [[0, 0, 1]] }, b: { bands: 'x' }, c: {}, d: { bands: [[0, 0, 1, 1]] } } }, h: null } })!]).toEqual([['grid:g:d', [[0, 0, 1, 1]]]])
    for (const x of [null, undefined, 'x', 3, {}, { grids: 3 }, { grids: null }]) expect(gridBands(x)).toBeNull()
  })

  it('a grid whose server does not hold the dataset is not offered anywhere; another error leaves it offered (2026-12-21)', () => {
    const GONE = toErddapLayer('gone', { title: 'Gone grid', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } }, 'cube:variables': {
      so: { type: 'data', description: 'salinity' },
    } })
    const CERT = toErddapLayer('cert', { title: 'Certificate grid', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } }, 'cube:variables': {
      sst: { type: 'data', description: 'sea surface temperature' },
    } })
    const b = gridBands({ grids: {
      gone: { error: 'HTTP 404: Not Found: Currently unknown datasetID=gone', variables: {} },
      cert: { error: '<urlopen error [SSL: CERTIFICATE_VERIFY_FAILED] certificate verify failed>', variables: {} },
    } })!
    expect([...b]).toEqual([['grid:gone', []]])
    expect(fits(GONE, GONE.variables[0], { box: KEYS, bands: b })).toBe(false)
    expect(fits(GONE, GONE.variables[0], { box: null, bands: b })).toBe(false)
    expect(fits(CERT, CERT.variables[0], { box: KEYS, bands: b })).toBe(true)
    expect(layerChoices([GONE, CERT], null, { box: KEYS, bands: b }).map((c) => c.value)).toEqual(['', 'grid:cert:sst'])
    expect(hiddenCount([GONE, CERT], { box: KEYS, bands: b })).toBe(1)
    // a link that names the gone layer still shows it (the slot then says the server does not have it)
    expect(layerChoices([GONE, CERT], 'grid:gone:so', { box: KEYS, bands: b }).map((c) => c.value)).toContain('grid:gone:so')
  })

  it('a file that is not published, does not answer or is not JSON is no file (the picker is then as before)', async () => {
    const asked: string[] = []
    const answer = (status: number, body: string) => (async (u: string | URL | Request) => { asked.push(String(u)); return new Response(body, { status }) }) as typeof fetch
    expect(await readGridBands(answer(200, JSON.stringify(DOC)))).toEqual(bands)
    expect(asked[0]).toMatch(/\/gazetteer\/index\/grid_extents\.json$/)
    expect(await readGridBands(answer(404, '{"error":"not_found"}'))).toBeNull()
    expect(await readGridBands(answer(200, '<html>'))).toBeNull()
    expect(await readGridBands((async () => { throw new TypeError('Failed to fetch') }) as typeof fetch)).toBeNull()
  })
})

describe('the period control', () => {
  it('the control shows the period asked, else the step drawn, else the record\'s last step', () => {
    expect(controlValue('2026-03', '2026-03-16', '2026-11-16', 'month')).toBe('2026-03')
    expect(controlValue(null, '2026-11-16', '2026-09-16', 'month')).toBe('2026-11')     // regression: the field was empty at the latest
    expect(controlValue(null, null, '2026-09-16', 'month')).toBe('2026-09')
    expect(controlValue('2024', null, null, 'month')).toBe('2024-01')
    expect(controlValue(null, '2026-12-16', null, 'day')).toBe('2026-12-16')
    expect(controlValue('2026-07', null, '2026-12-16', 'day')).toBe('2026-07-01')
    expect(controlValue(null, null, null, 'day')).toBe('')
  })
})

describe('the legend line', () => {
  const base = { title: 'Sea surface temperature from MUR', t: '2024-07-01', via: 'grid slice', problem: null, units: '°C' }
  it('says loading until the slice is in, then the range', () => {
    expect(legendLine(base)).toBe('Layer: Sea surface temperature from MUR at Jul 2024 · grid slice · loading the slice…')
    expect(legendLine({ ...base, ramp: { min: 15.04, max: 20.2 } })).toBe('Layer: Sea surface temperature from MUR at Jul 2024 · grid slice · 15.0 to 20.2 °C')
    expect(legendLine({ ...base, t: null, problem: 'no data: x' })).toBe('Layer: Sea surface temperature from MUR at the latest time · grid slice · no data: x')
  })

  it('the legend names the step drawn: the latest as such, and a period without a step by what stands in for it', () => {
    const nov = { day: '2026-11-16', at: '2026-11-16T00:00:00Z', inPeriod: true }
    expect(atLabel(null, nov, 'month')).toBe('Nov 2026 (the latest)')
    expect(atLabel('2026-11-01', nov, 'month')).toBe('Nov 2026')
    expect(atLabel('2025-12-01', { ...nov, day: '2025-11-16', inPeriod: false }, 'month')).toBe('Nov 2025, the nearest step (none in Dec 2025)')
    expect(atLabel('2026-06-13', { day: '2026-06-10', at: '', inPeriod: false }, 'day')).toBe('10 Jun 2026, the nearest step (none in 13 Jun 2026)')
    expect(atLabel('2026-11-01', null, 'month')).toBe('Nov 2026')   // the step not yet known: the period asked
    expect(atLabel('2026-12-01', null, 'day')).toBe('1 Dec 2026')
    const base = { title: 'SST from MUR', t: null, via: 'grid slice', problem: null, units: '°C', ramp: { min: 26.4, max: 28.1 } }
    expect(legendLine(base, atLabel(null, nov, 'month'))).toBe('Layer: SST from MUR at Nov 2026 (the latest) · grid slice · 26.4 to 28.1 °C')
    expect(legendLine(base, null)).toBe('Layer: SST from MUR at the latest time · grid slice · 26.4 to 28.1 °C')
  })

  it('regression: a step on its way is not given the range of the step still drawn (17 Dec read with 18 Dec\'s range)', () => {
    const drawn = { title: 'SST', t: '2026-12-18', via: 'grid slice', problem: null, units: '°C', ramp: { min: 23.4, max: 27.4 } }
    const next = { day: '2026-12-17', at: '2026-12-17T12:00:00Z', inPeriod: true }
    expect(legendLine(drawn, atLabel('2026-12-17', next, 'day'), true)).toBe('Layer: SST at 17 Dec 2026 · grid slice · loading the slice…')
    expect(legendLine({ ...drawn, ramp: { min: 24.0, max: 27.2 } }, atLabel('2026-12-17', next, 'day'), false)).toBe('Layer: SST at 17 Dec 2026 · grid slice · 24.0 to 27.2 °C')
    // before the step is known the period asked is named, never the one still drawn
    expect(legendLine({ ...drawn, t: null }, atLabel('2026-12-17', null, 'day'), true)).toBe('Layer: SST at 17 Dec 2026 · grid slice · loading the slice…')
    expect(atLabel('2026-03-01', null, 'month')).toBe('Mar 2026')
    expect(atLabel(null, null, 'day')).toBeNull()
    // a problem is said whether or not something is on its way
    expect(legendLine({ ...drawn, problem: 'no data: x' }, null, true)).toBe('Layer: SST at 18 Dec 2026 · grid slice · no data: x')
  })
})

describe('where the data is', () => {
  const entry = (extra: Record<string, unknown>) => toErddapLayer('jplMURSST41mday', {
    title: 'JPL MUR SST v4.1 — monthly mean (pending)', 'erddap:protocol': 'griddap', 'erddap:base_url': 'https://erddap.oceanmetrics.io/erddap/',
    'erddap-places:status': 'pending', providers: [{ name: 'NASA JPL PO.DAAC', roles: ['producer', 'licensor'] }], ...extra,
  })

  it('links the dataset on the ERDDAP that serves it, the producer\'s page, and the server it is copied from', () => {
    const l = entry({ links: [
      { rel: 'root', href: '../../catalog.json' },
      { rel: 'via', href: 'https://erddap.marine.usf.edu/erddap/info/jplMURSST41mday/index.html', title: 'source' },
      { rel: 'about', href: 'https://podaac.jpl.nasa.gov/dataset/MUR-JPL-L4-GLOB-v4.1', title: 'MUR-JPL-L4-GLOB-v4.1' },
      { rel: 'about', href: 'javascript:alert(1)' },
    ] })
    expect(l.links.map((x) => x.rel)).toEqual(['via', 'about'])       // only the web links to the data
    expect(sourceLinks(l)).toEqual([
      { label: 'jplMURSST41mday on ERDDAP at erddap.oceanmetrics.io', href: 'https://erddap.oceanmetrics.io/erddap/griddap/jplMURSST41mday.html' },
      { label: 'MUR-JPL-L4-GLOB-v4.1 at NASA JPL PO.DAAC', href: 'https://podaac.jpl.nasa.gov/dataset/MUR-JPL-L4-GLOB-v4.1' },
      { label: 'its source, ERDDAP at erddap.marine.usf.edu', href: 'https://erddap.marine.usf.edu/erddap/info/jplMURSST41mday/index.html' },
    ])
  })

  it('names a source server only when it is another one, and a station table by its own page', () => {
    const own = entry({ links: [{ rel: 'via', href: 'https://erddap.oceanmetrics.io/erddap/info/jplMURSST41mday/index.html' }] })
    expect(sourceLinks(own).map((x) => x.href)).toEqual(['https://erddap.oceanmetrics.io/erddap/griddap/jplMURSST41mday.html'])
    expect(sourceLinks({ ...own, id: 'calcofi_bottle', protocol: 'tabledap' })[0].href).toBe('https://erddap.oceanmetrics.io/erddap/tabledap/calcofi_bottle.html')
    expect(sourceLinks(DHW)).toEqual([])                                // an entry that names no server links nothing
  })
})

describe('another layer when the default one is not on its server', () => {
  const missing = `no data: erddap.oceanmetrics.io ${MISSING_DATASET}`
  const catalog = [{ id: 'jplMURSST41mday' }, { id: 'dhw_5km' }]

  it('offers Coral Reef Watch SST under the one-click default when its server says it does not hold it', () => {
    expect(fallbackLayer(DEFAULT_LAYER, missing, catalog)).toBe(FALLBACK_LAYER)
    expect(FALLBACK_LAYER).toBe('grid:dhw_5km:CRW_SST')
  })

  it('offers nothing for another failure, another layer, a layer that draws, or a catalog without the other one', () => {
    expect(fallbackLayer(DEFAULT_LAYER, 'no data: erddap.oceanmetrics.io did not answer (HTTP 503 Service Unavailable, 6 tries)', catalog)).toBeNull()
    expect(fallbackLayer('grid:cmems_salinity:sos', missing, catalog)).toBeNull()
    expect(fallbackLayer(FALLBACK_LAYER, missing, catalog)).toBeNull()
    expect(fallbackLayer(DEFAULT_LAYER, null, catalog)).toBeNull()
    expect(fallbackLayer(null, missing, catalog)).toBeNull()
    expect(fallbackLayer(DEFAULT_LAYER, missing, [{ id: 'jplMURSST41mday' }])).toBeNull()
  })
})

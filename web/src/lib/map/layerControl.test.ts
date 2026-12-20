import { describe, expect, it } from 'vitest'
import { toErddapLayer } from './gridLayer'
import { MISSING_DATASET } from './gridLayer'
import { DEFAULT_LAYER } from '../thenNow'
import { atLabel, controlValue, FALLBACK_LAYER, fallbackLayer, fits, hiddenCount, layerChoices, legendLine, noDataLayers, sourceLinks, variableLabel } from './layerControl'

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

import { PatientFetchError } from '@oceanmetrics/engine'
import { describe, expect, it } from 'vitest'
import {
  axisSteps, boxCells, erddapEntries, gridCredit, gridKeyParts, gridTitle, isAuxVariable, layerTitle, overBudget,
  datasetMissing, MISSING_DATASET, periodLabel, periodOf, problemText, saysDatasetMissing, stageLine, stepDate, stepKind, stepLabel, toErddapLayer, unitLabel, withRetries,
} from './gridLayer'

const MUR = toErddapLayer('jplMURSST41mday', {
  title: 'JPL MUR SST v4.1 — monthly mean', 'erddap:protocol': 'griddap', 'erddap:base_url': 'https://erddap.oceanmetrics.io/erddap',
  'erddap-places:status': 'pending',
  'cube:variables': { sst: { type: 'data', description: 'sea surface temperature monthly mean', unit: 'degree_C' }, nobs: { type: 'data' }, mask: { type: 'data' } },
  'cube:dimensions': { time: { step: 'P1M' }, latitude: { step: 0.01 }, longitude: { step: 0.01 } },
  extent: { spatial: { bbox: [[-179.99, -89.99, 180, 89.99]] }, temporal: { interval: [['2002-06-16T00:00:00Z', '2026-09-16T00:00:00Z']] } },
  providers: [{ name: 'NASA JPL PO.DAAC', roles: ['producer'] }, { name: 'Ocean Metrics', roles: ['host'] }],
})
const DHW = toErddapLayer('dhw_5km', { title: 'Coral Reef Watch', 'cube:variables': { CRW_SST: { type: 'data', description: 'sea surface temperature' } } })

describe('the ERDDAP collections of the gazetteer catalog', () => {
  it('lists the erddap children by their folder name (ERDDAP\'s own spelling)', () => {
    expect(erddapEntries({ links: [
      { rel: 'root', href: './catalog.json' },
      { rel: 'child', href: './erddap/jplMURSST41mday/collection.json', title: 'MUR' },
      { rel: 'child', href: './places/collection.json', title: 'Places' },
      { rel: 'child', href: 'erddap/dhw_5km/collection.json' },
    ] })).toEqual([{ id: 'jplMURSST41mday', title: 'MUR' }, { id: 'dhw_5km', title: 'dhw_5km' }])
  })

  it('reads a collection: data variables, bbox, days, the finer step, host, producers, pending', () => {
    expect(MUR.variables.map((v) => v.name)).toEqual(['sst', 'nobs', 'mask'])
    expect([MUR.bbox, MUR.time, MUR.step, MUR.spacing, MUR.host, MUR.producers, MUR.pending]).toEqual([
      [-179.99, -89.99, 180, 89.99], ['2002-06-16', '2026-09-16'], 'P1M', 0.01, 'erddap.oceanmetrics.io', ['NASA JPL PO.DAAC'], true])
    expect([DHW.protocol, DHW.bbox, DHW.time]).toEqual(['griddap', null, [null, null]])
  })
})

describe('the grid key and the fields offered', () => {
  it('knows the auxiliary bands', () => {
    expect(['mask', 'nobs', 'analysis_error', 'randomError', 'precipitationQualityIndex', 'sst', 'CRW_DHW'].map(isAuxVariable)).toEqual([true, true, true, true, true, false, false])
  })

  it('splits a grid key into its dataset and variable', () => {
    expect(gridKeyParts('grid:jplMURSST41mday:sst')).toEqual({ id: 'jplMURSST41mday', variable: 'sst' })
    expect(gridKeyParts('grid:dhw_5km')).toEqual({ id: 'dhw_5km', variable: null })
    expect(gridKeyParts('cog:x')).toBeNull()
    expect(gridKeyParts(null)).toBeNull()
  })
})

describe('the cell budget of the place', () => {
  it('counts the cells of a box, a partial cell as one', () => {
    expect(boxCells([0, 0, 1, 1], [0.25, 0.25])).toBe(16)
    expect(boxCells([0, 0, 0.01, 0.01], [0.05, 0.05])).toBe(1)
  })

  it('passes CINMS at 0.01 degrees and refuses a lobe over the request budget', () => {
    expect(overBudget([{ bbox: [-120.6, 33.4, -118.9, 34.2] }], [0.01, 0.01])).toBeNull()
    expect(overBudget([{ bbox: [-180, 0, -170, 10] }], [0.01, 0.01])).toMatch(/too large to slice at this grid \(1,000,000 cells a step, at most 250,000 a request\)/)
    expect(overBudget([0, 10, 20, 30].map((x) => ({ bbox: [x, 0, x + 4, 4] })), [0.01, 0.01])).toMatch(/640,000 cells a step/)
  })

  it('reads the axis steps, 0.05 when not stated', () => {
    expect(axisSteps({ 'cube:dimensions': { longitude: { step: 0.25 }, latitude: { step: '0.25' } } })).toEqual([0.25, 0.25])
    expect(axisSteps(null)).toEqual([0.05, 0.05])
  })
})

describe('the period', () => {
  it('asks for the first day of a year or a month; null is the latest', () => {
    expect(['2024', '2024-07', '2024-07-15', null].map(stepDate)).toEqual(['2024-01-01', '2024-07-01', '2024-07-15', null])
  })

  it('says a period as the legend does', () => {
    expect(['2024', '2024-07-01', '2024-07-15'].map(periodLabel)).toEqual(['2024', 'Jul 2024', '15 Jul 2024'])
  })

  it('a layer is chosen by month when its record is monthly, else by day', () => {
    expect(['P1M', 'P1D', 'P8D', null, undefined].map(stepKind)).toEqual(['month', 'day', 'day', 'day', 'day'])
    expect([periodOf('2026-03-01', 'month'), periodOf('2026-03-01', 'day'), periodOf(null, 'month')]).toEqual(['2026-03', '2026-03-01', null])
  })

  it('says a step by its month on a monthly layer, by its day on any other', () => {
    expect([stepLabel('2026-11-16', 'month'), stepLabel('2026-12-06', 'day')]).toEqual(['Nov 2026', '6 Dec 2026'])
  })
})

describe('the title and the credit', () => {
  it('a title drops the catalog\'s "(pending)" mark; the fact stays in `pending`, and the server\'s address loses its last slash', () => {
    expect(layerTitle('JPL MUR SST v4.1 — monthly mean (pending)')).toBe('JPL MUR SST v4.1 — monthly mean')
    expect(layerTitle('Pending review (2015)')).toBe('Pending review (2015)')
    const l = toErddapLayer('jplMURSST41mday', { title: 'JPL MUR SST v4.1 — monthly mean (pending)', 'erddap:base_url': 'https://erddap.oceanmetrics.io/erddap/', 'erddap-places:status': 'pending' })
    expect([l.title, l.pending, l.baseUrl, l.links]).toEqual(['JPL MUR SST v4.1 — monthly mean', true, 'https://erddap.oceanmetrics.io/erddap', []])
  })

  it('titles and credits the layer from its dataset', () => {
    const title = gridTitle('JPL MUR', { name: 'sst', description: 'sea surface temperature' })
    expect(title).toBe('Sea surface temperature from JPL MUR')
    expect(gridCredit(title, ['NASA JPL PO.DAAC'], 'erddap.oceanmetrics.io')).toBe('Sea surface temperature from JPL MUR (NASA JPL PO.DAAC), sliced in the browser from ERDDAP at erddap.oceanmetrics.io')
  })

  it('says Celsius and Kelvin as °C, drops a unitless 1', () => {
    expect(['degree_C', 'Celsius', 'K', '1', null, 'mg m-3'].map(unitLabel)).toEqual(['°C', '°C', '°C', null, null, 'mg m-3'])
  })

  it('says a failed request by its host and status, not its url', () => {
    expect(problemText(new Error('https://erddap.oceanmetrics.io/erddap/griddap/jplMURSST41mday.json?latitude%5B(33.3):1:(34.2)%5D: 404'))).toBe('erddap.oceanmetrics.io did not answer (HTTP 404); try again later')
    expect(problemText(new Error('the place has no polygon'))).toBe('the place has no polygon')
  })

  it('says a request the engine gave up on (PatientFetchError) in its own words: the host, the last status and the tries', () => {
    const e = new PatientFetchError('erddap.oceanmetrics.io', 'HTTP 503 Service Unavailable', 6, 'https://erddap.oceanmetrics.io/erddap/griddap/jplMURSST41mday.parquet?x', 503)
    expect(problemText(e)).toBe('erddap.oceanmetrics.io did not answer (HTTP 503 Service Unavailable, 6 tries)')
  })
})

describe('a server that drops requests', () => {
  it('asks again until it answers, at most `tries` times', async () => {
    let n = 0
    expect(await withRetries(async () => { if (++n < 3) throw new Error('404'); return 'ok' }, 4, 0)).toBe('ok')
    expect(n).toBe(3)
    n = 0
    await expect(withRetries(async () => { n++; throw new Error('404') }, 2, 0)).rejects.toThrow('404')
    expect(n).toBe(2)
  })

  // regression (2026-12-20, live): the monthly MUR pointer was down, the engine asked each request six times and the page
  // asked the engine four times, so "Reading the dataset's grid…" stood for 60 s before the legend said anything
  it('does not ask again a server that says it does not hold the dataset', async () => {
    const e = new PatientFetchError('erddap.oceanmetrics.io', 'HTTP 404 (unknown datasetID)', 6, 'https://erddap.oceanmetrics.io/erddap/info/jplMURSST41mday/index.json', 404)
    let n = 0
    await expect(withRetries(async () => { n++; throw e }, 4, 0)).rejects.toBe(e)
    expect(n).toBe(1)
  })

  it('knows a missing dataset from any other failure, and says it as that', () => {
    const gaveUp = new PatientFetchError('erddap.oceanmetrics.io', 'HTTP 404 (unknown datasetID)', 6, 'https://erddap.oceanmetrics.io/erddap/griddap/jplMURSST41mday.parquet?x', 404)
    expect(datasetMissing(gaveUp)).toBe(true)
    expect(datasetMissing(new Error('404 Not Found from ERDDAP: <html>Error {\n code=404;\n message="Not Found: Currently unknown datasetID"}</html>'))).toBe(true)
    expect(datasetMissing(new PatientFetchError('h', 'HTTP 503 Service Unavailable', 6, 'https://h/x', 503))).toBe(false)
    expect(datasetMissing(new Error('https://h/erddap/griddap/x.json?longitude: 404 Not Found'))).toBe(false)
    expect(datasetMissing(new TypeError('Failed to fetch'))).toBe(false)
    expect(problemText(gaveUp)).toBe(`erddap.oceanmetrics.io ${MISSING_DATASET}`)
    // the engine's words with no host property on the error (a copy of its message): the host is read from them
    expect(problemText(new Error(gaveUp.message))).toBe(`erddap.oceanmetrics.io ${MISSING_DATASET}`)
    expect(saysDatasetMissing(`no data: erddap.oceanmetrics.io ${MISSING_DATASET}`)).toBe(true)
    expect(saysDatasetMissing('no data: erddap.oceanmetrics.io did not answer (HTTP 503 Service Unavailable, 6 tries)')).toBe(false)
    expect(saysDatasetMissing(null)).toBe(false)
  })

  it('stops at once when the caller has gone', async () => {
    const c = new AbortController()
    c.abort(new Error('gone'))
    await expect(withRetries(async () => 'never', 4, 0, c.signal)).rejects.toThrow('gone')
  })
})

describe('a layer as it loads', () => {
  it('says what the slice is doing, with the server and the step once known', () => {
    const step = { day: '2026-11-16', at: '2026-11-16T00:00:00Z', inPeriod: true }
    expect(stageLine({ stage: 'grid', step: null }, 'erddap.oceanmetrics.io', 'month')).toBe('Reading the dataset\'s grid from erddap.oceanmetrics.io…')
    expect(stageLine({ stage: 'grid', step: null }, null, 'day')).toBe('Reading the dataset\'s grid…')
    expect(stageLine({ stage: 'cells', step: null }, 'erddap.oceanmetrics.io', 'month')).toBe('Finding the grid cells inside the place…')
    expect(stageLine({ stage: 'slice', step }, 'erddap.oceanmetrics.io', 'month')).toBe('Reading Nov 2026 from erddap.oceanmetrics.io…')
    expect(stageLine({ stage: 'slice', step: null }, 'pae-paha.pacioos.hawaii.edu', 'day')).toBe('Reading the latest step from pae-paha.pacioos.hawaii.edu…')
  })
})


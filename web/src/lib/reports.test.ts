/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { loadCoverage, type CoverageRow, type IndicatorsManifest } from './indicators'
import { DEFAULT_SELECTION_COLL, dataThrough, newestPeriod, periodEnd, placeRollup, reportHref, reportPresets, sectionsOf, summaryLine, swBundleHref, valuesFiles } from './reports'

const fx = (name: string) => new URL(`./fixtures/${name}`, import.meta.url)
const MANIFEST = JSON.parse(readFileSync(fx('indicators.json'), 'utf8')) as IndicatorsManifest
const PARQUET = readFileSync(fx('coverage.parquet'))
const BASE = 'https://x.test/ind/'
const f = (async (u: RequestInfo | URL) => (String(u) === BASE + 'coverage.parquet' ? new Response(new Uint8Array(PARQUET)) : new Response('', { status: 404 }))) as typeof fetch
let ROWS: CoverageRow[] = []
const load = async () => (ROWS.length ? ROWS : (ROWS = await loadCoverage(BASE, { fetch: f })))
const APP = 'https://oceanmetrics.io/dashboards/'

describe('the report presets that include the place', () => {
  it('a sanctuary: the place alone, the default selection, and the manifest set of its gazetteer collection', async () => {
    const p = reportPresets('NMS:A', 'A', await load(), MANIFEST, ['noaa_sanctuaries', 'places'])
    expect(p.map((x) => [x.title, x.href])).toEqual([
      ['A alone', `${APP}#view=report&pi=NMS:A`],
      ['The sanctuaries', `${APP}#view=report`],
      ['National Marine Sanctuaries', `${APP}#view=report&pi=set:sanctuaries`],
    ])
  })

  it('an EEZ outside the default selection and outside every set: the place alone', async () => {
    expect(reportPresets('MRGID:1', 'Z', await load(), MANIFEST, ['mr_eez']).map((x) => x.title)).toEqual(['Z alone'])
  })

  it('the political set for an EEZ when the manifest has it', async () => {
    const m = { place_sets: [{ id: 'political', title: 'Ocean by jurisdiction', groups: ['mr_eez', 'fao_high_seas'] }] }
    expect(reportPresets('MRGID:1', 'Z', await load(), m, ['mr_eez']).map((x) => x.href)).toEqual([`${APP}#view=report&pi=MRGID:1`, `${APP}#view=report&pi=set:political`])
  })

  it('nothing for a place nobody computed', async () => {
    expect(reportPresets('NMS:NONE', 'N', await load(), MANIFEST, ['noaa_sanctuaries'])).toEqual([])
  })

  it('a SanctuaryWatch bundle for a sanctuary under either id form, through the Report view of the id the page is on', () => {
    expect(swBundleHref('NMS:CINMS')).toBe(`${APP}#view=report&pi=NMS:CINMS`)
    expect(swBundleHref('ONMS:CINMS')).toBe(`${APP}#view=report&pi=ONMS:CINMS`)
    expect(swBundleHref('MRGID:8439')).toBeNull()
    expect(reportHref('A B:1')).toBe(`${APP}#view=report&pi=A%20B:1`)
  })

  it('regression: a long id of noaa_sanctuaries 1.x is no sanctuary with a bundle (nothing was computed for it)', () => {
    expect(swBundleHref('ONMS:channel-islands-national-marine-sanctuary:santa-barbara-section')).toBeNull()
  })

  it('the default selection is the one sanctuary collection', () => {
    expect(DEFAULT_SELECTION_COLL).toBe('noaa_sanctuaries')
  })

  it('the default selection holds a sanctuary whose values are written under noaa_sanctuaries, as under places', () => {
    const rows = [{ place_id: 'ONMS:A', coll: 'noaa_sanctuaries' }, { place_id: 'NMS:A', coll: 'places' }, { place_id: 'MRGID:1', coll: 'mr_eez' }]
    const titles = (id: string) => reportPresets(id, 'A', rows, { place_sets: [] }, []).map((x) => x.title)
    expect(titles('ONMS:A')).toEqual(['A alone', 'The sanctuaries'])
    expect(titles('NMS:A')).toEqual(['A alone', 'The sanctuaries'])
    expect(titles('MRGID:1')).toEqual(['A alone'])
  })
})

describe('the values files of the place', () => {
  it('one per indicator and values collection with a path; an indicator without a file or not in the manifest is left out', async () => {
    expect(valuesFiles(await load(), MANIFEST, 'NMS:A', BASE)).toEqual([
      { indicator: 'erddap:sst', coll: 'places', url: `${BASE}values/indicator=erddap:sst/coll=places/data.parquet` },
      { indicator: 'cmems:chl', coll: 'places', url: `${BASE}values/indicator=cmems:chl/coll=places/data.parquet` },
      { indicator: 'erddap:baa', coll: 'places', url: `${BASE}values/indicator=erddap:baa/coll=places/data.parquet` },
    ])
  })
})

describe('the summary line of the Indicators section', () => {
  it('counts the statuses over the metrics with a value, and names the newest period it is given', async () => {
    expect(summaryLine(placeRollup(await load(), 'NMS:A'), '2026-11')).toBe("5 metrics with a value: 1 above, 1 within, 0 below the place's own record, 3 without a status; the newest data are of 2026-11.")
    expect(summaryLine(placeRollup(await load(), 'NMS:A'))).toBe("5 metrics with a value: 1 above, 1 within, 0 below the place's own record, 3 without a status.")
  })

  it('says nothing for a place with no value', async () => {
    expect(summaryLine(placeRollup(await load(), 'NMS:EMPTY'))).toBeNull()
    expect(summaryLine(null)).toBeNull()
  })
})

describe('how far the data go (PLC-04)', () => {
  type G = Parameters<typeof periodEnd>[0]['time_grain']
  const row = (indicator: string, time_grain: string, last_time: string | null, last_value: number | null = 1, place_id = 'P') => ({ place_id, indicator, time_grain: time_grain as G, last_time, last_value })

  it('a period ends on its last day: a year on 31 Dec, a month on its last day, a decade after ten years, a day on itself', () => {
    expect(periodEnd(row('a', 'year', '2025-01-01'))).toBe('2025-12-31')
    expect(periodEnd(row('a', 'month', '2024-02-01'))).toBe('2024-02-29')
    expect(periodEnd(row('a', 'month', '2026-11-01T00:00:00Z'))).toBe('2026-11-30')
    expect(periodEnd(row('a', 'decade', '2010-01-01'))).toBe('2019-12-31')
    expect(periodEnd(row('a', 'day', '2026-12-16'))).toBe('2026-12-16')
    expect(periodEnd(row('a', 'all', '1990-01-01'))).toBeNull()
    expect(periodEnd(row('a', 'month', '2026-11-01', null))).toBeNull()
    expect(periodEnd(row('a', 'month', null))).toBeNull()
  })

  it('regression: the summary named 2025-02 when the months ran to 2026-11; the newest is by last day, not first', () => {
    const rows = [row('sst', 'year', '2025-01-01'), row('sst', 'month', '2025-02-01'), row('baa', 'month', '2026-11-01'), row('chl', 'year', '2024-01-01')]
    expect(newestPeriod(rows)).toBe('2026-11')
    expect(newestPeriod([row('sst', 'year', '2025-01-01'), row('sst', 'month', '2025-02-01')])).toBe('2025')
    // a tie of last days: the finer grain says it
    expect(newestPeriod([row('sst', 'year', '2025-01-01'), row('sst', 'month', '2025-12-01')])).toBe('2025-12')
    expect(newestPeriod([])).toBeNull()
  })

  it('each metric is stamped with its own newest period, over all its grains, at this place only', () => {
    const rows = [row('sst', 'year', '2025-01-01'), row('sst', 'month', '2026-11-01'), row('chl', 'year', '2024-01-01'), row('chl', 'month', '2030-01-01', 1, 'Q'), row('none', 'month', '2026-01-01', null)]
    expect([...dataThrough(rows, 'P')]).toEqual([['sst', '2026-11'], ['chl', '2024']])
  })
})

describe('the metrics as rows grouped by section (IND-10)', () => {
  it('groups by series in the order the first card of each comes, cards of no series last under "Other metrics"', () => {
    const cards = [
      { id: 'a', series: 'water', seriesTitle: 'Water' }, { id: 'b', series: null, seriesTitle: null }, { id: 'c', series: 'life', seriesTitle: 'Life' },
      { id: 'd', series: 'water', seriesTitle: 'Water' }, { id: 'e', series: 'x' },
    ]
    expect(sectionsOf(cards).map((s) => [s.id, s.title, s.cards.map((c) => c.id)])).toEqual([
      ['water', 'Water', ['a', 'd']], ['life', 'Life', ['c']], ['x', 'x', ['e']], ['', 'Other metrics', ['b']],
    ])
  })
})

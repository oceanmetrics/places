// the colour scale's state under the place map (state.ts, web 0.10.6): what `<om-ramp>`'s chooser is handed for a grid and for
// tiles, the line under the bar, the link after a choice, and when the ranges are read
import { describe, expect, it, vi } from 'vitest'
import { SCALE_WHY } from '@oceanmetrics/map/scale'

vi.mock('./index', async (orig) => {
  const real = await orig<typeof import('./index')>()
  return {
    ...real,
    scaleLayer: vi.fn(async () => ({ dataset: 'dhw_5km', variable: 'CRW_SST', baseUrl: 'https://coastwatch.example/erddap', unit: 'degree_C', units: '°C', grain: 'day', fromUrl: false, fetch })),
    placeRangeFor: vi.fn(async () => ({ min: 14.47, max: 33.6, basis: 'cell', first: '1985-04-01', last: '2026-12-20', name: 'Florida Keys National Marine Sanctuary' })),
    datasetRangeFor: vi.fn(async () => ({ min: -2, max: 34, source: 'colorBar', converted: false })),
  }
})
const { chosenSearch, scaleState, scaleView } = await import('./state')
const index = await import('./index')

const grid = { layerKey: 'grid:dhw_5km:CRW_SST', src: null, placeId: 'ONMS:FKNMS', search: '?layer=grid:dhw_5km:CRW_SST', legend: { title: 'SST', t: null, via: 'grid slice', problem: null, units: '°C', own: [22.2, 27.1] as [number, number] } }
const tiles = { layerKey: 'cmems:cmems_mod_glo_phy-thetao_anfc_0.083deg_P1M-m:thetao', src: null, placeId: 'ONMS:FKNMS', search: '?layer=cmems:x:thetao', legend: { title: 'Temperature', t: null, via: 'Copernicus Marine tiles', problem: null, units: '°C', tileRange: [-1.79, 29.44] as [number, number] } }
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('a grid: the four modes', () => {
  it('this day by default, the slice\'s own range in the context, the line says the colours change from day to day', () => {
    const v = scaleView(grid)
    expect(v.modes).toEqual(['day', 'place', 'dataset', 'custom'])
    expect(v.value).toBeNull()
    expect(v.context).toMatchObject({ place: 'this place', units: '°C', slice: [22.2, 27.1], placeRange: null, datasetRange: null, custom: null })
    expect(v.line).toBe('Colour scale: this day\'s own range (22.2 to 27.1 °C), so the colours change from day to day.')
  })
  it('a place read: its name in the words; a held scale adds the cells beyond it to the line', () => {
    const v = scaleView({ ...grid, search: '?scale=place', legend: { ...grid.legend, outside: { below: 0, above: 12 } } }, {
      layer: { dataset: 'dhw_5km', variable: 'CRW_SST', baseUrl: '', unit: null, units: '°C', grain: 'day', fromUrl: false, fetch },
      place: { min: 14.47, max: 33.6, basis: 'cell', first: '1985-04-01', last: '2026-12-20', name: 'Florida Keys National Marine Sanctuary' },
    })
    expect(v.value).toBe('place')
    expect(v.context.place).toBe('Florida Keys National Marine Sanctuary')
    expect(v.line).toMatch(/^Colour scale held at the lowest and highest daily cell value in Florida Keys National Marine Sanctuary, 1985\u20132026: 14\.5 to 33\.6 °C\. 12 cells/)
  })
  it('a custom pair is its link value and the context\'s custom range', () => {
    const v = scaleView({ ...grid, search: '?scale=20:31' })
    expect(v.value).toBe('20:31')
    expect(v.context.custom).toEqual([20, 31])
  })
})

describe('tiles (Copernicus Marine): the server\'s range and a custom pair', () => {
  it('offers dataset and custom; the server\'s own range is the default, said as Copernicus Marine\'s; no line of its own', () => {
    const v = scaleView(tiles)
    expect(v.modes).toEqual(['dataset', 'custom'])
    expect(v.value).toBe('dataset')
    expect(v.context.datasetRange).toEqual({ min: -1.79, max: 29.44, source: 'provider', converted: false, by: 'Copernicus Marine' })
    expect(v.context.variable).toBe('thetao')
    expect(v.line).toBe('')
  })
  it('a link of a grid\'s mode reads as the server\'s range; a custom pair stays', () => {
    expect(scaleView({ ...tiles, search: '?scale=place' }).value).toBe('dataset')
    expect(scaleView({ ...tiles, search: '?scale=5:25' }).value).toBe('5:25')
  })
  it('without the server\'s range, Whole dataset is disabled with the reason', () => {
    expect(scaleView({ ...tiles, legend: { ...tiles.legend, tileRange: null } }).context.datasetRange).toEqual({ why: SCALE_WHY.noDatasetRange })
  })
})

describe('the link after a choice', () => {
  it('a grid keeps what was chosen (this day drops the key); on tiles the server\'s range is the default and drops it too', () => {
    expect(chosenSearch('?layer=grid:a:b', 'grid:a:b', 'dataset')).toBe('?layer=grid:a:b&scale=dataset')
    expect(chosenSearch('?layer=grid:a:b&scale=place', 'grid:a:b', null)).toBe('?layer=grid:a:b')
    expect(chosenSearch('?layer=cmems:a:b&scale=1:2', 'cmems:a:b', 'dataset')).toBe('?layer=cmems:a:b')
    expect(chosenSearch('?layer=cmems:a:b', 'cmems:a:b', '1:2')).toBe('?layer=cmems:a:b&scale=1:2')
  })
})

describe('when the ranges are read', () => {
  it('not before the chooser opens (this day); at open, the place\'s and the dataset\'s, then a view with both', async () => {
    vi.mocked(index.placeRangeFor).mockClear(); vi.mocked(index.datasetRangeFor).mockClear()
    const views: ReturnType<typeof scaleView>[] = []
    const s = scaleState(grid, (v) => views.push(v))
    await flush()
    expect(index.placeRangeFor).not.toHaveBeenCalled()
    s.open()
    await flush(); await flush()
    expect(index.placeRangeFor).toHaveBeenCalledTimes(1)
    expect(index.datasetRangeFor).toHaveBeenCalledTimes(1)
    const last = views.at(-1)!
    expect(last.context.place).toBe('Florida Keys National Marine Sanctuary')
    expect(last.context.datasetRange).toMatchObject({ min: -2, max: 34 })
    s.destroy()
  })
  it('at once when the link names a held mode (the line needs its range)', async () => {
    vi.mocked(index.placeRangeFor).mockClear()
    const s = scaleState({ ...grid, search: '?scale=place' }, () => {})
    await flush(); await flush()
    expect(index.placeRangeFor).toHaveBeenCalledTimes(1)
    s.destroy()
  })
  it('tiles read nothing', async () => {
    vi.mocked(index.scaleLayer).mockClear()
    const s = scaleState(tiles, () => {})
    s.open()
    await flush()
    expect(index.scaleLayer).not.toHaveBeenCalled()
    s.destroy()
  })
})

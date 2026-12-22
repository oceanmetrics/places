import { describe, expect, it } from 'vitest'
import { cellNumber, cellWords, latLonText, shareText, tileCellLines } from './cellReadout'

describe('the words of a clicked cell', () => {
  it('says the value with its unit, the step, the centre and the share inside the place', () => {
    expect(cellWords({ cell: { lat: 24.575, lon: -81.825, weight: 1, value: 25.3149 }, units: '°C', when: '18 Dec 2026' })).toEqual({
      value: '25.31 °C', when: '18 Dec 2026', where: '24.575° N, 81.825° W', share: 'all of this cell is inside the place',
    })
  })

  it('says a boundary cell by the share of it inside the place, which is its weight in the mean', () => {
    expect(shareText(0.6234)).toBe('62 % of this cell is inside the place')
    expect(shareText(0.004)).toBe('under 1 % of this cell is inside the place')
    expect(shareText(0.999)).toBe('100 % of this cell is inside the place')
    expect(shareText(1)).toBe('all of this cell is inside the place')
  })

  it('says a cell with no value at the step as that, and a layer without a unit as the number alone', () => {
    expect(cellWords({ cell: { lat: 0, lon: 0, weight: 0.5, value: null }, units: '°C', when: null }).value).toBe('no data at this step')
    expect(cellWords({ cell: { lat: 0, lon: 0, weight: 0.5, value: Number.NaN }, units: null, when: null }).value).toBe('no data at this step')
    expect(cellWords({ cell: { lat: 0, lon: 0, weight: 1, value: 7 }, units: null, when: null }).value).toBe('7.00')
  })

  it('rounds a value to what its size needs', () => {
    expect([4047.4, 433.26, 25.3149, 0.07251, 0, -1.5].map(cellNumber)).toEqual(['4,047', '433.3', '25.31', '0.0725', '0', '-1.50'])
  })

  it('reads a centre as north or south, east or west, a longitude past 180 back into the usual frame', () => {
    expect(latLonText(-12.5, 190)).toBe('12.5° S, 170° W')
    expect(latLonText(34.125, 120.375)).toBe('34.125° N, 120.375° E')
    expect(latLonText(24.58, -81.8300001)).toBe('24.58° N, 81.83° W')
  })
})

describe('the words of a clicked point of Copernicus Marine\'s tiles', () => {
  it('says the value with the unit, the month and depth drawn, the cell centre and where it comes from', () => {
    expect(tileCellLines({ value: { value: 0.43251, units: 'mmol m-3', lat: 41.25, lon: 19.5 }, units: 'mmol/m³', month: '2026-11', level: 'at 6.44 m depth' })).toEqual([
      '0.433 mmol/m³', 'in Nov 2026 · at 6.44 m depth', '41.25° N, 19.5° E', "the grid cell's value, from Copernicus Marine",
    ])
  })

  it("falls back on the server's unit, and leaves out a level a 2-D field does not have", () => {
    expect(tileCellLines({ value: { value: 25.3149, units: 'degrees_C', lat: -12.5, lon: 190 }, units: null, month: '2025-01', level: '' }).slice(0, 3))
      .toEqual(['25.31 degrees_C', 'in Jan 2025', '12.5° S, 170° W'])
  })

  it('says a point with no value as that (land, or outside the record), still naming the month and depth', () => {
    expect(tileCellLines({ value: null, units: 'mmol/m³', month: '2026-11', level: 'at the surface (0.49 m)' }))
      .toEqual(['No value here', 'in Nov 2026 · at the surface (0.49 m)', 'land, or outside the record'])
  })

  it('a daily layer (a product added from a URL, web 0.10.2) says the day drawn', () => {
    expect(tileCellLines({ value: { value: 15.25, units: 'degrees_C', lat: 36.02, lon: 14.98 }, units: '°C', month: '2021-06-05', level: 'at the surface (0.49 m)' }).slice(0, 2))
      .toEqual(['15.25 °C', 'on 5 Jun 2021 · at the surface (0.49 m)'])
  })

  it('says a server that did not answer, and how to ask again', () => {
    expect(tileCellLines({ value: null, failed: true, units: null, month: null, level: '' })).toEqual(['Copernicus Marine did not answer', 'Click again to ask once more'])
  })
})

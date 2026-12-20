import { describe, expect, it } from 'vitest'
import { cellNumber, cellWords, latLonText, shareText } from './cellReadout'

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

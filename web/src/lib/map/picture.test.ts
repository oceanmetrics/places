import { describe, expect, it } from 'vitest'
import { pictureCredit, pictureName, plainText, wrapText } from './picture'

describe('the picture\'s credit line (row 12)', () => {
  it('the text of a credit written as HTML', () => {
    expect(plainText('<a href="https://x">NOAA</a> &amp; <em>CARTO</em>&nbsp;© OSM')).toBe('NOAA & CARTO © OSM')
    // regression: the basemap's "&copy;" reached the picture as it was written
    expect(plainText('&copy; OpenStreetMap &#169; CARTO &#xA9; x &amp;lt; &bogus;')).toBe('© OpenStreetMap © CARTO © x &lt; &bogus;')
  })

  it('the place, the layer, every credit once, and where it was made', () => {
    expect(pictureCredit({ title: 'Florida Keys', layer: 'NOAA Coral Reef Watch', credits: ['<a>NOAA ONMS</a>', '', '© CARTO', 'NOAA ONMS'], url: 'https://oceanmetrics.io/places/p/ONMS:FKNMS/', date: '2026-12-20' }))
      .toBe('Florida Keys — NOAA Coral Reef Watch — Credits: NOAA ONMS · © CARTO — Made with Ocean Metrics Places, https://oceanmetrics.io/places/p/ONMS:FKNMS/ (2026-12-20)')
    expect(pictureCredit({ credits: [] })).toBe('')
  })

  it('wraps words to the width, a long word on its own line', () => {
    const w = (s: string) => s.length
    expect(wrapText('one two three four', 9, w)).toEqual(['one two', 'three', 'four'])
    expect(wrapText('averyveryverylongword x', 5, w)).toEqual(['averyveryverylongword', 'x'])
    expect(wrapText('', 5, w)).toEqual([])
  })

  it('names the file by the place and the day', () => {
    expect(pictureName('ONMS:FKNMS', '2026-12-20')).toBe('ONMS_FKNMS_map_2026-12-20.png')
    expect(pictureName(null, '2026-12-20')).toBe('map_2026-12-20.png')
  })
})

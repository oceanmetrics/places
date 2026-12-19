// which place pages the screenshot script opens (scripts/shoot-lib.mjs; scripts/shoot.mjs drives the browser)
import { describe, expect, it } from 'vitest'
import { PLACES, shotPlaces } from '../../scripts/shoot-lib.mjs'
import { isSanctuaryId } from './sanctuaries.mjs'

describe('the places the screenshot script shoots', () => {
  it('shoots both sanctuaries by default, Channel Islands with the layer under the map and the species filters', () => {
    expect(shotPlaces('')).toBe(PLACES)
    expect(PLACES.map((p) => [p.id, p.query, !!p.filtered])).toEqual([
      ['NMS:CINMS', '?layer=grid:jplMURSST41mday:sst&t=2024-07', true], ['NMS:FGBNMS', '', false],
    ])
    for (const p of PLACES) expect(isSanctuaryId(p.id), p.id).toBe(true)
  })

  it('--only takes either id form of a sanctuary and shoots the page of the id as given', () => {
    expect(shotPlaces('NMS:CINMS').map((p) => p.id)).toEqual(['NMS:CINMS'])
    const [onms] = shotPlaces('ONMS:CINMS')
    expect(onms).toEqual({ id: 'ONMS:CINMS', query: '?layer=grid:jplMURSST41mday:sst&t=2024-07', filtered: true })
    expect(shotPlaces('ONMS:FGBNMS').map((p) => p.id)).toEqual(['ONMS:FGBNMS'])
  })

  it('--only home, or a place that is not one of the two, shoots no place page', () => {
    expect(shotPlaces('home')).toEqual([])
    expect(shotPlaces('MRGID:8371')).toEqual([])
  })
})

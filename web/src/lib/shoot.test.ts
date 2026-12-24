// which place pages the screenshot script opens (scripts/shoot-lib.mjs; scripts/shoot.mjs drives the browser)
import { describe, expect, it } from 'vitest'
import { PLACES, shotPlaces } from '../../scripts/shoot-lib.mjs'
import { isSanctuaryId } from './sanctuaries.mjs'

describe('the places the screenshot script shoots', () => {
  it('shoots both sanctuaries by default, Channel Islands with the layer under the map and the species filters', () => {
    expect(shotPlaces('')).toBe(PLACES)
    expect(PLACES.map((p) => [p.id, p.query, !!p.filtered])).toEqual([
      ['ONMS:CINMS', '?layer=grid:jplMURSST41mday:sst&t=2024-07', true], ['ONMS:FGBNMS', '', false],
    ])
    for (const p of PLACES) expect(isSanctuaryId(p.id), p.id).toBe(true)
  })

  it('--only takes either id form of a sanctuary and shoots the page of the id as given', () => {
    expect(shotPlaces('ONMS:CINMS').map((p) => p.id)).toEqual(['ONMS:CINMS'])
    const [old] = shotPlaces('NMS:CINMS')   // the old link: its own page while published, the redirect after the cut
    expect(old).toEqual({ id: 'NMS:CINMS', query: '?layer=grid:jplMURSST41mday:sst&t=2024-07', filtered: true })
    expect(shotPlaces('NMS:FGBNMS').map((p) => p.id)).toEqual(['NMS:FGBNMS'])
  })

  it('--only home, or a place that is not one of the two, shoots no place page', () => {
    expect(shotPlaces('home')).toEqual([])
    expect(shotPlaces('MRGID:8371')).toEqual([])
  })
})

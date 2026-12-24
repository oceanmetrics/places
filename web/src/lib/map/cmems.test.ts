// what the Copernicus Marine part of the control has of its own (the rest of its rules and their tests are
// `@oceanmetrics/map/cmems`' since map 0.7.0, cmemsControl.ts): the query's depth, the credit line and the note
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CARRIED } from '../grammar'
import { CMEMS_NOTE, cmemsCreditLine, depthOf, LEVEL_PARAM, parseDepth, withDepth } from './cmems'

const P = 'GLOBAL_MULTIYEAR_PHY_001_030'
const SO = 'cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so'

describe('the depth', () => {
  it('reads `lvl=` from the query, metres down (the package\'s `parseDepth`); `depth=` is another thing', () => {
    expect(LEVEL_PARAM).toBe('lvl')
    expect(parseDepth('47.37')).toBe(47.37)
    expect(depthOf('?layer=x&lvl=500')).toBe(500)
    expect(depthOf('?layer=x&depth=500')).toBeNull()
  })
  it('writes `lvl=` into the query and keeps the rest readable; null drops it', () => {
    expect(withDepth(`?layer=${SO}&t=2024-07`, 47.37)).toBe(`?layer=${SO}&t=2024-07&lvl=47.37`)
    expect(withDepth(`?layer=${SO}&lvl=47.37`, null)).toBe(`?layer=${SO}`)
    expect(withDepth('?lvl=1', null)).toBe('')
  })
  it('names the level `lvl` wherever it is read or carried: grammar.ts carries it, PlacesMap.svelte reads it (a literal there, so the chunk stays lazy)', () => {
    expect(CARRIED).toContain(LEVEL_PARAM)
    const map = readFileSync(new URL('../PlacesMap.svelte', import.meta.url), 'utf8')
    expect(map).toContain(`.get('${LEVEL_PARAM}')`)
    expect(map).not.toContain(".get('depth')")
  })
})

describe('the words', () => {
  const phy = { id: P, title: 'Global Ocean Physics Reanalysis', doi: '10.48670/moi-00021' }
  it('credits Copernicus Marine Service, the product and its DOI', () => {
    expect(cmemsCreditLine(phy)).toBe("E.U. Copernicus Marine Service Information; Global Ocean Physics Reanalysis; https://doi.org/10.48670/moi-00021; tiles from Copernicus Marine's WMTS")
  })
  it('a product with no DOI is credited by its id', () => {
    expect(cmemsCreditLine({ id: 'SYNTH_MULTIYEAR_PHY_999_001', title: 'Synthetic Physics', doi: '' })).toContain('product SYNTH_MULTIYEAR_PHY_999_001')
  })
  it('says plainly that the tiles are not cut to the place and are in Copernicus Marine\'s own colours', () => {
    expect(CMEMS_NOTE).toMatch(/not cut to the place/)
    expect(CMEMS_NOTE).toMatch(/its own colours/)
    expect(CMEMS_NOTE).toMatch(/computed in your browser/)
  })
})

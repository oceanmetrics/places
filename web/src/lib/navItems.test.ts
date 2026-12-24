import { describe, expect, it } from 'vitest'
import { DEFAULT_ITEMS } from '@oceanmetrics/nav'
import { CHANGES_HREF, FEEDBACK_HREF, navItems } from './navItems'

describe('the shared bar of this site (PLC-09, PLC-10)', () => {
  it('"What changed" is the alerts page, as in the Dashboards app; Feedback is an issue on this repo', () => {
    expect(CHANGES_HREF).toBe('https://oceanmetrics.io/alerts/')
    expect(FEEDBACK_HREF).toBe('https://github.com/oceanmetrics/places/issues/new')
  })

  it('on a Place page the Atlas door opens the atlas on the place; every other door is the bar\'s own', () => {
    const items = JSON.parse(navItems({ id: 'ONMS:FKNMS', name: 'Florida Keys', bbox: [-83.1, 24.2, -80.1, 25.8] })!)
    const atlas = items.find((i: { id: string }) => i.id === 'atlas')
    expect(atlas.href).toMatch(/\?map=-81\.6,25,7\.64#pl=p\.ONMS%253AFKNMS\.Florida%2520Keys$/)
    expect(items.filter((i: { id: string }) => i.id !== 'atlas')).toEqual(DEFAULT_ITEMS.filter((i) => i.id !== 'atlas'))
    expect(navItems(null)).toBeUndefined()
  })

  it('a place the atlas cannot draw (a FAO high seas area) opens the atlas on its box, with no place it would not find', () => {
    const items = JSON.parse(navItems({ id: 'FAOHS:47', name: 'High seas, Atlantic, Southeast (FAO 47)', bbox: [-20, -50, 30, -6], drawn: false })!)
    const atlas = items.find((i: { id: string }) => i.id === 'atlas')
    expect(atlas.href).toMatch(/\?map=5,-28,\d/)
    expect(atlas.href).not.toContain('#pl=')
  })
})


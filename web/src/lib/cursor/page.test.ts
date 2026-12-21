import { describe, expect, it } from 'vitest'
import { cursorAt, shownCursor } from '../cursor'
import { page } from './page.svelte'

describe('the page\'s cursor state', () => {
  it('the time bar\'s other date is the shown date when that is not the map\'s own', () => {
    const y2016 = cursorAt('2016-01-01', 'year')
    page.hover = null; page.local = null
    expect(page.other('2024-07')).toBeNull()
    page.local = { c: y2016, under: '2024-07' }
    expect(page.other('2024-07')).toEqual(y2016)
    expect(page.other('2024-08')).toBeNull()
    page.hover = cursorAt('2010-01-01', 'year')
    expect(page.other('2024-08')).toEqual(cursorAt('2010-01-01', 'year'))
    for (const t of ['2024-07', '2024-08', null]) expect(page.other(t) ?? shownCursor(null, null, t)).toEqual(shownCursor(page.hover, page.local, t))
    page.hover = null; page.local = null
  })
})

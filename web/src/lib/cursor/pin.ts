// a pin from a chart of the place page: the map's date when the chart's grain is the layer's (the map moves, and with it
// every chart), else this page's own pin (cursor.ts `pinTo`); null unpins the page's pin (the map keeps its date)
import { pinTo, sayAt as said, tFromCursor, type Cursor } from '../cursor'
import { buildSearch } from '../grammar'
import { loc, navigate } from '../router.svelte'
import { page } from './page.svelte'

export function pinDate(c: Cursor | null, t: string | null, layerGrain: 'month' | 'day' | null) {
  if (!c) { page.local = null; return }
  if (pinTo(c, layerGrain) === 'page') { page.local = { c, under: t }; return }
  page.local = null
  navigate(loc.path + buildSearch({ t: tFromCursor(c) }, loc.search) + location.hash, { replace: true })
}

/** a chart's value text at the date shown (cursor.ts `sayAt`), with where the date comes from */
export const sayAt = (shown: Cursor | null, words: string, t: string | null) =>
  said(shown, words, page.hover ? 'pointer' : page.local && page.local.under === t ? 'page' : 'map')

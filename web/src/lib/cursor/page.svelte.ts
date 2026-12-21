// the place page's one time cursor while the page is shown: the date under the pointer or the keys (`hover`) and a pin made
// on this page (`local`, kept with the map's date it was made under). read and written by the time bar and by the cursor's
// chunk (this folder), never by the first load; the rules are ../cursor.ts.
import type { Cursor } from '../cursor'

class PageCursor {
  /** the period under the pointer or the keys on any chart of the page */
  hover = $state.raw<Cursor | null>(null)
  /** a date pinned on a chart whose grain is not the map layer's (cursor.ts `pinTo`), with the map's date it was pinned under */
  local = $state.raw<{ c: Cursor; under: string | null } | null>(null)
  /** the date the charts show that is not the map's own (the time bar draws the map's): cursor.ts `shownCursor` without the map's date */
  other(t: string | null): Cursor | null { return this.hover ?? (this.local && this.local.under === t ? this.local.c : null) }
}

/** the page's cursor */
export const page = new PageCursor()

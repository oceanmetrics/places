// the shared bar's settings for this site (audit PLC-09, PLC-10): "What changed" goes to the alerts page, as in the other
// apps; on a Place page the Atlas door opens the atlas on the place (its box and the place by reference, layers.ts
// `atlasHref`). the bar's own defaults (`@oceanmetrics/nav` DEFAULT_ITEMS) are kept, only that door's href changes.
import { DEFAULT_ITEMS } from '@oceanmetrics/nav'
import { REPO_URL } from './helpers'
import { atlasHref } from './layers'

/** the change feed, the href of the bar's "What changed" (the Dashboards app sets the same) */
export const CHANGES_HREF = 'https://oceanmetrics.io/alerts/'
/** the site's Feedback link in the bar's second row, as the Dashboards app has one (a GitHub issue) */
export const FEEDBACK_HREF = `${REPO_URL}/issues/new`

/**
 * the bar's `items` attribute: none (the defaults) with no place shown, else the defaults with the Atlas door on the place;
 * a place the atlas cannot draw (`drawn` false: a derived layer, its boundary internal) opens the atlas on its box alone,
 * not on a place it would not find
 */
export function navItems(place: { id: string; name: string; bbox: readonly number[] | null; drawn?: boolean } | null): string | undefined {
  if (!place) return undefined
  const href = (app: string) => (place.drawn === false ? atlasHref(null, '', '', app, place.bbox) : atlasHref(null, place.id, place.name, app, place.bbox))
  return JSON.stringify(DEFAULT_ITEMS.map((i) => (i.id === 'atlas' ? { ...i, href: href(i.href) } : i)))
}


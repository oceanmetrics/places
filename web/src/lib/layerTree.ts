// the layer list by publisher and its filter, from the place picker's rules (`@oceanmetrics/places-ui` 0.2.0, audit PLT-01:
// one tree in every app). a lazy chunk, fetched beside the manifest (data.svelte.ts `loadTree`): the picker's rules carry
// its theme tables, about 1.5 kB gzip that the first load has no room for (README "Size budget", line `places-ui`).
import type { Layer } from '@oceanmetrics/places'
import { authorityGroups, collectionOf, filterChooser } from '@oceanmetrics/places-ui'

/** one heading of the layer list: its words, the authority code (or "Other", for an anchor) and its layers */
export interface LayerGroup { label: string; authority: string; layers: Layer[] }

/**
 * the layers by publisher, as the place picker lists collections (`authorityGroups`): the heading is the publisher's name
 * when more than half of its layers share their source link's title ("Marine Regions (VLIZ)"), else the authority code;
 * headings A-Z, the layers with no authority last under "Other", titles (with their status) A-Z in each. `q` keeps the
 * layers whose title, slug, kind of place or heading holds every word of it, in any order, accents and case ignored
 * (`filterChooser`).
 */
export function layerGroups(layers: readonly Layer[], q = ''): LayerGroup[] {
  const bySlug = new Map(layers.map((l) => [l.slug, l]))
  return filterChooser(authorityGroups(layers.map(collectionOf)), q).map((g) => ({
    label: g.label, authority: g.collections[0].authority ?? 'Other', layers: g.collections.map((c) => bySlug.get(c.slug)!),
  }))
}

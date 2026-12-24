// the bar's place suggestions on this site (`@oceanmetrics/nav/suggest`, nav 0.5.0): App.svelte imports this module and the
// package's entry together, lazily, so neither is in the first load (the entry is at its budget; its own size line, `suggest`).
// it imports nothing of the first load's own modules: a module both reach is split out of the entry into a chunk of its own,
// which gzips worse (+1.7 kB on 2026-12-22), so the page's link (`hrefOf`) is handed in
import { attachSuggest, type NavSuggestion } from '@oceanmetrics/nav/suggest'

export { attachSuggest }

/** the most places the bar's field suggests (the home page's own search lists more, with its layer filter) */
export const NAV_SUGGEST_MAX = 8

/**
 * the bar's place suggestions (`@oceanmetrics/nav/suggest`, nav 0.5.0) from this site's own search hits: the name, then its
 * layer and id ("NOAA National Marine Sanctuaries · ONMS:FKNMS"), and the place's page on this site (`hrefOf`: App.svelte's
 * `placeHref`; the bar's pick is routed in-app there); a hit seen twice (one place in two layers) is listed once, by its first row
 */
export function navSuggestions(hits: readonly { place_id: string; name: string; collection: string }[], layerTitle: (collection: string) => string,
  hrefOf: (placeId: string) => string, max = NAV_SUGGEST_MAX): NavSuggestion[] {
  const seen = new Set<string>(), out: NavSuggestion[] = []
  for (const h of hits) {
    if (out.length >= max) break
    if (seen.has(h.place_id)) continue
    seen.add(h.place_id)
    out.push({ label: h.name || h.place_id, detail: `${layerTitle(h.collection)} · ${h.place_id}`, href: hrefOf(h.place_id) })
  }
  return out
}

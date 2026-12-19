// old links keep working. a link written before the gazetteer's sanctuaries moved from `places` / NMS:<CODE> to
// `noaa_sanctuaries` / ONMS:<CODE> opens the same place or layer, and the address bar takes the canonical url without a
// history entry (so Back does not bounce). the alias is @oceanmetrics/places' (0.6.0): nothing here knows a slug or a
// prefix, and nothing here decides when an old id stops being its own page. the gazetteer does:
//   a place   the page asks for the canonical place first (`readAliased`): an old id is an alias from the day its
//             canonical place is published, even while the old row is still in the index (that row is the same
//             sanctuary with no indicators of its own once the catalog has switched). with no canonical place to
//             read, the client reads the old id as given; the page follows the row that was read (`movedPlace`)
//   a layer   the client's layer functions take a slug as it is, so a slug from a url is read as the manifest lists it
//             now (`currentSlug`): as given while the manifest lists it, else its canonical slug
// the links of this app that carry a place id or a layer slug: /p/<id>, /l/<slug>, and the home page's ?place=<id> and
// ?layers=<slug…>. (`layer=` is the grid under the map and names an ERDDAP dataset; no `coll=` is read here.)
import { canonicalColl, canonicalPlaceId } from '@oceanmetrics/places/alias'
import type { LayerSel } from './grammar'
import { APP_BASE } from './helpers'

/**
 * the id the address should carry in place of `asked`: the id of the row the client read, when that row is the
 * canonical form of the id asked for (NMS:FKNMS asked, ONMS:FKNMS read). null = the address stays: nothing read, the
 * id as asked, or another place. one way only: a canonical id never moves to an old one.
 */
export const movedPlace = (asked: string, read: string | null | undefined): string | null =>
  read != null && read !== asked && canonicalPlaceId(asked) === read ? read : null

/**
 * the place of a link, read through `read`: the canonical place when the id asked is an old one and the gazetteer
 * holds its canonical place (`idOf` names the place a read returned), else the id as asked. a canonical read that
 * fails or returns another place falls back to the id as asked, so a link never breaks on the alias. an id that is
 * its own canonical form is read once.
 */
export async function readAliased<R>(asked: string, read: (id: string) => Promise<R>, idOf: (r: R) => string | null | undefined): Promise<R> {
  const want = canonicalPlaceId(asked)
  if (want !== asked) {
    try {
      const r = await read(want)
      if (idOf(r) === want) return r
    } catch { /* the id as asked is read below */ }
  }
  return read(asked)
}

/**
 * a layer slug from a link as the manifest lists it now: as given while the manifest lists it (or is not read yet:
 * `listed` null), else its canonical slug when the manifest lists that one. a slug the manifest knows under neither
 * name stays as given, for the page to say it is unknown.
 */
export function currentSlug(slug: string, listed: ReadonlySet<string> | null): string {
  const now = canonicalColl(slug)
  return now !== slug && listed && !listed.has(slug) && listed.has(now) ? now : slug
}

/**
 * the `layers=` selection with every slug as the manifest lists it now (`currentSlug`), its colour, opacity and width
 * kept. a slug that moves onto one already in the list is dropped (the first stays). the same array when nothing moved.
 */
export function currentLayers(sel: LayerSel[], listed: ReadonlySet<string> | null): LayerSel[] {
  if (sel.every((s) => currentSlug(s.slug, listed) === s.slug)) return sel
  const out: LayerSel[] = []
  for (const s of sel) {
    const slug = currentSlug(s.slug, listed)
    if (!out.some((o) => o.slug === slug)) out.push({ ...s, slug })
  }
  return out
}

/** the same page at another in-app path (`placePath(id)`, `layerPath(slug)`): the trailing slash, query and hash kept */
export const movedUrl = (path: string, at: { pathname: string; search: string; hash: string }, appBase = APP_BASE): string =>
  appBase + path + (at.pathname.endsWith('/') ? '/' : '') + at.search + at.hash

// what was read for an old link goes with the address to the page that opens under the canonical one, so a place (a
// sanctuary's row group is up to 1.75 MB) is not read twice. one slot, taken once.
let handed: { key: string; value: unknown } | null = null
export function handOver(key: string, value: unknown): void { handed = { key, value } }
export function takeOver<T>(key: string): T | null {
  const h = handed
  handed = null
  return h && h.key === key ? (h.value as T) : null
}

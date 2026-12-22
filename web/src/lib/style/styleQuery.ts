// the layers' styles of a page, from its query: `ovs=` (the Atlas's own key and value, `@oceanmetrics/places/style`'s
// grammar) and an old link's `layers=slug:colour:opacity:width` fields, read as a style (web 0.10.0). the lazy style
// chunk's own rules: the map (style/draw.ts) and the control (style/index.ts) both read a page's styles here, so they
// cannot draw one thing and show another. every rule of how a style looks is the package's.
//   colour  -> the style's one colour
//   width   -> the nearest outline step (thin is the layer's own width, medium 2.5 px, thick 4 px; a tie takes the thinner)
//   opacity -> nothing: the fill steps take its place
// a layer `ovs=` styles keeps that style (the old fields are not read for it). an old slug of `ovs=` (`places`) is read
// as the manifest lists it now, its places' ids too (oldLinks.ts, `@oceanmetrics/places/alias`).
import type { Layer } from '@oceanmetrics/places'
import { canonicalPlaceId } from '@oceanmetrics/places/alias'
import { canStyle, cleanStyle, formatStyles, lookOf, OUTLINE_WIDTHS, parseStyles, type PlaceLook, type PlaceStyle, type PlaceStyles, type WidthStep } from '@oceanmetrics/places/style'
import type { LayerSel } from '../grammar'
import { drawable } from '../helpers'
import { currentSlug } from '../oldLinks'

/** the outline step nearest a width in px: thin is the layer's own width (`thin`), then `OUTLINE_WIDTHS`; a tie takes the thinner */
export function nearestWidth(px: number, thin = 1): WidthStep {
  const steps: [WidthStep, number][] = [[1, thin], [2, OUTLINE_WIDTHS[2]], [3, OUTLINE_WIDTHS[3]]]
  let best = steps[0]
  for (const s of steps) if (Math.abs(px - s[1]) < Math.abs(px - best[1])) best = s
  return best[0]
}

/** an old link's fields as a style: the colour, the width as its nearest step; the opacity is dropped. null: nothing left */
export function legacyStyle(sel: Pick<LayerSel, 'colour' | 'width'>, thin = 1): PlaceStyle | null {
  return cleanStyle({
    ...(sel.colour ? { color: sel.colour } : {}),
    ...(sel.width != null ? { width: nearestWidth(sel.width, thin) } : {}),
  })
}

/** whether a selection carries an old link's fields (`layers=a:ff0000::2`) */
export const hasLegacy = (sel: readonly LayerSel[]): boolean => sel.some((s) => !!s.colour || s.opacity != null || s.width != null)

/** a style of an old slug with its places' ids as the gazetteer has them now */
function canonicalStyle(st: PlaceStyle): PlaceStyle {
  if (!st.places) return st
  const places: Record<string, string> = {}
  for (const [id, c] of Object.entries(st.places)) places[canonicalPlaceId(id)] = c
  return { ...st, places }
}

/**
 * the styles a page draws: `value` (`ovs=`) by the slugs the manifest lists now (a canonical slug's own entry wins over
 * its old one's), then each selected layer's old-link fields where `value` says nothing of that layer. a layer that takes
 * no style (raster) is given none from the old fields. `undefined` when no layer has a style.
 */
export function stylesFrom(value: string | null, sel: readonly LayerSel[], layers: readonly Layer[]): PlaceStyles | undefined {
  const listed = layers.length ? new Set(layers.map((l) => l.slug)) : null
  const out: Record<string, PlaceStyle> = {}
  const parsed = parseStyles(value) ?? {}
  for (const [slug, st] of Object.entries(parsed)) {
    const now = currentSlug(slug, listed)
    if (now === slug) out[slug] = st
    else if (!Object.hasOwn(parsed, now)) out[now] = canonicalStyle(st)
  }
  for (const s of sel) {
    if (Object.hasOwn(out, s.slug) || (!s.colour && s.width == null)) continue
    const l = layers.find((x) => x.slug === s.slug)
    if (l && !canStyle(l)) continue
    const st = legacyStyle(s, l ? lookOf(l).lineWidth : 1)
    if (st) out[s.slug] = st
  }
  return Object.keys(out).length ? out : undefined
}

/** what an old link's address becomes: `layers=` slugs only, the colour and width in `ovs=` (`stylesFrom`) */
export function migrate(value: string | null, sel: readonly LayerSel[], layers: readonly Layer[]): { layers: LayerSel[]; ovs: string | null } {
  return { layers: sel.map((s) => ({ slug: s.slug, colour: null, opacity: null, width: null })), ovs: formatStyles(stylesFrom(value, sel, layers)) }
}

/** whether a layer draws a fill, so its style offers the fill steps: the client's draw kinds (`kindsFor` of
 * `@oceanmetrics/places`, not exported): a point or line geometry draws none, a polygon or a mixed one does */
export const hasFill = (layer: Pick<Layer, 'geom_type'>): boolean => !/point|line/i.test(layer.geom_type ?? '')

/** a drawn layer as the style rules take it: its slug, its number of places and its published look */
export interface DrawnLook extends PlaceLook { slug: string; n: number | null }

/**
 * the layers a style colours, in the link's order (first on top), each once: listed, drawn (a derived layer whose `via`
 * layer is missing is not) and not raster. a layer's position here is its draw position, which picks its default colour
 * (`resolveStyle`: the first keeps its published colours, the next take the palette's in turn), as in the Atlas.
 */
export function drawnLooks(sel: readonly { slug: string }[], layers: readonly Layer[]): DrawnLook[] {
  const out: DrawnLook[] = []
  for (const s of sel) {
    const l = layers.find((x) => x.slug === s.slug)
    if (!l || !canStyle(l) || !drawable(l, layers as Layer[]) || out.some((o) => o.slug === l.slug)) continue
    out.push({ slug: l.slug, n: l.n ?? null, ...lookOf(l) })
  }
  return out
}

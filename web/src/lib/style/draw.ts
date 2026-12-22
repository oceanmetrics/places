// what the map draws a layer's places with (web 0.10.0): every layer of every page goes through the shared style, so a
// layer looks the same here and in the Atlas (a faint fill; the first layer in its published colours, the next in the
// palette's). PlacesMap.svelte has it from the style chunk (style/index.ts), loaded beside the map; the rules are
// `@oceanmetrics/places/style`'s, and the map hands `addLayer` the options they make.
import type { AddLayerOptions, Layer } from '@oceanmetrics/places'
import { layerOptions, rampColorsFor, rampPlaceColors, rampTargets, styleOf, type PlaceStyles, type RampColors, type StyleRamp } from '@oceanmetrics/places/style'
import type { LayerSel } from '../grammar'
import { placesOf } from './placeRows'
import { drawnLooks, stylesFrom, type DrawnLook } from './styleQuery'

export type { RampColors }

/** a page's styles and the layers they colour, for one draw of the map */
export interface StylePlan { styles: PlaceStyles | undefined; drawn: DrawnLook[] }

/** the plan of a page: `value` is its `ovs=` (old-link fields of `sel` read in, `stylesFrom`) */
export const planOf = (value: string | null, sel: readonly LayerSel[], layers: readonly Layer[]): StylePlan =>
  ({ styles: stylesFrom(value, sel, layers), drawn: drawnLooks(sel, layers) })

/** the `addLayer` options of `slug` (its ramp's colours once `made` holds them); null for a layer that takes no style */
export function optionsOf(plan: StylePlan, slug: string, made: RampColors): AddLayerOptions | null {
  const r = styleOf(plan.drawn, plan.styles, slug)
  return r ? layerOptions(r, rampColorsFor(r, made, slug)) : null
}

/** the ramps whose colours are still to make (a ramp, none made for it, not too large) */
export const rampsToMake = (plan: StylePlan, made: RampColors): { slug: string; ramp: StyleRamp }[] => rampTargets(plan.drawn, plan.styles, made)

/** each place's colour along `ramp`, from the layer's places (`placesOf`); null for a layer too large */
export const rampColours = (slug: string, ramp: StyleRamp, base: string): Promise<Map<string, string> | null> =>
  placesOf(slug, base).then((rows) => rampPlaceColors(ramp, rows))

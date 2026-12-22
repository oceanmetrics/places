<script lang="ts">
  // the swatch of a layer on the map, the button that opens its style control (web 0.10.0, the Atlas's row swatch): the
  // style's colour or its ramp's gradient, a mark when single places have their own colour, and the style in words as its
  // name. a raster layer has no style (its publisher's tiles): its swatch says so. a lazy chunk (lib/style/).
  import type { Layer } from '@oceanmetrics/places'
  import { RASTER_REFUSAL, STYLE_WORDS, styleOf, styleWords, swatchBackground } from '@oceanmetrics/places/style'
  import type { LayerSel } from '../grammar'
  import { defaultColour } from '../helpers'
  import { drawnLooks, stylesFrom } from './styleQuery'

  interface Props {
    slug: string
    label: string
    /** the page's `ovs=` */
    value: string | null
    selected: LayerSel[]
    layers: Layer[]
    open: boolean
    /** the id of the panel the button opens */
    controls: string
    ontoggle: () => void
  }
  let { slug, label, value, selected, layers, open, controls, ontoggle }: Props = $props()

  const layer = $derived(layers.find((l) => l.slug === slug))
  const r = $derived(styleOf(drawnLooks(selected, layers), stylesFrom(value, selected, layers), slug))
  const name = $derived(r ? `${STYLE_WORDS.title(label)}: ${styleWords(r)}. Change style` : '')
</script>

{#if r}
  <button type="button" class="style-btn" aria-expanded={open} aria-controls={controls} aria-label={name} title={name} onclick={ontoggle}>
    <span class="swatch" style:background={swatchBackground(r)} aria-hidden="true"></span>
    {#if Object.keys(r.places).length}<span class="mark" aria-hidden="true"></span>{/if}
  </button>
{:else if layer?.kind === 'raster'}
  <span class="sw raster" title={RASTER_REFUSAL}></span>
{:else}
  <span class="sw" style:background={defaultColour(layer)}></span>
{/if}

<style>
  .style-btn { position: relative; flex: none; display: inline-grid; place-items: center; width: 30px; height: 24px; padding: 0; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--bg); cursor: pointer; }
  .style-btn:hover, .style-btn[aria-expanded='true'] { border-color: var(--brand-text); background: var(--bg-tint); }
  .swatch { width: 20px; height: 14px; border-radius: 3px; box-shadow: inset 0 0 0 1px rgb(0 0 0 / 0.2); }
  /* single places in their own colour: a dot in the corner (never the only sign: the button's name says how many) */
  .mark { position: absolute; top: -3px; right: -3px; width: 8px; height: 8px; border-radius: 50%; background: var(--text); box-shadow: 0 0 0 2px var(--bg-card); }
  .sw { width: 12px; height: 12px; border-radius: 3px; flex: none; border: 1px solid var(--border); }
  .sw.raster { width: 26px; height: 18px; background: repeating-linear-gradient(45deg, var(--text-muted) 0 2px, transparent 2px 4px); }
</style>

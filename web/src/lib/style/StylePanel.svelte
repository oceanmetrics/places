<script lang="ts">
  // the style control of one layer on the map (web 0.10.0): the Atlas's style popover with the same choices and words
  // (`@oceanmetrics/places/style`'s STYLE_WORDS), opened under the layer's row. one colour (the palette's swatches or a
  // colour of one's own), from a ramp (refused, with the reason, for a layer too large), single places in their own colour
  // (a search, at most MAX_PLACE_COLORS), the outline and the fill. every rule is the package's; this file only wires them,
  // and each gesture is one write of `ovs=` (`onchange`). a lazy chunk (lib/style/).
  import { untrack } from 'svelte'
  import type { Layer } from '@oceanmetrics/places'
  import {
    defaultColorAt, FILL_WORDS, formatStyles, MAX_PLACE_COLORS, nextPlaceColor, paletteSwatches, placeCapWords, placeMatches, RAMP_LABEL,
    rampRefusal, STYLE_RAMPS, STYLE_WORDS, styleOf, swatchBackground, WIDTH_WORDS, withColor, withFill, withMode, withPlaceColor, withRamp,
    withStyle, withWidth, type FillStep, type PlaceStyle, type WidthStep,
  } from '@oceanmetrics/places/style'
  import type { LayerSel } from '../grammar'
  import { BASE } from '../data.svelte'
  import { placesOf, type PlaceRow } from './placeRows'
  import { drawnLooks, hasFill, stylesFrom } from './styleQuery'

  interface Props {
    slug: string
    label: string
    /** the page's `ovs=` */
    value: string | null
    selected: LayerSel[]
    layers: Layer[]
    /** the panel's id (the button's `aria-controls`) */
    id: string
    /** the next `ovs=` (null: no layer has a style of its own) */
    onchange: (value: string | null) => void
  }
  let { slug, label, value, selected, layers, id, onchange }: Props = $props()

  const layer = $derived(layers.find((l) => l.slug === slug))
  const drawn = $derived(drawnLooks(selected, layers))
  const index = $derived(drawn.findIndex((d) => d.slug === slug))
  const styles = $derived(stylesFrom(value, selected, layers))
  const style = $derived<PlaceStyle | undefined>(styles && Object.hasOwn(styles, slug) ? styles[slug] : undefined)
  const resolved = $derived(styleOf(drawn, styles, slug))
  const set = (next: PlaceStyle | null) => onchange(formatStyles(withStyle(styles, slug, next)))

  const refusal = $derived(rampRefusal(layer?.n ?? null))
  const swatches = paletteSwatches()
  const defaultColor = $derived(defaultColorAt(index) ?? drawn[index]?.lineColor ?? '#000000')
  const custom = $derived(resolved?.mode === 'one' && style?.color ? style.color : null)
  const fills = $derived(!!layer && hasFill(layer))

  // the layer's places: read on open (names for the coloured places and the search)
  let rows = $state.raw<readonly PlaceRow[] | null>(null)
  let rowsError = $state(false)
  $effect(() => {
    const s = slug
    untrack(() => {
      rows = null
      rowsError = false
      placesOf(s, BASE).then((r) => { if (s === slug) rows = r }, () => { if (s === slug) rowsError = true })
    })
  })
  const nameOf = (pid: string) => rows?.find((r) => r.id === pid)?.name || pid

  let q = $state('')
  let refused = $state<string | null>(null)
  const own = $derived(Object.entries(resolved?.places ?? {}))
  const atCap = $derived(own.length >= MAX_PLACE_COLORS)
  const matches = $derived(rows && !atCap ? placeMatches(rows, q, style) : [])

  function setPlace(pid: string, color: string | null) {
    const out = withPlaceColor(style, pid, color)
    refused = out.refused
    if (!out.refused) set(out.style)
  }
  function addPlace(pid: string) {
    setPlace(pid, nextPlaceColor(style))
    q = ''
  }
  const pick = (v: string) => (v === 'default' ? null : v)
  const WIDTHS: WidthStep[] = [1, 2, 3]
  const FILLS: FillStep[] = [0, 1, 2]
</script>

{#if resolved}
  <div class="ovstyle" {id} role="group" aria-labelledby="{id}-title" data-testid="layer-style">
    <p class="title" id="{id}-title">{STYLE_WORDS.title(label)}</p>

    <fieldset>
      <legend>{STYLE_WORDS.colour}</legend>
      <label class="radio">
        <input type="radio" name="{id}-mode" value="one" checked={resolved.mode === 'one'} onchange={() => set(withMode(style, 'one'))} />
        {STYLE_WORDS.one}
      </label>
      <label class="radio" class:disabled={!!refusal}>
        <input type="radio" name="{id}-mode" value="ramp" checked={resolved.mode === 'ramp'} disabled={!!refusal}
          aria-describedby={refusal ? `${id}-refusal` : undefined} onchange={() => set(withMode(style, 'ramp'))} />
        {STYLE_WORDS.ramp}
      </label>
      {#if refusal}<p class="note" id="{id}-refusal">{refusal}</p>{/if}
    </fieldset>

    {#if resolved.mode === 'one'}
      <fieldset class="swatches">
        <legend class="sr">{STYLE_WORDS.everyPlace}</legend>
        {#each swatches as s (s.color)}
          <label class="sw" title={s.name}>
            <input type="radio" class="sr" name="{id}-color" value={s.color} checked={style?.color === s.color} aria-label={s.name}
              onchange={(e) => set(withColor(style, e.currentTarget.value))} />
            <span class="chip" style:background={s.color}></span>
          </label>
        {/each}
        <div class="row2">
          <label class="sw sw-default">
            <input type="radio" class="sr" name="{id}-color" value="default" checked={!style?.color} onchange={(e) => set(withColor(style, pick(e.currentTarget.value)))} />
            <span class="chip" style:background={defaultColor}></span>
            {STYLE_WORDS.defaultColour}
          </label>
          <label class="own">
            <input type="color" value={custom ?? resolved.line} onchange={(e) => set(withColor(style, e.currentTarget.value))} />
            {STYLE_WORDS.ownColour}
          </label>
        </div>
      </fieldset>
    {:else}
      <fieldset class="ramps">
        <legend class="sr">{STYLE_WORDS.theRamp}</legend>
        {#each STYLE_RAMPS as r (r)}
          <label class="radio ramp">
            <input type="radio" name="{id}-ramp" value={r} checked={resolved.ramp === r} onchange={() => set(withRamp(style, r))} />
            <span class="strip" aria-hidden="true" style:background={swatchBackground({ ...resolved, mode: 'ramp', ramp: r })}></span>
            {RAMP_LABEL[r]}
          </label>
        {/each}
        <p class="note">{rowsError ? STYLE_WORDS.rampUnread : !rows ? STYLE_WORDS.rampReading : STYLE_WORDS.rampOrder}</p>
      </fieldset>
    {/if}

    <fieldset class="steps">
      <legend>{STYLE_WORDS.outline}</legend>
      {#each WIDTHS as w (w)}
        <label class="step">
          <input type="radio" name="{id}-width" value={w} checked={resolved.widthStep === w} onchange={() => set(withWidth(style, w))} />
          {WIDTH_WORDS[w]}
        </label>
      {/each}
    </fieldset>

    {#if fills}
      <fieldset class="steps">
        <legend>{STYLE_WORDS.fill}</legend>
        {#each FILLS as f (f)}
          <label class="step">
            <input type="radio" name="{id}-fill" value={f} checked={resolved.fillStep === f} onchange={() => set(withFill(style, f))} />
            {FILL_WORDS[f]}
          </label>
        {/each}
      </fieldset>
    {/if}

    <fieldset class="singles">
      <legend>{STYLE_WORDS.single}</legend>
      {#if own.length}
        <ul>
          {#each own as [pid, color] (pid)}
            <li>
              <input type="color" value={color} aria-label={STYLE_WORDS.placeColour(nameOf(pid))} onchange={(e) => setPlace(pid, e.currentTarget.value)} />
              <span class="pname">{nameOf(pid)}</span>
              <button type="button" class="small" aria-label={STYLE_WORDS.removeLabel(nameOf(pid))} onclick={() => setPlace(pid, null)}>{STYLE_WORDS.remove}</button>
            </li>
          {/each}
        </ul>
      {/if}
      <label class="search">
        <span>{STYLE_WORDS.find}</span>
        <input type="search" bind:value={q} disabled={atCap || !rows} autocomplete="off"
          placeholder={rows ? STYLE_WORDS.findPlaceholder : rowsError ? STYLE_WORDS.findUnread : STYLE_WORDS.findReading} aria-describedby="{id}-cap" />
      </label>
      {#if matches.length}
        <ul class="matches">
          {#each matches as m (m.id)}
            <li><button type="button" class="match" onclick={() => addPlace(m.id)}>{m.name || m.id}</button></li>
          {/each}
        </ul>
      {:else if q.trim() && rows && !atCap}
        <p class="note">{STYLE_WORDS.noMatch}</p>
      {/if}
      <p class="note" id="{id}-cap">{refused ?? placeCapWords(own.length)}</p>
    </fieldset>

    <button type="button" class="reset" disabled={resolved.isDefault} onclick={() => set(null)}>{STYLE_WORDS.reset}</button>
  </div>
{/if}

<style>
  .ovstyle { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; padding-top: 8px; border-top: 1px solid var(--border); font-size: 13px; }
  .title { margin: 0; font-weight: 600; overflow-wrap: anywhere; }
  fieldset { margin: 0; padding: 0; border: 0; display: flex; flex-wrap: wrap; gap: 4px 8px; min-width: 0; }
  legend { padding: 0; margin-bottom: 4px; font-size: 12px; font-weight: 600; color: var(--text-muted); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
  .radio { display: flex; align-items: center; gap: 4px; cursor: pointer; }
  .ramps .radio { width: 100%; }
  .radio.disabled { color: var(--text-muted); cursor: not-allowed; }
  .note { margin: 0; width: 100%; font-size: 12px; color: var(--text-muted); }
  .swatches { align-items: center; }
  .sw { position: relative; display: inline-grid; place-items: center; width: 26px; height: 28px; cursor: pointer; }
  .chip { width: 20px; height: 20px; border-radius: 4px; border: 1px solid var(--border-strong); }
  .row2 { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; width: 100%; }
  .sw-default { width: auto; display: inline-flex; gap: 4px; }
  .sw input:checked + .chip { outline: 2px solid var(--text); outline-offset: 1px; }
  .sw input:focus-visible + .chip { outline: 2px solid var(--focus); outline-offset: 2px; }
  .own { display: flex; align-items: center; gap: 4px; cursor: pointer; }
  /* outline and fill: the legend on the line of its three choices */
  .steps legend { float: left; width: 4.5em; margin: 0; padding-top: 2px; }
  input[type='color'] { flex: none; width: 32px; height: 24px; padding: 0; border: 1px solid var(--border-strong); border-radius: 4px; background: none; cursor: pointer; }
  .ramp .strip { flex: none; width: 56px; height: 12px; border-radius: 3px; border: 1px solid var(--border-strong); }
  .step { display: inline-flex; align-items: center; gap: 2px; cursor: pointer; }
  .singles ul { list-style: none; margin: 0; padding: 0; width: 100%; display: flex; flex-direction: column; gap: 2px; }
  .singles li { display: flex; align-items: center; gap: 4px; }
  .pname { flex: 1 1 auto; min-width: 0; overflow-wrap: anywhere; }
  .search { display: flex; flex-direction: column; gap: 2px; width: 100%; font-size: 12px; color: var(--text-muted); }
  .search input { min-height: 28px; padding: 0 8px; border: 1px solid var(--border-strong); border-radius: 6px; background: var(--bg); color: var(--text); font: inherit; font-size: 13px; }
  .search input:disabled { opacity: 0.6; }
  .match, .small, .reset { min-height: 26px; padding: 0 8px; border: 1px solid var(--border-strong); border-radius: 999px; background: none; color: var(--text); font: inherit; font-size: 12px; cursor: pointer; text-align: left; }
  .match { width: 100%; border-radius: 6px; }
  .reset { align-self: flex-start; }
  .reset:disabled { opacity: 0.5; cursor: not-allowed; }
  .match:hover, .small:hover, .reset:hover:not(:disabled) { background: var(--bg-tint); }
</style>

<script lang="ts">
  // the "Layer under the map" control of the place page: the select (none, then each variable of the gazetteer's gridded
  // ERDDAP collections, `@oceanmetrics/map/layers` `layerChoices`), the period (a month on a monthly layer, else a day; with
  // none asked it shows the step drawn, the record's last), the legend line with the ramp, and where the data is. it
  // writes `layer=` and `t=` into the query (grammar.ts); the map reads them back. beside the period, "Then vs Now"
  // opens the indicators Map at the place with compare on (thenNow.ts `compareHref`). no rules here. Place.svelte loads
  // it once a polygon place is shown, so it and the control's rules stay out of the page's first load. after the grids come
  // Copernicus Marine's tile layers, grouped by product (map/cmems.ts, a chunk of its own loaded with this control), with a
  // depth for a 3-D one (`lvl=`, metres), its months for the period, the product's DOI, its credit and a note on what tiles are not;
  // a grid a tile layer replaces is not listed (its links open the tiles).
  // "Add a layer from a URL" (web 0.10.2) opens a form (UrlLayerForm.svelte) for any ERDDAP griddap dataset or Copernicus
  // Marine product; once drawn, its variables head the menu under its title and server (`src=` beside `layer=`), with its
  // depths, its Data links and a line that says where it is read and that it is not ours. the readers and their rules are
  // map/urlLayer.ts, a lazy chunk (the `url` size line) handed the rules (`LAYER_RULES`); the form is part of this control's
  // chunk, not a root of its own (one moved the places client out of the entry, +1.5 kB). the control's rules and words are
  // `@oceanmetrics/map/layers`' since map 0.7.0 (moved from this site, shared with the Atlas); map/layerControl.ts keeps this
  // page's own (the place's metrics, the bands once a page, the default's fallback).
  // the colour bar's own chooser (web 0.10.6, `<om-ramp>` of map 0.10.0, the same control as on the Dashboards Map and the Atlas):
  // a click or a tap on the bar opens the palettes, Reversed and the colour scale: for a grid this day's own range, the place's
  // whole record, the whole dataset or a custom pair; for Copernicus Marine's tiles their server's range or a custom pair. the
  // scale is in the link as `scale=`; what the chooser is handed is range/state.ts's (a lazy chunk with the reads, the `range`
  // size line); the legend line keeps the slice's own range, the bar the range drawn, the line under it the scale held.
  import { untrack } from 'svelte'
  import UrlLayerForm from './UrlLayerForm.svelte'
  import { buildSearch, parseSrc, SRC_PARAM, withPal, withSrc } from './grammar'
  import {
    atLabel, controlValue, gridKeyParts, hiddenCount, hostOf, LAYER_RULES, layerChoices, legendLine, sourceLinks, stepKind,
    type ErddapLayer, type GridBands, type GridProgress, type PlaceFit,
  } from '@oceanmetrics/map/layers'
  import type { TilesLegend } from './map/cmems'
  import type { CmemsProductRead } from '@oceanmetrics/map/cmems'
  import type { UrlLayer } from './map/urlLayer'
  import { FALLBACK_LABEL, fallbackLayer, loadGridBands, noDataLayers } from './map/layerControl'
  import { readCatalog } from './indicators'
  import type { Box } from './layers'
  import { loc, navigate } from './router.svelte'
  import { compareHref, nowMonth } from './thenNow'

  let { layers, layerKey, t, legend, placeId, coll = null, progress = null, bbox = null }: {
    layers: ErddapLayer[]; layerKey: string | null; t: string | null; legend: TilesLegend | null; placeId: string; coll?: string | null
    /** the place's box: only the layers whose extent can reach it are offered (`@oceanmetrics/map/layers` `fits`) */
    bbox?: Box | null
    /** the slice as it loads (PlacesMap `onprogress`): the step it draws and the record's last day as the server has it */
    progress?: GridProgress | null
  } = $props()

  // the variables the metrics catalog has rows for here, none with a value, are not offered either (read once a page, shared)
  let noData = $state<Set<string>>(new Set())
  $effect(() => { const id = placeId; readCatalog().then(([, rows]) => { noData = noDataLayers(rows, id) }).catch(() => {}) })
  // nor a variable whose measured data never reach the place's box (index/grid_extents.json; without it, as before)
  let bands = $state<GridBands | null>(null)
  $effect(() => { loadGridBands().then((b) => { bands = b }) })
  const fit = $derived<PlaceFit>({ box: bbox, noData, bands })
  // Copernicus Marine's tiles (false: the chunk did not load; the grids are offered as before)
  let cm = $state<typeof import('./map/cmems') | null | false>(null)
  $effect(() => { import('./map/cmems').then((m) => { cm = m }).catch(() => { cm = false }) })
  const grids = $derived(cm ? cm.withoutReplaced(layers) : layers)
  // a layer added from a URL: its source (`src=`), its rules (a lazy chunk, loaded when the query names one or the form opens)
  const srcQ = $derived(parseSrc(new URLSearchParams(loc.search).get(SRC_PARAM)))
  let adding = $state(false)
  let url = $state<typeof import('./map/urlLayer') | null>(null)
  $effect(() => { if ((srcQ || adding) && !url) import('./map/urlLayer').then((m) => { url = m }).catch(() => {}) })
  // the rules handed to the lazy chunk (it imports none of them: `@oceanmetrics/map/layers` LAYER_RULES)
  const rules = LAYER_RULES
  const ls = $derived(url ? url.layerSrc(layerKey, srcQ) : null)
  const lsKey = $derived(ls ? (ls.kind === 'erddap' ? `${ls.base}|${gridKeyParts(layerKey)?.id ?? ''}` : ls.product) : '')
  // the dataset read from its ERDDAP, or the product read from Copernicus Marine (each once a page)
  let added = $state.raw<UrlLayer | null>(null)
  let product = $state.raw<CmemsProductRead | null>(null)
  // keyed on the source's string: a new variable of the same dataset reads nothing again
  $effect(() => {
    const k = lsKey, m = url, c = cm
    const s = untrack(() => ls), id = untrack(() => gridKeyParts(layerKey)?.id ?? '')
    added = null; product = null
    if (!k || !s || !m) return
    let dead = false
    if (s.kind === 'erddap') m.loadUrlLayer(s.base, id, rules).then((u) => { if (!dead) added = u }).catch(() => {})
    else if (c) c.ensureCmemsProduct(s.product).then((r) => { if (!dead) product = r }).catch(() => {})
    return () => { dead = true }
  })
  const extra = $derived(added && url ? url.urlChoices(added, rules) : product && cm ? cm.cmemsProductMenu(product) : [])
  const listed = $derived(cm ? cm.cmemsMenu(layerChoices(grids, layerKey, fit), bbox, layerKey) : layerChoices(grids, layerKey, fit))
  // the layer added from a URL heads the menu (after none), in place of its "From the link" entry
  const choices = $derived(extra.length ? [listed[0], ...extra, ...listed.slice(1).filter((c) => !extra.some((e) => e.value === c.value))] : listed)
  const hidden = $derived(cm === null ? 0 : hiddenCount(grids, fit) + (cm ? cm.cmemsHidden(bbox, layerKey) : 0))
  const tiles = $derived(!!layerKey?.startsWith('cmems:'))
  // its months and depths, read by the map (PlacesMap `onlegend`)
  const info = $derived(tiles ? legend?.info ?? null : null)
  const depth = $derived(cm ? cm.depthOf(loc.search) : null)
  const setDepth = (d: string) => { if (cm) navigate(loc.path + cm.withDepth(loc.search, d === '' ? null : Number(d)), { replace: true }) }
  const chosen = $derived(choices.find((c) => c.value === (layerKey ?? '')) ?? null)
  // on a phone the menu is a sheet over the page's bottom (a select's own list is the platform's, and was a wall of codes)
  let sheet = $state(false)
  let sheetEl = $state<HTMLElement | null>(null)
  $effect(() => { if (sheet) sheetEl?.querySelector<HTMLElement>('[aria-pressed="true"], button')?.focus() })
  const pick = (v: string) => { sheet = false; set({ layer: v || null }) }
  const groups = $derived([...new Set(choices.slice(1).map((c) => c.group ?? ''))])
  const current = $derived(ls?.kind === 'erddap' ? added?.layer ?? null : layers.find((l) => layerKey?.startsWith(`grid:${l.id}:`) || layerKey === `grid:${l.id}`) ?? null)
  // a daily Copernicus Marine layer (a product read at run time) is stepped by day
  const kind = $derived(tiles ? info?.grain ?? 'month' : stepKind(current?.step))
  // the depths of a grid added from a URL (its fourth axis; `lvl=`, metres down, as the tiles')
  const urlLevels = $derived(added && url && ls?.kind === 'erddap' ? url.levelChoices(added.z) : [])
  const step = $derived(progress?.step ?? null)
  // the catalog's last day can be months behind the server's: the live one wins once the slice has read it
  const last = $derived(tiles ? info?.last ?? null : progress?.latest ?? current?.time[1] ?? null)
  const first = $derived(tiles ? info?.first ?? null : current?.time[0] ?? null)
  const value = $derived(controlValue(t, step?.day ?? null, last, kind))
  const bound = (d: string | null | undefined) => (d ? d.slice(0, kind === 'month' ? 7 : 10) : undefined)
  // a new layer drops the depth asked of the one before, and keeps a source only when it is the layer's own (`src=`)
  const set = (v: { layer?: string | null; t?: string | null }) => {
    const q = buildSearch(v, loc.search)
    navigate(loc.path + ('layer' in v ? withSrc(cm ? cm.withDepth(q, null) : q, choices.find((c) => c.value === v.layer)?.src ?? null) : q), { replace: true })
  }
  // the form's choice: the layer, its source and its depth (`t` stays: the time bar keeps time)
  const pickUrl = (v: { layer: string; src: string; lvl: number | null }) => {
    adding = false
    if (url) navigate(loc.path + url.urlQuery(loc.search, v), { replace: true })
  }
  // the Dashboards' compare needs a layer sliced in the browser: none for Copernicus Marine's tiles
  const thenNow = $derived(layerKey && !tiles && !ls ? compareHref({ place: placeId, layer: layerKey, t: nowMonth(t ?? step?.day, current?.time), coll }) : null)
  // the colour scale (@oceanmetrics/map's <om-ramp>, as on the Dashboards Map and the Atlas): the element is defined by a chunk
  // of its own, loaded with the first layer drawn
  const scale = $derived(legend?.ramp && !legend.problem ? legend.ramp : null)
  // a scale can be held on a grid, and on Copernicus Marine's tiles (their server draws a custom pair)
  const holds = $derived(!!scale && (!!layerKey?.startsWith('grid:') || tiles))
  // the scale's state (range/state.ts, a lazy chunk): what the bar's chooser is handed, told of every change
  let st = $state.raw<{ m: typeof import('./range/state'); s: import('./range/state').ScaleState } | null>(null)
  let view = $state.raw<import('./range/state').ScaleView | null>(null)
  const scaleProps = () => ({ layerKey: layerKey ?? '', src: srcQ, placeId, legend: legend!, search: loc.search })
  $effect(() => {
    if (!holds) return
    let dead = false, made: import('./range/state').ScaleState | null = null
    import('./range/state').then((m) => {
      if (dead) return
      made = m.scaleState(untrack(scaleProps), (v) => { if (!dead) view = v })
      st = { m, s: made }
    }).catch(() => {})
    return () => { dead = true; made?.destroy(); st = null; view = null }
  })
  $effect(() => { const p = scaleProps(); if (legend) untrack(() => st)?.s.update(p) })
  const chooseScale = (e: Event) => {
    const v = (e as CustomEvent<{ scale: string | null }>).detail.scale
    if (st) navigate(loc.path + st.m.chosenSearch(loc.search, layerKey ?? '', v) + location.hash, { replace: true })
  }
  // the legend line says the slice's own range; under a held scale the bar's is another
  const lineOf = $derived(legend?.ramp && legend.own ? { ...legend, ramp: { ...legend.ramp, min: legend.own[0], max: legend.own[1] } } : legend)
  $effect(() => { if (scale) import('@oceanmetrics/map/ramp/define').catch(() => {}) })
  // the palette drawn when it is not the layer's own ('' is the layer's own); a choice goes into the query (`pal=`), which
  // the map reads (PlacesMap) and carries from page to page
  const drawnPal = $derived(legend?.palette && legend.palette !== legend.defaultPalette ? legend.palette : '')
  const choosePal = (e: Event) => navigate(loc.path + withPal(loc.search, (e as CustomEvent<{ palette: string }>).detail.palette || null) + location.hash, { replace: true })
  const sources = $derived(tiles ? (cm && info ? cm.cmemsSources(info.product) : []) : layerKey && current ? sourceLinks(current) : [])
  // where a layer added from a URL is read, and that Ocean Metrics does not host it (its licence as its provider states it)
  const note = $derived(!ls || !url ? '' : ls.kind === 'erddap' ? url.urlNote(added?.layer.host ?? hostOf(ls.base), added?.licence) : url.urlNote('Copernicus Marine', info?.product.licence?.title))
  // the default layer's server without the dataset: another sea surface temperature layer one press away
  const alt = $derived(fallbackLayer(layerKey, legend?.problem, layers))
</script>

<div class="under" id="layer-under">
  <label class="wide">
    <span>Layer under the map</span>
    <select value={layerKey ?? ''} onchange={(e) => set({ layer: (e.currentTarget as HTMLSelectElement).value || null })}>
      <option value="">None</option>
      {#each groups as g (g)}
        <optgroup label={g}>
          {#each choices.filter((c) => c.group === g) as c (c.value)}<option value={c.value} title={c.code}>{c.label}</option>{/each}
        </optgroup>
      {/each}
    </select>
  </label>
  <div class="narrow">
    <span class="lbl">Layer under the map</span>
    <button class="pickbtn" type="button" aria-haspopup="dialog" aria-expanded={sheet} onclick={() => (sheet = true)}>{chosen && chosen.value ? chosen.label : 'None'} ▾</button>
  </div>
  {#if layerKey}
    <label>
      <span>{kind === 'month' ? 'Month' : 'Day'}{!t && value ? ' (the latest)' : ''}</span>
      <input type={kind === 'month' ? 'month' : 'date'} {value} min={bound(first)} max={bound(last)}
        onchange={(e) => set({ t: (e.currentTarget as HTMLInputElement).value || null })} />
    </label>
    {#if t}<button class="btn secondary small" type="button" onclick={() => set({ t: null })}>Latest</button>{/if}
    {#if tiles && cm && info?.depths.length}
      <label>
        <span>Depth</span>
        <select value={cm.depthValue(depth, info.depths)} onchange={(e) => setDepth((e.currentTarget as HTMLSelectElement).value)}>
          {#each info.depths as d, i (d)}<option value={i ? cm.depthKey(d) : ''}>{cm.depthLabel(d, !i)}</option>{/each}
        </select>
      </label>
    {/if}
    {#if urlLevels.length && url && added}
      <label>
        <span>Depth</span>
        <select value={url.levelValue(added.z, depth)} onchange={(e) => setDepth((e.currentTarget as HTMLSelectElement).value)}>
          {#each urlLevels as l (l.value)}<option value={l.value}>{l.label}</option>{/each}
        </select>
      </label>
    {/if}
    {#if thenNow}
      <a class="btn small thennow" href={thenNow} target="_blank" rel="noopener" title="Open the Dashboards Map at this place: the layer now and eight years before, with a swipe">Then vs Now ↗</a>
    {/if}
  {/if}
</div>
{#if adding}
  {#if url}<UrlLayerForm {url} {rules} onpick={pickUrl} onclose={() => (adding = false)} />{/if}
{:else}
  <p class="legend"><button class="btn secondary small" type="button" onclick={() => (adding = true)}>Add a layer from a URL</button></p>
{/if}
{#if hidden}<p class="legend muted">{hidden} {hidden === 1 ? 'layer' : 'layers'} whose data cannot reach this place {hidden === 1 ? 'is' : 'are'} not offered.</p>{/if}
{#if sheet}
  <div class="scrim" role="presentation" onclick={() => (sheet = false)}></div>
  <div class="sheet" role="dialog" aria-modal="true" aria-label="Layer under the map" tabindex="-1" bind:this={sheetEl} onkeydown={(e) => { if (e.key === 'Escape') sheet = false }}>
    <div class="sheethead"><strong>Layer under the map</strong><button class="btn secondary small" type="button" onclick={() => (sheet = false)}>Close</button></div>
    <button class="opt" type="button" aria-pressed={!layerKey} onclick={() => pick('')}>None</button>
    {#each groups as g (g)}
      <p class="grp">{g}</p>
      {#each choices.filter((c) => c.group === g) as c (c.value)}
        <button class="opt" type="button" aria-pressed={c.value === layerKey} onclick={() => pick(c.value)}>{c.label}</button>
      {/each}
    {/each}
  </div>
{/if}
{#if legend}
  <!-- the scale across the column, its low and high values at ticks under its ends; a click changes the palette. `quiet`:
       the legend line below says the range in words -->
  {#if scale}
    <om-ramp class="scale" quiet choose={legend.choosable || legend.defaultPalette ? '' : undefined} colors={scale.colors.join(',')} min={scale.min} max={scale.max}
      units={legend.units ?? ''} palette={drawnPal} default-palette={legend.defaultPalette ?? ''} palettes={legend.palettes?.join(',') ?? ''}
      scale-modes={holds && view ? view.modes.join(' ') : ''} scale={view?.value ?? ''} scale-context={view ? JSON.stringify(view.context) : ''}
      onpalettechange={choosePal} onscalechange={chooseScale} onchooseropen={() => st?.s.open()}></om-ramp>
    {#if holds && view?.line}<p class="legend muted scaleline" aria-live="polite">{view.line}</p>{/if}
  {/if}
  <p class="legend muted" aria-live="polite">
    <span>{legend.line ?? legendLine(lineOf ?? legend, atLabel(t, step, kind), !!progress?.stage)}</span>
    {#if alt}<button class="btn small" type="button" onclick={() => set({ layer: alt, t: null })}>{FALLBACK_LABEL}</button>{/if}
  </p>
{/if}
{#if sources.length}
  <p class="legend muted">
    <span>Data:</span>
    {#each sources as s, i (s.href)}{#if i}<span aria-hidden="true">·</span>{/if}<a href={s.href} target="_blank" rel="noopener noreferrer">{s.label} ↗</a>{/each}
  </p>
{/if}
{#if note}<p class="legend muted">{note}</p>{/if}
{#if tiles && cm && info}
  <p class="legend muted">Credit: {cm.cmemsCreditLine(info.product)}</p>
  <p class="legend muted">{cm.CMEMS_NOTE}</p>
{/if}

<style>
  .under { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; margin: 4px 0 0; }
  .under label { display: flex; flex-direction: column; gap: 2px; font-size: 13px; color: var(--text-muted); min-width: 0; max-width: 100%; }
  .under select, .under input { max-width: min(100%, 28rem); padding: 6px 8px; background: var(--bg-card); border: 1px solid var(--border); border-radius: 6px; color: var(--text); }
  .legend { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; font-size: 12.5px; margin: 6px 0 0; overflow-wrap: anywhere; }
  .scale { display: block; width: 100%; max-width: 40rem; margin: 8px 0 0; font-size: 12.5px; }
  .narrow { display: none; flex-direction: column; gap: 2px; font-size: 13px; color: var(--text-muted); max-width: 100%; }
  .pickbtn, .opt { font: inherit; font-size: 15px; text-align: left; padding: 8px; color: var(--text); background: none; border: 0; border-radius: 6px; }
  .pickbtn { border: 1px solid var(--border); background: var(--bg-card); }
  .scrim { position: fixed; inset: 0; z-index: 40; background: rgb(0 0 0 / 0.35); }
  .sheet { position: fixed; inset: auto 0 0; z-index: 41; max-height: 72dvh; overflow-y: auto; padding: 10px 12px 16px; background: var(--bg-card); border-radius: 14px 14px 0 0; }
  .sheethead { display: flex; justify-content: space-between; }
  .grp { margin: 10px 0 2px; font-size: 12px; color: var(--text-muted); }
  .opt { display: block; width: 100%; }
  .opt[aria-pressed='true'] { background: var(--bg-tint); font-weight: 600; }
  @media (max-width: 600px) { .under .wide { display: none; } .narrow { display: flex; } }
</style>

<script lang="ts">
  // the "Layer under the map" control of the place page: the select (none, then each variable of the gazetteer's gridded
  // ERDDAP collections, map/layerControl.ts `layerChoices`), the period (a month on a monthly layer, else a day; with
  // none asked it shows the step drawn, the record's last), the legend line with the ramp, and where the data is. it
  // writes `layer=` and `t=` into the query (grammar.ts); the map reads them back. beside the period, "Then vs Now"
  // opens the indicators Map at the place with compare on (thenNow.ts `compareHref`). no rules here. Place.svelte loads
  // it once a polygon place is shown, so it and layerControl.ts stay out of the page's first load.
  import type { LegendSpec } from '@oceanmetrics/map'
  import { buildSearch } from './grammar'
  import { stepKind, type ErddapLayer, type GridProgress } from './map/gridLayer'
  import { atLabel, controlValue, FALLBACK_LABEL, fallbackLayer, layerChoices, legendLine, sourceLinks } from './map/layerControl'
  import { loc, navigate } from './router.svelte'
  import { compareHref, nowMonth } from './thenNow'

  let { layers, layerKey, t, legend, placeId, coll = null, progress = null }: {
    layers: ErddapLayer[]; layerKey: string | null; t: string | null; legend: LegendSpec | null; placeId: string; coll?: string | null
    /** the slice as it loads (PlacesMap `onprogress`): the step it draws and the record's last day as the server has it */
    progress?: GridProgress | null
  } = $props()

  const choices = $derived(layerChoices(layers, layerKey))
  const groups = $derived([...new Set(choices.slice(1).map((c) => c.group ?? ''))])
  const current = $derived(layers.find((l) => layerKey?.startsWith(`grid:${l.id}:`) || layerKey === `grid:${l.id}`) ?? null)
  const kind = $derived(stepKind(current?.step))
  const step = $derived(progress?.step ?? null)
  // the catalog's last day can be months behind the server's: the live one wins once the slice has read it
  const last = $derived(progress?.latest ?? current?.time[1] ?? null)
  const value = $derived(controlValue(t, step?.day ?? null, last, kind))
  const bound = (d: string | null | undefined) => (d ? d.slice(0, kind === 'month' ? 7 : 10) : undefined)
  const set = (v: { layer?: string | null; t?: string | null }) => navigate(loc.path + buildSearch(v, loc.search), { replace: true })
  const thenNow = $derived(layerKey ? compareHref({ place: placeId, layer: layerKey, t: nowMonth(t ?? step?.day, current?.time), coll }) : null)
  const gradient = $derived(legend?.ramp ? `linear-gradient(to right, ${legend.ramp.colors.join(', ')})` : '')
  const sources = $derived(layerKey && current ? sourceLinks(current) : [])
  // the default layer's server without the dataset: another sea surface temperature layer one press away
  const alt = $derived(fallbackLayer(layerKey, legend?.problem, layers))
</script>

<div class="under" id="layer-under">
  <label>
    <span>Layer under the map</span>
    <select value={layerKey ?? ''} onchange={(e) => set({ layer: (e.currentTarget as HTMLSelectElement).value || null })}>
      <option value="">None</option>
      {#each groups as g (g)}
        <optgroup label={g}>
          {#each choices.filter((c) => c.group === g) as c (c.value)}<option value={c.value}>{c.label}</option>{/each}
        </optgroup>
      {/each}
    </select>
  </label>
  {#if layerKey}
    <label>
      <span>{kind === 'month' ? 'Month' : 'Day'}{!t && value ? ' (the latest)' : ''}</span>
      <input type={kind === 'month' ? 'month' : 'date'} {value} min={bound(current?.time[0])} max={bound(last)}
        onchange={(e) => set({ t: (e.currentTarget as HTMLInputElement).value || null })} />
    </label>
    {#if t}<button class="btn secondary small" type="button" onclick={() => set({ t: null })}>Latest</button>{/if}
    {#if thenNow}
      <a class="btn small thennow" href={thenNow} target="_blank" rel="noopener" title="Open the Dashboards Map at this place: the layer now and eight years before, with a swipe">Then vs Now ↗</a>
    {/if}
  {/if}
</div>
{#if legend}
  <p class="legend muted" aria-live="polite">
    {#if gradient}<span class="ramp" style:background={gradient} aria-hidden="true"></span>{/if}
    <span>{legendLine(legend, atLabel(t, step, kind), !!progress?.stage)}</span>
    {#if alt}<button class="btn small" type="button" onclick={() => set({ layer: alt, t: null })}>{FALLBACK_LABEL}</button>{/if}
  </p>
{/if}
{#if sources.length}
  <p class="legend muted">
    <span>Data:</span>
    {#each sources as s, i (s.href)}{#if i}<span aria-hidden="true">·</span>{/if}<a href={s.href} target="_blank" rel="noopener noreferrer">{s.label} ↗</a>{/each}
  </p>
{/if}

<style>
  .under { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: flex-end; margin: 4px 0 0; }
  .under label { display: flex; flex-direction: column; gap: 2px; font-size: 13px; color: var(--text-muted); min-width: 0; max-width: 100%; }
  .under select, .under input { max-width: min(100%, 28rem); padding: 6px 8px; background: var(--bg-card); border: 1px solid var(--border); border-radius: 6px; color: var(--text); }
  .legend { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 8px; font-size: 12.5px; margin: 6px 0 0; overflow-wrap: anywhere; }
  .ramp { display: inline-block; width: 7rem; height: 10px; border-radius: 2px; box-shadow: 0 0 0 1px var(--border); flex: none; }
</style>

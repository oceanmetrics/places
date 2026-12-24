
<script lang="ts">
  // the metrics of the place page: a row per metric grouped by section (its series), each opened on click to its full card
  // (IND-10: 45 full cards were too long a page), stamped with how far its data go (PLC-04), or which absence applies.
  // the rules are @oceanmetrics/catalog's cards (wired in indicators.ts) and reports.ts (`dataThrough`, `sectionsOf`,
  // `summaryLine`), tested; this only draws them. the rows, each with its record on the page's time cursor, are a lazy chunk
  // (cursor/MetricRows.svelte), read while the catalog is: the first load carries none of them.
  import { coverageFor, type CoverageRow, footerLine, type IndicatorsManifest, readCatalog, slotFor, twinLead, twinWithMore, type Slot } from './indicators'
  import { dataThrough, newestPeriod, placeRollup, sectionsOf, summaryLine } from './reports'
  import { byPreference } from './searchRank'
  import { GLYPH_PATHS } from './glyphs'
  import { BASE } from './data.svelte'
  import { placePath, withBase } from './helpers'
  import type { IndexPlace } from '@oceanmetrics/places'

  let { placeId, layer, copies = [], t = null, layerGrain = null }: {
    placeId: string; layer?: { title?: string; collection?: string } | null; copies?: IndexPlace[]
    /** the map's date and the grain of the layer under the map: the rows' time cursor */
    t?: string | null; layerGrain?: 'month' | 'day' | null
  } = $props()
  const rows = import('./cursor/MetricRows.svelte')

  let phase = $state<'loading' | 'ok' | 'error'>('loading')
  let message = $state('')
  let slot = $state<Slot | null>(null)
  let summary = $state<string | null>(null)
  let through = $state<Map<string, string>>(new Map())
  let catalog = $state.raw<[IndicatorsManifest, CoverageRow[]] | null>(null)

  $effect(() => {
    const id = placeId, l = layer
    phase = 'loading'
    readCatalog()
      .then(([m, rows]) => {
        if (id !== placeId) return
        const mine = coverageFor(rows, id)
        catalog = [m, rows]
        slot = slotFor(mine, m, id, l)
        through = dataThrough(mine, id)
        summary = summaryLine(placeRollup(mine, id), newestPeriod(mine.filter((r) => r.place_id === id)))
        phase = 'ok'
      })
      .catch((e: unknown) => { phase = 'error'; message = String((e as Error)?.message ?? e) })
  })

  // a twin (same dedup group) that holds indicators this place lacks is named and linked: all of them when the place has
  // none of its own, the rest when it has some (ONMS:<CODE> beside NMS:<CODE>, while both are published)
  const twin = $derived(catalog && phase === 'ok' ? twinWithMore(catalog[1], catalog[0], placeId, byPreference(copies)) : null)
  const sections = $derived(slot ? sectionsOf(slot.cards) : [])
</script>

<section id="indicators" class="indicators" aria-labelledby="indicators-h">
  <h2 id="indicators-h">Metrics</h2>
  {#if phase === 'loading'}
    <p class="notice loading" aria-live="polite">Loading the metrics of this place…</p>
  {:else if phase === 'error'}
    <p class="notice">The metrics catalog could not be read: {message}</p>
  {:else if slot}
    {#if summary}<p class="summary">{summary}</p>{/if}
    {#if slot.absence}
      <p class="notice">{slot.absence.text}{#if slot.absence.href}{' '}<a href={slot.absence.href} target="_blank" rel="noopener noreferrer">{slot.absence.linkText} ↗</a>{#each slot.absence.more ?? [] as l}{' · '}<a href={l.href} target="_blank" rel="noopener noreferrer">{l.linkText} ↗</a>{/each}{/if}</p>
    {/if}
    {#if twin}
      <p class="notice twin">{twinLead(twin)} <a href={withBase(placePath(twin.twin.place_id), BASE)}>{twin.twin.name} ({twin.twin.place_id})</a>, the same place in another layer.</p>
    {/if}
    {#if sections.length && catalog}
      {#await rows then m}<m.default {placeId} {sections} {through} manifest={catalog[0]} {t} {layerGrain} />{/await}
    {/if}
    {#if slot.noStatus}
      <p class="muted nostatus">
        <svg class="glyph" viewBox="0 0 24 24" aria-hidden="true"><path d={GLYPH_PATHS['st-none']} /></svg>
        <span>{slot.noStatus.text} <a href={slot.noStatus.href} target="_blank" rel="noopener noreferrer">{slot.noStatus.linkText} ↗</a></span>
      </p>
    {/if}
    {#if slot.total}<p class="muted foot">{footerLine(slot.total)}</p>{/if}
  {/if}
</section>

<style>
  .nostatus { display: flex; align-items: flex-start; gap: 6px; font-size: 13px; color: var(--text-muted); }
  .glyph { width: 18px; height: 18px; flex: none; fill: currentColor; color: var(--brand-text); }
  .foot { font-size: 12.5px; margin: 8px 0 0; }
  .summary { margin: 0 0 4px; color: var(--text-body); }
</style>

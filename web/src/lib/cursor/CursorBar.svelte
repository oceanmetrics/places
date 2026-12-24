<script lang="ts">
  // the place page's one date, said once: the bar over the metric rows (MetricRows.svelte) that says the date the page's
  // charts read, which is the one under the pointer or the keys, a date pinned on the page, or the map's date (the time
  // bar's). it stays at the top of the screen while the rows scroll (the OBIS decades say their own decade); Clear unpins
  // the page's pin (the map keeps its date: the time bar's Latest is the map's). a pin or an unpin is said to a screen
  // reader. the rules are ../cursor.ts.
  import { cursorFromT, cursorLabel, sameCursor } from '../cursor'
  import { page } from './page.svelte'

  let { t, layerGrain }: { t: string | null; layerGrain: 'month' | 'day' | null } = $props()

  const map = $derived(cursorFromT(t))
  const shown = $derived(page.other(t) ?? map)
  const local = $derived(page.local && page.local.under === t ? page.local.c : null)
  const what = $derived(!shown ? 'Date' : page.hover ? 'Date' : local && sameCursor(shown, local) ? 'Pinned on this page' : 'Map date')
  let bar = $state<HTMLElement>()
</script>

<p class="hint muted" id="cursor-hint">Point at a chart to read every chart of the page at that date; click, tap or Enter pins it{layerGrain ? ` (a chart of the map layer's ${layerGrain === 'month' ? 'months' : 'days'} moves the map)` : ''}, Esc or Clear unpins.</p>
<div class="cbar" role="group" aria-label="The date of the page's charts" tabindex="-1" bind:this={bar}>
  <span class="cap">{what}</span>
  {#if shown}<strong>{cursorLabel(shown)}</strong>{:else}<span class="muted">none chosen: each record at its latest</span>{/if}
  {#if local}<button class="btn secondary small" type="button" onclick={() => { page.local = null; bar?.focus() }}>Clear</button>{/if}
  <span class="sr" aria-live="polite">{local ? `Date pinned on this page at ${cursorLabel(local)}.` : 'No date pinned on this page.'}</span>
</div>

<style>
  .hint { margin: 8px 0 4px; font-size: 12.5px; }
  .cbar {
    position: sticky; top: 0; z-index: 4; display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; padding: 6px 10px;
    background: var(--bg-card); border: 1px solid var(--border-strong); border-radius: 8px; box-shadow: 0 1px 4px rgb(0 0 0 / 0.18);
  }
  .cap { font-size: 12px; letter-spacing: 0.06em; text-transform: uppercase; color: var(--text-muted); }
  strong { font: 600 1.15rem var(--display); color: var(--text); font-variant-numeric: tabular-nums; }
  .cbar .btn { align-self: center; }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>

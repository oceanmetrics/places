<script lang="ts">
  // the OBIS decades of the Species section: the species recorded in each decade as bars, on the page's one time cursor, and
  // the table of the decades with the decade at the cursor marked. a decade is coarser than every other record of the page,
  // so the cursor reads the decade that holds its date, and a pin here stays on the page (it never moves the map, whose
  // steps are months or days: ../cursor.ts `pinTo`). a lazy chunk of the Species section.
  import { cursorFromT, readout, resolve } from '../cursor'
  import type { ObisDecade } from '../species'
  import { page } from './page.svelte'
  import { pinDate, sayAt } from './pin'
  import Spark from './Spark.svelte'

  let { decades, t, layerGrain }: { decades: ObisDecade[]; t: string | null; layerGrain: 'month' | 'day' | null } = $props()

  const periods = $derived(decades.map((d) => `${d.decade}-01-01`))
  const values = $derived(decades.map((d) => d.sp))
  const int = (n: number) => n.toLocaleString('en-US')
  const texts = $derived(values.map((v) => (v == null ? null : `${int(v)} species`)))
  const shown = $derived(page.other(t) ?? cursorFromT(t))
  const r = $derived(resolve(periods, texts.map((x) => x != null), 'decade', shown))
  const words = $derived(r && shown ? readout(r, periods[r.i], 'decade', texts[r.i], shown) : '')
</script>

<div class="dchart">
  <Spark {periods} {values} grain="decade" kind="bars" w={Math.max(120, decades.length * 22)} h={44} at={r?.i ?? -1} solid={!page.hover && r?.kind === 'at'} words={sayAt(shown, words, t)}
    name="Species recorded by decade" onpin={(c) => pinDate(c, t, layerGrain)} />
  <p class="muted">Species recorded by decade{#if words}: <b>{words}</b>{/if}</p>
</div>
<div class="scroll">
  <table class="kv dec">
    <thead><tr><th>Decade</th><th>Records</th><th>Species</th><th>ES(50)</th></tr></thead>
    <tbody>
      {#each decades as d, i (d.decade)}<tr class:on={r?.i === i} aria-current={r?.i === i ? 'true' : undefined}><td>{d.decade}s</td><td>{int(d.n)}</td><td>{int(d.sp)}</td><td>{d.es == null ? '–' : d.es.toFixed(1)}</td></tr>{/each}
    </tbody>
  </table>
</div>

<style>
  .dchart { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 4px 12px; margin: 6px 0 2px; }
  .dchart p { margin: 0; font-size: 13px; }
  .dchart b { color: var(--text); font-variant-numeric: tabular-nums; }
  .scroll { overflow-x: auto; max-width: 100%; }
  .dec { font-size: 13px; width: auto; }
  .dec th { width: auto; padding-right: 16px; }
  .on td { background: var(--bg-tint); font-weight: 600; }
</style>

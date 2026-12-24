<script lang="ts">
  // the metric rows of the place page, each with its record as a small chart beside it (the coverage's sparkline: the last 40
  // periods at the card's grain) on the page's one time cursor: with a date shown (the pointer or the keys on any chart of
  // the page, a pin, or the map's date), a row's value is its value at that date, at its own grain (../cursor.ts); with
  // none, its last value. a row opens on click to its full card (IND-10), stamped with how far its data go (PLC-04). the
  // bar above the rows says the date once and stays at the top of the screen while the rows scroll. a lazy chunk of the
  // Metrics section (Indicators.svelte): the first load carries none of it.
  import { cursorFromT, parseSpark, readout, resolve, valueText } from '../cursor'
  import { INDICATORS_BASE, loadCoverage, type IndicatorCard, type IndicatorsManifest } from '../indicators'
  import { GLYPH_PATHS } from '../glyphs'
  import CopyButton from '../CopyButton.svelte'
  import CursorBar from './CursorBar.svelte'
  import { page } from './page.svelte'
  import { pinDate, sayAt } from './pin'
  import Spark from './Spark.svelte'

  let { placeId, sections, through, manifest, t, layerGrain }: {
    placeId: string; sections: { id: string; title: string; cards: IndicatorCard[] }[]; through: Map<string, string>; manifest: IndicatorsManifest
    t: string | null; layerGrain: 'month' | 'day' | null
  } = $props()

  // the place's sparklines: the one column the cards do not read, read for this place alone (the file is the one the
  // section read a moment ago, from the browser's cache)
  let sparks = $state.raw(new Map<string, ReturnType<typeof parseSpark>>())
  $effect(() => {
    const id = placeId
    loadCoverage(INDICATORS_BASE, { columns: ['place_id', 'indicator', 'time_grain', 'spark'], placeId: id })
      .then((rows) => { if (id === placeId) sparks = new Map(rows.map((r) => [`${r.indicator}|${r.time_grain}`, parseSpark(r.spark)])) })
      .catch(() => { /* no sparklines: the rows stay as they were */ })
  })
  const decimals = $derived(new Map(manifest.indicators.map((i) => [i.id, (i as { decimals?: number | null }).decimals ?? 2])))
  const shown = $derived(page.other(t) ?? cursorFromT(t))
  const pin = (c: Parameters<typeof pinDate>[0]) => pinDate(c, t, layerGrain)

  /** a row's record and its words at the date shown */
  function at(c: IndicatorCard) {
    const s = sparks.get(`${c.id}|${c.grain}`)
    if (!s) return null
    const texts = s.values.map((v) => valueText(v, decimals.get(c.id) ?? 2, c.unit))
    const r = resolve(s.periods, texts.map((x) => x != null), s.grain, shown)
    return { s, r, words: r && shown ? readout(r, s.periods[r.i], s.grain, texts[r.i], shown) : '' }
  }
</script>

<CursorBar {t} {layerGrain} />
{#each sections as sec (sec.id)}
  <h3 class="sec">{sec.title} <span class="muted">({sec.cards.length})</span></h3>
  <ul class="rows">
    {#each sec.cards as c (c.id)}
      {@const a = at(c)}
      <li>
        <details class="mrow">
          <summary>
            <span class="gl" aria-hidden="true">
              <svg class="glyph" viewBox="0 0 24 24"><path d={GLYPH_PATHS[c.glyph]} /></svg>
              {#if c.trendGlyph}<svg class="glyph" viewBox="0 0 24 24"><path d={GLYPH_PATHS[c.trendGlyph]} /></svg>{/if}
            </span>
            <span class="t">{c.title}</span>
            {#if a?.r}
              <span class="v at">{a.words}</span>
            {:else}
              <span class="v"><strong>{c.value}</strong>{#if c.unit}{' '}{c.unit}{/if} <span class="muted">· {c.period}</span></span>
            {/if}
            <span class="cap muted">{c.caption}{#if through.get(c.id)} · data through {through.get(c.id)}{/if}</span>
          </summary>
          <div class="card ind">
            {#if c.sentence}<p>{c.sentence}</p>{/if}
            <p class="muted small">Data through {through.get(c.id) ?? c.period}: the newest period of this metric at this place, at any grain.</p>
            <details>
              <summary>Method and citation</summary>
              <p><span class="muted">Method:</span> {c.methodLabel}. {c.methodNote}</p>
              <p><span class="muted">Citation:</span> {c.citation}</p>
              <p><CopyButton text={c.citation} label="Copy citation" /></p>
            </details>
            <details class="repro">
              <summary>Reproduce</summary>
              {#if c.reproduce.valuesUrl}
                <p><span class="muted">Values:</span> <a href={c.reproduce.valuesUrl}>{c.reproduce.valuesUrl}</a></p>
                <pre><code>{c.reproduce.snippet}</code></pre>
                <p><CopyButton text={c.reproduce.snippet ?? ''} label="Copy DuckDB SQL" /></p>
              {:else}
                <p class="muted">The metrics manifest lists no values file for this place's collection.</p>
              {/if}
              <p><span class="muted">Config hash:</span> <code>{c.reproduce.hash}</code></p>
              <pre><code>{c.reproduce.config.join('\n')}</code></pre>
            </details>
            <a class="btn secondary small" href={c.href} target="_blank" rel="noopener noreferrer">Open in Dashboards ↗</a>
          </div>
        </details>
        {#if a}
          <Spark periods={a.s.periods} values={a.s.values} grain={a.s.grain} at={a.r?.i ?? -1} solid={!page.hover && a.r?.kind === 'at'} words={sayAt(shown, a.words, t)} name={c.title} onpin={pin} />
        {/if}
      </li>
    {/each}
  </ul>
{/each}

<style>
  .sec { margin: 14px 0 4px; font-size: .95rem; }
  .sec .muted { font-weight: 400; font-size: 13px; }
  .rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  /* the row's chart beside its summary, outside it, so a click on the chart never opens the card */
  .rows > li { border-bottom: 1px solid var(--border); display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; gap: 0 8px; }
  .rows > li > :global(.spark) { margin-top: 9px; }
  .mrow > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: auto minmax(0, 1.4fr) minmax(0, 1fr); gap: 2px 10px; align-items: baseline; padding: 7px 4px; }
  .mrow > summary::-webkit-details-marker { display: none; }
  .mrow > summary:hover, .mrow > summary:focus-visible { background: var(--bg-tint); }
  .mrow[open] > summary { background: var(--bg-tint); }
  .gl { display: inline-flex; gap: 2px; grid-row: span 2; align-self: center; }
  .t { font-weight: 600; font-size: 14px; color: var(--text); overflow-wrap: anywhere; }
  .v { font-size: 13.5px; color: var(--text-body); text-align: right; }
  .v strong { font-family: var(--mono); color: var(--text); }
  .at { color: var(--text); font-weight: 600; font-variant-numeric: tabular-nums; }
  .cap { grid-column: 2 / 4; font-size: 12.5px; }
  .ind { margin: 4px 0 10px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
  .ind p { margin: 0; overflow-wrap: anywhere; }
  .small { font-size: 12px; }
  .glyph { width: 18px; height: 18px; flex: none; fill: currentColor; color: var(--brand-text); }
  details details { font-size: 12.5px; color: var(--text-body); }
  details details summary { cursor: pointer; color: var(--link); }
  details details p { margin: 4px 0 0; }
  .repro pre { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .ind .btn { align-self: flex-start; }
  @media (max-width: 600px) {
    /* the record under the row's words, in line with its title */
    .rows > li { grid-template-columns: minmax(0, 1fr); }
    .rows > li > :global(.spark) { margin: 0 0 8px 34px; }
    .mrow > summary { grid-template-columns: auto minmax(0, 1fr); }
    .v { grid-column: 2; text-align: left; }
    .cap { grid-column: 2; }
  }
</style>

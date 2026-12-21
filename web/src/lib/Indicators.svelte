
<script lang="ts">
  // the metrics of the place page: a row per metric grouped by section (its series), each opened on click to its full card
  // (IND-10: 45 full cards were too long a page), stamped with how far its data go (PLC-04), or which absence applies.
  // the rules are @oceanmetrics/catalog's cards (wired in indicators.ts) and reports.ts (`dataThrough`, `sectionsOf`,
  // `summaryLine`), tested; this only draws them.
  import { coverageFor, type CoverageRow, footerLine, type IndicatorsManifest, readCatalog, slotFor, twinLead, twinWithMore, type Slot } from './indicators'
  import { dataThrough, newestPeriod, placeRollup, sectionsOf, summaryLine } from './reports'
  import { byPreference } from './searchRank'
  import { GLYPH_PATHS } from './glyphs'
  import { BASE } from './data.svelte'
  import { placePath, withBase } from './helpers'
  import type { IndexPlace } from '@oceanmetrics/places'
  import CopyButton from './CopyButton.svelte'

  let { placeId, layer, copies = [] }: { placeId: string; layer?: { title?: string; collection?: string } | null; copies?: IndexPlace[] } = $props()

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
    {#if sections.length}
      {#each sections as sec (sec.id)}
        <h3 class="sec">{sec.title} <span class="muted">({sec.cards.length})</span></h3>
        <ul class="rows">
          {#each sec.cards as c (c.id)}
            <li>
              <details class="mrow">
                <summary>
                  <span class="gl" aria-hidden="true">
                    <svg class="glyph" viewBox="0 0 24 24"><path d={GLYPH_PATHS[c.glyph]} /></svg>
                    {#if c.trendGlyph}<svg class="glyph" viewBox="0 0 24 24"><path d={GLYPH_PATHS[c.trendGlyph]} /></svg>{/if}
                  </span>
                  <span class="t">{c.title}</span>
                  <span class="v"><strong>{c.value}</strong>{#if c.unit}{' '}{c.unit}{/if} <span class="muted">· {c.period}</span></span>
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
            </li>
          {/each}
        </ul>
      {/each}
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
  .sec { margin: 14px 0 4px; font-size: .95rem; }
  .sec .muted { font-weight: 400; font-size: 13px; }
  .rows { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
  .rows > li { border-bottom: 1px solid var(--border); }
  .mrow > summary { list-style: none; cursor: pointer; display: grid; grid-template-columns: auto minmax(0, 1.4fr) minmax(0, 1fr); gap: 2px 10px; align-items: baseline; padding: 7px 4px; }
  .mrow > summary::-webkit-details-marker { display: none; }
  .mrow > summary:hover, .mrow > summary:focus-visible { background: var(--bg-tint); }
  .mrow[open] > summary { background: var(--bg-tint); }
  .gl { display: inline-flex; gap: 2px; grid-row: span 2; align-self: center; }
  .t { font-weight: 600; font-size: 14px; color: var(--text); overflow-wrap: anywhere; }
  .v { font-size: 13.5px; color: var(--text-body); text-align: right; }
  .v strong { font-family: var(--mono); color: var(--text); }
  .cap { grid-column: 2 / 4; font-size: 12.5px; }
  .ind { margin: 4px 0 10px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
  .ind p { margin: 0; overflow-wrap: anywhere; }
  .small { font-size: 12px; }
  .nostatus { display: flex; align-items: flex-start; gap: 6px; font-size: 13px; color: var(--text-muted); }
  .glyph { width: 18px; height: 18px; flex: none; fill: currentColor; color: var(--brand-text); }
  details details { font-size: 12.5px; color: var(--text-body); }
  details details summary { cursor: pointer; color: var(--link); }
  details details p { margin: 4px 0 0; }
  .repro pre { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; }
  .ind .btn { align-self: flex-start; }
  .foot { font-size: 12.5px; margin: 8px 0 0; }
  .summary { margin: 0 0 4px; color: var(--text-body); }
  @media (max-width: 600px) {
    .mrow > summary { grid-template-columns: auto minmax(0, 1fr); }
    .v { grid-column: 2; text-align: left; }
    .cap { grid-column: 2; }
  }
</style>

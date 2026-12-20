<script lang="ts">
  // the Species section: OBIS records and species counted on the place's own polygon (the obis-h3 release's place_exact:
  // indicators.parquet and the per-species species.parquet), and the AquaMaps species suitable in the place's 0.05 degree cells (the atlas's `atlas:cell_species` tiles). the rules are
  // species.ts (tested); the reads are speciesRead.ts, a lazy chunk. this only draws.
  import CopyButton from './CopyButton.svelte'
  import { ATLAS_APP, atlasHref } from './layers'
  import { placeObisUrl } from './obisLink'
  import {
    DEFAULT_SPECIES_SORT, eovChips, obisFromLine, obisWaitLine, eovLabel, filterEov, filterSpecies, filterTaxon, groupOf, nextSort, obisLine, obisLinks, obisSpeciesSql, obisValuesSql, speciesDownload,
    sdmCsv, sdmLine, sortSpecies, speciesCheck, speciesCountLine, speciesCounts, speciesLineageUrl, speciesLookupUrl, taxonLabel, wormsUrl,
  } from './species'
  import type { ObisTarget, SpeciesSort, WormsTaxon } from './species'
  import type { LineageRead, ObisNone, ObisResult, ObisSpeciesResult, SdmResult } from './speciesRead'

  // `eov` and `taxon` are the query string's (grammar.ts), `onfilter` writes them back: the URL is the state
  // `targets`: where the place's exact counts may be (species.ts `obisTargets`); `collTitle` names a collection in words
  let { placeId, name, geometry, bbox, targets, coll = null, collTitle = (c: string) => c, eov = null, taxon = null, onfilter = () => {} }: {
    placeId: string; name: string; geometry: { type: string; coordinates: unknown } | null; bbox: number[] | null; targets: ObisTarget[]
    coll?: string | null; collTitle?: (coll: string) => string
    eov?: string | null; taxon?: string | null; onfilter?: (v: { eov?: string | null; taxon?: string | null }) => void
  } = $props()

  let obis = $state<{ phase: 'loading' | 'ok' | 'none' | 'error'; r: ObisResult | null; none: ObisNone | null; msg: string }>({ phase: 'loading', r: null, none: null, msg: '' })
  let osp = $state<{ phase: 'loading' | 'ok' | 'none' | 'error'; r: ObisSpeciesResult | null; msg: string }>({ phase: 'loading', r: null, msg: '' })
  let sdm = $state<{ phase: 'loading' | 'ok' | 'large' | 'error'; r: SdmResult | null; msg: string }>({ phase: 'loading', r: null, msg: '' })
  let all = $state(false)
  let allObis = $state(false)
  let query = $state('')
  let sort = $state<SpeciesSort>(DEFAULT_SPECIES_SORT)
  const SHOWN = 20

  // the taxon box: the typed name -> WoRMS's record (REST, by name) -> the lineage file (read once, on the first taxon)
  let taxonText = $state('')
  let tax = $state<{ phase: 'idle' | 'resolving' | 'ok' | 'none' | 'error'; t: WormsTaxon | null; msg: string }>({ phase: 'idle', t: null, msg: '' })
  let lin = $state<{ phase: 'idle' | 'loading' | 'ok' | 'error'; r: LineageRead | null; key: string; msg: string }>({ phase: 'idle', r: null, key: '', msg: '' })

  $effect(() => {
    const ts = targets, g = geometry
    void import('./speciesRead').then((m) => {
      osp = { phase: 'loading', r: null, msg: '' }
      m.readObis(ts).then((got) => {
        if (!('summary' in got)) { obis = { phase: 'none', r: null, none: got, msg: '' }; return }
        const r = got
        obis = { phase: 'ok', r, none: null, msg: '' }
        // the exact list of the same release and collection as the counts above, under the id the place has there
        m.readObisSpecies(r.release, r.coll, r.placeId)
          .then((l) => { osp = { phase: l ? 'ok' : 'none', r: l, msg: '' } })
          .catch((e) => { osp = { phase: 'error', r: null, msg: String(e?.message ?? e) } })
      }).catch((e) => { obis = { phase: 'error', r: null, none: null, msg: String(e?.message ?? e) } })
      if (!g) { sdm = { phase: 'large', r: null, msg: '' }; return }
      m.readSdm(g).then((r) => { sdm = r ? { phase: 'ok', r, msg: '' } : { phase: 'large', r: null, msg: '' } }).catch((e) => { sdm = { phase: 'error', r: null, msg: String(e?.message ?? e) } })
    })
  })

  // the box shows the URL's taxon (a link, back/forward) and resolves it
  $effect(() => {
    const x = taxon
    taxonText = x ?? ''
    if (!x) { tax = { phase: 'idle', t: null, msg: '' }; return }
    tax = { phase: 'resolving', t: null, msg: '' }
    void import('./speciesRead').then((m) => m.readWormsTaxon(x)).then(
      (t) => { if (taxon === x) tax = t ? { phase: 'ok', t, msg: '' } : { phase: 'none', t: null, msg: '' } },
      (e) => { if (taxon === x) tax = { phase: 'error', t: null, msg: String(e?.message ?? e) } },
    )
  })

  // the lineage file is read when a taxon is resolved and the place's list is in, for the place's aphiaids
  $effect(() => {
    const list = osp.r?.list, release = obis.r?.release
    if (tax.phase !== 'ok' || !list || !release) return
    const url = speciesLineageUrl(release), key = `${url}|${placeId}`
    if (lin.key === key && lin.phase !== 'error') return
    lin = { phase: 'loading', r: null, key, msg: '' }
    void import('./speciesRead').then((m) => m.readLineage(url, list.flatMap((s) => s.aphiaIds))).then(
      (r) => { if (lin.key === key) lin = { phase: 'ok', r, key, msg: '' } },
      (e) => { if (lin.key === key) lin = { phase: 'error', r: null, key, msg: String(e?.message ?? e) } },
    )
  })

  const submitTaxon = (e: Event) => { e.preventDefault(); onfilter({ taxon: taxonText }) }

  const links = $derived(bbox ? obisLinks(bbox) : null)
  const mapHref = $derived(placeObisUrl({ placeId, name, bbox }))
  const sql = $derived(obis.r ? obisValuesSql(obis.r.url, obis.r.placeId) : '')
  const fromLine = $derived(obis.r ? obisFromLine(obis.r, placeId, collTitle) : null)
  // the taxon counts once its record and its lineages are in; until then (or when it cannot be resolved) it is not applied
  const appliedTax = $derived(tax.t && lin.r ? tax.t : null)
  const spSql = $derived(obis.r && osp.r ? obisSpeciesSql(osp.r.url, speciesLookupUrl(obis.r.release), obis.r.placeId, { eov, taxonId: appliedTax?.id ?? null }) : '')
  const counts = $derived(obis.r && osp.r ? speciesCounts(osp.r.list, obis.r.summary.latest?.decade ?? null) : null)
  const warn = $derived(obis.r && counts ? speciesCheck(counts, obis.r.summary) : null)
  // the filter and the sort act on the whole list; the first SHOWN of what is left are drawn until "Show all"
  const chips = $derived(osp.r ? eovChips(osp.r.list, eov) : [])
  const byEov = $derived(osp.r ? filterEov(osp.r.list, eov) : [])
  // a taxon waits for its record and its lineages (the list is not drawn unfiltered meanwhile); one that cannot be resolved is not applied, and says so
  const taxonPending = $derived(!!taxon && (tax.phase === 'resolving' || (tax.phase === 'ok' && lin.phase !== 'ok' && lin.phase !== 'error')))
  const byTaxon = $derived(appliedTax && lin.r ? filterTaxon(byEov, lin.r.lineages, appliedTax.id) : byEov)
  const matched = $derived(osp.r && !taxonPending ? sortSpecies(filterSpecies(byTaxon, query), sort) : [])
  const filtered = $derived(!!eov || (!!tax.t && !!lin.r) || !!query.trim())
  const obisShown = $derived(allObis ? matched : matched.slice(0, SHOWN))
  const arrow = (k: SpeciesSort['key']) => (sort.key === k ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : '')
  const ariaSort = (k: SpeciesSort['key']) => (sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none')
  // the download follows the filters in force (EOV group and taxon; the text box and the sort do not change the file)
  const dl = $derived(osp.r && !taxonPending ? speciesDownload(placeId, byTaxon, { eov, taxon: appliedTax?.name, total: osp.r.list.length }) : null)
  const obisCsvHref = $derived(dl ? URL.createObjectURL(new Blob([dl.csv], { type: 'text/csv' })) : '')
  const kb = (b: number) => (b >= 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.round(b / 1e3)} kB`)
  const csvHref = $derived(sdm.r ? URL.createObjectURL(new Blob([sdmCsv(placeId, sdm.r.species)], { type: 'text/csv' })) : '')
  const csvName = $derived(`aquamaps_species_${placeId.replace(/[^\w.-]+/g, '_')}.csv`)
  const shown = $derived(sdm.r ? (all ? sdm.r.species : sdm.r.species.slice(0, SHOWN)) : [])
  const int = (n: number) => n.toLocaleString('en-US')
</script>

<section id="species" aria-labelledby="species-h">
  <h2 id="species-h">Species</h2>

  <h3>OBIS records in the place</h3>
  <p class="maplink"><a href={mapHref} target="_blank" rel="noopener noreferrer">Species on the map (Ocean Metrics Atlas, OBIS H3 layer) ↗</a></p>
  {#if obis.phase === 'loading'}
    <p class="muted loading" aria-live="polite">Reading the OBIS counts…</p>
  {:else if obis.phase === 'error'}
    <p class="notice">The OBIS release could not be read: {obis.msg}</p>
  {:else if obis.phase === 'none' || !obis.r}
    <p class="notice">{obis.none ? obisWaitLine(obis.none.latest, obis.none.counted, coll, collTitle) : 'The obis-h3 release has no exact counts for this place yet.'}</p>
  {:else}
    {@const s = obis.r.summary}
    <p>{obisLine(s)}</p>
    {#if fromLine}<p class="muted">{fromLine}</p>{/if}
    {#if s.decades.length}
      <div class="scroll">
        <table class="kv dec">
          <thead><tr><th>Decade</th><th>Records</th><th>Species</th><th>ES(50)</th></tr></thead>
          <tbody>
            {#each s.decades as d (d.decade)}<tr><td>{d.decade}s</td><td>{int(d.n)}</td><td>{int(d.sp)}</td><td>{d.es == null ? '–' : d.es.toFixed(1)}</td></tr>{/each}
          </tbody>
        </table>
      </div>
    {/if}
    {#if s.byEov.length}<p class="muted">By EOV group, every year: {s.byEov.map((e) => `${eovLabel(e.eov)} ${int(e.sp)} species`).join(', ')}.</p>{/if}
    <p class="muted">Counted point-in-polygon on this place's own boundary (exact, not by hexagon) from obis-h3 release {obis.r.release.release}
      (OBIS snapshot {obis.r.release.obis_snapshot ?? '–'}, WoRMS {obis.r.release.worms_version ?? '–'}).</p>

    <h4>Species with records in the place</h4>
    {#if osp.phase === 'loading'}
      <p class="muted loading" aria-live="polite">Reading the species list…</p>
    {:else if osp.phase === 'error'}
      <p class="notice">The species list of the release could not be read: {osp.msg}</p>
    {:else if osp.phase === 'none' || !osp.r || !counts}
      <p class="notice">The release has no species file for this collection yet ({obis.r.coll}).</p>
    {:else}
      <p>{speciesCountLine(counts)}</p>
      {#if warn}<p class="notice" role="status">{warn}</p>{/if}
      {#if chips.length > 1 || eov}
        <div class="chips" role="group" aria-label="EOV group">
          {#each chips as c (c.key)}
            <button class="eovchip" type="button" aria-pressed={c.key === 'all' ? !eov : eov === c.key} onclick={() => onfilter({ eov: c.key === 'all' ? null : c.key })}>{c.label} <span class="cn">{int(c.n)}</span></button>
          {/each}
        </div>
      {/if}
      {#if osp.r.list.length > 1}
        <form class="taxon" onsubmit={submitTaxon}>
          <label>Taxon <input type="search" bind:value={taxonText} placeholder="a WoRMS name: Cetacea, Scombridae" aria-controls="obis-species" autocomplete="off" spellcheck="false" /></label>
          <button class="btn secondary small" type="submit" disabled={!taxonText.trim()}>Narrow</button>
          {#if taxon}<button class="btn secondary small" type="button" onclick={() => onfilter({ taxon: null })}>Clear taxon</button>{/if}
        </form>
        {#if tax.phase === 'resolving'}
          <p class="muted loading" aria-live="polite">Looking up “{taxon}” in WoRMS…</p>
        {:else if tax.phase === 'none'}
          <p class="notice" role="status">WoRMS has no name “{taxon}”: type a full name (a species, genus, family, order or class), not applied.</p>
        {:else if tax.phase === 'error'}
          <p class="notice" role="status">The taxon could not be looked up in WoRMS ({tax.msg}); not applied.</p>
        {:else if tax.phase === 'ok' && tax.t}
          {#if lin.phase === 'loading'}
            <p class="muted loading" aria-live="polite">Reading the lineages of the place's species…</p>
          {:else if lin.phase === 'error'}
            <p class="notice" role="status">The release's lineage file could not be read ({lin.msg}); the taxon is not applied.</p>
          {:else if lin.phase === 'ok'}
            <p class="muted" role="status">Taxon <a href={wormsUrl(tax.t.id)} target="_blank" rel="noopener noreferrer">{taxonLabel(tax.t)}</a>: {int(byTaxon.length)} of {int(byEov.length)} species{eov ? ` of ${eovLabel(eov)}` : ''}.</p>
          {/if}
        {/if}
        <p class="filter"><label>Filter <input type="search" bind:value={query} placeholder="name, group or IUCN code" aria-controls="obis-species" /></label>
          {#if filtered}<span class="muted" role="status">{int(matched.length)} of {int(osp.r.list.length)}</span>{/if}</p>
      {/if}
      {#if obisShown.length}
        <div class="scroll">
          <table class="kv sp osp" id="obis-species">
            <thead><tr>
              <th aria-sort={ariaSort('name')}><button class="sortb" type="button" onclick={() => (sort = nextSort(sort, 'name'))}>Species{arrow('name')}</button></th>
              <th aria-sort={ariaSort('records')}><button class="sortb" type="button" onclick={() => (sort = nextSort(sort, 'records'))}>Records{arrow('records')}</button></th>
              <th aria-sort={ariaSort('last')}><button class="sortb" type="button" onclick={() => (sort = nextSort(sort, 'last'))}>First–last year{arrow('last')}</button></th>
            </tr></thead>
            <tbody>
              {#each obisShown as s (s.nameKey)}
                <tr>
                  <td><a href={s.worms} target="_blank" rel="noopener noreferrer"><i>{s.name}</i></a><span class="muted grp">{groupOf(s)}{#if s.redlist}{' · '}IUCN {s.redlist}{/if}</span></td>
                  <td class="n">{int(s.n)}</td>
                  <td class="n">{s.yearMin == null ? '–' : s.yearMin === s.yearMax ? s.yearMin : `${s.yearMin}–${s.yearMax ?? ''}`}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {:else if taxonPending}
        <p class="muted loading" aria-live="polite">Narrowing the list to “{taxon}”…</p>
      {:else if filtered}
        <p class="muted">No species match {query.trim() ? `“${query.trim()}” with` : ''} the filters above.</p>
      {/if}
      <div class="row">
        {#if matched.length > SHOWN}<button class="btn secondary small" type="button" aria-expanded={allObis} onclick={() => (allObis = !allObis)}>{allObis ? `Show the first ${SHOWN}` : `Show all ${int(matched.length)}`}</button>{/if}
        {#if dl}<a class="btn secondary small" href={obisCsvHref} download={dl.name}>Species list (CSV)</a>{/if}
        {#if links}<a class="btn secondary small" href={links.mapper} target="_blank" rel="noopener noreferrer">Explore in OBIS ↗</a>
          <a class="btn secondary small" href={links.checklist} target="_blank" rel="noopener noreferrer">OBIS checklist for the box (JSON) ↗</a>{/if}
      </div>
      {#if dl}<p class="muted">{dl.line} Saved as {dl.name}; the Reproduce query below gives the same species.</p>{/if}
      <p class="muted">Ranked by records; a name that carries several AphiaIDs is one species, as in the counts above. The group is the EOV group of the release's species table (fish, hard corals, mangroves, marine mammals, seabirds, seagrasses, sea turtles), else the OBIS class;
        the chips count species names. A taxon is a WoRMS name looked up by its REST API; its species are those whose lineage (the AphiaID, then its ancestors) holds it.
        Read {kb(osp.r.rowBytes)} of the {obis.r.coll} species file ({osp.r.groupsRead} of {osp.r.groups} row {osp.r.groups === 1 ? 'group' : 'groups'}) and {kb(osp.r.lookupBytes)} of the species names ({osp.r.lookupGroupsRead} of {osp.r.lookupGroups} row groups){#if lin.r}, then {kb(lin.r.bytes)} of the lineage file ({lin.r.groupsRead} of {lin.r.groups}) for the taxon{/if}.
        The OBIS mapper and checklist are for the place's box, not its boundary.</p>
    {/if}
    <details class="repro">
      <summary>Reproduce</summary>
      <p><span class="muted">Values:</span> <a href={obis.r.url}>{obis.r.url}</a></p>
      <pre><code>{sql}</code></pre>
      <p><CopyButton text={sql} label="Copy DuckDB SQL" /></p>
      {#if spSql}
        <p><span class="muted">Species:</span> <a href={osp.r?.url}>{osp.r?.url}</a></p>
        <pre><code>{spSql}</code></pre>
        <p><CopyButton text={spSql} label="Copy species SQL" /></p>
      {/if}
    </details>
  {/if}

  <h3>Species from AquaMaps (habitat suitability models)</h3>
  {#if sdm.phase === 'loading'}
    <p class="muted loading" aria-live="polite">Reading the AquaMaps cells of the place…</p>
  {:else if sdm.phase === 'error'}
    <p class="notice">The AquaMaps species could not be read: {sdm.msg}</p>
  {:else if sdm.phase === 'large' || !sdm.r}
    <p class="notice">This place is too large to list its AquaMaps species cell by cell here (more than 200,000 cells of 0.05°): <a href={atlasHref('aquamaps_eov', placeId, name, ATLAS_APP, bbox)} target="_blank" rel="noopener noreferrer">open it in the atlas ↗</a>.</p>
  {:else}
    <p>{sdmLine(sdm.r.species, sdm.r.cells, sdm.r.hook.grid.res)}</p>
    {#if shown.length}
      <div class="scroll">
        <table class="kv sp">
          <thead><tr><th>Species</th><th>Group</th><th>Cells</th><th>Suitability, mean (best)</th></tr></thead>
          <tbody>
            {#each shown as s (s.aphiaId)}
              <tr>
                <td>{#if s.worms}<a href={s.worms} target="_blank" rel="noopener noreferrer"><i>{s.name}</i></a>{:else}<i>{s.name}</i>{/if}{#if s.common}<span class="muted">{' · '}{s.common}</span>{/if}{#if s.redlist}<span class="muted">{' · '}IUCN {s.redlist}</span>{/if}</td>
                <td>{eovLabel(s.group ?? 'other')}</td>
                <td class="n">{int(s.cells)}</td>
                <td class="n">{Math.round(s.meanSuit)}% <span class="muted">({s.maxSuit}%)</span></td>
              </tr>
            {/each}
          </tbody>
        </table>
      </div>
    {/if}
    <div class="row">
      {#if sdm.r.species.length > SHOWN}<button class="btn secondary small" type="button" aria-expanded={all} onclick={() => (all = !all)}>{all ? `Show the first ${SHOWN}` : `Show all ${int(sdm.r.species.length)}`}</button>{/if}
      <a class="btn secondary small" href={csvHref} download={csvName}>Species list (CSV)</a>
      <a class="btn secondary small" href={atlasHref('aquamaps_eov', placeId, name, ATLAS_APP, bbox)} target="_blank" rel="noopener noreferrer">Open in the atlas ↗</a>
    </div>
    <p class="muted">The cells are those of the 0.05° grid whose centre falls inside the place (a part too small for one counts the cell under it), read from the atlas's
      AquaMaps EOV share ({sdm.r.tiles} {sdm.r.tiles === 1 ? 'tile' : 'tiles'} of 5°); a species is listed when its modelled suitability is at least 1% in one of them. {#if sdm.r.license}Licence {sdm.r.license}.{/if}</p>
    {#if sdm.r.citation}<p class="muted cite">{sdm.r.citation}</p>{/if}
  {/if}
</section>

<style>
  h3 { margin: 12px 0 4px; font-size: 1rem; }
  h4 { margin: 12px 0 4px; font-size: .95rem; }
  .scroll { overflow-x: auto; max-width: 100%; }
  .dec, .sp { font-size: 13px; }
  .dec { width: auto; }
  .dec th, .sp th { width: auto; padding-right: 16px; }
  .dec td, .sp td { overflow-wrap: anywhere; }
  .sp { width: 100%; }
  .sp .n { white-space: nowrap; }
  .osp .grp { display: block; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0; }
  .eovchip { font: inherit; font-size: 13px; padding: 3px 10px; border: 1px solid var(--border-strong); border-radius: 999px; background: transparent; color: var(--text); cursor: pointer; }
  .eovchip[aria-pressed='true'] { background: var(--accent); border-color: var(--accent); color: var(--accent-text); }
  .eovchip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .eovchip .cn { opacity: .75; font-variant-numeric: tabular-nums; }
  .taxon { margin: 4px 0; display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .taxon label { display: flex; gap: 8px; align-items: center; flex: 1 1 260px; max-width: 420px; }
  .filter { margin: 4px 0; display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  .filter label { display: flex; gap: 8px; align-items: center; flex: 1 1 260px; max-width: 420px; }
  .sortb { all: unset; cursor: pointer; font-weight: inherit; color: var(--link); }
  .sortb:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .maplink { margin: 4px 0 8px; }
  .repro { font-size: 12.5px; }
  .repro summary { cursor: pointer; color: var(--link); }
  .repro pre { white-space: pre-wrap; overflow-wrap: anywhere; }
  .cite { font-size: 12.5px; }
</style>

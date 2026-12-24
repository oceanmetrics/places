<script lang="ts">
  import { layerLabel, type IndexPlace, type PlaceFeature } from '@oceanmetrics/places'
  import { onDestroy, onMount } from 'svelte'
  import Credit from '../lib/Credit.svelte'
  import CopyButton from '../lib/CopyButton.svelte'
  import Indicators from '../lib/Indicators.svelte'
  import Layers from '../lib/Layers.svelte'
  import Reports from '../lib/Reports.svelte'
  import Species from '../lib/Species.svelte'
  import ValuesDownload from '../lib/ValuesDownload.svelte'
  import { obisColls, obisTargets } from '../lib/species'
  import { ATLAS_APP, atlasHref, type Box } from '../lib/layers'
  import type { TilesLegend } from '../lib/map/cmems'
  import { loadErddapLayers } from '../lib/map/erddapLayers'
  import { gridKeyParts, stageLine, stepKind, type ErddapLayer, type GridProgress } from '@oceanmetrics/map/layers'
  import { buildSearch, parseView } from '../lib/grammar'
  import { compareHref, DEFAULT_LAYER, EMPTY_LAYER_LINE, nowMonth, PAGE_ANCHORS, recordLayer } from '../lib/thenNow'
  import { handOver, movedPlace, movedUrl, takeOver } from '../lib/oldLinks'
  import { loc, navigate } from '../lib/router.svelte'
  import { replacedBy } from '../lib/searchRank'
  import { placeTitle } from '../../scripts/shell-lib.mjs'
  import { BASE, findCopies, findPlace, manifest, loadManifest, shown } from '../lib/data.svelte'
  import { searchText, type Found } from '../lib/placeRead'
  import {
    calcofiLink, derivedHighlight, derivedLine, drawnElsewhere, erddapLink, NOT_ELSEWHERE, fmtValue, geojsonSql, keepsGeometry, layerForPlace, layerPath, noFileLine, offersFiles, fileLinks, placePath, sanitizeHtml, viaTitle, withBase,
  } from '../lib/helpers'

  let { id }: { id: string } = $props()

  let feature = $state<PlaceFeature | null>(null)
  let status = $state<'loading' | 'ok' | 'missing' | 'error'>('loading')
  let message = $state('')
  let copies = $state<IndexPlace[]>([])   // the same place in other layers (index group_id)
  let copiesRead = $state(false)
  let row = $state<IndexPlace | null>(null) // the index row: link back to the source, and all a reference place without per-place geometry has
  let missingRow = $state(false)             // the index lists the id, but its collection's file does not hold it
  // a derived place (FAO high seas until 2026-12-22) is drawn as the one `via` feature it stands for (its row's `source_id`), highlighted;
  // the rest of its layer only when that feature cannot be read (helpers.ts `derivedHighlight`)
  let viaFeat = $state<PlaceFeature | null>(null)
  let viaRead = $state<'none' | 'loading' | 'ok' | 'failed'>('none')

  // the layer under the map and its period, from the query (grammar.ts); the ERDDAP collections of the gazetteer for the picker
  const view = $derived(parseView(loc.search))
  let erddap = $state<ErddapLayer[]>([])
  let legend = $state<TilesLegend | null>(null)
  // the layer's slice as it loads (PlacesMap `onprogress`): the line over the map, and the step the period control shows
  let progress = $state<GridProgress | null>(null)
  const under = $derived(erddap.find((l) => l.id === gridKeyParts(view.layer)?.id) ?? null)
  // the grain of the layer's steps: a chart of that grain moves the map's date (the page's time cursor, lib/cursor.ts)
  // (the slice's own word first: a layer added from a URL is not in the list; a daily tile layer says so with its legend)
  const layerGrain = $derived(!view.layer ? null : view.layer.startsWith('cmems:') ? legend?.info?.grain ?? 'month' : progress?.kind ?? (under ? stepKind(under.step) : null))

  onMount(async () => {
    loadErddapLayers().then((ls) => { erddap = ls }).catch(() => { erddap = [] })
    await loadManifest()
    try {
      // the index first, by range (placeRead.ts): an id it does not hold is "not found" at once, with no collection read
      const got = takeOver<Found>(`p/${id}`) ?? await findPlace(id)
      // an old link (/p/NMS:<CODE> once the gazetteer holds ONMS:<CODE>): the canonical place was read, so the
      // address takes its id without a history entry and what was read goes with it (oldLinks.ts)
      const to = movedPlace(id, got.id || null)
      if (to) { handOver(`p/${to}`, got); navigate(movedUrl(placePath(to), location), { replace: true }); return }
      row = got.row
      const refOnly = !got.feature && !!got.row && manifest.layers.some((l) => l.slug === got.row!.collection && keepsGeometry(l))
      if (got.feature || refOnly) {
        feature = got.feature; status = 'ok'
        const r = got.row
        if (!got.feature && r?.source_id && manifest.layers.some((l) => l.collection === r.collection && l.kind === 'derived')) {
          viaRead = 'loading'
          findPlace(r.source_id).then((v) => { if (v.feature) { viaFeat = derivedHighlight(v.feature, r); viaRead = 'ok' } else viaRead = 'failed' })
            .catch(() => { viaRead = 'failed' })
        }
        findCopies(got.row!).then((c) => { copies = c }).catch(() => { copies = [] }).finally(() => { copiesRead = true })
      } else {
        status = 'missing'
        missingRow = !!got.row
      }
    } catch (e) {
      status = 'error'
      message = String((e as Error).message ?? e)
    }
  })

  const attrs = $derived((feature?.properties ?? (row ? { ...row, bbox: undefined, centroid: undefined, also: undefined } : {})) as Record<string, unknown>)
  const layer = $derived(feature || row || manifest.status === 'ok' ? layerForPlace(manifest.layers, id, attrs, feature?.collection ?? row?.collection) : undefined)
  const isRef = $derived(keepsGeometry(layer))
  // `download: false` (Marine Regions): read in code, never offered as a file: no parquet link, SQL or GeoJSON of the boundary
  const files = $derived(!isRef ? fileLinks(layer, BASE) : { parquet: null, pmtiles: null })
  const url = $derived(files.parquet ?? '')
  const sourceUrl = $derived(String(row?.url ?? attrs.url ?? '') || '')
  const servedBy = $derived(feature?.served_by ? new URL(feature.served_by).host : '')
  const sel = $derived(isRef && layer && viaRead !== 'ok' && viaRead !== 'loading' ? [{ slug: layer.slug, colour: null, opacity: null, width: null }] : [])
  const name = $derived(String(attrs.name ?? id))
  // the same title the prerendered shell carries (scripts/prerender-shells.mjs), the id until the place is read
  $effect(() => { document.title = placeTitle(status === 'ok' ? name : id) })
  const rows = $derived(Object.entries(attrs).filter(([k, v]) => k !== 'name' && k !== 'place_id' && v !== undefined))
  const sql = $derived(url ? geojsonSql(url, id) : '')
  const geojsonHref = $derived(feature && !isRef && offersFiles(layer) ? URL.createObjectURL(new Blob([JSON.stringify(feature)], { type: 'application/geo+json' })) : '')
  const fileName = $derived(id.replace(/[^\w.-]+/g, '_') + '.geojson')
  const ownColl = $derived(feature?.collection ?? row?.collection ?? layer?.collection ?? null)
  // the twin notice (searchRank.ts): a computed place whose copy in a preferred computed collection has replaced it says so
  const replaced = $derived(ownColl ? replacedBy({ collection: ownColl, place_id: id }, copies) : null)
  const replacedLayer = $derived(replaced ? manifest.layers.find((l) => l.collection === replaced.collection) : undefined)
  // the gazetteer collections that hold the place (its own, then its copies'): the OBIS files and the report sets are by collection
  const placeColls = $derived(obisColls(ownColl, copies))
  // where the place's exact OBIS counts may be: its own collection, its copies', a sanctuary's earlier id (species.ts)
  const targets = $derived(obisTargets(id, ownColl, copies))
  const collTitle = (c: string) => { const l = manifest.layers.find((x) => x.collection === c); return l ? layerLabel(l) : c }
  // the layer slot is offered on a polygon place; with none chosen the map says what can go under it, with one click to MUR SST
  const polygon = $derived(!!feature && /Polygon$/.test(feature.geometry?.type ?? ''))
  const murSst = $derived(erddap.find((l) => DEFAULT_LAYER.startsWith(`grid:${l.id}:`)) ?? null)
  const emptyThenNow = $derived(murSst ? compareHref({ place: id, layer: DEFAULT_LAYER, t: nowMonth(null, murSst.time), coll: ownColl }) : null)
  // a computed sanctuary's empty map leads with the layer its record is of (thenNow.ts `recordLayer`); MUR SST stays beside it
  const lead = $derived(recordLayer(ownColl, id, erddap.map((l) => l.id)))
  const addLayer = (layer: string) => navigate(loc.path + buildSearch({ layer, t: null }, loc.search), { replace: true })
  // the Species section's EOV chip and taxon box are the query's `eov=` and `taxon=` (a replace, like the layer: no history entry per click)
  const setSpeciesFilter = (v: { eov?: string | null; taxon?: string | null }) => navigate(loc.path + buildSearch(v, loc.search) + location.hash, { replace: true })
  const bbox = $derived(((feature?.bbox ?? row?.bbox) as Box | undefined) ?? null)
  // the bar's Atlas door opens the atlas on the place shown (App.svelte, navItems.ts)
  $effect(() => { shown.place = status === 'ok' ? { id, name, bbox, drawn: !isRef } : null })
  onDestroy(() => { shown.place = null })
</script>

<main class="page">
  <p class="muted"><a href={withBase('/', BASE)}>Map</a> / place</p>
  <h1>{status === 'ok' ? name : id}</h1>
  <p class="muted">{id}{#if layer}{' '}· layer <a href={withBase(layerPath(layer.slug), BASE)}>{layerLabel(layer)}</a>{/if}</p>
  {#if status === 'ok' && replaced}
    <p class="notice replaced">This place has been replaced by <a href={withBase(placePath(replaced.place_id), BASE)}>{replaced.name} ({replaced.place_id})</a>, the same place in the layer {replacedLayer ? layerLabel(replacedLayer) : replaced.collection}.</p>
  {/if}
  {#if status === 'ok'}
    <nav class="jump" aria-label="On this page">
      {#each PAGE_ANCHORS as a, i (a.id)}{#if i}<span aria-hidden="true">{' · '}</span>{/if}<a href={`#${a.id}`}>{a.label}</a>{/each}
    </nav>
  {/if}

  {#if status === 'loading'}
    <p class="muted">Loading…</p>
  {:else if status === 'missing'}
    <p class="notice">
      {#if missingRow}The places index lists <code>{id}</code>, but its layer's file does not hold it yet: the layer may be being republished.
      {:else}No published layer holds a place with the id <code>{id}</code>.{/if}
      <a href={withBase(`/?q=${encodeURIComponent(searchText(id))}`, BASE)}>Search the places for “{searchText(id)}”</a>.
    </p>
  {:else if status === 'error'}
    <p class="notice">The place could not be read: {message}</p>
  {/if}

  {#if status === 'ok'}
    {#if sourceUrl || layer?.source_link?.href}
      <p class="source">
        {#if sourceUrl}<a class="btn secondary small" href={sourceUrl} target="_blank" rel="noopener noreferrer">View at {layer?.source_link?.title ?? 'the source'} ↗</a>{/if}
        {#if layer?.source_link?.href}<span class="muted">Source: <a href={layer.source_link.href} target="_blank" rel="noopener noreferrer">{layer.source_link.title}</a>{#if servedBy}{' · boundary served by '}<code>{servedBy}</code>{/if}{#if layer?.kind === 'raster' && !feature}{" · shown from the source's map tiles"}{/if}</span>{/if}
      </p>
    {/if}
    {#if layer?.kind === 'derived'}<p class="muted">{derivedLine(layer, manifest.layers)}</p>{/if}
    <div class="mapbox" id="map">
      {#await import('../lib/PlacesMap.svelte')}
        <p class="muted">Loading the map…</p>
      {:then m}
        <m.default highlight={feature ?? viaFeat} popups={false} selected={sel} layers={manifest.layers} fit={!feature && row ? row.bbox : null}
          layerKey={feature ? view.layer : null} t={view.t} slicePlace={feature ? id : null} onlegend={(l) => { legend = l }} onprogress={(p) => { progress = p }} />
      {/await}
      {#if polygon && view.layer && progress?.stage}
        <div class="note loading" role="status">
          <span>{stageLine(progress, progress.host ?? under?.host ?? null, progress.kind ?? stepKind(under?.step))}</span>
          <span class="bar" aria-hidden="true"></span>
        </div>
      {/if}
      {#if polygon && !view.layer}
        <div class="note empty" role="note">
          <span>{EMPTY_LAYER_LINE}</span>
          {#if murSst}
            <span class="acts">
              {#if lead}<button class="btn small" type="button" onclick={() => addLayer(lead)}>Sea surface temperature, daily, with its record</button>{/if}
              <button class="btn small" class:secondary={!!lead} type="button" onclick={() => addLayer(DEFAULT_LAYER)}>MUR SST, latest month</button>
              {#if emptyThenNow}<a class="btn secondary small" href={emptyThenNow} target="_blank" rel="noopener">Then vs Now ↗</a>{/if}
            </span>
          {:else}
            <a href="#layer-under">choose one below</a>
          {/if}
        </div>
      {/if}
    </div>
    {#if polygon}
      <div class="under">
        {#await import('../lib/LayerUnder.svelte') then m}
          <m.default layers={erddap} layerKey={view.layer} t={view.t} {legend} placeId={id} coll={ownColl} {progress} {bbox} />
        {/await}
      </div>
      <!-- the place's record of that layer, tied to the map's date (a lazy chunk: timeBar.ts) -->
      {#if view.layer}{#await import('../lib/TimeBar.svelte') then m}<m.default placeId={id} {name} layerKey={view.layer} t={view.t} layers={erddap} {legend} />{/await}{/if}
    {/if}

    <!-- the metrics and the OBIS decades are on the page's one time cursor, tied to the map's date (lazy: lib/cursor/) -->
    <Indicators placeId={id} {layer} {copies} t={view.t} {layerGrain} />

    {#if copiesRead}
      <Species placeId={id} {name} eov={view.eov} taxon={view.taxon} onfilter={setSpeciesFilter} geometry={feature && /Polygon$/.test(feature.geometry?.type ?? '') ? feature.geometry as never : null} {bbox} {targets} coll={ownColl} {collTitle} t={view.t} {layerGrain} />
    {/if}

    <Layers placeId={id} {name} {bbox} {erddap} drawn={!isRef} />

    {#if copiesRead}<Reports placeId={id} {name} {placeColls} />{/if}

    {#if copies.length}
      <h2>Same place in other layers</h2>
      <p class="muted">Each layer keeps its own boundary, version and licence.</p>
      <ul class="copies">
        {#each copies as c (c.collection + '/' + c.place_id)}
          {@const cl = manifest.layers.find((l) => l.collection === c.collection)}
          <li><a href={withBase(placePath(c.place_id), BASE)}>{cl ? layerLabel(cl) : c.collection}</a> <span class="muted">· {c.place_id}{c.version ? ` · v${c.version}` : ''}</span></li>
        {/each}
      </ul>
    {/if}

    <h2>Metadata</h2>
    <table class="kv">
      <tbody>
        <tr><th>place_id</th><td>{id}</td></tr>
        {#each rows as [k, v] (k)}
          <tr><th>{k}</th><td>{fmtValue(v)}</td></tr>
        {/each}
      </tbody>
    </table>

    <h2>Licence, attribution and citation</h2>
    {#if layer}
      <Credit {layer} />
    {:else}
      <table class="kv"><tbody>
        <tr><th>Licence</th><td>{fmtValue(attrs.license)}</td></tr>
        <tr><th>Attribution</th><td>{@html sanitizeHtml(String(attrs.attribution ?? '–'))}</td></tr>
      </tbody></table>
      <p class="notice">
        {#if manifest.status === 'error'}The layers manifest could not be loaded, so the full citation cannot be shown.
        {:else}No layer in the manifest covers this place's collection, so the full citation cannot be shown.{/if}
      </p>
    {/if}

    <h2>Use in</h2>
    <div class="row">
      {#if layer && drawnElsewhere(layer)}
        <a class="btn secondary" href={atlasHref(null, id, name, ATLAS_APP, bbox)} target="_blank" rel="noopener noreferrer">Atlas</a>
        <a class="btn secondary" href={calcofiLink(layer.slug)} target="_blank" rel="noopener noreferrer">CalCOFI explore</a>
      {/if}
      <a class="btn secondary" href={erddapLink(id)} target="_blank" rel="noopener noreferrer">erddap-places</a>
      <a class="btn secondary" href={withBase(`/?${layer ? `layers=${layer.slug}&` : ''}place=${id}`, BASE)}>This map</a>
    </div>
    {#if layer && !drawnElsewhere(layer)}<p class="muted">{NOT_ELSEWHERE}</p>{/if}

    <h2>Downloads</h2>
    <ValuesDownload placeId={id} />
    <h3>The boundary</h3>
    {#if layer?.kind === 'derived'}
      <p>These places are computed by Ocean Metrics from {viaTitle(layer, manifest.layers)}; their geometry stays internal, so there is no download.</p>
    {:else if isRef}
      <p>The source asked that its data not be republished, so there is no copy here:
        {#if layer?.raster?.link}<a href={layer.raster.link} target="_blank" rel="noopener noreferrer">get it from {layer.source_link?.title ?? 'the source'}</a>{:else}get it from the source{/if}.</p>
    {:else if !offersFiles(layer)}
      <p>{noFileLine(layer)}
        {#if layer?.source_link?.href}<a href={layer.source_link.href} target="_blank" rel="noopener noreferrer">{layer.source_link.title ?? 'The publisher'}</a>{/if}</p>
    {:else}
      <div class="row">
        {#if url}<a class="btn secondary" href={url}>Collection GeoParquet</a>{/if}
        <a class="btn secondary" href={geojsonHref} download={fileName}>GeoJSON (this place)</a>
      </div>
      {#if sql}
        <h4>Or copy this DuckDB SQL to write GeoJSON from the parquet</h4>
        <pre>{sql}</pre>
        <CopyButton text={sql} label="Copy SQL" />
      {/if}
    {/if}
  {/if}
</main>

<style>
  .copies { margin: 0 0 8px; padding-left: 1.2rem; }
  .source { display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: center; margin: 4px 0 0; }
  .jump { margin: 2px 0 0; font-size: 14px; color: var(--text-muted); }
  .mapbox { position: relative; height: 22rem; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; margin: 12px 0; }
  /* a note on the card surface over the top left of the map: the empty state (what can go under it), or the layer loading */
  .note {
    position: absolute; top: 10px; left: 10px; z-index: 2; max-width: min(24rem, calc(100% - 70px)); display: flex; flex-direction: column; gap: 6px;
    padding: 8px 10px; background: var(--bg-card); border: 1px solid var(--border-strong); border-radius: 8px; box-shadow: 0 1px 4px rgb(0 0 0 / 0.18);
    font-size: 13.5px; line-height: 1.35; color: var(--text);
  }
  .empty .acts { display: flex; flex-wrap: wrap; gap: 6px; }
  /* the control under the map arrives a moment after the page: its row's height is kept, so nothing below it moves */
  .under { min-height: 3.6rem; }
  /* the bar moves by transform alone, so it keeps moving while the page's own work holds the main thread */
  .loading { overflow: hidden; padding-bottom: 11px; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 3px; background: var(--border); }
  .bar::after { content: ''; position: absolute; inset: 0; width: 40%; background: var(--link); animation: slide 1.3s ease-in-out infinite; will-change: transform; }
  @keyframes slide { from { transform: translateX(-100%); } to { transform: translateX(250%); } }
  @media (prefers-reduced-motion: reduce) { .bar::after { animation: none; width: 100%; opacity: 0.6; } }
  :global(section[id]), .mapbox { scroll-margin-top: 12px; }
  @media (max-width: 600px) { .mapbox { height: 16rem; } .note { font-size: 12.5px; padding: 6px 8px; } .loading { padding-bottom: 9px; } }
</style>

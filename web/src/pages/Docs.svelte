<script lang="ts">
  import { BASE } from '../lib/data.svelte'
  import TryThese from '../lib/TryThese.svelte'
  import { layersJsonUrl, recipes, REPO_URL, stacRoot, withBase } from '../lib/helpers'

  const r = recipes(`${BASE}boem_wind_leases/places.parquet`)
  const manifestFields = 'slug, title, collection, kind, raster, display, download, source_link, pmtiles, source_layer, geom_type, n, updated, version, paint, authority, place_type, bbox, attribution, attribution_html, license, license_url, citation'
</script>

<main class="page">
  <h1>Docs</h1>
  <p class="muted">The gazetteer is a set of static files: no server and no API key. Read them from the web, a notebook or an app.</p>

  <TryThese />

  <h2>STAC catalog</h2>
  <p>The root is a <a href="https://stacspec.org">STAC</a> 1.1 catalog, one collection per source layer.</p>
  <pre>{stacRoot(BASE)}</pre>
  <p>Each collection folder holds <code>places.parquet</code> (GeoParquet 1.1, WKB geometry, EPSG:4326, <code>bbox</code> struct, split at ±180),
    <code>places.pmtiles</code> (vector tiles, layer name = collection slug), <code>style.json</code>, <code>README.md</code>, <code>AGENTS.md</code> and <code>provenance.json</code>.</p>

  <h2>layers.json</h2>
  <p>The manifest apps read: one row per map layer.</p>
  <pre>{layersJsonUrl(BASE)}</pre>
  <p>Fields: <code>{manifestFields}</code>. It is the contract between this site, CalCOFI explore, erddap-places and the atlas.
    The places index (search across all layers, no geometry) is <code>{BASE}index/places_index.parquet</code>.</p>
  <p>A row with <code>download: false</code> (only ever written as false: the Marine Regions layers, and
    <code>fao_high_seas</code>, the high seas cut by FAO major fishing area, whose pieces keep Marine Regions geometry) is an ordinary vector row
    whose <code>pmtiles</code> and <code>parquet</code> are for apps to read in code. Do not link them for people: show the
    <code>source_link</code> and say the files are available from the publisher.</p>
  <p>A row with <code>kind: "raster"</code> is a reference layer: it is drawn from its publisher's own tile service
    (<code>raster.tiles</code>, an XYZ template) and links to the data at <code>raster.link</code>. There is no
    <code>places.pmtiles</code> or <code>places.parquet</code> for it here.</p>
  <p>A row with <code>kind: "derived"</code> holds pieces computed from a reference collection (no layer is one since
    2026-12-22, when <code>fao_high_seas</code> got vector tiles of its own). It has no <code>places.pmtiles</code> or
    <code>places.parquet</code> either: the geometry of its places stays internal. <code>display</code> =
    <code>{'{'}via, id_from{'}'}</code> says how a map draws it: take the PMTiles of the layer <code>via</code> and keep the
    features whose <code>place_id</code> equals the <code>source_id</code> of one of the derived layer's index rows
    (<code>id_from</code> names the column that value comes from). Each place is drawn as that feature, with the derived layer's own
    <code>paint</code>, and a click selects the derived place, not the feature's own. The JavaScript client does this in
    <code>addLayer</code> (a MapLibre filter <code>["in", ["get", "place_id"], ["literal", ids]]</code>); an app that cannot find
    <code>via</code> should list the layer but not draw it.</p>
  <p>Every row's <code>source_link</code> names the source gazetteer or publisher to credit and link back to. Each index
    row's <code>url</code> is that place's own page at the source (its Marine Regions page, a Navigator site's managing
    authority), and <code>source_id</code> its id there.</p>

  <h2>URL grammar</h2>
  <p>The map and the apps share one grammar:</p>
  <pre>?layers=slug,…&amp;ovs=slug:token,…;…&amp;place=&lt;place_id&gt;</pre>
  <p>The first layer is drawn on top and <code>layers=off</code> means none. <code>ovs=</code> colours a layer's places, as in the Atlas
    (<code>@oceanmetrics/places/style</code>): <code>c</code> and six hex digits one colour, <code>r</code> a ramp (okabe, viridis, cividis,
    magma, spectral_r), <code>w2</code> or <code>w3</code> the outline, <code>f0</code> or <code>f2</code> the fill, <code>p</code>, a colour
    and an id one place's own. Example: <a href={withBase('/?layers=fao_major_areas&ovs=fao_major_areas:rviridis,pd55e00FAO:67', BASE)}><code>?layers=fao_major_areas&amp;ovs=fao_major_areas:rviridis,pd55e00FAO:67</code></a>.</p>

  <h2>Read the parquet</h2>
  <p>Filtering on the <code>bbox</code> struct lets DuckDB skip row groups, so only the matching rows cross the network.</p>
  <h3>DuckDB</h3>
  <pre>{r.duckdb}</pre>
  <h3>Python</h3>
  <pre>{r.python}</pre>
  <h3>R</h3>
  <pre>{r.r}</pre>
  <p class="muted">A place that crosses the antimeridian is stored in two parts; query both sides, or use the JavaScript client's <code>getPlace(id, {'{'} unwrap: true {'}'})</code>.</p>

  <h2>JavaScript client</h2>
  <pre>import {'{'} listLayers, addLayer, search, getPlace, creditsFor {'}'} from '@oceanmetrics/places'</pre>
  <p>The client lists layers, draws them on a MapLibre map, searches the index, fetches one place and builds the credit line. See the
    <a href="https://github.com/oceanmetrics/platform/tree/main/packages/places">client README</a>.</p>

  <h2>Source and rules</h2>
  <p>Code, sources and the licence tiers are in the repository: <a href={REPO_URL}>{REPO_URL}</a>.</p>
</main>

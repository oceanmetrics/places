<script lang="ts">
  // the site's map (home, layer and place pages): MapLibre 6 through `@oceanmetrics/map` (`setupMapLibre`, once a page, in
  // map/setup.ts), the basemap `composeStyle` builds (CARTO's style with the GEBCO sea floor, isobaths, land mask and
  // undersea names, both themes: map/basemap.ts), the gazetteer layers through the places client, a highlighted place,
  // popups and identify, every layer through the shared style (`ovs=`, `@oceanmetrics/places/style` by the lazy style chunk:
  // a faint fill, the first layer in its published colours, the next in the palette's, a ramp's colours once the layer's
  // places are read), and on the place page the layer under the map: a `grid` slot (`@oceanmetrics/map` `gridSlot` over
  // the engine's slice of the place's own lobes at `t`, map/gridKind.ts) or a `cmems` slot (Copernicus Marine's own tiles at
  // the month of `t` and the query's `lvl` (metres down), map/cmems.ts, a lazy chunk) mounted under the land mask; a link to a grid a
  // tile layer replaces is rewritten to that layer (`gridToCmems`, with `replaceState`). a layer added from a URL (web 0.10.2)
  // has its source beside its key (`src=`): a grid is read from that ERDDAP at the query's `lvl` (map/urlLayer.ts), a tile
  // layer's product is read and registered before its slot is made (map/cmems.ts `ensureCmemsProduct`). what is the
  // basemap's is the layer ids of the style set (`basemapLayerIds`); a theme flip carries every other layer into the next
  // style (`carryLayers`), then the place layers go back under the names.
  import { Map as MlMap, NavigationControl, Popup, ScaleControl } from 'maplibre-gl'
  import type { GeoJSONSource, IControl, MapGeoJSONFeature, Point, LngLat, StyleSpecification } from 'maplibre-gl'
  import 'maplibre-gl/dist/maplibre-gl.css'
  import { basemapLayerIds, carryLayers, isSlotLayer, parseLayerKey, RAMPS, registerSlotKind, seaSurfaceId, slotFor } from '@oceanmetrics/map'
  import type { GridSlot, LayerSlot } from '@oceanmetrics/map'
  import { addLayer, creditsFor, displaySource, identify, layerLabel, removeLayer, layerId, DRAW_KINDS, type BBox, type DerivedPiece, type Layer, type PlaceFeature } from '@oceanmetrics/places'
  import { onMount, untrack } from 'svelte'
  import { placesBeforeId, styleCredit, styleFor } from './map/basemap'
  import { setupMap } from './map/setup'
  import { gridKind } from './map/gridKind'
  import { cellWords, tileCellLines } from '@oceanmetrics/map/layers'
  import { copyOrSave, mapPicture, pictureCredit, pictureName } from './map/picture'
  import { periodLabel, stepDate, stepLabel, type GridProgress } from '@oceanmetrics/map/layers'
  import type { CmemsInfo, CmemsSlot, TilesLegend } from './map/cmems'
  import { buildSearch, PAL_PARAM, parsePal, parseSrc, parseView, SRC_PARAM, type LayerSel, type Projection } from './grammar'
  import { drawable, layerPath, pieceProps, sanitizeHtml, withBase, fmtDate, placePath } from './helpers'
  import { BASE, styleRules } from './data.svelte'
  import type { RampColors } from './style/draw'
  import { loc, navigate } from './router.svelte'
  import { theme } from './theme.svelte'

  interface Props {
    /** layers on the map, first on top */
    selected?: LayerSel[]
    /** the layers' styles, the page's `ovs=` (an old link's `layers=` fields in `selected` are read too); null = each in its default style */
    styleValue?: string | null
    /** the manifest (to find a layer by slug) */
    layers?: Layer[]
    /** a place drawn on top, with a fit to its bounds when it changes */
    highlight?: PlaceFeature | null
    /** bounds to fit once the map loads (e.g. a layer page), when there is no highlight */
    fit?: BBox | null
    /** click a feature: popup with name/status/attribution (off for the place page) */
    popups?: boolean
    onpick?: (placeId: string | null) => void
    onlayererror?: (slug: string) => void
    /** the layer under the map (`grid:<dataset>:<variable>`), sliced by `slicePlace`'s polygon; null for none */
    layerKey?: string | null
    /** the period the layer is drawn at (`2024-07`); null = the dataset's latest */
    t?: string | null
    /** the place whose polygon masks the layer (its own lobes are sliced) */
    slicePlace?: string | null
    /** the layer's legend, each time it changes (null when there is none); a Copernicus Marine slot adds its own legend line (`line`) */
    onlegend?: (legend: TilesLegend | null, credit: string | null) => void
    /** the layer's slice as it loads: what it is doing, the step it draws, the record's last day (null with no layer) */
    onprogress?: (progress: GridProgress | null) => void
  }
  let { selected = [], styleValue = null, layers = [], highlight = null, fit = null, popups = true, onpick, onlayererror, layerKey = null, t = null, slicePlace = null, onlegend, onprogress }: Props = $props()

  let el: HTMLDivElement
  let map: MlMap | undefined
  let ready = $state(false)
  let on = new Set<string>()        // slugs currently on the map
  // derived layers on the map: the piece each drawn `via` feature stands for, by the feature's place_id (= the piece's source_id)
  const pieceOf = new Map<string, Map<string, DerivedPiece>>()
  let queue: Promise<void> = Promise.resolve()
  const failed = new Set<string>()

  const HL = 'place-hl'

  // credit line control: the basemap plus creditsFor() of what is visible ----
  class CreditsControl implements IControl {
    box = document.createElement('div')
    body = document.createElement('div')
    btn = document.createElement('button')
    constructor() {
      this.box.className = 'maplibregl-ctrl credits-ctrl'
      this.btn.type = 'button'
      this.btn.className = 'credits-btn'
      this.btn.textContent = 'i'
      this.btn.title = 'Data credits'
      this.btn.setAttribute('aria-label', 'Show or hide data credits')
      this.btn.setAttribute('aria-expanded', 'false')
      // closed until asked for, at every width (Ben 2026-12-20: open, the box covered a third of a place's map)
      this.btn.addEventListener('click', () => this.btn.setAttribute('aria-expanded', String(this.box.classList.toggle('open'))))
      this.body.className = 'credits-body'
      this.box.append(this.body, this.btn)
      this.set('')
    }
    layers = ''
    base = ''
    slot = ''
    set(html: string) { this.layers = html; this.draw() }
    setSlot(text: string) { this.slot = text; this.draw() }
    setBase(html: string) { this.base = html; this.draw() }
    draw() {
      this.body.innerHTML = [this.layers, this.slot ? escapeHtml(this.slot) : '', this.base].filter(Boolean).map(sanitizeHtml).join(' · ')
    }
    onAdd() { return this.box }
    onRemove() { this.box.remove() }
  }
  const credits = new CreditsControl()
  const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  // fit padding that keeps the fitted bounds clear of the zoom/projection buttons (right) and the credits box (bottom) ----
  // (with a layer under the map the date control sits over the bottom edge, TimeBar.svelte `.onmap`: 36 px, 8 px up on a
  // wide map and 38 px up, above the scale and the credits button, on a narrow one)
  const fitPadding = () => {
    const h = el?.clientHeight ?? 0
    const ctl = !untrack(() => layerKey) ? 0 : typeof matchMedia === 'function' && matchMedia('(max-width: 760px)').matches ? 84 : 56
    return { top: 32, left: 32, right: 56, bottom: Math.min(Math.max(32, ctl, credits.box.offsetHeight + 16), Math.round(h / 3)) }
  }

  // projection: globe by default, mercator with ?proj=mercator; the button writes the URL, the URL drives the map ----
  const proj = $derived(parseView(loc.search).proj)
  class ProjectionControl implements IControl {
    box = document.createElement('div')
    btn = document.createElement('button')
    constructor() {
      this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group'
      this.btn.type = 'button'
      this.btn.innerHTML = '<span class="maplibregl-ctrl-icon" aria-hidden="true"></span>'
      this.btn.addEventListener('click', () => {
        const next: Projection = proj === 'globe' ? 'mercator' : 'globe'
        navigate(loc.path + buildSearch({ proj: next }, loc.search), { replace: true })
      })
      this.box.append(this.btn)
    }
    set(p: Projection) {
      // maplibre's own globe icons: plain = "switch to globe", -enabled = "switch to flat map"
      this.btn.className = p === 'globe' ? 'maplibregl-ctrl-globe-enabled' : 'maplibregl-ctrl-globe'
      this.btn.title = p === 'globe' ? 'Flat map (Mercator)' : 'Globe'
      this.btn.setAttribute('aria-label', p === 'globe' ? 'Switch to a flat Mercator map' : 'Switch to the globe')
    }
    onAdd() { return this.box }
    onRemove() { this.box.remove() }
  }
  const projCtrl = new ProjectionControl()

  // copy the picture (audit row 12): the map as drawn, with its credit line under it, to the clipboard or a file ----
  class PictureControl implements IControl {
    box = document.createElement('div')
    btn = document.createElement('button')
    constructor() {
      this.box.className = 'maplibregl-ctrl maplibregl-ctrl-group'
      this.btn.type = 'button'
      this.btn.className = 'picture-btn'
      this.btn.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 4h3l2-2h6l2 2h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2m8 3a5 5 0 1 0 0 10 5 5 0 0 0 0-10m0 2a3 3 0 1 1 0 6 3 3 0 0 1 0-6"/></svg>'
      this.btn.title = 'Copy the picture (with its credits)'
      this.btn.setAttribute('aria-label', 'Copy the map as a picture with its credits')
      this.btn.addEventListener('click', () => void this.take())
      this.box.append(this.btn)
    }
    async take() {
      if (!map) return
      const date = new Date().toISOString().slice(0, 10)
      const text = pictureCredit({
        title: highlight?.properties?.name ? String(highlight.properties.name) : null,
        layer: credits.slot || null,
        // the place's own layer is credited too: on a place page it is drawn as the highlight, not as a layer of the list
        credits: [credits.layers, String(highlight?.properties?.attribution ?? ''), credits.base],
        url: location.href, date,
      })
      const how = await copyOrSave(mapPicture(map, text, theme.dark), pictureName(slicePlace ?? highlight?.id ?? null, date)).catch(() => null)
      this.btn.title = how === 'copied' ? 'Copied: paste the picture anywhere' : how === 'saved' ? 'Saved as a file' : 'The picture could not be made'
      this.btn.dataset.done = how ?? 'error'
      setTimeout(() => { this.btn.title = 'Copy the picture (with its credits)'; delete this.btn.dataset.done }, 2500)
    }
    onAdd() { return this.box }
    onRemove() { this.box.remove() }
  }

  const refreshCredits = async () => {
    const slugs = selected.map((s) => s.slug).filter((s) => layers.some((l) => l.slug === s && drawable(l, layers)))
    try { credits.set(slugs.length ? await creditsFor(slugs, { html: true }) : '') } catch { credits.set('') }
  }

  // the style rules (the lazy style chunk, style/index.ts, asked for by data.svelte.ts): asked for once, beside the map;
  // without them (a failed load) a layer is drawn in its published look ----
  const rules = styleRules
  // each ramp's colours, made once a layer's places are read (`madeN` redraws), and the ramps asked for
  let ramps: RampColors = {}
  let madeN = $state(0)
  const asked = new Set<string>()

  // sync the selected layers with the map (serialised: addLayer is async) ----
  async function doSync(sel: LayerSel[], value: string | null) {
    const m = map
    if (!m) return
    const st = await rules()
    if (map !== m) return
    // a derived layer whose `via` layer is missing is listed (the layer list says why) but not drawn
    const want = sel.filter((s) => layers.some((l) => l.slug === s.slug && drawable(l, layers)))
    const slugs = new Set(want.map((w) => w.slug))
    const plan = st?.planOf(value, sel, layers)
    for (const s of [...on]) if (!slugs.has(s)) { removeLayer(m, s); on.delete(s); pieceOf.delete(s) }
    for (const w of want) {
      try {
        await addLayer(m, w.slug, { ...(st && plan ? st.optionsOf(plan, w.slug, ramps) : null), beforeId: below() })
        on.add(w.slug)
        if (layers.find((l) => l.slug === w.slug)?.kind === 'derived' && !pieceOf.has(w.slug)) {
          const d = await displaySource(w.slug)
          if (d) pieceOf.set(w.slug, new Map([...d.pieces].reverse().map((p) => [p.source_id, p])))   // the first piece of a source_id wins
        }
      } catch (e) {
        console.warn(`places: layer ${w.slug} not drawn`, e)
        if (!failed.has(w.slug)) { failed.add(w.slug); onlayererror?.(w.slug) }
      }
    }
    restack(m, want)
    // the ramps still to make: each layer's places read once, then drawn again in their colours
    if (st && plan) for (const r of st.rampsToMake(plan, ramps)) {
      const k = `${r.slug}|${r.ramp}`
      if (asked.has(k)) continue
      asked.add(k)
      st.rampColours(r.slug, r.ramp, BASE).then((colors) => {
        if (colors) { ramps = { ...ramps, [r.slug]: { ramp: r.ramp, colors } }; madeN++ }
      }, () => { asked.delete(k) })
    }
  }

  /** draw order: first entry on top; move bottom-up under the names, then the highlight above every place layer */
  function restack(m: MlMap, want: LayerSel[] = selected) {
    const b = below()
    for (const w of [...want].reverse()) for (const k of DRAW_KINDS) if (m.getLayer(layerId(w.slug, k))) m.moveLayer(layerId(w.slug, k), b)
    for (const id of [`${HL}-fill`, `${HL}-line`, `${HL}-point`]) if (m.getLayer(id)) m.moveLayer(id, b)
    // the layer under the map stays under the land mask (it may have been mounted on the boot style, which has none)
    if (sea && m.getLayer(sea)) for (const l of m.getStyle().layers) if (isSlotLayer(l.id)) m.moveLayer(l.id, sea)
  }

  $effect(() => {
    if (!ready) return
    const sel = selected.map((s) => ({ ...s })), _l = layers.length, value = styleValue, _n = madeN
    void _l; void _n
    queue = queue.then(() => doSync(sel, value)).then(refreshCredits).then(fitOnce)
  })

  // the `fit` bounds, once, after the first credits refresh: the padding needs the credits box at its final height
  let fitPending = true
  function fitOnce() {
    if (!fitPending || !map) return
    fitPending = false
    if (fit && !highlight) map.fitBounds([[fit[0], fit[1]], [fit[2], fit[3]]], { padding: fitPadding(), maxZoom: 10, duration: 0 })
  }

  // the highlighted place ----
  let lastFit = ''
  /** the highlight's data (again after a restyle: the style diff can hand the source back as it was when carried) */
  function drawHighlight(m: MlMap) {
    const src = m.getSource(HL) as GeoJSONSource | undefined
    if (!src) return
    if (!highlight) { src.setData({ type: 'FeatureCollection', features: [] }); lastFit = ''; return }
    src.setData(highlight as any)
    const key = String(highlight.id)
    if (key !== lastFit && highlight.bbox) {
      lastFit = key
      const [w, s, e, n] = highlight.bbox as BBox
      m.fitBounds([[w, s], [e, n]], { padding: fitPadding(), maxZoom: 10, duration: 600 })
    }
  }
  $effect(() => {
    void highlight
    if (ready && map) untrack(() => drawHighlight(map!))
  })

  // popup ----
  function popupContent(f: Pick<MapGeoJSONFeature, 'properties' | 'source'>): HTMLElement {
    const p = f.properties ?? {}
    const slug = String(f.source).replace(/^places:/, '')
    const layer = layers.find((l) => l.slug === slug)
    const root = document.createElement('div')
    root.className = 'popup'
    const h = document.createElement('strong')
    h.textContent = String(p.name ?? p.NAME ?? p.place_id ?? (layer ? layerLabel(layer) : slug))
    root.append(h)
    const line = (label: string, v: unknown) => {
      if (v == null || v === '') return
      const d = document.createElement('div')
      d.className = 'popup-row'
      d.textContent = `${label}: ${v}`
      root.append(d)
    }
    line('Layer', (layer ? layerLabel(layer) : slug))
    line('Status', p.status)
    line('Status date', p.status_date ? fmtDate(String(p.status_date)) : null)
    const links = document.createElement('div')
    links.className = 'popup-row'
    if (p.place_id) {
      const a = document.createElement('a')
      a.href = withBase(placePath(String(p.place_id)), BASE)
      a.textContent = 'Place page'
      links.append(a, ' · ')
    }
    const la = document.createElement('a')
    la.href = withBase(layerPath(slug), BASE)
    la.textContent = 'Layer page'
    links.append(la)
    if (p.url && /^https?:\/\//.test(String(p.url))) {      // the place's own page at its source (e.g. Marine Regions)
      const sa = document.createElement('a')
      sa.href = String(p.url)
      sa.target = '_blank'
      sa.rel = 'noopener'
      sa.textContent = layer?.source_link?.title ? `At ${layer.source_link.title}` : 'At source'
      links.append(' · ', sa)
    }
    root.append(links)
    if (layer?.attribution_html || layer?.attribution) {
      const at = document.createElement('div')
      at.className = 'popup-attr'
      at.innerHTML = sanitizeHtml(layer.attribution_html || layer.attribution)
      root.append(at)
    }
    return root
  }

  // the GetFeatureInfo box: 101 x 101 screen pixels round the click (the point at the centre pixel, so a buffer for
  // lines matches the screen); off the globe's edge, a small box in degrees ----
  function clickBox(m: MlMap, pt: Point, ll: LngLat): BBox {
    const a = m.unproject([pt.x - 50, pt.y + 50]), b = m.unproject([pt.x + 50, pt.y - 50])
    const ok = [a.lng, a.lat, b.lng, b.lat].every(Number.isFinite) && a.lng < b.lng && a.lat < b.lat
    if (ok) return [a.lng, a.lat, b.lng, b.lat]
    const d = 0.01
    return [ll.lng - d, ll.lat - d, ll.lng + d, ll.lat + d]
  }

  // ---- the basemap: the style in force, and what of it is the basemap's ----
  let basemap = new Set<string>()
  let sea: string | null = null
  let before: string | null = null
  const below = () => (before && map?.getLayer(before) ? before : undefined)
  function setBasemap(style: StyleSpecification) {
    basemap = basemapLayerIds(style)
    sea = seaSurfaceId(style)
    before = placesBeforeId(style.layers)
    credits.setBase(styleCredit(style))
  }
  // the tiers on (or a theme flip): the next style, every layer of ours carried over, then the places back under the names
  let restyleSeq = 0
  let styledDark: boolean | null = null
  async function restyle(m: MlMap, d: boolean) {
    const seq = ++restyleSeq
    const next = await styleFor(d, true)
    if (seq !== restyleSeq || map !== m) return
    const old = basemap
    m.setStyle({ ...next, projection: { type: untrack(() => proj) } }, { diff: true, transformStyle: carryLayers((id) => !old.has(id)) })
    setBasemap(next)
    styledDark = d
    const after = () => { restack(m); drawHighlight(m); placeSlot(m) }
    if ((m as unknown as { style?: { _loaded?: boolean } }).style?._loaded !== false) after()
    else m.once('style.load', after)
  }

  onMount(() => {
    let dead = false
    let ro: ResizeObserver | null = null
    let made: MlMap | null = null
    void rules()   // the style rules load beside the map: no layer is drawn before its style is known
    void (async () => {
      await setupMap()
      const d = untrack(() => theme.dark)
      // the boot style is CARTO's own: the first paint never waits on the terrain tiers, which come on at `load`
      const style = await styleFor(d, false)
      if (dead) return
      const m = (made = new MlMap({
        // the whole globe on a first visit; the flat map opens closer, as before
        container: el, style: { ...style, projection: { type: untrack(() => proj) } }, center: [-121, 36], zoom: untrack(() => proj) === 'globe' ? 2 : 3.4,
        attributionControl: false, hash: false, renderWorldCopies: true,
      }))
      map = m
      setBasemap(style)
      styledDark = d
      m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
      m.addControl(projCtrl, 'top-right')
      m.addControl(new PictureControl(), 'top-right')
      m.addControl(new ScaleControl({ unit: 'metric' }), 'bottom-left')
      m.addControl(credits, 'bottom-right')
      ro = new ResizeObserver(() => m.resize())
      ro.observe(el)

      m.on('load', () => {
        projCtrl.set(untrack(() => proj))
        m.addSource(HL, { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
        const acc = '#f5b528'   // the brand's one warm spark (oceanmetrics.io/brand/v1)
        m.addLayer({ id: `${HL}-fill`, type: 'fill', source: HL, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': acc, 'fill-opacity': 0.25 } }, below())
        m.addLayer({ id: `${HL}-line`, type: 'line', source: HL, paint: { 'line-color': acc, 'line-width': 3 } }, below())
        m.addLayer({ id: `${HL}-point`, type: 'circle', source: HL, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-color': acc, 'circle-radius': 7, 'circle-stroke-color': '#000', 'circle-stroke-width': 1.5 } }, below())
        ready = true
        void restyle(m, untrack(() => theme.dark))
      })

      // a tile source that fails (a collection not published yet) is reported once, the page keeps working
      m.on('error', (e: any) => {
        const sid = String(e?.sourceId ?? '')
        if (sid.startsWith('places:')) {
          const slug = sid.slice(7)
          if (!failed.has(slug)) { failed.add(slug); onlayererror?.(slug) }
        }
      })

      // a clicked feature of a derived layer is the `via` layer's feature (an FAO area); it stands for the derived place
      const asPlace = (f: MapGeoJSONFeature): Pick<MapGeoJSONFeature, 'properties' | 'source'> => {
        const slug = String(f.source).replace(/^places:/, '')
        const piece = pieceOf.get(slug)?.get(String(f.properties?.place_id))
        const layer = layers.find((l) => l.slug === slug)
        return piece && layer ? { properties: pieceProps(piece, layer), source: f.source } : f
      }
      const interactive = () => m.getStyle().layers.filter((l) => l.id.startsWith('places:') && l.type !== 'raster').map((l) => l.id)
      // the layer under the map: a click on one of its cells pins the cell's popup, a click off them closes it
      // Copernicus Marine's tiles are images: any point of them is asked of its server (GetFeatureInfo), land included
      m.on('click', (e) => {
        if (!slot) return
        if (!tileSlot() && !cellUnder(e.lngLat.lng, e.lngLat.lat).cell) return unpin()
        pinned = { lng: e.lngLat.lng, lat: e.lngLat.lat }
        tileShown = ''
        pinCell(m)
      })
      if (!popups) m.on('mousemove', (e) => { m.getCanvas().style.cursor = tileSlot() ? 'crosshair' : slot && cellUnder(e.lngLat.lng, e.lngLat.lat).cell ? 'pointer' : '' })
      if (popups) {
        m.on('click', async (e) => {
          const ids = interactive()
          const f = ids.length ? m.queryRenderedFeatures(e.point, { layers: ids })[0] : undefined
          if (f) {
            const p = asPlace(f)
            new Popup({ maxWidth: '320px' }).setLngLat(e.lngLat).setDOMContent(popupContent(p)).addTo(m)
            if (p.properties?.place_id) onpick?.(String(p.properties.place_id))
            return
          }
          // a reference layer is the publisher's PNG tiles: ask its GetFeatureInfo what is under the point (first on top)
          const refs = selected.map((s) => layers.find((l) => l.slug === s.slug)).filter((l): l is Layer => !!l && on.has(l.slug) && l.kind === 'raster' && !!l.raster?.info_url)
          if (!refs.length) { onpick?.(null); return }
          for (const l of refs) {
            let hits: Awaited<ReturnType<typeof identify>> = []
            try { hits = await identify(l.slug, clickBox(m, e.point, e.lngLat)) } catch { continue }
            if (!hits.length) continue
            const h = hits[0]
            new Popup({ maxWidth: '320px' }).setLngLat(e.lngLat)
              .setDOMContent(popupContent({ properties: { name: h.name, place_id: h.place_id, url: h.url }, source: `places:${l.slug}` })).addTo(m)
            onpick?.(h.place_id)
            return
          }
          onpick?.(null)
        })
        m.on('mousemove', (e) => {
          const ids = interactive()
          m.getCanvas().style.cursor = ids.length && m.queryRenderedFeatures(e.point, { layers: ids }).length ? 'pointer' : ''
        })
      }
    })()

    return () => { dead = true; ro?.disconnect(); mounted?.unmount(made!); mounted = null; made?.remove(); map = undefined }
  })

  // ---- the layer under the map ----
  let slot = $state<LayerSlot | null>(null)
  let mounted: LayerSlot | null = null
  let slotSeq = 0
  const legendNow = () => {
    credits.setSlot(slot?.credit ?? '')
    const lg = slot?.legend() ?? null, cm = (slot as Partial<CmemsSlot> | null)?.legendLine
    // the palette drawn, the layer's own and, for Copernicus Marine's tiles, those its server draws: for the scale's menu
    // (web 0.10.6: the bar opens the palettes whenever the slot can draw another, `choosable`; a tile layer's own range beside it)
    const r = slot as (LayerSlot & Partial<Pick<GridSlot, 'ramp' | 'setRamp'>> & Partial<Pick<CmemsSlot, 'palettes' | 'ownRange'>>) | null
    const pal = r?.ramp ? { palette: r.ramp(), defaultPalette: slotPalette ?? r.ramp(), palettes: r.palettes ?? null, choosable: typeof r.setRamp === 'function', tileRange: r.ownRange?.() ?? null } : {}
    // a grid's slice: its own range and the cells beyond the range drawn (the colour scale's line under the bar, lib/range/)
    const g = slot as (LayerSlot & Partial<Pick<GridSlot, 'cellRange' | 'outside'>>) | null
    const cells = g?.outside ? { own: g.cellRange?.() ?? null, outside: g.outside() } : {}
    // a Copernicus Marine slot says its own line (the month drawn, the level, the server's colour scale, a month moved into
    // the record) and what its layer holds (months, depths, product), for the control and the time bar
    onlegend?.(lg && cm ? { ...lg, ...pal, line: (slot as CmemsSlot).legendLine(t ? periodLabel(t) : null), level: (slot as CmemsSlot).level(), info: tilesInfo } : lg ? { ...lg, ...pal, ...cells } : null, slot?.credit ?? null)
    if (map) pinCell(map)
  }

  // ---- a clicked cell of that layer: its value at the step drawn and the share of the cell inside the place ----
  // (erddap-places' cell popup; Ben 2026-12-20). the popup stays on its cell while the date moves, so a press of ▶ or
  // Play shows that cell's next value; a click off every cell closes it
  let cellPop: Popup | null = null
  let pinned: { lng: number; lat: number } | null = null
  // the step of the slice on the map: the step a slice names is the one shown once that slice has come back
  let comingStep: string | null = null, shownStep: string | null = null, slicing = false
  const cellUnder = (lng: number, lat: number) => {
    const g = slot as (LayerSlot & Partial<Pick<GridSlot, 'cellAt'>>) | null
    const lg = g?.legend()
    return lg && !lg.problem ? { cell: g?.cellAt?.(lng, lat) ?? null, units: lg.units ?? null } : { cell: null, units: null }
  }
  const unpin = () => { cellPop?.remove(); cellPop = null; pinned = null; tileShown = '' }
  /** the slot under the map when it is Copernicus Marine's tiles (drawn by its server, so a value is asked of it) */
  const tileSlot = (): CmemsSlot | null => {
    const s = slot as (LayerSlot & Partial<CmemsSlot>) | null
    return s?.serverDrawn && typeof s.valueAt === 'function' ? (s as CmemsSlot) : null
  }
  /** the popup of the pinned cell, written again from the slice now drawn (not while the next one is on its way) */
  function pinCell(m: MlMap) {
    if (!pinned || slicing) return
    const ts = tileSlot()
    if (ts) return void pinTile(m, ts, pinned)
    const { cell, units } = cellUnder(pinned.lng, pinned.lat)
    if (!cell) return unpin()
    const w = cellWords({ cell, units, when: shownStep })
    showPop(m, pinned, [['strong', w.value], ['span', w.when ? `on ${w.when}` : ''], ['span', w.where], ['span', w.share]])
  }
  // the point of the tiles shown in the popup, its month and depth: the legend speaks often (a palette, the tiles loading), a
  // new value is asked only when one of those changed
  let tileShown = ''
  let tileSeq = 0
  /** the value of Copernicus Marine's tiles at the pinned point, at the month and depth drawn, asked of its server */
  async function pinTile(m: MlMap, s: CmemsSlot, at: { lng: number; lat: number }) {
    // a daily layer's step is its day (map 0.6.0), a monthly one's its month
    const month = s.drawn()?.day ?? s.drawn()?.month ?? null, level = s.level()
    const key = `${at.lng},${at.lat}|${month}|${level}`
    if (key === tileShown) return
    tileShown = key
    const mine = ++tileSeq
    const words = (value: Parameters<typeof tileCellLines>[0]['value'], failed = false) =>
      tileCellLines({ value, failed, units: s.legend()?.units ?? null, month, level })
    if (!cellPop) showPop(m, at, [['span', 'Asking Copernicus Marine for the value here…']])
    let lines: string[]
    try { lines = words(await s.valueAt(at.lng, at.lat)) } catch { lines = words(null, true); tileShown = '' }
    if (mine !== tileSeq || pinned !== at || tileSlot() !== s) return
    showPop(m, at, lines.map((text, i) => [i ? 'span' : 'strong', text] as const))
  }
  /** the cell popup at a point: its lines, the first one strong */
  function showPop(m: MlMap, at: { lng: number; lat: number }, lines: readonly (readonly ['strong' | 'span', string])[]) {
    const box = document.createElement('div')
    box.className = 'cell-pop'
    for (const [tag, text] of lines) {
      if (!text) continue
      const el = document.createElement(tag)
      el.textContent = text
      box.append(el)
    }
    let pop = cellPop
    if (!pop) {
      pop = cellPop = new Popup({ maxWidth: '260px', closeOnClick: false })
      pop.on('close', () => { cellPop = null; pinned = null })   // its own close button
    }
    pop.setLngLat([at.lng, at.lat]).setDOMContent(box)
    if (!pop.isOpen()) pop.addTo(m)
  }
  const heard = (p: GridProgress) => {
    if (p.step) comingStep = stepLabel(p.step.day, p.kind ?? 'day')
    slicing = p.stage !== null
    if (!slicing) shownStep = comingStep
    onprogress?.(p)
  }
  // Copernicus Marine's tiles: the kind and its rules load with the first such key (map/cmems.ts, a chunk of its own)
  const cmems = () => import('./map/cmems')
  // the source of a layer added from a URL (`src=`): an ERDDAP server for a grid, a product for tiles; null for the catalog's
  const srcParam = $derived(parseSrc(new URLSearchParams(loc.search).get(SRC_PARAM)))
  const productOf = (key: string | null, src: string | null) => (key?.startsWith('cmems:') && src && !/^https?:/.test(src) ? src : null)
  const serverOf = (key: string | null, src: string | null) => (key?.startsWith('grid:') && src && /^https?:/.test(src) ? src : null)
  registerSlotKind('cmems', (spec, opts) => cmems().then((m) => {
    const q = untrack(() => loc.search)
    return m.cmemsPlaceSlot(spec, opts, m.depthOf(q), productOf(`cmems:${spec.id}`, parseSrc(new URLSearchParams(q).get(SRC_PARAM))))
  }))
  /** a grid that only a tile layer can draw now: USF IMaRS's ERDDAP re-served these from Copernicus Marine until it removed them */
  const mayBeReplaced = (key: string | null, src: string | null) => !src && /^grid:(cmems_|CMEMS_)/.test(key ?? '')
  let tilesInfo: CmemsInfo | null = null
  // the palette asked (`pal=`, chosen on the scale under the map), and the layer's own, read from the slot when it is made
  const palParam = $derived(parsePal(new URLSearchParams(loc.search).get(PAL_PARAM)))
  const knownPal = (p: string | null) => (p && Object.hasOwn(RAMPS, p.replace(/_r$/, '')) ? p : null)
  let slotPalette: string | null = null
  // a grid read from a URL draws one level: a new depth is a new slot (a tile layer's depth is an update, below)
  const urlLevel = $derived(serverOf(layerKey, srcParam) ? new URLSearchParams(loc.search).get('lvl') : null)
  $effect(() => {
    const key = layerKey, place = slicePlace, src = srcParam
    void urlLevel
    const seq = ++slotSeq
    const spec = parseLayerKey(key)
    comingStep = shownStep = null
    tilesInfo = null
    unpin()
    if (!spec || (spec.kind !== 'grid' && spec.kind !== 'cmems') || !place) { slot = null; untrack(() => { onlegend?.(null, null); onprogress?.(null) }); return }
    // an old link to a removed grid opens its tile equivalent, with no history entry (its `t` is kept)
    if (mayBeReplaced(key, src)) {
      untrack(() => onprogress?.(null))
      cmems().then((m) => {
        const to = m.gridToCmems(key)
        if (seq !== slotSeq) return
        if (to) navigate(loc.path + buildSearch({ layer: to }, loc.search) + location.hash, { replace: true })
        else draw(spec, place, seq, src)
      }).catch(() => { if (seq === slotSeq) draw(spec, place, seq, src) })
      return
    }
    draw(spec, place, seq, src)
  })
  function draw(spec: NonNullable<ReturnType<typeof parseLayerKey>>, place: string, seq: number, src: string | null) {
    const tiles = spec.kind === 'cmems', key = `${spec.kind}:${spec.id}`
    const server = serverOf(key, src), lvl = untrack(() => urlLevel)
    // said at once: the catalog entry, the map and the engine are still to come before the first slice speaks (no slice for tiles)
    untrack(() => onprogress?.(tiles ? null : { stage: 'grid', step: null, latest: null, ...(server ? { host: new URL(server).host } : {}) }))
    if (!tiles) registerSlotKind('grid', gridKind(place, (p) => { if (seq === slotSeq) heard(p) }, server ? { src: server, lvl: lvl && /^\d+(\.\d+)?$/.test(lvl) ? Number(lvl) : null } : null, () => scaleDomain))
    // the months and depths of a tile layer, from the capabilities the slot reads too (one request a product)
    else cmems().then((m) => m.cmemsInfo(`cmems:${spec.id}:${spec.variable}`, undefined, productOf(key, src))).then((i) => { if (seq === slotSeq) { tilesInfo = i; legendNow() } }).catch(() => {})
    slotFor(spec, { onchange: () => { if (seq === slotSeq) legendNow() } })
      .then((s) => {
        if (seq !== slotSeq) return
        const r = s as LayerSlot & Partial<Pick<GridSlot, 'ramp' | 'setRamp'>> & Partial<Pick<CmemsSlot, 'setRange'>>
        slotPalette = r.ramp?.() ?? null
        const p = knownPal(untrack(() => palParam))
        if (p) r.setRamp?.(p)
        // a custom range on Copernicus Marine's tiles: the WMTS draws over it (map 0.9.0 `setRange`)
        if (tiles) void tileRange(untrack(() => scaleParam)).then((c) => { if (seq === slotSeq) r.setRange?.(c) })
        slot = s
        legendNow()
      })
      .catch((e: unknown) => {
        if (seq !== slotSeq) return
        slot = null
        onprogress?.(null)
        onlegend?.({ title: spec.id + (spec.variable ? ` (${spec.variable})` : ''), t: stepDate(untrack(() => t)), via: tiles ? 'Copernicus Marine tiles' : 'grid slice', problem: `not drawn: ${(e as Error)?.message ?? e}` }, null)
      })
  }
  // the colour scale's range (`scale=`, web 0.10.5): a fixed one holds the grid slot's domain while the days step or play; the
  // range is read by the lazy lib/range/ (the place's statistics, the dataset's ERDDAP), loaded only when the link names a
  // scale; none (or `day`) is each slice's own range, as before. the slot reads the domain at each slice and at `repaint()`
  const scaleParam = $derived(new URLSearchParams(loc.search).get('scale'))
  let scaleDomain: [number, number] | null = null
  // a tile layer's custom pair from the link (the key's own read, ./range/link.ts, loaded only when the link names a scale)
  const tileRange = (raw: string | null): Promise<[number, number] | null> => (raw ? import('./range/link').then((m) => m.parseScale(raw).custom).catch(() => null) : Promise.resolve(null))
  // the slot paints again under the domain now (it does nothing when the range drawn is already that)
  const holdScale = (d: [number, number] | null) => {
    scaleDomain = d
    ;(mounted as (LayerSlot & Partial<Pick<GridSlot, 'repaint'>>) | null)?.repaint?.()
  }
  $effect(() => {
    const raw = scaleParam, key = layerKey, place = slicePlace, src = srcParam
    // tiles (web 0.10.6): their server draws a custom pair, else its own range; nothing to read
    if (key?.startsWith('cmems:')) {
      let dead = false
      void tileRange(raw).then((c) => { if (!dead) untrack(() => (mounted as Partial<CmemsSlot> | null)?.setRange?.(c)) })
      return () => { dead = true }
    }
    // a new choice, layer or place never keeps the range of the one before: a slice meanwhile takes its own
    scaleDomain = null
    if (!raw || !key?.startsWith('grid:') || !place) return holdScale(null)
    let dead = false
    import('./range').then((m) => m.domainFrom(raw, key, src, place)).then((d) => { if (!dead) holdScale(d) }).catch(() => { if (!dead) holdScale(null) })
    return () => { dead = true }
  })
  // a palette chosen on the scale: the slot redraws in it (null: the layer's own)
  let lastPal: string | null | undefined
  $effect(() => {
    const p = palParam
    if (lastPal !== undefined && p !== lastPal) (mounted as (LayerSlot & Partial<Pick<GridSlot, 'setRamp'>>) | null)?.setRamp?.(knownPal(p))
    lastPal = p
  })
  // the depth of a Copernicus Marine layer (`lvl=`, metres; cmems.ts `LEVEL_PARAM`, not imported here so the chunk stays
  // lazy): the slot draws the listed level nearest it
  const depthParam = $derived(new URLSearchParams(loc.search).get('lvl'))
  let lastDepth: string | null | undefined
  $effect(() => {
    const d = depthParam
    if (lastDepth !== undefined && d !== lastDepth && (mounted as Partial<CmemsSlot> | null)?.serverDrawn) {
      const s = mounted as CmemsSlot
      void cmems().then((m) => { if (mounted === s) s.update({ depth: m.parseDepth(d) }) })
    }
    lastDepth = d
  })
  /** the slot under the land mask (its data stays off the land and under the labels), and the highlight's fill cleared over it */
  function placeSlot(m: MlMap) {
    if (mounted !== slot) {
      mounted?.unmount(m)
      mounted = slot
      slot?.mount(m, sea && m.getLayer(sea) ? sea : null, stepDate(untrack(() => t)))
      restack(m)
      legendNow()
    }
    if (m.getLayer(`${HL}-fill`)) m.setPaintProperty(`${HL}-fill`, 'fill-opacity', mounted ? 0 : 0.25)
  }
  $effect(() => {
    void slot
    if (ready && map) untrack(() => placeSlot(map!))
  })
  let lastT: string | null | undefined
  $effect(() => {
    const tt = stepDate(t)
    if (lastT !== undefined && tt !== lastT && mounted) mounted.update(tt)
    lastT = tt
  })

  $effect(() => {
    const p = proj
    if (!map || !ready) return
    if (map.getProjection()?.type !== p) map.setProjection({ type: p })
    projCtrl.set(p)
  })

  // the basemap follows the app theme (header toggle or OS; src/lib/theme.svelte.ts)
  $effect(() => {
    const d = theme.dark
    if (map && ready && styledDark !== null && d !== styledDark) void restyle(map, d)
  })

  /** let a parent move the map. */
  export function fitTo(b: BBox) {
    map?.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: fitPadding(), maxZoom: 10, duration: 600 })
  }
</script>

<div class="map" bind:this={el}></div>

<style>
  .map { position: absolute; inset: 0; }
  :global(.credits-ctrl) { display: flex; align-items: flex-end; gap: 4px; max-width: min(36rem, 86vw); background: var(--bg-card); color: var(--text); font-size: 11px; line-height: 1.35; border-radius: 4px; box-shadow: 0 0 0 1px var(--border); }
  :global(.credits-ctrl .credits-body) { display: none; padding: 4px 6px; }
  :global(.credits-ctrl.open .credits-body) { display: block; }
  :global(.credits-ctrl .credits-btn) { all: unset; cursor: pointer; width: 24px; height: 24px; text-align: center; font: italic 600 14px/24px Georgia, serif; color: var(--text); }
  :global(.credits-ctrl a) { color: var(--link); }
  /* the control group is MapLibre's white in both themes, so the icon keeps its dark ink */
  :global(.maplibregl-ctrl-group .picture-btn) { display: grid; place-items: center; color: rgb(0 0 0 / 0.8); }
  :global(.maplibregl-ctrl-group .picture-btn[data-done='copied']), :global(.maplibregl-ctrl-group .picture-btn[data-done='saved']) { box-shadow: inset 0 0 0 2px #0c7288; }
  :global(.cell-pop strong) { display: block; font: 600 15px var(--mono); color: var(--text); }
  :global(.cell-pop span) { display: block; font-size: 12px; color: var(--text-muted); }
  :global(.maplibregl-popup-content) { background: var(--bg-card); color: var(--text); border-radius: 6px; padding: 10px 12px; font: 13px/1.4 var(--font); }
  :global(.maplibregl-popup-anchor-top .maplibregl-popup-tip), :global(.maplibregl-popup-anchor-top-left .maplibregl-popup-tip), :global(.maplibregl-popup-anchor-top-right .maplibregl-popup-tip) { border-bottom-color: var(--bg-card); }
  :global(.maplibregl-popup-anchor-bottom .maplibregl-popup-tip), :global(.maplibregl-popup-anchor-bottom-left .maplibregl-popup-tip), :global(.maplibregl-popup-anchor-bottom-right .maplibregl-popup-tip) { border-top-color: var(--bg-card); }
  :global(.maplibregl-popup-close-button) { color: var(--text); }
  :global(.popup .popup-row) { color: var(--text-muted); margin-top: 2px; }
  :global(.popup .popup-attr) { margin-top: 6px; font-size: 11px; color: var(--text-muted); }
  :global(.popup a) { color: var(--link); }
</style>

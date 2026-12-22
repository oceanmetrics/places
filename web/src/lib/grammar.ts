// the shared URL grammar (plan §7), the same as CalCOFI explore:
//   ?layers=slug,…                               draw order, first on top; `layers=off` = none. an old link's
//                                                `slug[:colour][:opacity][:width]` is still read (colour 6 hex digits
//                                                without `#`, a leading `#` accepted; opacity 0..1; width 0.5..4 px) and
//                                                moved into `ovs=` (style/styleQuery.ts); nothing writes those fields now
//   &ovs=<styles>                                how each layer's places are coloured: the Atlas's own key and value,
//                                                `@oceanmetrics/places/style`'s grammar (`[v1;]slug:token,…;…`), read
//                                                by the lazy style chunk (lib/style/), carried here as written
//   &place=<place_id>
//   &proj=mercator                               the map projection; absent = globe (the default)
//   &layer=<kind>:<id>[:<variable>]               the layer under the map (@oceanmetrics/map's slot key, e.g.
//                                                grid:jplMURSST41mday:sst, cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so);
//                                                absent = none
//   &lvl=<metres>                                the level a Copernicus Marine 3-D layer is drawn at, metres down (the listed
//                                                one nearest); absent = its top level. the Dashboards Map's name too (its
//                                                `depth=` is another thing). read by map/cmems.ts (a lazy chunk), not here
//   &t=<period>                                  the period the layer is drawn at: 2024, 2024-07 or 2024-07-15; absent =
//                                                the dataset's latest. the same `t` as the indicators app's hash
//   &eov=<group>                                 the Species section's EOV chip: one of the seven groups of the OBIS release's
//                                                lookup (fish, hardCorals, mangroves, marineMammals, seabirds, seagrasses,
//                                                seaTurtles); absent = all
//   &taxon=<name>                                the Species section's taxon box: a WoRMS name as typed ("Cetacea"); the page
//                                                resolves it to the subtree; absent = no taxon
//   &src=<source>                                where a layer added from a URL is read (web 0.10.2): the ERDDAP server of a
//                                                `grid:` layer (https://coastwatch.pfeg.noaa.gov/erddap) or the Copernicus Marine
//                                                product of a `cmems:` layer (GLOBAL_MULTIYEAR_PHY_001_030); absent = the
//                                                gazetteer's own catalog, as before. read by the lazy map/urlLayer.ts, not here

/** a layer of `layers=`; the colour, opacity and width are an old link's (read, never written by the app) */
export interface LayerSel {
  slug   : string
  colour : string | null
  opacity: number | null
  width  : number | null
}

export interface ViewState {
  /** null = the parameter is absent (no layers chosen); [] = `layers=off` */
  layers: LayerSel[] | null
  place : string | null
  proj  : Projection
  /** the layer under the map as its slot key (`grid:jplMURSST41mday:sst`), null for none */
  layer : string | null
  /** the period of the layer: `2024`, `2024-07` or `2024-07-15`; null = the latest */
  t     : string | null
  /** the Species section's EOV group, null = all */
  eov   : string | null
  /** the Species section's taxon, a WoRMS name as typed; null = none */
  taxon : string | null
  /** the layers' styles, `ovs=` as written (`parseOvs`); null = every layer in its default style */
  ovs   : string | null
}

export type Projection = 'globe' | 'mercator'

const HEX = /^#?([0-9a-fA-F]{6})$/

const clean = (n: number, f: (x: number) => number) => f(n)

/** parse the value of `layers=`; unparseable fields become null, an entry without a slug is dropped. */
export function parseLayers(v: string | null | undefined): LayerSel[] | null {
  if (v == null || v === '') return null
  if (v === 'off') return []
  const out: LayerSel[] = [], seen = new Set<string>()
  for (const e of v.split(',')) {
    const [slug, c, o, w] = e.split(':')
    if (!slug || seen.has(slug)) continue
    seen.add(slug)
    const hex = c ? HEX.exec(c) : null
    out.push({
      slug,
      colour : hex ? '#' + hex[1].toLowerCase() : null,
      opacity: o !== undefined && o !== '' && isFinite(+o) && +o >= 0 && +o <= 1 ? clean(+o, (x) => Math.round(x * 100) / 100) : null,
      width  : w !== undefined && w !== '' && isFinite(+w) && +w >= 0.5 && +w <= 4 ? clean(+w, (x) => Math.round(x * 2) / 2) : null,
    })
  }
  return out.length ? out : null
}

/** the value of `layers=` for a list (`off` for an empty list); trailing empty fields are dropped. */
export function serializeLayers(ls: LayerSel[]): string {
  if (!ls.length) return 'off'
  return ls.map((l) => {
    const f = [l.slug, l.colour ? l.colour.replace(/^#/, '').toLowerCase() : '', l.opacity != null ? String(l.opacity) : '', l.width != null ? String(l.width) : '']
    while (f.length > 1 && f[f.length - 1] === '') f.pop()
    return f.join(':')
  }).join(',')
}

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/

/** a period as `t=` takes it (a year, a month or a day), else null */
export const parsePeriod = (v: string | null | undefined): string | null => (v && PERIOD.test(v.trim()) ? v.trim() : null)

/** a slot key as `layer=` takes it: `<kind>:<id>[:<variable>]` with a known kind (`erddap:` is read as `grid:`; `cmems:` is Copernicus Marine's tiles), else null */
export function parseLayerParam(v: string | null | undefined): string | null {
  const m = /^(grid|cog|h3|cmems|erddap):([\w.-]+)(?::([\w.-]+))?$/.exec((v ?? '').trim())
  return m ? `${m[1] === 'erddap' ? 'grid' : m[1]}:${m[2]}${m[3] ? `:${m[3]}` : ''}` : null
}

/** the seven EOV groups of the OBIS release's species lookup (`obis:species.eov.n` of the collection) */
export const EOV_KEYS = ['fish', 'hardCorals', 'mangroves', 'marineMammals', 'seabirds', 'seagrasses', 'seaTurtles'] as const

/** a key as `eov=` takes it: one of the seven, else null (absent and "all" are both null) */
export function parseEov(v: string | null | undefined): string | null {
  const k = (v ?? '').trim()
  return (EOV_KEYS as readonly string[]).includes(k) ? k : null
}

/** a taxon as `taxon=` takes it: the typed name, trimmed and single-spaced, two to 100 characters, else null */
export function parseTaxon(v: string | null | undefined): string | null {
  const x = (v ?? '').trim().replace(/\s+/g, ' ')
  return x.length >= 2 && x.length <= 100 ? x : null
}

/** the most characters of `ovs=` carried (the Atlas's cap): a longer value is not read */
export const OVS_MAX = 4000

/** `ovs=` as carried: trimmed, at most `OVS_MAX` characters, else null. its grammar is read by the lazy style chunk */
export function parseOvs(v: string | null | undefined): string | null {
  const t = (v ?? '').trim()
  return t && t.length <= OVS_MAX ? t : null
}

/** read the view from a query string (with or without the leading `?`). */
export function parseView(search: string): ViewState {
  const p = new URLSearchParams(search)
  return {
    layers: parseLayers(p.get('layers')), place: p.get('place') || null, proj: p.get('proj') === 'mercator' ? 'mercator' : 'globe',
    layer : parseLayerParam(p.get('layer')), t: parsePeriod(p.get('t')), eov: parseEov(p.get('eov')), taxon: parseTaxon(p.get('taxon')),
    ovs   : parseOvs(p.get('ovs')),
  }
}

/** view settings that follow the user from page to page (not part of a page's own state): the projection, and the
 * layer under the map at its period, depth and palette, so the same place in another layer opens on the same layer */
export const CARRIED = ['proj', 'layer', 't', 'lvl', 'pal', 'src'] as const

// ---- the palette of the layer under the map (`pal=`, web 0.9.4) ----

/** the query parameter of the palette chosen on the scale under the map (<om-ramp>; `@oceanmetrics/map` ramp ids) */
export const PAL_PARAM = 'pal'

/** a palette id as the query carries it (`haline`, `balance_r`), else null: the layer's own */
export function parsePal(v: string | null | undefined): string | null {
  const s = (v ?? '').trim().toLowerCase()
  return /^[a-z]{2,20}(_r)?$/.test(s) ? s : null
}

/** the query with the palette set, or removed for the layer's own ('' or null) */
export function withPal(search: string, id: string | null): string {
  const p = new URLSearchParams(search)
  const v = parsePal(id)
  if (v) p.set(PAL_PARAM, v); else p.delete(PAL_PARAM)
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',')
  return s ? '?' + s : ''
}

// ---- the source of a layer added from a URL (`src=`, web 0.10.2) ----

export const SRC_PARAM = 'src'

/** a source as `src=` takes it: an http(s) address (an ERDDAP server) or a product id (Copernicus Marine), else null */
export function parseSrc(v: string | null | undefined): string | null {
  const s = (v ?? '').trim()
  return s.length <= 300 && (/^https?:\/\/[^\s"'<>]+$/.test(s) || /^[A-Z][A-Z0-9_]{5,80}$/.test(s)) ? s.replace(/\/+$/, '') : null
}

/** the query with the layer's source set (null drops it), its address left readable */
export function withSrc(search: string, src: string | null): string {
  const p = new URLSearchParams(search)
  const v = parseSrc(src)
  if (v) p.set(SRC_PARAM, v); else p.delete(SRC_PARAM)
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/')
  return s ? '?' + s : ''
}

/**
 * add the carried settings of the current query to an in-app url that does not set them itself, so a page change
 * keeps e.g. `proj=mercator`. `url` is a path with an optional query (and hash).
 */
export function carryView(url: string, current: string): string {
  const cur = new URLSearchParams(current)
  const [rest, hash = ''] = url.split('#')
  const [path, q = ''] = rest.split('?')
  const p = new URLSearchParams(q)
  let changed = false
  // a layer's source goes with that layer only: a url naming its own layer does not take the current one's
  const own = p.has('layer')
  for (const k of CARRIED) if (!p.has(k) && cur.has(k) && !(own && k === SRC_PARAM)) { p.set(k, cur.get(k)!); changed = true }
  if (!changed) return url
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%2F/gi, '/')
  return path + (s ? '?' + s : '') + (hash ? '#' + hash : '')
}

/**
 * write the view into a query string, keeping every other parameter (e.g. `base`, `theme`).
 * place ids carry a colon; it is left unescaped so links read well.
 */
export function buildSearch(view: Partial<ViewState>, current = ''): string {
  const p = new URLSearchParams(current)
  if ('layers' in view) {
    if (view.layers == null) p.delete('layers'); else p.set('layers', serializeLayers(view.layers))
  }
  if ('place' in view) {
    if (!view.place) p.delete('place'); else p.set('place', view.place)
  }
  if ('proj' in view) {
    if (view.proj === 'mercator') p.set('proj', 'mercator'); else p.delete('proj')
  }
  if ('layer' in view) {
    const l = parseLayerParam(view.layer)
    if (l) p.set('layer', l); else p.delete('layer')
  }
  if ('t' in view) {
    const t = parsePeriod(view.t)
    if (t) p.set('t', t); else p.delete('t')
  }
  if ('eov' in view) {
    const e = parseEov(view.eov)
    if (e) p.set('eov', e); else p.delete('eov')
  }
  if ('taxon' in view) {
    const x = parseTaxon(view.taxon)
    if (x) p.set('taxon', x); else p.delete('taxon')
  }
  if ('ovs' in view) {
    const o = parseOvs(view.ovs)
    if (o) p.set('ovs', o); else p.delete('ovs')
  }
  // `;` separates the layers of `ovs=` (an id's own `;` is `%3B` in the value, so `%253B` here)
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',').replace(/%3B/gi, ';')
  return s ? '?' + s : ''
}

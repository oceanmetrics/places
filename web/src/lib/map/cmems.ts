// the Copernicus Marine tiles under the place map (`@oceanmetrics/map/cmems`, 0.4.0: Copernicus Marine's own WMTS tiles of
// four global monthly products, drawn by its server for the whole ocean, in its own colours): the slot factory the map
// registers for `cmems:` keys, the choices the control under the map adds after the grids, the tile equivalent of a grid
// USF IMaRS's ERDDAP no longer serves (an old `grid:cmems_*` link opens it), the months and depths a layer holds (the period
// control and the time bar step over them), and the words of the Data line, the credit and the note. a lazy chunk of its
// own (the `cmems` size line): the control under the map loads it, the map when a `cmems:` key or a replaced grid is asked
// for, the time bar on a cmems layer; never the first load. a product's capabilities are read once a page, shared by the
// slot and the control and the time bar (`capsFetch`).
import {
  capabilitiesUrl, cmemsCredit, cmemsLayerOf, cmemsSlot, CMEMS_VARIABLES, datasetsOf, gridToCmems, layersOf, unitText, withCmemsChoices,
  type CmemsProduct, type CmemsSlot, type CmemsVariable, type WmtsLayer,
} from '@oceanmetrics/map/cmems'
import type { Box } from '../layers'
import type { LayerSpec, LegendSpec, SlotOptions } from '@oceanmetrics/map'
import type { ErddapLayer } from './gridLayer'
import type { LayerChoice, SourceLink } from './layerControl'

export { gridToCmems }
export type { CmemsSlot }

// ---- one capabilities read a product ----

interface Got { status: number; body: string }
const read = new WeakMap<typeof fetch, Map<string, Promise<Got>>>()

/**
 * `base`, with a product's capabilities (about 1 MB of XML for the physics) asked once a page: the slot, the control and the
 * time bar all read them. an answer that is not 200, or no answer, is not kept, so a retry asks again. every other request
 * (tiles go through MapLibre, not here; GetLegend, GetFeatureInfo) passes straight through
 */
export function capsFetch(base: typeof fetch = (u, i) => fetch(u, i)): typeof fetch {
  let byUrl = read.get(base)
  if (!byUrl) read.set(base, (byUrl = new Map()))
  const kept = byUrl
  return (input, init) => {
    const url = String(input instanceof Request ? input.url : input)
    if (!/[?&]request=GetCapabilities\b/i.test(url)) return base(input, init)
    let p = kept.get(url)
    if (!p) {
      p = base(url).then(async (r) => ({ status: r.status, body: await r.text() }))
      kept.set(url, p)
      p.then((g) => { if (g.status !== 200) kept.delete(url) }, () => kept.delete(url))
    }
    return p.then((g) => new Response(g.body, { status: g.status }))
  }
}
const pageFetch = capsFetch()

// ---- the key and the slot ----

/** `cmems:<dataset>:<variable>` -> its parts; null for any other key */
export function cmemsSpec(key: string | null | undefined): { id: string; variable: string } | null {
  const m = /^cmems:([\w.-]+):([\w.-]+)$/.exec((key ?? '').trim())
  return m ? { id: m[1], variable: m[2] } : null
}

/** the slot of a `cmems:` key at a depth (metres down; null: the layer's top level), its capabilities read through the page's one read */
export const cmemsPlaceSlot = (spec: LayerSpec, opts: SlotOptions, depth: number | null): Promise<CmemsSlot> =>
  cmemsSlot(spec, { ...opts, fetch: opts.fetch ?? pageFetch, depth })

// ---- the depth (`lvl=` in the query) ----

/**
 * the query parameter of the level drawn, metres down: `lvl`, as the Dashboards Map names it (its `depth=` already means
 * another thing, so both apps say `lvl=` for the tile level)
 */
export const LEVEL_PARAM = 'lvl'

/** the query's `lvl=`: metres down from the surface, 0 to 11,000; anything else (or none) is null, the top level */
export function parseDepth(v: string | null | undefined): number | null {
  const s = (v ?? '').trim()
  if (!/^\d+(\.\d+)?$/.test(s)) return null
  const d = Number(s)
  return d <= 11_000 ? d : null
}

/** the depth a query asks for */
export const depthOf = (search: string): number | null => parseDepth(new URLSearchParams(search).get(LEVEL_PARAM))

/** the query with `lvl=` set (null drops it), every other parameter kept; colons and commas left readable as grammar.ts writes them */
export function withDepth(search: string, depth: number | null): string {
  const p = new URLSearchParams(search)
  if (depth == null) p.delete(LEVEL_PARAM); else p.set(LEVEL_PARAM, String(depth))
  const s = p.toString().replace(/%3A/gi, ':').replace(/%2C/gi, ',')
  return s ? `?${s}` : ''
}

const metres = (d: number) => (d >= 100 ? d.toFixed(0) : d >= 10 ? d.toFixed(1) : d.toFixed(2))

/** a listed depth as `lvl=` writes it: to the centimetre (77.85385131835938 -> "77.85"); the slot draws the listed level nearest */
export const depthKey = (d: number): string => String(Math.round(d * 100) / 100)

/**
 * the select's value for the depth asked: the listed depth nearest it (the slot draws that one), '' for the top level
 * (the first listed, the option that writes no `lvl=`) or when none is asked
 */
export function depthValue(depth: number | null, depths: readonly number[]): string {
  if (depth == null || !depths.length) return ''
  const near = depths.reduce((b, d) => (Math.abs(d - depth) < Math.abs(b - depth) ? d : b))
  return near === depths[0] ? '' : depthKey(near)
}

/** a depth in the select: "0.49 m (the top level)" for the first, then "47.4 m", "1062 m" */
export const depthLabel = (d: number, top: boolean): string => `${metres(d)} m${top ? ' (the top level)' : ''}`

// ---- what a layer holds ----

export interface CmemsInfo {
  product: CmemsProduct
  /** the monthly dataset (no version) and the variable: what the published series and the browser's computation read */
  dataset: string
  variable: string
  /** the variable's unit in words ("°C", "PSU", "mg/m³"; '' for none), for the time bar's readouts */
  unit: string
  /** where the tile draws it: the top level of a 3-D variable, the sea floor, or a 2-D field */
  level: 'surface' | 'floor' | 'field'
  /** the variable's name and its product, as the slot's title */
  title: string
  /** the first and last month the layer holds, as first days ("1993-01-01"); null when the capabilities list none */
  first: string | null
  last: string | null
  /** the depths a 3-D variable offers (metres down, from the top level); empty for a 2-D field or the sea floor */
  depths: number[]
}

/**
 * the months and depths of a layer from its capabilities layers (the multi-year dataset and its interim twin, or one
 * analysis-forecast dataset): the first and last month of them all, and the levels of the first (the twins list the same)
 */
export function spanOf(layers: readonly Pick<WmtsLayer, 'months' | 'elevations'>[], level: 'surface' | 'floor' | 'field'): Pick<CmemsInfo, 'first' | 'last' | 'depths'> {
  const months = layers.flatMap((l) => l.months).sort()
  return {
    first: months.length ? `${months[0]}-01` : null,
    last: months.length ? `${months[months.length - 1]}-01` : null,
    depths: level === 'surface' && layers.length ? layers[0].elevations.map((e) => Math.abs(e)) : [],
  }
}

/** what the control and the time bar need of a `cmems:` key: its product, title, months and depths; null for a key not offered */
export async function cmemsInfo(key: string, fetchFn: typeof fetch = pageFetch): Promise<CmemsInfo | null> {
  const spec = cmemsSpec(key)
  const found = spec && cmemsLayerOf(spec)
  if (!found) return null
  const { product, variable } = found
  const r = await fetchFn(capabilitiesUrl(product.id))
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const layers = layersOf(await r.text(), variable.variable, datasetsOf(variable.dataset))
  return {
    product, dataset: variable.dataset, variable: variable.variable, unit: unitText(variable.units), level: variable.level,
    title: `${variable.name}, ${product.title}`, ...spanOf(layers, variable.level),
  }
}

/** the legend the map hands the page (PlacesMap `onlegend`): a Copernicus Marine slot adds its own line and what its layer holds */
export type TilesLegend = LegendSpec & { line?: string; info?: CmemsInfo | null }

// ---- the choices ----

/** the grids' layers without the variables a tile layer replaces (`gridToCmems`): their links open the tiles instead */
export function withoutReplaced(layers: readonly ErddapLayer[]): ErddapLayer[] {
  return layers.map((l) => ({ ...l, variables: l.variables.filter((v) => !gridToCmems(`grid:${l.id}:${v.name}`)) })).filter((l) => l.variables.length)
}

// ---- sea ice: only where it can occur ----

/**
 * the latitudes past which a place's box can hold sea ice. Copernicus Marine publishes no extent per variable, so its
 * sea-ice fields would be offered at the Florida Keys; these bounds are ours, and loose on purpose (never hide ice where it
 * can occur). The lowest-latitude seasonal sea ice of the world ocean is near 37 N: the Bohai Sea's Laizhou Bay (about
 * 37.2 N; the Bohai and the north Yellow Sea freeze every winter) and, in hard winters, the Chesapeake Bay (36.9 N at its
 * mouth); the Sea of Japan's and Okhotsk's ice stays north of about 42 N. In the south, the Antarctic winter ice edge
 * reaches about 55 S at its farthest (NSIDC, "Sea Ice" quick facts; South Georgia, 54 S, sees it in some winters).
 * A margin of 2 and 5 degrees: 35 N, 50 S.
 */
export const SEA_ICE_NORTH = 35
export const SEA_ICE_SOUTH = -50

/** a sea-ice field, by its CF standard name (sea_ice_*, age_of_sea_ice, *_sea_ice_velocity) or, for snow on the ice, surface_snow_thickness */
export const isSeaIce = (v: Pick<CmemsVariable, 'standardName'>): boolean =>
  /(^|_)sea_ice(_|$)/.test(v.standardName ?? '') || v.standardName === 'surface_snow_thickness'

/** whether a place's box ([west, south, east, north]) reaches a latitude where sea ice can occur; no box: yes */
export const seaIceCanReach = (box: Box | null | undefined): boolean => !box || box[3] >= SEA_ICE_NORTH || box[1] <= SEA_ICE_SOUTH

const SEA_ICE_KEYS = new Set(CMEMS_VARIABLES.filter(isSeaIce).map((v) => `cmems:${v.dataset}:${v.variable}`))

/** whether a choice is a Copernicus Marine sea-ice layer the place's box cannot reach (the layer the link names is always kept) */
const iceOut = (value: string, box: Box | null | undefined, current: string | null | undefined): boolean =>
  value !== current && SEA_ICE_KEYS.has(value) && !seaIceCanReach(box)

/**
 * the control's choices, then the Copernicus Marine layers grouped by product (`withCmemsChoices`), each with its code for a
 * tooltip; with the place's `box`, the sea-ice layers only where sea ice can occur (`seaIceCanReach`)
 */
export const cmemsMenu = (choices: readonly LayerChoice[], box?: Box | null, current?: string | null): LayerChoice[] =>
  withCmemsChoices(choices).filter((c) => !iceOut(c.value, box, current))
    .map((c) => ('code' in c || !c.value.startsWith('cmems:') ? c : { ...c, code: c.value.slice(6) }))

/** how many Copernicus Marine layers the place's box leaves out (added to the control's "not offered" count) */
export const cmemsHidden = (box: Box | null | undefined, current?: string | null): number =>
  [...SEA_ICE_KEYS].filter((k) => iceOut(k, box, current)).length

// ---- the words ----

/** where the data is: the product, by its DOI */
export const cmemsSources = (p: Pick<CmemsProduct, 'title' | 'doi'>): SourceLink[] =>
  [{ label: `${p.title}, Copernicus Marine (DOI ${p.doi})`, href: `https://doi.org/${p.doi}` }]

/** the credit line of the product (the package's `cmemsCredit`) */
export const cmemsCreditLine = (p: Pick<CmemsProduct, 'title' | 'doi'>): string => cmemsCredit(p)

/** the plain note under the control: what server-drawn tiles are not */
export const CMEMS_NOTE = "Copernicus Marine draws these tiles for the whole ocean, in its own colours and range: they are not cut to the place. The place's mean is under the map: the series published for it, or one computed in your browser."

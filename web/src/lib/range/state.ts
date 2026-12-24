// the colour scale's state under the place map (web 0.10.6): what `<om-ramp>`'s own chooser is handed (map 0.10.0, one control in
// every app: the palettes, Reversed and the colour scale, the same as on the Dashboards Map and the Atlas), and the line under the
// bar. no DOM and no words of its own: the modes, the link value, the context and the line are `@oceanmetrics/map/scale`'s, read
// through ./index.ts. a grid offers the four modes (this day, this place over its whole record, the whole dataset, a custom pair),
// its place's and its dataset's ranges read when the chooser opens or the link names one; Copernicus Marine's tiles (coloured by
// their server) offer `TILE_SCALE_MODES` (the server's own range, the default, and a custom pair the WMTS draws over). replaces
// web 0.10.5's separate picker (`range/picker.ts`). a lazy chunk with ./index.ts (the `range` size line).
import {
  datasetRangeFor, formatScale, outsideLine, parseScale, placeRangeFor, providerRange, SCALE_MODES, SCALE_PARAM, SCALE_WHY, scaleLayer, scaleLine,
  scaleWithin, TILE_SCALE_MODES, withScale,
  type DatasetRange, type PlaceRead, type ScaleContext, type ScaleLayer, type ScaleMode, type ScaleRead,
} from './index'
import type { TilesLegend } from '../map/cmems'

/** what the control under the map hands the state, again on every change */
export interface ScaleProps {
  layerKey: string
  /** the query's `src=` (a layer added from a URL) */
  src: string | null
  placeId: string
  /** the map's legend of the layer: the range drawn, its units, the slice's own range, the cells beyond, a tile server's own range */
  legend: TilesLegend
  /** the page's query, as the router has it */
  search: string
}

/** what `<om-ramp>` is given (`scale-modes`, `scale`, `scale-context`) and the line under the bar */
export interface ScaleView {
  modes: readonly ScaleMode[]
  /** the link value drawn (`scale`): null for this day; on tiles the server's own range reads as `dataset` */
  value: string | null
  context: ScaleContext
  /** the line under the bar: the scale held and the cells beyond it; '' for tiles (their legend line says their range) */
  line: string
}

/** what has been read for the layer and place shown */
export interface ScaleReads {
  layer?: ScaleLayer | null
  place?: ScaleRead<PlaceRead> | null
  dataset?: ScaleRead<DatasetRange> | null
}

const isTiles = (key: string) => key.startsWith('cmems:')

/** the view of the scale for the props and what is read so far (null while a range is read) */
export function scaleView(p: ScaleProps, r: ScaleReads = {}): ScaleView {
  const raw = new URLSearchParams(p.search).get(SCALE_PARAM)
  const units = p.legend.units ?? null
  if (isTiles(p.layerKey)) {
    const choice = scaleWithin(parseScale(raw), TILE_SCALE_MODES)
    const own = p.legend.tileRange
    return {
      modes: TILE_SCALE_MODES, value: formatScale(choice), line: '',
      context: {
        place: 'this place', variable: p.layerKey.split(':')[2] ?? '', units, custom: choice.custom,
        datasetRange: own ? providerRange(own[0], own[1]) : { why: SCALE_WHY.noDatasetRange },
      },
    }
  }
  const choice = parseScale(raw)
  const pr = r.place ?? null
  const context: ScaleContext = {
    place: pr && 'name' in pr && pr.name ? pr.name : 'this place', variable: r.layer?.variable ?? '', grain: r.layer?.grain ?? 'day', units,
    slice: p.legend.own ?? null, placeRange: pr, datasetRange: r.dataset ?? null, custom: choice.custom,
  }
  const beyond = choice.mode === 'day' ? null : outsideLine(p.legend.outside)
  const line = scaleLine(choice, context)
  return { modes: SCALE_MODES, value: formatScale(choice), context, line: beyond ? `${line} ${beyond}` : line }
}

/** the query after a choice in the chooser: on tiles, the server's own range is the default and leaves the link */
export function chosenSearch(search: string, layerKey: string, value: string | null): string {
  return withScale(search, isTiles(layerKey) && value === 'dataset' ? null : value)
}

export interface ScaleState {
  update(p: ScaleProps): void
  /** the chooser opened: read the place's and the dataset's ranges (each once a page) */
  open(): void
  destroy(): void
}

/** the state of the scale for the layer shown, handing each new view to `onview` */
export function scaleState(first: ScaleProps, onview: (v: ScaleView) => void): ScaleState {
  let p = first
  let dead = false
  let asked = false
  // the layer as the scale needs it, and the two ranges read, each for the key it was read for
  let layer: { key: string; v: ScaleLayer | null } | null = null
  let placeRead: { key: string; v: ScaleRead<PlaceRead> } | null = null
  let datasetRead: { key: string; v: ScaleRead<DatasetRange> } | null = null
  const keyOf = () => `${p.layerKey}|${p.src ?? ''}|${p.placeId}`
  const view = () => {
    const k = keyOf()
    onview(scaleView(p, {
      layer: layer?.key === k ? layer.v : null, place: placeRead?.key === k ? placeRead.v : null, dataset: datasetRead?.key === k ? datasetRead.v : null,
    }))
  }
  function load() {
    if (isTiles(p.layerKey)) return
    const k = keyOf()
    if (layer?.key !== k) {
      layer = { key: k, v: null }
      asked = false
      scaleLayer(p.layerKey, p.src).then((v) => { if (!dead && keyOf() === k) { layer = { key: k, v }; load(); view() } }).catch(() => {})
      return
    }
    const l = layer.v, mode = parseScale(new URLSearchParams(p.search).get(SCALE_PARAM)).mode
    if (!l || !(asked || mode === 'place' || mode === 'dataset')) return
    if (placeRead?.key !== k) placeRangeFor(l, p.placeId).then((v) => { if (!dead && keyOf() === k) { placeRead = { key: k, v }; view() } })
    if (datasetRead?.key !== k) datasetRangeFor(l).then((v) => { if (!dead && keyOf() === k) { datasetRead = { key: k, v }; view() } })
  }
  load()
  view()
  return {
    update(next) { p = next; load(); view() },
    open() { asked = true; load() },
    destroy() { dead = true },
  }
}

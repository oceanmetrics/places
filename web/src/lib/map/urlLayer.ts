// a layer added from a URL (web 0.10.2): a person pastes the address of any ERDDAP griddap dataset or any Copernicus Marine
// product (the "Add a layer from a URL" form under the map, UrlLayerForm.svelte), picks a variable and, where the data has
// one, a depth; the time bar keeps time. the rules and words are `@oceanmetrics/map/layers`' since map 0.7.0 (moved from here
// with their tests, shared with the Atlas): what `src=` names, the dataset read from its own server, its depths, its choices,
// the note, the query that draws it and what a paste reads. this module is the lazy chunk that holds them (the `url` size
// line) and binds the live reader: `@oceanmetrics/engine`'s `readErddapDataset` (the dataset's info table, with CORS or as
// JSONP; NOAA CoastWatch sends no CORS header), every later request on the route that answered, never with the gazetteer's
// fetch. the control under the map loads it when the query names a source or the form opens, the map's grid kind and the
// time bar when the query names an ERDDAP server; never the first load. it imports nothing of the first load's own modules
// (navSuggest.ts: a module both reach can be split out of the entry): the rules come in (`LAYER_RULES`), and the query is
// written with URLSearchParams. the form is not in this chunk: a lazy root holding it split the places client out of the
// entry (+1.5 kB, README "Size budget"). what is read is someone else's text: the page shows it as text.
import { jsonpFetch, patientFetch, readErddapDataset } from '@oceanmetrics/engine'
import {
  erddapReader, loadUrlLayer as loadWith, readPaste as readWith,
  type CmemsPaste, type LayerRules, type Pasted, type UrlLayer,
} from '@oceanmetrics/map/layers'

export {
  atLevel, depthChoices, layerSrc, LAYER_URL_HINT, levelAt, levelChoices, levelDepth, levelValue, NO_PRODUCT, readingLine, toUrlLayer, urlChoices, urlNote, urlQuery,
} from '@oceanmetrics/map/layers'
export type { LayerSrc, Pasted, UrlLayer } from '@oceanmetrics/map/layers'
/** the rules this chunk is handed (the package's `LayerRules`) */
export type PageRules = LayerRules

/** the live reader: the first request plain (a server without CORS fails at once and is asked as JSONP), the rest patient on the route that answered */
const reader = erddapReader({ readErddapDataset, jsonpFetch, patientFetch })

/** an ERDDAP dataset from its server, read once a page (a failure is not kept: a retry reads again); rejects with a sentence */
export const loadUrlLayer = (base: string, id: string, rules: Pick<LayerRules, 'toErddapLayer'>): Promise<UrlLayer> => loadWith(base, id, rules, reader)

/** read what was pasted: refused in a sentence, else the dataset or product read from its server. `cmems` is the tile chunk (map/cmems.ts), loaded by the caller */
export const readPaste = (text: string, rules: LayerRules, cmems: () => Promise<CmemsPaste>): Promise<Pasted> => readWith(text, rules, cmems, reader)

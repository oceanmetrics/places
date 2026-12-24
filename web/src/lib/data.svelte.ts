// the gazetteer connection: base url, the layers manifest and the places index, each with a status the pages can show
import { configure, getPlace, layerLabel, listLayers, type IndexPlace, type Layer } from '@oceanmetrics/places'
import { DEFAULT_BASE, slash } from './helpers'
import { CLIENT_COLUMNS, SEARCH_COLUMNS, groupStarts, indexFetch, indexFile, readColumns, toIndexPlace, type IndexFile } from './indexRead'
import { readCopies, readPlace, type Found } from './placeRead'
import type { LayerGroup } from './layerTree'
import type { SearchResult } from './searchIndex'

function resolveBase(): string {
  const q = new URLSearchParams(location.search).get('base')
  return slash(q || (import.meta.env.VITE_PLACES_BASE as string | undefined) || DEFAULT_BASE)
}

/** the data root: `?base=` > VITE_PLACES_BASE > https://storage.oceanmetrics.io/gazetteer/ */
export const BASE = resolveBase()
/** the places index (indexRead.ts reads it by range: only the columns a page needs) */
export const INDEX_URL = `${BASE}index/places_index.parquet`
// the client reads the index itself only where it must (a big layer's row groups narrowed by the place's box, a derived
// layer's pieces, a reference layer's place under a click): with `indexColumns` and a fetch that answers the index url
// from the range-read file, it gets those columns and no other (indexRead.ts `CLIENT_COLUMNS`)
configure({ base: BASE, indexColumns: CLIENT_COLUMNS, fetch: indexFetch(INDEX_URL, CLIENT_COLUMNS) })

export const manifest = $state<{ status: 'loading' | 'ok' | 'error'; layers: Layer[]; error: string }>({ status: 'loading', layers: [], error: '' })
export const index = $state<{ status: 'idle' | 'ok' | 'error'; error: string }>({ status: 'idle', error: '' })
/** the place a page shows (the Place page sets it): the bar's Atlas door opens the atlas on it (App.svelte) */
export const shown = $state<{ place: { id: string; name: string; bbox: number[] | null; drawn?: boolean } | null }>({ place: null })

let started: Promise<void> | null = null

/** load layers.json once; a failure leaves an empty list and a message (the pages render regardless). */
export function loadManifest(): Promise<void> {
  started ??= listLayers()
    .then((ls) => { manifest.layers = ls; manifest.status = 'ok' })
    .catch((e: unknown) => { manifest.status = 'error'; manifest.error = String((e as Error)?.message ?? e) })
  return started
}

/** the index file of the page load (its footer once; each column chunk read once) */
export const theIndex = (): Promise<IndexFile> => indexFile(INDEX_URL)

const deps = () => ({ file: theIndex, layers: manifest.layers, base: BASE, getPlace: (id: string, o: { slug: string; unwrap: boolean }) => getPlace(id, o) })

/** one place for a page: its index row, then its boundary from its own collection (placeRead.ts); `id` '' = not in the index */
export const findPlace = async (id: string): Promise<Found> => { await loadManifest(); return readPlace(id, deps()) }
/** the place's copies in other layers */
export const findCopies = (row: IndexPlace): Promise<IndexPlace[]> => readCopies(row, deps())

let searchRowsP: Promise<IndexPlace[]> | null = null
/** the rows the search reads: the index's search columns, read once (about 1.5 of its 5.26 MB) */
function searchable(): Promise<IndexPlace[]> {
  searchRowsP ??= theIndex().then((f) => readColumns(f, SEARCH_COLUMNS)).then((rs) => rs.map((r) => Object.assign(toIndexPlace(r), { _row: r._row as number })))
  searchRowsP.catch(() => { searchRowsP = null })
  return searchRowsP
}

// the layer list's tree is a lazy chunk too (layerTree.ts, with the place picker's rules): the pages that list layers ask
// for it beside the manifest, and draw the list once both are in
export const tree = $state<{ groups: ((layers: readonly Layer[], q?: string) => LayerGroup[]) | null }>({ groups: null })
let treeP: Promise<void> | null = null
export const loadTree = (): void => { treeP ??= import('./layerTree').then((m) => { tree.groups = m.layerGroups }, () => { treeP = null }) }

// the style chunk (style/index.ts): the rules the map draws every layer with, and the home page's control. asked for here
// by the map, beside its own chunk, and by the home page with its first layer on the map
let styleP: Promise<typeof import('./style/index') | null> | null = null
export const styleRules = () => (styleP ??= import('./style/index').catch(() => { styleP = null; return null }))

// the search's rules are a lazy chunk (searchIndex.ts, with the place picker's hit words): fetched on the box's focus
// beside the index's columns, never in the first load
let searchMod: Promise<typeof import('./searchIndex')> | null = null
const searchModule = () => { searchMod ??= import('./searchIndex'); searchMod.catch(() => { searchMod = null }); return searchMod }

/** start reading the search's columns and its rules before the first letter (the search box's focus) */
export const warmSearch = (): void => { void searchable().catch(() => {}); void searchModule().catch(() => {}) }

/**
 * search the places index, optionally within collections: one hit per place (copies in other layers in the hit's `also`),
 * best match first with one typo allowed (searchIndex.ts), each with its words, and the count of every match; on failure
 * (e.g. the index is not published yet) mark it and return none.
 */
export async function searchPlaces(q: string, limit = 12, collection?: string[]): Promise<SearchResult> {
  try {
    const [rows, { searchRows }] = await Promise.all([searchable(), searchModule(), loadManifest()])
    const rank = new Map(manifest.layers.map((l) => [l.collection, l.search_rank ?? 0]))
    const titles = new Map(manifest.layers.map((l) => [l.collection, layerLabel(l)]))
    const r = searchRows(rows, q, { limit, collection, rank: (p) => rank.get(p.collection) ?? 0, titleOf: (c) => titles.get(c) })
    index.status = 'ok'
    return r
  } catch (e) {
    index.status = 'error'
    index.error = String((e as Error)?.message ?? e)
    return { hits: [], total: 0 }
  }
}

/** the centres of some hits (a name shown twice says where each is): two small columns of their row groups */
export async function centresOf(hits: readonly IndexPlace[]): Promise<Map<number, [number, number]>> {
  const rows = hits.map((h) => (h as IndexPlace & { _row?: number })._row).filter((n): n is number => n != null)
  if (!rows.length) return new Map()
  const f = await theIndex()
  const starts = groupStarts(f.metadata)
  const groups = [...new Set(rows.map((n) => starts.findIndex((s, i) => n >= s && n < starts[i + 1])))]
  const got = await readColumns(f, ['centroid_lon', 'centroid_lat'], groups)
  const want = new Set(rows)
  return new Map(got.filter((r) => want.has(r._row as number)).map((r) => [r._row as number, [Number(r.centroid_lon), Number(r.centroid_lat)] as [number, number]]))
}

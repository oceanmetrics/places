// one place for a page (the Place page, and the home page's `?place=`): the index first, by range (indexRead.ts), then the
// place's own collection, pinned. an id the index does not hold is "not found" at once, with no collection read (audit
// PLC-06: a wrong id walked every collection's parquet for ~100 s before saying so). a reference layer's boundary is
// asked of its publisher here (the client would read the whole index for the row it already has).
import { geometryBBox, mergeGeometries, unwrapAntimeridian, type IndexPlace, type Layer, type PlaceFeature } from '@oceanmetrics/places'
import type { Geometry } from 'geojson'
import { authorityOf } from './helpers'
import { copiesOf, lookupPlace, rememberPlace, type IndexFile } from './indexRead'

export interface Found {
  /** the id the index holds the place under ('' when it holds none): the canonical one for an old link */
  id: string
  /** the row of the collection the page shows, every column; null when the index has no row */
  row: IndexPlace | null
  /** the boundary: null when the layer keeps no geometry of ours (a derived layer) or the publisher has none */
  feature: PlaceFeature | null
}

/**
 * of the rows of one place id (a place_id is unique within a collection, not across them), the one a page shows: the
 * layer whose authority is the id's own first, then the manifest's order; a row whose layer the manifest does not list last
 */
export function pickRow(rows: readonly IndexPlace[], id: string, layers: readonly Pick<Layer, 'collection' | 'authority'>[]): IndexPlace | null {
  const auth = authorityOf(id)
  const rank = (r: IndexPlace) => {
    const i = layers.findIndex((l) => l.collection === r.collection)
    if (i < 0) return 1e6
    return (layers[i].authority === auth ? 0 : layers[i].authority == null ? 1 : 2) * 1e4 + i
  }
  return [...rows].sort((a, b) => rank(a) - rank(b))[0] ?? null
}

/** what a "not found" page searches for: the id without its authority ("ONMS:FKNMX" -> "FKNMX"), which the search reads with one typo */
export const searchText = (id: string): string => (id.includes(':') ? id.slice(id.indexOf(':') + 1) : id).trim() || id

/** the copies in the order a page lists them: the layers' `search_rank` (layers.json), then the index order */
export function rankCopies<C extends Pick<IndexPlace, 'collection'>>(copies: readonly C[], layers: readonly Pick<Layer, 'collection' | 'search_rank'>[]): C[] {
  const r = (c: C) => layers.find((l) => l.collection === c.collection)?.search_rank ?? 0
  return copies.map((c, i) => [c, i] as const).sort((a, b) => r(a[0]) - r(b[0]) || a[1] - b[1]).map((x) => x[0])
}

/** a reference layer's place: its boundary from the publisher's `feature_url`, with the index row's fields; null when it has none */
export async function referenceFeature(row: IndexPlace, layer: Layer, base: string, fetchFn: typeof fetch = fetch): Promise<PlaceFeature | null> {
  const tpl = layer.raster?.feature_url
  if (!tpl || !row.source_id) return null
  const url = new URL(tpl.replace('{source_id}', encodeURIComponent(row.source_id)), base).toString()
  const r = await fetchFn(url)
  if (!r.ok) throw new Error(`${layer.slug}: HTTP ${r.status} (${new URL(url).host})`)
  const fc = await r.json()
  const feats = ((fc?.type === 'FeatureCollection' ? fc.features : [fc]) as { geometry?: Geometry; properties?: Record<string, unknown> }[]).filter((f) => f?.geometry)
  if (!feats.length) return null
  const geometry = unwrapAntimeridian(mergeGeometries(feats.map((f) => f.geometry!)))
  const { bbox: _b, centroid: _c, also: _a, ...index } = row as IndexPlace & { also?: unknown }
  return { type: 'Feature', id: row.place_id, bbox: geometryBBox(geometry), properties: { ...feats[0].properties, ...index }, geometry, collection: row.collection, served_by: url } as PlaceFeature
}

export interface PlaceDeps {
  file: () => Promise<IndexFile>
  layers: readonly Layer[]
  base: string
  getPlace: (id: string, opts: { slug: string; unwrap: boolean }) => Promise<PlaceFeature | null>
  fetch?: typeof fetch
}

/**
 * the place of a link: its index row (the canonical id's when the index holds it, oldLinks.ts), then its boundary from its
 * own collection, pinned (`getPlace(id, { slug })`), or from the publisher for a reference layer. `id` '' = not in the index
 */
export async function readPlace(asked: string, d: PlaceDeps): Promise<Found> {
  const f = await d.file()
  const lk = await lookupPlace(f, asked, d.fetch)
  const row = pickRow(lk.rows, lk.id, d.layers)
  if (!row) return { id: '', row: null, feature: null }
  rememberPlace(lk.id, row.collection)
  const layer = d.layers.find((l) => l.collection === row.collection)
  const feature = layer?.kind === 'derived' ? null
    : layer?.kind === 'raster' ? await referenceFeature(row, layer, d.base, d.fetch)
    : await d.getPlace(lk.id, { slug: row.collection, unwrap: true })
  return { id: lk.id, row, feature }
}

/** the place's copies in other layers, in the order a page lists them */
export async function readCopies(row: IndexPlace, d: Pick<PlaceDeps, 'file' | 'layers' | 'fetch'>): Promise<IndexPlace[]> {
  return rankCopies(await copiesOf(await d.file(), row, d.fetch), d.layers)
}

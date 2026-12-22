// a layer's places (id and name) for its style: the order of "From a ramp" and the control's "Colour a place". read once a
// layer from the gazetteer's per-collection index file (`index/collections/<slug>.parquet`, as the layer page's regions)
// by the site's range reader, two columns; a derived layer's file holds its own ids (`FAOHS:21`), which the client draws
// in the `via` feature that shows each. a failed read is forgotten, so the next ask reads again.
import { collectionIndexUrl } from '../helpers'
import { openIndexFile, readColumns } from '../indexRead'

export interface PlaceRow { id: string; name: string }

/** the columns read */
export const ROW_COLUMNS = ['place_id', 'name'] as const

const text = (v: unknown): string => (v == null ? '' : String(v).trim())

/** the rows as the style rules take them: a row without a place_id is left out, a name is trimmed ('' when none) */
export function rowsOf(rows: readonly Record<string, unknown>[]): PlaceRow[] {
  const out: PlaceRow[] = []
  for (const r of rows) {
    const id = text(r.place_id)
    if (id) out.push({ id, name: text(r.name) })
  }
  return out
}

const reads = new Map<string, Promise<readonly PlaceRow[]>>()

/** a layer's places, read once per page from `base`; a failed read is forgotten */
export function placesOf(slug: string, base: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<readonly PlaceRow[]> {
  const key = `${base}|${slug}`
  let p = reads.get(key)
  if (!p) {
    const url = collectionIndexUrl(base, slug)
    p = openIndexFile(url, fetchFn).then((f) => readColumns(f, ROW_COLUMNS, undefined, fetchFn)).then(rowsOf)
    p.catch(() => { if (reads.get(key) === p) reads.delete(key) })
    reads.set(key, p)
  }
  return p
}

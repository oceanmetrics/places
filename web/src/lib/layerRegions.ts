// the layer page's places, grouped by region (`LayerRegions.svelte`, a lazy chunk). the gazetteer writes one index file per
// collection, `index/collections/<slug>.parquet` (index 1.1.0, scripts/build_index.py): the places index's columns, that
// collection's rows only. `region` is the FAO major fishing area that holds a point on the place (gazetteer/hierarchy.py),
// by its English name ("Atlantic, Northwest"); null for an ocean-scale place, one far from every area, or one without
// geometry. the read takes only `place_id, name, region`, through the site's range reader (indexRead.ts): a small file
// comes whole in the footer's one range, a big one (protectedseas_mpa, 13,061 rows) as those three columns' chunks.
// a file that is missing, unreadable or older than 1.1.0 (no `region`) gives null, and the page draws nothing.
import { openIndexFile, readColumns } from './indexRead'

/** the label of the group of places without a region; it comes last */
export const NO_REGION = 'No region'
/** the columns read */
export const REGION_COLUMNS = ['place_id', 'name', 'region'] as const
/** a group lists this many places, then "Show all N" (a region of a big layer holds thousands) */
export const GROUP_PAGE = 200
/** a layer with at most this many places opens every group; a bigger one opens none */
export const OPEN_ALL_MAX = 40

export interface RegionPlace { id: string; name: string }
export interface RegionGroup { region: string | null; label: string; places: RegionPlace[] }

/** the per-collection index file of a layer */
export const collectionIndexUrl = (base: string, slug: string) => `${base}index/collections/${encodeURIComponent(slug)}.parquet`

const order = new Intl.Collator('en', { sensitivity: 'base', numeric: true })
const text = (v: unknown): string | null => {
  const s = v == null ? '' : String(v).trim()
  return s ? s : null
}

/**
 * the rows as groups: one per region, regions A-Z, the places of each A-Z by name (then id); a row with no region (null
 * or blank) goes to the last group, "No region"; a row without a place_id is left out, one without a name is named by its id
 */
export function groupByRegion(rows: readonly Record<string, unknown>[]): RegionGroup[] {
  const by = new Map<string | null, RegionPlace[]>()
  for (const r of rows) {
    const id = text(r.place_id)
    if (!id) continue
    const region = text(r.region)
    const list = by.get(region) ?? []
    list.push({ id, name: text(r.name) ?? id })
    by.set(region, list)
  }
  const byName = (a: RegionPlace, b: RegionPlace) => order.compare(a.name, b.name) || order.compare(a.id, b.id)
  return [...by.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : order.compare(a, b)))
    .map(([region, places]) => ({ region, label: region ?? NO_REGION, places: places.sort(byName) }))
}

/** the line under the heading: "285 places in 18 regions; 4 have no region." */
export function countLine(groups: readonly RegionGroup[]): string {
  const n = groups.reduce((s, g) => s + g.places.length, 0)
  const regions = groups.filter((g) => g.region !== null).length
  const none = groups.find((g) => g.region === null)?.places.length ?? 0
  // a count and its word, plural by an s (the word is never spelled as the old sanctuary slug: aliasOnce.test.ts)
  const pl = (k: number, word: string) => `${k.toLocaleString('en-US')} ${word}${k === 1 ? '' : 's'}`
  const head = regions ? `${pl(n, 'place')} in ${pl(regions, 'region')}` : pl(n, 'place')
  const tail = !none ? '' : !regions ? (n === 1 ? '; it has no region' : '; none has a region') : `; ${none.toLocaleString('en-US')} ${none === 1 ? 'has' : 'have'} no region`
  return `${head}${tail}.`
}

/** whether the groups start open: every one for a small layer, none for a big one */
export const startOpen = (groups: readonly RegionGroup[]) => groups.reduce((s, g) => s + g.places.length, 0) <= OPEN_ALL_MAX

/** the places a group lists: the first GROUP_PAGE until "Show all" */
export const shown = (g: RegionGroup, all: boolean): RegionPlace[] => (all ? g.places : g.places.slice(0, GROUP_PAGE))

/** the names that occur more than once in a group: those places also show their id, so two links never read the same */
export function repeatedNames(places: readonly RegionPlace[]): Set<string> {
  const seen = new Set<string>(), twice = new Set<string>()
  for (const p of places) (seen.has(p.name) ? twice : seen).add(p.name)
  return twice
}

/** the layer's places by region from its index file at `url`; null when the file is missing, unreadable, has no `region` column or no rows */
export async function readRegions(url: string, fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<RegionGroup[] | null> {
  try {
    const f = await openIndexFile(url, fetchFn)
    if (!f.columns.has('region') || !f.columns.has('place_id')) return null
    const groups = groupByRegion(await readColumns(f, REGION_COLUMNS, undefined, fetchFn))
    return groups.length ? groups : null
  } catch {
    return null
  }
}

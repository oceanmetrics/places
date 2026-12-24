// the time bar's reads (in its lazy chunk): the statistics Item of a unit, its parquet (hyparquet, only the columns the
// bar draws: no DuckDB, so the chart does not wait for the engine), and a dataset's latest step from its own ERDDAP. the
// rules (which Item, where its file is, what a row is) are timeBar.ts.
import { parquetMetadata, parquetReadObjects } from 'hyparquet'
import { compressors } from 'hyparquet-compressors'
import { store } from './storage'
import { findItem, STATS } from './statsItem'
import { cmemsSeriesUrls, dayOf, publishedRows, recordUrl, toSeries, type Series } from './timeBar'

// the Item of a unit and where the store keeps it are statsItem.ts since web 0.10.5 (shared with the colour scale's range)
export { findItem, STATS } from './statsItem'
export type { FoundItem } from './statsItem'

export interface RecordRead {
  series: Series
  /** the id the record was computed under: the place's own, or an earlier id when the record is carried */
  placeId: string
  carried: boolean
  /** the parquet read */
  url: string
}
/** `none`: no Item under any id of the place. `categorical`: the record is shares by class, not a series of a mean */
export type RecordResult = RecordRead | 'none' | 'categorical'

const WANT = ['date', 'mean_wt', 'mean', 'sd']

/** the place's record of a dataset's variable, whole (a daily record of 40 years is half a megabyte) */
export async function readRecord(dataset: string, variable: string, placeId: string, fetchFn: typeof fetch = fetch, root = STATS): Promise<RecordResult> {
  const found = await findItem(dataset, variable, placeId, fetchFn, root)
  if (!found) return 'none'
  if (found.item.properties?.['erddap-places:categorical']) return 'categorical'
  const url = recordUrl(root, found.url, found.item)
  const r = await fetchFn(url)
  if (!r.ok) throw new Error(`the statistics file did not answer (HTTP ${r.status})`)
  const file = await r.arrayBuffer()
  // a file written before the SD was added has no `sd` column: ask only for the columns it holds
  const have = new Set(parquetMetadata(file).schema.map((c) => c.name))
  const rows = await parquetReadObjects({ file, columns: WANT.filter((c) => have.has(c)), compressors })
  return { series: toSeries(rows as { date: unknown }[]), placeId: found.placeId, carried: found.placeId !== placeId, url }
}

/** the Copernicus Marine series published by the indicators' producer (om-extract, the same rule the browser computes) */
export const CMEMS_SERIES = store('indicators/producers/cmems/')

/**
 * the published Copernicus Marine series of a place (its top level), under its own id or an earlier one; null when none
 * is published (404; a bucket host answers 403). any other failure is thrown
 */
export async function readCmemsSeries(dataset: string, variable: string, placeId: string, fetchFn: typeof fetch = fetch, root = CMEMS_SERIES): Promise<RecordRead | null> {
  for (const c of cmemsSeriesUrls(root, dataset, variable, placeId)) {
    const r = await fetchFn(c.url)
    if (r.status === 404 || r.status === 403) continue
    if (!r.ok) throw new Error(`the published series did not answer (HTTP ${r.status})`)
    const rows = await parquetReadObjects({ file: await r.arrayBuffer(), columns: ['time_grain', 'time', 'value', 'sd'], compressors })
    return { series: toSeries(publishedRows(rows as { time_grain?: unknown }[])), placeId: c.placeId, carried: c.placeId !== placeId, url: c.url }
  }
  return null
}

/** the day of a dataset's latest step, asked of its own server (`time[last]`, one value); null when it does not say */
export async function latestStep(baseUrl: string, datasetId: string, fetchFn: typeof fetch = fetch): Promise<number | null> {
  try {
    const r = await fetchFn(`${baseUrl.replace(/\/$/, '')}/griddap/${datasetId}.json?time%5Blast%5D`)
    if (!r.ok) return null
    const v = ((await r.json()) as { table?: { rows?: unknown[][] } }).table?.rows?.[0]?.[0]
    const d = typeof v === 'string' ? dayOf(v) : NaN
    return Number.isFinite(d) ? d : null
  } catch { return null }
}

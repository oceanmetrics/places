// the indicators slot of the place page: thin wiring over @oceanmetrics/catalog/indicators, which holds the one
// implementation of the indicator cards (readers, cards, the three absences, the OBIS fold, Reproduce) shared with the
// indicators viewer. what stays here is this site's own: where the catalog is read from, and the twin lookup of
// a place that is not computed.
import { DEFAULT_INDICATORS_BASE, loadCoverage as loadCoverageOf, loadManifest as loadManifestOf, slash, slotFor as slotOf } from '@oceanmetrics/catalog/indicators'
import type { CoverageRow, IndicatorsManifest, Slot } from '@oceanmetrics/catalog/indicators'

export {
  absenceFor, absenceText, cardsFor, COVERAGE_COLUMNS, coverageFor, DEFAULT_INDICATORS_BASE, footerLine,
  foldSeriesWithoutRule, INDICATORS_APP, loadCoverage, loadManifest, methodLabel, periodOf, pickRow, placeCitation,
  placeViewHref, SHOWN_FIRST,
} from '@oceanmetrics/catalog/indicators'
export type {
  Absence, AbsenceKind, CoverageRow, IndicatorCard, IndicatorsManifest, Reproduce, Slot, StatusGlyph, TrendGlyph,
} from '@oceanmetrics/catalog/indicators'

/** the catalog root: `?indicators=` > VITE_INDICATORS_BASE > https://storage.oceanmetrics.io/indicators/ (trailing slash always) */
export function resolveIndicatorsBase(search: string, env?: string | null): string {
  const q = new URLSearchParams(search).get('indicators')?.trim()
  return slash(q || env?.trim() || DEFAULT_INDICATORS_BASE)
}

export const INDICATORS_BASE = resolveIndicatorsBase(
  typeof location !== 'undefined' ? location.search : '',
  import.meta.env?.VITE_INDICATORS_BASE as string | undefined,
)

/** what the section shows for a place: its cards, the folded OBIS line, or the absence; values urls under INDICATORS_BASE */
export const slotFor = (rows: CoverageRow[], manifest: IndicatorsManifest, placeId: string, layer?: { title?: string } | null, base = INDICATORS_BASE): Slot =>
  slotOf(rows, manifest, placeId, { layerTitle: layer?.title, base })

// the catalog is read once per page load and shared by every place page visited and every section that needs it
// (Indicators, Reports, Downloads): two files, one request each
let catalog: Promise<[IndicatorsManifest, CoverageRow[]]> | null = null
export const readCatalog = (): Promise<[IndicatorsManifest, CoverageRow[]]> => (catalog ??= Promise.all([loadManifestOf(INDICATORS_BASE), loadCoverageOf(INDICATORS_BASE)])
  .catch((e) => { catalog = null; throw e }))

/**
 * the twin that has the indicators: of a place's copies in other layers (same `group_id`), the first with coverage rows,
 * or null. the ONMS:* sanctuaries have none of their own; their NMS:* twin has.
 */
export const computedTwin = <C extends { place_id: string }>(rows: readonly Pick<CoverageRow, 'place_id'>[], copies: readonly C[]): C | null => {
  const have = new Set(rows.map((r) => r.place_id))
  return copies.find((c) => have.has(c.place_id)) ?? null
}

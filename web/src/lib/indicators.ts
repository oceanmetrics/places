// the indicators slot of the place page: thin wiring over @oceanmetrics/catalog/indicators, which holds the one
// implementation of the indicator cards (readers, cards, the three absences, the OBIS fold, Reproduce) shared with the
// indicators viewer. what stays here is this site's own: where the catalog is read from, and the twin of a place that
// holds indicators the place itself lacks.
import { cardsFor as cardsOf, DEFAULT_INDICATORS_BASE, loadCoverage as loadCoverageOf, loadManifest as loadManifestOf, slash, slotFor as slotOf } from '@oceanmetrics/catalog/indicators'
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

export interface TwinMore<C> {
  twin: C
  /** the twin's indicators with a value that the place has none for */
  more: number
  /** the place's own indicators with a value */
  own: number
}

/**
 * the twin that holds indicators this place lacks: of the place's copies in other layers (same dedup group, the index's
 * `group_id`), in the order given (the preferred first: searchRank.ts `byPreference`), the first with a value for an
 * indicator the place has none for; null when no copy adds one. "an indicator with a value" is a card of the package
 * (`cardsFor`), so the count is the cards the twin's page shows and this page does not.
 * which twin that is follows the catalog, in every state of the gazetteer: before `noaa_sanctuaries` 2.0.0 its long-id
 * rows have nothing and their NMS:<CODE> twin has it all (`own` 0); while both collections are published ONMS:<CODE> has
 * its own values for some indicators and its NMS:<CODE> twin has the rest (`own` > 0, `more` the rest); once `places`
 * is gone no copy has anything to add.
 */
export function twinWithMore<C extends { place_id: string }>(rows: CoverageRow[], manifest: IndicatorsManifest, placeId: string, copies: readonly C[]): TwinMore<C> | null {
  const mine = coverageOf(rows, [placeId, ...copies.map((c) => c.place_id)])
  const cards = (id: string) => new Set(cardsOf(mine, manifest, { placeId: id }).map((c) => c.id))
  const own = cards(placeId)
  for (const twin of copies) {
    if (twin.place_id === placeId) continue
    let more = 0
    for (const id of cards(twin.place_id)) if (!own.has(id)) more++
    if (more) return { twin, more, own: own.size }
  }
  return null
}

const coverageOf = (rows: CoverageRow[], ids: readonly string[]): CoverageRow[] => {
  const want = new Set(ids)
  return rows.filter((r) => want.has(r.place_id))
}

/** how the twin's line begins, before its link: all the indicators are the twin's, or `more` of them are */
export const twinLead = (t: Pick<TwinMore<unknown>, 'more' | 'own'>): string =>
  t.own ? `${t.more} more ${t.more === 1 ? 'indicator of this place is' : 'indicators of this place are'} computed for` : 'Indicators for this place are computed for'

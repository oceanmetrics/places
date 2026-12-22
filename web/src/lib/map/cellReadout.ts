// the words of a clicked cell of the layer under the map (erddap-places' cell popup: its value and the share of the cell
// inside the place). plain rules; PlacesMap.svelte draws them in a popup and reads the cell from the slot
// (`@oceanmetrics/map` `GridSlot.cellAt`). a module of its own so that only the map's chunk loads it.

export interface ClickedCell { lat: number; lon: number; weight: number; value: number | null }

/** a value as a reader reads it: three significant figures up to 100, whole numbers with separators from 1,000 */
export function cellNumber(v: number): string {
  const a = Math.abs(v)
  if (a >= 1000) return Math.round(v).toLocaleString('en-US')
  if (a >= 100) return v.toFixed(1)
  if (a >= 1) return v.toFixed(2)
  return a === 0 ? '0' : String(Number(v.toPrecision(3)))
}

/**
 * a cell centre as people read it: "24.575° N, 81.825° W" (a longitude past 180, the 0..360 frame, back into ±180). to
 * the thousandth of a degree, which is where the centres of a 0.05 degree grid stand (two decimals would round each to
 * a neighbour's edge), without trailing zeros
 */
export function latLonText(lat: number, lon: number): string {
  const x = ((((lon + 180) % 360) + 360) % 360) - 180
  const deg = (v: number) => String(Number(Math.abs(v).toFixed(3)))
  return `${deg(lat)}° ${lat >= 0 ? 'N' : 'S'}, ${deg(x)}° ${x >= 0 ? 'E' : 'W'}`
}

/**
 * the share of a cell inside the place, which is its weight in the place's mean: "all of this cell is inside the
 * place", or "62 % of this cell is inside the place" on the boundary (a share under one percent is said as that)
 */
export function shareText(weight: number): string {
  if (!(weight < 1)) return 'all of this cell is inside the place'
  const pct = Math.round(weight * 100)
  return `${pct < 1 ? 'under 1' : pct} % of this cell is inside the place`
}

export interface CellWords { value: string; when: string | null; where: string; share: string }

/**
 * a clicked cell in four short lines: its value with the unit ("no data at this step" where the step has none), the step
 * drawn ("18 Dec 2026"; null while it is not known), the centre, and the share inside the place
 */
export function cellWords(o: { cell: ClickedCell; units: string | null; when: string | null }): CellWords {
  const v = o.cell.value
  return {
    value: v === null || !Number.isFinite(v) ? 'no data at this step' : `${cellNumber(v)}${o.units ? ` ${o.units}` : ''}`,
    when: o.when,
    where: latLonText(o.cell.lat, o.cell.lon),
    share: shareText(o.cell.weight),
  }
}

// ---- a clicked point of Copernicus Marine's tiles ----

/** what Copernicus Marine's GetFeatureInfo gave for a point (`CmemsSlot.valueAt`): the value and its grid cell's centre */
export interface TileValue { value: number; units: string | null; lat: number; lon: number }

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/**
 * a clicked point of a Copernicus Marine tile layer in short lines (the tiles are images, so the value is asked of
 * Copernicus Marine's server, GetFeatureInfo, at the month and depth drawn): the value with the unit, the month and the
 * level ("in Nov 2026 · at 6.44 m depth"), the cell centre, and where the value comes from. `value` null: the server had
 * none there (land, or outside the record); `failed`: it did not answer. `units` is the legend's, in words, else the
 * server's own
 */
export function tileCellLines(o: { value: TileValue | null; failed?: boolean; units: string | null; month: string | null; level: string }): string[] {
  // `month` is the step drawn: a month ("2026-11"), or a day of a daily layer ("2026-11-05", web 0.10.2)
  const [y, m, d] = (o.month ?? '').split('-')
  const when = [o.month ? (d ? `on ${Number(d)} ` : 'in ') + `${MONTHS[Number(m) - 1] ?? m} ${y}` : '', o.level].filter(Boolean).join(' · ')
  if (o.failed) return ['Copernicus Marine did not answer', when, 'Click again to ask once more'].filter(Boolean)
  if (!o.value || !Number.isFinite(o.value.value)) return ['No value here', when, 'land, or outside the record'].filter(Boolean)
  const units = o.units ?? o.value.units
  return [`${cellNumber(o.value.value)}${units ? ` ${units}` : ''}`, when, latLonText(o.value.lat, o.value.lon), "the grid cell's value, from Copernicus Marine"].filter(Boolean)
}

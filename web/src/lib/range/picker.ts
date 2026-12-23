// the colour scale's range beside the bar under the place map (web 0.10.5; a reader asked whether the scale was rescaled for
// every day: it was, and stays so by default). a button says the scale drawn and opens its four choices in place: this day (or
// month), this place over the layer's whole record, the whole dataset, and a custom pair (two fields filled with the range
// drawn now, checked before they apply); each says what it is and its numbers, one that cannot be had is disabled with the
// reason. a choice is the link's `scale=` (replaced, no history entry), which the map reads (PlacesMap) to hold its grid
// slot's domain across the days. under it, the line of the scale chosen and, when cells are beyond it, that they take its end
// colours. plain DOM, not a Svelte component: mounting one from the control's chunk took two of Svelte's block helpers into
// the entry's exports (README "Size budget"). no rules here: `@oceanmetrics/map/scale`, read through ./index.ts.
import './picker.css'
import { navigate } from '../router.svelte'
import type { TilesLegend } from '../map/cmems'
import {
  checkCustom, customPrefill, datasetRangeFor, formatScale, outsideLine, parseScale, placeRangeFor, rangeText, SCALE_MODES, SCALE_PARAM, SCALE_TITLE, scaleLabel,
  scaleLayer, scaleLine, scaleOptions, withScale,
  type DatasetRange, type PlaceRead, type ScaleContext, type ScaleLayer, type ScaleMode, type ScaleRead,
} from './index'

/** what the control under the map hands the picker, again on every change */
export interface PickerProps {
  layerKey: string
  /** the query's `src=` (a layer added from a URL) */
  src: string | null
  placeId: string
  /** the map's legend of the layer: the range drawn, its units, the slice's own range, the cells beyond */
  legend: TilesLegend
  /** the page's path and query, as the router has them */
  path: string
  search: string
}

export interface Picker { update(p: PickerProps): void; destroy(): void }

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** the picker in `host` (emptied on `destroy`) */
export function scalePicker(host: HTMLElement, first: PickerProps): Picker {
  let p = first
  let dead = false
  let open = false
  let editing = false
  let problem: { field: 'min' | 'max'; message: string } | null = null
  // the layer as the scale needs it, and the two ranges read, each for the key it was read for
  let layer: { key: string; v: ScaleLayer | null } | null = null
  let placeRead: { key: string; v: ScaleRead<PlaceRead> } | null = null
  let datasetRead: { key: string; v: ScaleRead<DatasetRange> } | null = null
  const keyOf = () => `${p.layerKey}|${p.src ?? ''}|${p.placeId}`
  const choiceOf = () => parseScale(new URLSearchParams(p.search).get(SCALE_PARAM))

  // ---- the parts ----
  const wrap = make('div', 'om-scale')
  const btn = make('button', 'btn secondary small')
  btn.type = 'button'
  btn.setAttribute('aria-controls', 'om-scale-choices')
  const panel = make('div', 'choices')
  panel.id = 'om-scale-choices'
  panel.setAttribute('role', 'group')
  panel.setAttribute('aria-label', SCALE_TITLE)
  const opts = SCALE_MODES.map((mode) => {
    const b = make('button', 'opt')
    b.type = 'button'
    const name = make('span', 'name'), nums = make('span', 'nums'), what = make('span', 'what')
    b.append(name, nums, what)
    b.addEventListener('click', () => pick(mode))
    panel.append(b)
    return { mode, b, name, nums, what }
  })
  const form = make('form', 'custom')
  form.noValidate = true
  form.setAttribute('aria-label', 'A custom range')
  const field = (label: string) => {
    const l = make('label', '', `${label} `)
    const i = make('input', '')
    i.inputMode = 'decimal'
    i.autocomplete = 'off'
    i.spellcheck = false
    l.append(i)
    return { l, i }
  }
  const lo = field('Min'), hi = field('Max')
  const unit = make('span', 'unit')
  const apply = make('button', 'btn small', 'Apply')
  apply.type = 'submit'
  const said = make('p', 'problem')
  said.setAttribute('role', 'alert')
  form.append(lo.l, hi.l, unit, apply, said)
  panel.append(form)
  const line = make('p', 'line')
  line.setAttribute('aria-live', 'polite')
  wrap.append(btn, panel, line)
  host.append(wrap)

  // ---- what is read ----
  function load() {
    const k = keyOf()
    if (layer?.key !== k) {
      layer = { key: k, v: null }
      scaleLayer(p.layerKey, p.src).then((v) => { if (!dead && keyOf() === k) { layer = { key: k, v }; load(); draw() } }).catch(() => {})
      return
    }
    const l = layer.v, mode = choiceOf().mode
    if (!l || !(open || mode === 'place' || mode === 'dataset')) return
    if (placeRead?.key !== k) placeRangeFor(l, p.placeId).then((v) => { if (!dead && keyOf() === k) { placeRead = { key: k, v }; draw() } })
    if (datasetRead?.key !== k) datasetRangeFor(l).then((v) => { if (!dead && keyOf() === k) { datasetRead = { key: k, v }; draw() } })
  }

  function context(): ScaleContext {
    const k = keyOf(), l = layer?.key === k ? layer.v : null
    const pr = placeRead?.key === k ? placeRead.v : null
    return {
      place: pr && 'name' in pr && pr.name ? pr.name : 'this place', variable: l?.variable ?? '', grain: l?.grain ?? 'day', units: p.legend.units ?? null,
      slice: p.legend.own ?? null, placeRange: pr, datasetRange: datasetRead?.key === k ? datasetRead.v : null, custom: choiceOf().custom,
    }
  }

  // ---- drawing ----
  function draw() {
    const c = context(), choice = choiceOf()
    btn.textContent = `${SCALE_TITLE}: ${scaleLabel(choice.mode, c.grain)} \u25be`
    btn.setAttribute('aria-expanded', String(open))
    panel.hidden = !open
    scaleOptions(c).forEach((o, i) => {
      const x = opts[i]
      x.name.textContent = o.label
      x.nums.textContent = o.range ? rangeText(o.range, c.units) : ''
      x.what.textContent = o.detail
      x.b.disabled = !!o.disabled
      x.b.setAttribute('aria-pressed', String(choice.mode === o.mode))
    })
    form.hidden = !editing
    unit.textContent = c.units ?? ''
    said.hidden = !problem
    said.textContent = problem?.message ?? ''
    lo.i.setAttribute('aria-invalid', String(problem?.field === 'min'))
    hi.i.setAttribute('aria-invalid', String(problem?.field === 'max'))
    const beyond = choice.mode === 'day' ? null : outsideLine(p.legend.outside)
    line.textContent = beyond ? `${scaleLine(choice, c)} ${beyond}` : scaleLine(choice, c)
  }

  // ---- the gestures ----
  const set = (value: string | null) => navigate(p.path + withScale(p.search, value) + location.hash, { replace: true })
  const fill = () => {
    const d = p.legend.ramp ? [p.legend.ramp.min, p.legend.ramp.max] as [number, number] : null
    ;[lo.i.value, hi.i.value] = customPrefill(choiceOf().custom ?? d)
    problem = null
  }
  function pick(mode: ScaleMode) {
    if (mode === 'custom') {
      editing = true
      fill()
      draw()
      lo.i.focus()
      return
    }
    editing = false
    open = false
    set(formatScale({ mode, custom: null }))
    draw()
  }
  btn.addEventListener('click', () => {
    open = !open
    editing = open && choiceOf().mode === 'custom'
    if (editing) fill()
    load()
    draw()
  })
  form.addEventListener('submit', (e) => {
    e.preventDefault()
    const c = checkCustom(lo.i.value, hi.i.value)
    if (!c.ok) {
      problem = { field: c.field, message: c.message }
      draw()
      ;(c.field === 'min' ? lo.i : hi.i).focus()
      return
    }
    problem = null
    editing = false
    open = false
    set(formatScale({ mode: 'custom', custom: c.range }))
    draw()
    btn.focus()
  })
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open) { open = false; editing = false; draw(); btn.focus() }
  })

  load()
  draw()
  return {
    update(next) { p = next; load(); draw() },
    destroy() { dead = true; wrap.remove() },
  }
}

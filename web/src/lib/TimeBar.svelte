<script lang="ts">
  // the time bar of the place page (a lazy chunk, loaded when a layer is under the map): the place's record of that layer
  // with a cursor at the map's date. the date is the query's `t` (grammar.ts), written as LayerUnder writes it, so the map
  // re-slices on its own; a drag is shown at once and sent on release, a run of key presses after a short pause, so each
  // step is one ERDDAP request. Play steps on once the slice of the step before has drawn. a layer with no record of the
  // place keeps the step controls over the dataset's own time extent and says so. the same date is also moved from
  // inside the map: a slider and the step buttons over its bottom edge, put there by this chunk. no rules here: timeBar.ts.
  // a Copernicus Marine layer (`cmems:`, server-drawn tiles): the bar steps over its months, which the map reads from its
  // capabilities and hands on with the legend (PlacesMap `onlegend`, map/cmems.ts `cmemsInfo`). its record is the series
  // published for the place (statsRead.ts `readCmemsSeries`), else one computed in this browser on request: the button
  // loads map/arco.ts (a lazy chunk with @oceanmetrics/engine/cmems-arco, the `arco` size line), whose panel computes it
  // under the bar, says how far it is, and hands the series back here; one computed is kept for the page. the level read is
  // named on the button, the readout and the chart (the legend's `level`, the slot's own words), and once one was computed for
  // the layer and place, a new depth is computed on its own (timeBar.ts `computesAgain`; Ben 2026-12-22).
  // a layer added from a URL (web 0.10.2, `src=`): an ERDDAP grid is read from its own server (map/urlLayer.ts, a lazy chunk)
  // and has no published record here, so the bar steps through its own steps; a Copernicus Marine product's daily layer is
  // stepped by day.
  // the chart is one of the page's charts on its one time cursor (cursor/page.svelte.ts): the date under the pointer here
  // reads on every chart of the page, and a date shown from another chart (or pinned on the page) is a dashed rule here.
  import { untrack } from 'svelte'
  import { page } from './cursor/page.svelte'
  import { buildSearch, parseSrc, SRC_PARAM } from './grammar'
  import { gridKeyParts, gridTitle, stepDate, toErddapLayer, unitLabel, type ErddapLayer } from '@oceanmetrics/map/layers'
  import { loc, navigate } from './router.svelte'
  import { findItem, latestStep, readCmemsSeries, readRecord, type RecordRead } from './statsRead'
  import { RECORD_LAYER } from './thenNow'
  import type { TilesLegend } from './map/cmems'
  import type { ArcoAsk, Computed } from './map/arco'
  import {
    areaPath, chartAlt, chartKey, columns, cursorOf, cursorSpan, dateLabel, dayAt, dayOf, defaultPreset, dragWin, extentIndex, extentReach, extentStep, extremes, followWin, fullYears,
    isMonthly, isoOf, isoStepDays, jumpChoices, computeLabel, computesAgain, linePath, mapDay, move, moveLabel, presetChoices, presetWin, PRESETS, readouts, sliceDrawn, snap, stepDays, stepWord, timeTicks, toSeries,
    usual, valueAxis, valueLabel, winRange, xOf, yearsLabel, type Jump, type SliceLegend, type PresetId, type Win,
  } from './timeBar'

  let { placeId, name, layerKey, t, layers, legend }: {
    placeId: string; name: string; layerKey: string; t: string | null; layers: ErddapLayer[]; legend: (SliceLegend & Pick<TilesLegend, 'info' | 'level'>) | null
  } = $props()

  // ---- the layer ----
  const parts = $derived(gridKeyParts(layerKey))
  // an ERDDAP grid added from a URL: its server (`src=`), the dataset read from it
  const server = $derived(((s) => (parts && s && /^https?:/.test(s) ? s : null))(parseSrc(new URLSearchParams(loc.search).get(SRC_PARAM))))
  let fromUrl = $state.raw<ErddapLayer | null>(null)
  $effect(() => {
    const b = server, id = parts?.id
    fromUrl = null
    if (!b || !id) return
    let dead = false
    import('./map/urlLayer').then((m) => m.loadUrlLayer(b, id, { toErddapLayer })).then((u) => { if (!dead) fromUrl = u.layer }).catch(() => {})
    return () => { dead = true }
  })
  const layer = $derived(server ? fromUrl : layers.find((l) => l.id === parts?.id) ?? null)
  const vname = $derived(parts?.variable ?? layer?.variables[0]?.name ?? null)
  const variable = $derived(layer?.variables.find((v) => v.name === vname) ?? null)
  // Copernicus Marine's tiles: their title, months and unit
  const tiles = $derived(layerKey.startsWith('cmems:'))
  const cm = $derived(tiles ? legend?.info ?? null : null)
  // the legend's layer is the bar's (the map hands a new legend on a little after a new layer)
  const ready = $derived(!!cm && `cmems:${cm.dataset}:${cm.variable}` === layerKey)
  const unit = $derived(tiles ? cm?.unit || null : unitLabel(variable?.unit))
  // the level drawn and read, in the slot's words ("at the surface (0.49 m)", "at 6.44 m depth"; '' for a 2-D field)
  const level = $derived(tiles ? legend?.level ?? '' : '')
  const title = $derived(tiles ? cm?.title ?? '' : layer && variable ? gridTitle(layer.title, variable) : (parts?.id ?? ''))

  // ---- the record, and the dataset's latest step ----
  let rec = $state.raw<RecordRead | null>(null)
  let status = $state<'loading' | 'ok' | 'none' | 'categorical' | 'error'>('loading')
  let message = $state('')
  let offer = $state(false)   // the record layer has a record of this place
  let latest = $state<number | null>(null)
  let again = $state(0)
  let seq = 0
  // keyed on strings: a prop read straight in an effect follows the parent's whole view, which is a new object at every
  // change of the query, and a new `t` would read the record again
  const dsId = $derived(parts?.id ?? null)
  const place = $derived(placeId)
  const lkey = $derived(layerKey)
  // a Copernicus Marine layer's level (`lvl=`, metres down; null: the top level, the one a published series is of)
  const lvl = $derived(new URLSearchParams(loc.search).get('lvl'))
  const depth = $derived(lvl && /^\d+(\.\d+)?$/.test(lvl) ? Number(lvl) : null)
  // Copernicus Marine: the published series, else the computation's panel (its module once loaded, what it computes)
  let Arco = $state.raw<typeof import('./map/arco') | null>(null)
  let ask = $state.raw<ArcoAsk | null>(null)
  let published = $state(false), here = $state(false)
  // a series was computed on this page for this layer and place: a new depth is computed on its own (a cancel clears it)
  let kept = $state(false)
  let keptFor = ''
  $effect(() => {
    const ds = dsId, v = vname, p = place, key = lkey, dep = depth
    void again
    const mine = ++seq
    if (`${key}|${p}` !== keptFor) { keptFor = `${key}|${p}`; kept = false }
    rec = null; status = 'loading'; offer = false; win = null; playing = false; pending = null; ask = null; published = here = false
    if (key.startsWith('cmems:')) {
      const c = /^cmems:([\w.-]+):([\w.-]+)$/.exec(key)
      const a = c && { placeId: p, product: '', dataset: c[1], variable: c[2], depth: dep }
      if (a && untrack(() => Arco)?.keptSeries(a)) { ask = a; return }    // computed earlier on this page: the panel gives it back at once
      if (!c || dep !== null) { status = 'none'; return }
      readCmemsSeries(c[1], c[2], p).then((r) => { if (mine !== seq) return; if (r) { rec = r; published = true; status = 'ok' } else status = 'none' })
        .catch(() => { if (mine === seq) status = 'none' })
      return
    }
    if (!ds || !v) return
    // no record of a place is published for a dataset added from a URL
    if (server) { status = 'none'; return }
    readRecord(ds, v, p).then(async (r) => {
      if (mine !== seq) return
      if (typeof r !== 'string') { rec = r; status = 'ok'; return }
      status = r
      const o = gridKeyParts(RECORD_LAYER)
      if (key !== RECORD_LAYER && o?.variable) { const has = !!(await findItem(o.id, o.variable, p).catch(() => null)); if (mine === seq) offer = has }
    }).catch((e: unknown) => { if (mine === seq) { status = 'error'; message = String((e as Error)?.message ?? e) } })
  })
  let box = $state<HTMLElement>()
  $effect(() => {
    const el = box, a = ask, m = Arco
    if (el && a && m) return m.panel(el, { ask: a, ondone: computed, oncancel: () => { ask = null; kept = false } })
  })
  $effect(() => { if (computesAgain({ kept, ready, asking: !!ask, status })) untrack(() => compute()) })
  async function compute() {
    if (!cm || !ready) return
    kept = true
    ask = { placeId, product: cm.product.id, dataset: cm.dataset, variable: cm.variable, depth, unit: cm.unit }
    Arco ??= await import('./map/arco')
  }
  const computed = (c: Computed) => { rec = { series: toSeries(c.rows), placeId, carried: false, url: '' }; status = 'ok'; here = true }

  const raw = $derived(layer?.raw as Record<string, unknown> | null | undefined)
  const base = $derived(typeof raw?.['erddap:base_url'] === 'string' ? (raw['erddap:base_url'] as string) : null)
  const erddapId = $derived(typeof raw?.['erddap:dataset_id'] === 'string' ? (raw['erddap:dataset_id'] as string) : (layer?.id ?? null))
  $effect(() => {
    const b = base, id = erddapId
    latest = null
    // a dataset added from a URL: its record's end is the one read with its info (its server may answer only as JSONP)
    if (!b || !id || server) return
    let dead = false
    void latestStep(b, id).then((d) => { if (!dead) latest = d })
    return () => { dead = true }
  })

  const s = $derived(rec?.series.day.length ? rec.series : null)
  const step = $derived(s ? stepDays(s) : isoStepDays(tiles ? (cm?.grain === 'day' ? 'P1D' : 'P1M') : layer?.step))
  const years = $derived(s ? fullYears(s, step) : null)
  const usually = $derived(s ? usual(s, step, years) : null)
  const peak = $derived(s ? extremes(s) : null)
  const time = $derived(tiles ? [cm?.first ?? null, cm?.last ?? null] : layer?.time ?? [null, null])
  const first = $derived(s ? s.day[0] : time[0] ? dayOf(time[0]) : null)
  const last = $derived(s ? s.day[s.day.length - 1] : latest ?? (time[1] ? dayOf(time[1]) : null))

  // ---- the cursor: a drag, then a step waiting to be sent, then the query's `t` ----
  let drag = $state<number | null>(null)      // a step of the record under the pointer
  let pending = $state<number | null>(null)   // a day chosen and not yet in the query
  const asked = $derived(stepDate(t))
  const ci = $derived(!s ? -1 : drag ?? (pending !== null ? snap(s, pending) : cursorOf(s, t, latest)))
  // without a record: the day itself, on the dataset's own steps counted back from its last
  const day = $derived(pending ?? (asked ? dayOf(asked) : last))
  const k = $derived(!s && day !== null && first !== null && last !== null ? extentIndex(day, first, last, step) : 0)
  const head = $derived(s ? (drag !== null || pending !== null ? { day: s.day[ci], inRecord: true } : mapDay(s, t, latest, step))
    : { day: last !== null ? extentStep(last, k, step) : NaN, inRecord: false })
  const atStart = $derived(s ? ci <= 0 : first === null || last === null || extentStep(last, k + 1, step) < first)
  const atEnd = $derived(s ? ci >= s.day.length - 1 : k <= 0)
  const read = $derived(s && usually && ci >= 0 ? readouts({ value: s.value[ci], sd: s.sd[ci], usual: usually[ci], years, unit, step }) : null)

  const setT = (v: string | null) => navigate(loc.path + buildSearch({ t: v }, loc.search), { replace: true })
  let timer: ReturnType<typeof setTimeout> | undefined
  /** a day chosen by a button or a key: shown at once, sent to the map now or after a short pause */
  function go(d: number, now = false) {
    pending = d
    clearTimeout(timer)
    const send = () => { const p = pending; pending = null; if (p !== null) setT(isoOf(p)) }
    if (now) send(); else timer = setTimeout(send, 250)
  }
  let jump = $state<Jump>('step')
  const jumps = $derived(jumpChoices(step))
  function stepBy(dir: 1 | -1, now = false) {
    if (s) { const j = move(s, ci, dir, jump); if (j !== ci) go(s.day[j], now) }
    else if (last !== null && first !== null && k - dir >= 0 && extentStep(last, k - dir, step) >= first) go(extentStep(last, k - dir, step), now)
  }
  const stop = () => { playing = false }

  // ---- play: one step on once the map has drawn the step before ----
  let playing = $state(false)
  const calm = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  $effect(() => {
    if (!playing) return
    if (legend?.problem) { playing = false; return }
    if (pending !== null || !sliceDrawn(legend, t)) return
    const id = setTimeout(() => { if (atEnd) playing = false; else stepBy(1, true) }, calm ? 1500 : 700)
    return () => clearTimeout(id)
  })
  function togglePlay() {
    if (playing) return stop()
    if (atEnd) { if (!s || !win) return; go(s.day[snap(s, win[0])], true) }
    playing = true
  }
  $effect(() => () => clearTimeout(timer))

  // ---- the window ----
  let win = $state<Win | null>(null)
  let preset = $state<PresetId | null>(null)
  const presets = $derived(first !== null && last !== null ? presetChoices(step, first, last) : [])
  const pick = (id: PresetId) => {
    if (!s) return
    preset = id
    win = presetWin(PRESETS.find((p) => p.id === id)!.days, s.day[ci], s.day[0], s.day[s.day.length - 1])
  }
  $effect(() => {
    if (!s || ci < 0) return
    const d = s.day[ci], a = s.day[0], b = s.day[s.day.length - 1]
    untrack(() => { if (win) win = followWin(win, d, a, b); else pick(defaultPreset(step, a, b)) })
  })

  // ---- the chart ----
  const ML = 40, MR = 8, MT = 18, PH = 150, MB = 18, OH = 40
  let width = $state(0)
  // the plot's width, by this chunk's own observer (svelte's size binding or an action would put their runtime in the entry)
  let plot = $state<HTMLElement>()
  $effect(() => {
    const el = plot
    if (!el) return
    const ro = new ResizeObserver(() => { width = el.clientWidth })
    ro.observe(el)
    width = el.clientWidth
    return () => ro.disconnect()
  })
  const pw = $derived(Math.max(40, width - ML - MR))
  const cols = $derived(s && win ? columns(s, usually, win, pw, 1.5 * step) : null)
  const axis = $derived.by(() => {
    const all = cols ? [...cols.bLo, ...cols.bHi, ...cols.u].filter((v) => !Number.isNaN(v)) : []
    return all.length ? valueAxis(Math.min(...all), Math.max(...all)) : valueAxis(0, 1)
  })
  const y = $derived((v: number) => PH - ((v - axis.min) / (axis.max - axis.min)) * PH)
  const xTicks = $derived(win ? timeTicks(win, Math.max(3, Math.floor(pw / 70))) : [])
  const cx = $derived(s && win && ci >= 0 && s.day[ci] >= win[0] && s.day[ci] <= win[1] ? xOf(s.day[ci], win, pw) : null)
  const over = $derived(s ? columns(s, null, [s.day[0], s.day[s.day.length - 1]], pw) : null)
  const oy = $derived.by(() => {
    if (!over?.x.length) return (_: number) => 0
    const lo = Math.min(...over.lo), hi = Math.max(...over.hi)
    return (v: number) => OH - 2 - ((v - lo) / (hi - lo || 1)) * (OH - 4)
  })
  const whole = $derived<Win | null>(s ? [s.day[0], s.day[s.day.length - 1]] : null)
  const oTicks = $derived(whole ? timeTicks(whole, Math.max(3, Math.floor(pw / 60))) : [])
  const alt = $derived(s && win && cols?.x.length ? chartAlt({ title, place: name, win, lo: Math.min(...cols.lo.filter((v) => !Number.isNaN(v))), hi: Math.max(...cols.hi.filter((v) => !Number.isNaN(v))), unit, cursor: s.day[ci], read }) : '')

  const atPointer = (e: PointerEvent, w: Win) => dayAt(e.clientX - (e.currentTarget as Element).getBoundingClientRect().left - ML, w, pw)
  function chartDown(e: PointerEvent) {
    if (!s || !win) return
    (e.currentTarget as Element).setPointerCapture(e.pointerId)
    stop()
    drag = snap(s, atPointer(e, win))
  }
  // the pointer over the chart (a drag too) is the page's date under the pointer, at the record's grain
  function chartMove(e: PointerEvent) {
    if (!s || !win) return
    const i = snap(s, atPointer(e, win))
    if (drag !== null) drag = i
    const iso = isoOf(s.day[i])
    page.hover = isMonthly(step) ? { t: `${iso.slice(0, 7)}-01`, grain: 'month' } : { t: iso, grain: 'day' }
  }
  // the date shown from another chart, or pinned on the page, or under the pointer here: its days in the window, a dashed
  // rule for a day, shaded for a month, a year or a decade (timeBar.ts `cursorSpan`)
  const ospan = $derived.by(() => {
    const sp = win && drag === null ? cursorSpan(page.other(t), win) : null
    return sp && win ? [xOf(sp[0], win, pw), xOf(sp[1] + 1, win, pw)] : null
  })
  function chartUp() {
    if (!s || drag === null) return
    const i = drag
    drag = null
    go(s.day[i], true)
  }
  function chartKeys(e: KeyboardEvent) {
    if (!s || !win) return
    const to = e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'Home' ? win[0] : e.key === 'End' ? win[1] : null
    if (to === null) return
    e.preventDefault()
    stop()
    if (to === 1 || to === -1) stepBy(to); else go(s.day[snap(s, to)])
  }

  // the overview's band: drag it whole, or an edge
  let grab: { part: 'band' | 'start' | 'end'; x: number; from: Win } | null = null
  function overDown(e: PointerEvent) {
    if (!whole || !win) return
    (e.currentTarget as Element).setPointerCapture(e.pointerId)
    const x = e.clientX - (e.currentTarget as Element).getBoundingClientRect().left - ML
    const a = xOf(win[0], whole, pw), b = xOf(win[1], whole, pw)
    let from = win
    const part = Math.abs(x - a) <= 6 ? 'start' : Math.abs(x - b) <= 6 ? 'end' : 'band'
    if (part === 'band' && (x < a || x > b)) { const d = dayAt(x, whole, pw) - Math.round((win[0] + win[1]) / 2); from = dragWin(win, 'band', d, whole[0], whole[1]); win = from; preset = null }
    grab = { part, x, from }
  }
  function overMove(e: PointerEvent) {
    if (!grab || !whole) return
    const x = e.clientX - (e.currentTarget as Element).getBoundingClientRect().left - ML
    win = dragWin(grab.from, grab.part, Math.round(((x - grab.x) / pw) * (whole[1] - whole[0])), whole[0], whole[1], Math.max(7, 6 * step))
    preset = null
  }
  function overKeys(e: KeyboardEvent) {
    if (!whole || !win || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
    e.preventDefault()
    win = dragWin(win, 'band', Math.max(1, Math.round((win[1] - win[0]) / 10)) * (e.key === 'ArrowLeft' ? -1 : 1), whole[0], whole[1])
    preset = null
  }
  const showRecord = () => navigate(loc.path + buildSearch({ layer: RECORD_LAYER, t: null }, loc.search), { replace: true })

  // ---- the same date, inside the map ----
  // the bar sits under the map and was not seen at first glance (Ben 2026-12-20: "used to seeing a slider control
  // floating over and inside the map"): a slider with the step buttons over the map's bottom edge. the slider runs along
  // the chart's window (the record's steps inside it), so its two ends are the chart's two ends; without a record it
  // reaches a year of the dataset's own steps back. it is this component's element, moved into the map's frame (the
  // page's #map box), so the place page's first load carries none of it
  let onmap = $state<HTMLElement>()
  $effect(() => {
    const el = onmap, frame = document.getElementById('map')
    if (!el || !frame) return
    frame.append(el)
    return () => el.remove()
  })
  const range = $derived(s && win ? winRange(s, win) : null)
  const reach = $derived(!s && first !== null && last !== null ? extentReach(k, extentIndex(first, first, last, step), isMonthly(step) ? 24 : 365) : 0)
  /** the slider: shown at once while it moves, sent to the map when it is let go (or a short pause after a key) */
  function slide(e: Event, done: boolean) {
    const v = Number((e.currentTarget as HTMLInputElement).value)
    stop()
    if (s) { if (done) { drag = null; go(s.day[v]) } else drag = v; return }
    if (last === null) return
    const d = extentStep(last, reach - v, step)
    if (done) go(d); else { clearTimeout(timer); pending = d }
  }
</script>

<!-- moved into the map's frame by the effect above -->
<div class="onmap" bind:this={onmap} role="group" aria-label="Map date">
  <button class="btn secondary small" type="button" aria-label={moveLabel(-1, jump, jumps)} title={moveLabel(-1, jump, jumps)} disabled={atStart} onclick={() => { stop(); stepBy(-1) }}>◀</button>
  <button class="btn small" class:secondary={!playing} type="button" aria-pressed={playing} disabled={!playing && atEnd && !s} onclick={togglePlay}>{playing ? 'Pause' : 'Play'}</button>
  <button class="btn secondary small" type="button" aria-label={moveLabel(1, jump, jumps)} title={moveLabel(1, jump, jumps)} disabled={atEnd} onclick={() => { stop(); stepBy(1) }}>▶</button>
  {#if s && range && range[1] > range[0]}
    <input type="range" aria-label="Map date, along the window of the chart below" min={range[0]} max={range[1]} step="1" value={Math.min(Math.max(ci, range[0]), range[1])}
      aria-valuetext={dateLabel(s.day[ci])} title={win ? `${dateLabel(win[0])} to ${dateLabel(win[1])}` : undefined} oninput={(e) => slide(e, false)} onchange={(e) => slide(e, true)} />
  {:else if !s && reach > 0}
    <input type="range" aria-label="Map date, along the dataset's latest steps" min="0" max={reach} step="1" value={reach - Math.min(k, reach)}
      aria-valuetext={Number.isNaN(head.day) ? 'the latest step' : dateLabel(head.day)} oninput={(e) => slide(e, false)} onchange={(e) => slide(e, true)} />
  {/if}
  <a href="#record" title="The place's record at this date, under the map">{Number.isNaN(head.day) ? 'latest' : dateLabel(head.day)}<span aria-hidden="true">{' '}↓</span></a>
</div>

<section class="tb" id="record" aria-label="The place's record at the map's date">
  <div class="head">
    <p class="date"><span class="cap">Map date</span> <strong>{Number.isNaN(head.day) ? 'the latest step' : dateLabel(head.day)}</strong>{#if !t && pending === null && drag === null}<span class="cap">{' · the latest step'}</span>{/if}</p>
    <p class="read" aria-live={playing ? 'off' : 'polite'}>
      {#if read}
        Place mean <b>{read.mean}</b>{#if level}{' '}<span class="cap">{level}</span>{/if}{#if read.spread}{' · '}spread inside the place <b>{read.spread}</b>{/if}{#if s && !head.inRecord}{' '}<span class="cap">(the record's nearest step, {dateLabel(s.day[ci])})</span>{/if}
        {#if read.against}<br />{read.against}{/if}
      {:else if s}The record has no value at this step.
      {/if}
    </p>
  </div>

  <div class="ctl">
    <button class="btn secondary small" type="button" aria-label={moveLabel(-1, jump, jumps)} title={moveLabel(-1, jump, jumps)} disabled={atStart} onclick={() => { stop(); stepBy(-1) }}>◀</button>
    <button class="btn small" class:secondary={!playing} type="button" aria-pressed={playing} disabled={!playing && atEnd && !s} onclick={togglePlay}>{playing ? 'Pause' : 'Play'}</button>
    <button class="btn secondary small" type="button" aria-label={moveLabel(1, jump, jumps)} title={moveLabel(1, jump, jumps)} disabled={atEnd} onclick={() => { stop(); stepBy(1) }}>▶</button>
    {#if s && jumps.length > 1}
      <span class="cap">Step</span>
      <select aria-label="Step: how far ◀, ▶ and Play move the map's date" title="How far ◀, ▶ and Play move the map's date. The map always shows one step of the layer, not an average." bind:value={jump}>{#each jumps as j (j.id)}<option value={j.id}>{j.label}</option>{/each}</select>
    {/if}
    <button class="btn small" class:secondary={!!t} type="button" aria-pressed={!t} onclick={() => { stop(); pending = null; setT(null) }}>Latest</button>
    {#if s && peak}
      <button class="btn secondary small" type="button" title={`The highest place mean of the record: ${valueLabel(s.value[peak.hi], unit)} on ${dateLabel(s.day[peak.hi])}`} onclick={() => { stop(); go(s.day[peak.hi], true) }}>Record high</button>
      <button class="btn secondary small" type="button" title={`The lowest place mean of the record: ${valueLabel(s.value[peak.lo], unit)} on ${dateLabel(s.day[peak.lo])}`} onclick={() => { stop(); go(s.day[peak.lo], true) }}>Record low</button>
    {/if}
  </div>

  {#if status === 'loading'}
    <p class="cap">Reading the place's record…</p>
  {:else if status === 'error'}
    <p class="cap">The place's record could not be read ({message}). <button class="btn secondary small" type="button" onclick={() => { again = again + 1 }}>Try again</button></p>
  {:else if status === 'none' || status === 'categorical' || !s}
    <p class="none">
      {#if status === 'categorical'}This layer is classes, not a quantity: its record is the share of each class, which is not charted here.
      {:else if tiles}No series is published for {name} from this layer{#if level}{' '}{level}{/if}: {title} is drawn as Copernicus Marine's own tiles, one {cm?.grain === 'day' ? 'day' : 'month'} at a time.
      {:else}No series is computed for {name} from this layer: {title} is sliced for the map one step at a time.{/if}
      The buttons above still step the map through the dataset's own {stepWord(step)} steps{#if first !== null && last !== null}, {dateLabel(first)} to {dateLabel(last)}{/if}.
      {#if offer}<button class="btn small" type="button" onclick={showRecord}>Show sea surface temperature from Coral Reef Watch, which has a record here</button>{/if}
    </p>
    {#if ready && !ask}
      <p class="none"><button class="btn small" type="button" onclick={compute}>{computeLabel(level)}</button>
        <span class="cap">In your browser, {cm?.grain === 'day' ? 'day by day' : 'month by month'}, as the published series are made: the mean of the cells inside {name}{#if level}{' '}{level}{/if}, read from Copernicus Marine's own data store with no login, only the parts that hold the place. Once one is computed, another depth is computed on its own.</span></p>
    {/if}
  {:else if win && whole}
    <p class="cap" aria-live="polite">Window: {dateLabel(win[0])} to {dateLabel(win[1])}{#if unit}{' · '}{unit}{/if}</p>
    <div class="plot" bind:this={plot}>
      <div class="chart" role="slider" tabindex="0" aria-label="Map date, along the place's record" aria-describedby="tb-alt"
        aria-valuemin={0} aria-valuemax={s.day.length - 1} aria-valuenow={ci} aria-valuetext={`${dateLabel(s.day[ci])}${read ? `: ${read.mean}` : ''}`}
        onpointerdown={chartDown} onpointermove={chartMove} onpointerup={chartUp} onpointercancel={() => { drag = null }} onpointerleave={() => { page.hover = null }} onkeydown={chartKeys}>
      <svg width={width} height={MT + PH + MB} aria-hidden="true">
        <g transform={`translate(${ML} ${MT})`}>
          {#each axis.ticks as v (v)}
            <line class="grid" x1="0" x2={pw} y1={y(v)} y2={y(v)} />
            <text class="tick" x="-6" y={y(v) + 4} text-anchor="end">{v}</text>
          {/each}
          {#each xTicks as x (x.day)}
            <line class="grid" x1={xOf(x.day, win, pw)} x2={xOf(x.day, win, pw)} y1="0" y2={PH} />
            <text class="tick" x={xOf(x.day, win, pw)} y={PH + 14} text-anchor="middle">{x.label}</text>
          {/each}
          {#if cols}
            <path class="band" d={areaPath(cols.x, cols.bLo, cols.bHi, y)} />
            {#if cols.binned}<path class="span" d={areaPath(cols.x, cols.lo, cols.hi, y)} />{/if}
            <path class="usual" d={linePath(cols.x, cols.u, y)} />
            <path class="line" d={linePath(cols.x, cols.mean, y)} />
          {/if}
          {#if ospan && ospan[1] - ospan[0] > 3}<rect class="ospan" x={ospan[0]} width={ospan[1] - ospan[0]} y="0" height={PH} />
          {:else if ospan}<line class="cursor other" x1={ospan[0]} x2={ospan[0]} y1="0" y2={PH} />{/if}
          {#if cx !== null}
            <line class="cursor" x1={cx} x2={cx} y1="-4" y2={PH} />
            {#if !Number.isNaN(s.value[ci])}<circle class="dot" cx={cx} cy={y(s.value[ci])} r="4.5" />{/if}
            <text class="flag" x={cx > pw - 120 ? cx - 6 : cx + 6} y="-6" text-anchor={cx > pw - 120 ? 'end' : 'start'}>map: {dateLabel(s.day[ci])}</text>
          {/if}
        </g>
      </svg>
      </div>
      <p class="sr" id="tb-alt">{alt}</p>
      <p class="cap">{chartKey(step, cols?.bHi.some((v, i) => v !== cols.hi[i]) ?? false, !!years)}{#if years}{' '}({yearsLabel(years)}){/if}{#if rec?.carried}{' · '}computed under the place's earlier id {rec.placeId} and read as it was{/if}{#if published && rec}{' · '}<a href={rec.url}>the series published</a> by Ocean Metrics from Copernicus Marine{#if level}, {level}{/if}{:else if here}{' · '}<b>computed in this browser</b>{#if level}{' '}{level}{/if}, below{/if}</p>

      <p class="cap">Whole record, {dateLabel(whole[0])} to {dateLabel(whole[1])} · drag the band, or an edge to resize it</p>
      <div class="over" role="slider" tabindex="0" aria-label="Window of the chart, along the whole record"
        aria-valuemin={whole[0]} aria-valuemax={whole[1]} aria-valuenow={win[0]} aria-valuetext={`${dateLabel(win[0])} to ${dateLabel(win[1])}`}
        onpointerdown={overDown} onpointermove={overMove} onpointerup={() => { grab = null }} onpointercancel={() => { grab = null }} onkeydown={overKeys}>
      <svg width={width} height={OH + 16} aria-hidden="true">
        <g transform={`translate(${ML} 0)`}>
          {#if over}<path class="span" d={areaPath(over.x, over.lo, over.hi, oy)} /><path class="line thin" d={linePath(over.x, over.mean, oy)} />{/if}
          <rect class="brush" x={xOf(win[0], whole, pw)} y="0" width={Math.max(3, xOf(win[1], whole, pw) - xOf(win[0], whole, pw))} height={OH} />
          {#each oTicks as x (x.day)}<text class="tick" x={xOf(x.day, whole, pw)} y={OH + 13} text-anchor="middle">{x.label}</text>{/each}
        </g>
      </svg>
      </div>
    </div>
    <div class="ctl">
      <span class="cap">Window</span>
      {#each presets as p (p.id)}
        <button class="btn small" class:secondary={preset !== p.id} type="button" aria-pressed={preset === p.id} onclick={() => pick(p.id)}>{p.label}</button>
      {/each}
    </div>
  {/if}
  {#if Arco && ask}<div class="none" bind:this={box}></div>{/if}
</section>

<style>
  .tb { margin: 10px 0 0; padding: 10px 12px; background: var(--bg-card); border: 1px solid var(--border); border-radius: 8px; }
  .head { display: flex; flex-wrap: wrap; gap: 2px 20px; align-items: baseline; }
  p { margin: 0; }
  .date strong { font: 600 1.35rem var(--display); color: var(--text); }
  .read { font-size: 14px; }
  .read b { color: var(--text); font-family: var(--mono); }
  .cap, .none { font-size: 12.5px; color: var(--text-muted); }
  .none { margin-top: 8px; color: var(--text-body); }
  .ctl { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; }
  .ctl select { padding: 3px 6px; font-size: 13px; background: var(--bg-card); border: 1px solid var(--border-strong); border-radius: 6px; color: var(--text); }
  .ctl :disabled, .onmap :disabled { opacity: 0.45; cursor: default; }
  /* over the bottom edge of the map, between the scale and the credits button; on a narrow map above them, full width */
  .onmap { position: absolute; z-index: 3; left: 50%; bottom: 8px; transform: translateX(-50%); width: min(34rem, calc(100% - 17rem)); display: flex; align-items: center; gap: 6px;
    padding: 4px 8px; background: var(--bg-card); border-radius: 8px; box-shadow: 0 0 0 1px var(--border-strong), 0 2px 8px rgb(0 0 0 / 0.25); font-size: 13px; }
  .onmap input { flex: 1; min-width: 3rem; accent-color: var(--sun); }
  .onmap a { margin-left: auto; font-weight: 600; white-space: nowrap; color: var(--text); text-decoration: none; }
  @media (max-width: 760px) { .onmap { bottom: 38px; width: calc(100% - 16px); } }
  svg { display: block; }
  .chart, .over { touch-action: none; cursor: crosshair; border-radius: 4px; }
  .chart:focus-visible, .over:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .over { cursor: ew-resize; margin-top: 2px; }
  .grid { stroke: var(--border); }
  .tick { fill: var(--text-muted); font-size: 11px; }
  .band { fill: var(--link); opacity: 0.18; }
  .span { fill: var(--link); opacity: 0.35; }
  .line { fill: none; stroke: var(--link); stroke-width: 1.6; stroke-linejoin: round; }
  .thin { stroke-width: 0.8; }
  .usual { fill: none; stroke: var(--text-muted); stroke-dasharray: 4 3; }
  .cursor { stroke: var(--text); stroke-width: 1.5; }
  .other { stroke-dasharray: 4 3; }
  .ospan { fill: var(--text); opacity: 0.07; }
  .dot { fill: var(--sun); stroke: var(--text); stroke-width: 1.5; }
  .flag { fill: var(--text); font-size: 11.5px; font-weight: 600; stroke: var(--bg-card); stroke-width: 4; paint-order: stroke; }
  .brush { fill: var(--sun); fill-opacity: 0.25; stroke: var(--text); }
  .sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>

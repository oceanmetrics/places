<script lang="ts">
  // a small chart of one record on the place page (a metric's sparkline, the OBIS decades as bars) that is also a slider of
  // the page's one time cursor: the pointer shows its date on every chart of the page (page.svelte.ts `hover`), a click or a
  // tap pins it (pin.ts), the arrow keys, Home and End move it along this record's periods, Enter or Space pins, Escape
  // unpins. the rule at the cursor is solid at a pinned date the record has, dashed under the pointer or away from the date.
  // the words at the cursor are the caller's (it shows them beside the chart); the rules are ../cursor.ts.
  import { cursorAt, edgeIndex, nearestIndex, periodX, stepIndex, type Grain } from '../cursor'
  import { page } from './page.svelte'

  let { periods, values, grain, at, solid, words, name, kind = 'line', w = 120, h = 28, onpin }: {
    periods: string[]; values: (number | null)[]; grain: Grain
    /** the period the cursor stands on (-1: none), and whether its rule is solid */
    at: number; solid: boolean
    /** the slider's value text: the date, the record's words at it, whether it is pinned (pin.ts `sayAt`) */
    words: string
    /** what the chart is, for the slider's name */
    name: string
    kind?: 'line' | 'bars'; w?: number; h?: number
    onpin: (c: ReturnType<typeof cursorAt> | null) => void
  } = $props()

  const has = $derived(values.map((v) => v != null))
  const P = 3
  const geo = $derived.by(() => {
    const ts = periods.map(periodX), vs = values.filter((v): v is number => v != null)
    const a = ts[0], b = ts[ts.length - 1]
    const lo = kind === 'bars' ? 0 : Math.min(...vs), hi = Math.max(...vs)
    const half = kind === 'bars' ? (w - 2 * P) / (2 * Math.max(1, ts.length)) : 0
    const sx = (x: number) => (b === a ? w / 2 : P + half + ((x - a) / (b - a)) * (w - 2 * P - 2 * half))
    const sy = (v: number) => (hi === lo ? h / 2 : h - P - ((v - lo) / (hi - lo)) * (h - 2 * P))
    const xs = ts.map(sx)
    let d = '', joined = false
    values.forEach((v, i) => { if (v == null) { joined = false; return } d += `${joined ? 'L' : 'M'}${xs[i].toFixed(1)} ${sy(v).toFixed(1)}`; joined = true })
    return { xs, d, ys: values.map((v) => (v == null ? null : sy(v))), bw: Math.max(1, half * 1.6) }
  })

  let el = $state<HTMLElement>()
  // focused from the keyboard: the keys hold the date until the focus leaves (a click or a tap focuses too, and does not)
  let kbd = false
  let ki = -1
  const cur = (i: number) => (i < 0 ? null : cursorAt(periods[i], grain))
  const iAt = (e: MouseEvent) => { const r = el!.getBoundingClientRect(); return nearestIndex(geo.xs, has, (e.clientX - r.left) * (w / (r.width || w))) }

  const pointer = (e: PointerEvent) => { page.hover = cur(iAt(e)) }
  const leave = () => { if (!kbd) page.hover = null }
  function click(e: MouseEvent) {
    e.preventDefault()
    ki = iAt(e)
    const c = cur(ki)
    if (c) onpin(c)
  }
  function focus() {
    kbd = el!.matches(':focus-visible')
    if (!kbd) return
    ki = at >= 0 && has[at] ? at : edgeIndex(has, 'last')
    page.hover = cur(ki)
  }
  // Tab to the next chart keeps the date under the keys; out of the charts, the pinned date shows again
  function blur(e: FocusEvent) {
    kbd = false
    ki = -1
    if (!(e.relatedTarget as Element | null)?.matches('[data-cursor]')) page.hover = null
  }
  function key(e: KeyboardEvent) {
    let i = ki >= 0 ? ki : at
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') i = stepIndex(has, i, -1)
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') i = stepIndex(has, i, 1)
    else if (e.key === 'Home') i = edgeIndex(has, 'first')
    else if (e.key === 'End') i = edgeIndex(has, 'last')
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const c = cur(i); if (c) onpin(c); return }
    else if (e.key === 'Escape' && page.local) { e.preventDefault(); e.stopPropagation(); onpin(null); return }
    else return
    e.preventDefault()
    kbd = true
    ki = i
    page.hover = cur(i)
  }
</script>

<div class="spark" bind:this={el} data-cursor role="slider" tabindex="0" aria-label="Date on the chart: {name}" aria-describedby="cursor-hint"
  aria-valuemin={0} aria-valuemax={Math.max(0, periods.length - 1)} aria-valuenow={Math.max(0, at)} aria-valuetext={at >= 0 ? words : 'no date chosen'}
  style:width="{w}px" style:height="{h}px"
  onpointermove={pointer} onpointerdown={pointer} onpointerleave={leave} onclick={click} onkeydown={key} onfocus={focus} onblur={blur}>
  <svg width={w} height={h} viewBox="0 0 {w} {h}" aria-hidden="true">
    {#if kind === 'bars'}
      {#each geo.ys as y, i (i)}{#if y != null}<rect class="bar" class:on={i === at} x={geo.xs[i] - geo.bw / 2} y={y} width={geo.bw} height={h - P - y} />{/if}{/each}
    {:else}
      <path class="line" d={geo.d} />
    {/if}
    {#if at >= 0}
      <line class="rule" class:dash={!solid} x1={geo.xs[at]} x2={geo.xs[at]} y1="0" y2={h} />
      {#if kind === 'line' && geo.ys[at] != null}<circle class="dot" cx={geo.xs[at]} cy={geo.ys[at]} r="3" />{/if}
    {/if}
  </svg>
</div>

<style>
  .spark { position: relative; flex: none; cursor: crosshair; touch-action: pan-y; border-radius: 4px; }
  .spark:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  svg { display: block; overflow: visible; }
  .line { fill: none; stroke: var(--link); stroke-width: 1.4; stroke-linejoin: round; }
  .bar { fill: var(--link); opacity: 0.55; }
  .bar.on { opacity: 1; }
  .rule { stroke: var(--text); stroke-width: 1.4; }
  .dash { stroke-dasharray: 3 2; }
  .dot { fill: var(--bg-card); stroke: var(--text); stroke-width: 1.6; }
</style>

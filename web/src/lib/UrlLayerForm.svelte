<script lang="ts">
  // "Add a layer from a URL" (web 0.10.2): a box for the address of an ERDDAP griddap dataset or a Copernicus Marine product,
  // read in the browser (a line says what is being read, a sentence says why one cannot be), then a variable and, where the
  // data has more than one level, a depth; "Draw it" hands them to the control under the map, which writes `layer=`, `src=`
  // and `lvl=` into the query (the time bar keeps `t`). a lazy chunk: the control loads it on its button. no rules here
  // (map/urlLayer.ts, handed in with the page's own rules: this chunk imports none of the first load's modules); what a
  // server says is shown as text, never as markup.
  import type { PageRules, Pasted } from './map/urlLayer'

  let { url, rules, onpick, onclose }: {
    url: typeof import('./map/urlLayer')
    rules: PageRules
    onpick: (v: { layer: string; src: string; lvl: number | null }) => void
    onclose: () => void
  } = $props()

  let text = $state('')
  let stage = $state<'idle' | 'reading' | 'ready' | 'error'>('idle')
  let line = $state('')
  let got = $state.raw<Pasted | null>(null)
  let choice = $state('')
  let level = $state('')
  let seq = 0
  let input = $state<HTMLInputElement>()
  $effect(() => { input?.focus() })

  async function read(e: SubmitEvent) {
    e.preventDefault()
    const t = text.trim()
    if (!t) return
    const mine = ++seq
    stage = 'reading'
    got = null
    line = url.readingLine(t, rules) ?? 'Reading…'
    try {
      const p = await url.readPaste(t, rules, () => import('./map/cmems'))
      if (mine !== seq) return
      got = p
      choice = p.preset ?? p.choices[0]?.value ?? ''
      level = ''
      stage = 'ready'
    } catch (err) {
      if (mine !== seq) return
      stage = 'error'
      line = String((err as Error)?.message ?? err)
    }
  }
  const groups = $derived(got ? [...new Set(got.choices.map((c) => c.group ?? ''))] : [])
  const levels = $derived(!got ? [] : got.kind === 'erddap' ? got.levels : url.depthChoices(got.choices.find((c) => c.value === choice)?.depths ?? []))
  // a new variable may have other levels: back to the top one
  $effect(() => { void choice; level = '' })
  const draw = () => { if (got && choice) onpick({ layer: choice, src: got.src, lvl: level === '' ? null : Number(level) }) }
</script>

<form class="url" aria-label="Add a layer from a URL" onsubmit={read}>
  <label class="paste">
    <span>Address of a dataset</span>
    <input bind:this={input} type="url" inputmode="url" autocomplete="off" spellcheck="false" bind:value={text}
      placeholder="https://coastwatch.pfeg.noaa.gov/erddap/griddap/jplMURSST41.html" />
  </label>
  <div class="acts">
    <button class="btn small" type="submit" disabled={stage === 'reading' || !text.trim()}>Read it</button>
    <button class="btn secondary small" type="button" onclick={onclose}>Cancel</button>
  </div>
  <p class="hint">Paste the address of {url.LAYER_URL_HINT}. It is read in your browser from its own server.</p>
  {#if stage === 'reading' || stage === 'error'}
    <p class="said" class:problem={stage === 'error'} role={stage === 'error' ? 'alert' : 'status'}>{line}</p>
  {/if}
  {#if stage === 'ready' && got}
    <p class="said" role="status">{got.title}, from {got.host}</p>
    <div class="pick">
      <label>
        <span>Variable</span>
        <select bind:value={choice}>
          {#each groups as g (g)}
            <optgroup label={g}>
              {#each got.choices.filter((c) => (c.group ?? '') === g) as c (c.value)}<option value={c.value} title={c.code}>{c.label}</option>{/each}
            </optgroup>
          {/each}
        </select>
      </label>
      {#if levels.length}
        <label>
          <span>Depth</span>
          <select bind:value={level}>{#each levels as l (l.value)}<option value={l.value}>{l.label}</option>{/each}</select>
        </label>
      {/if}
      <button class="btn small" type="button" disabled={!choice} onclick={draw}>Draw it</button>
    </div>
  {/if}
</form>

<style>
  .url { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: flex-end; margin: 8px 0 0; padding: 10px; border: 1px solid var(--border); border-radius: 8px; background: var(--bg-card); }
  .url label { display: flex; flex-direction: column; gap: 2px; font-size: 13px; color: var(--text-muted); min-width: 0; max-width: 100%; }
  .paste { flex: 1 1 22rem; }
  .url input, .url select { max-width: min(100%, 32rem); padding: 6px 8px; background: var(--bg-card); border: 1px solid var(--border); border-radius: 6px; color: var(--text); font: inherit; font-size: 14px; }
  .paste input { width: 100%; max-width: none; box-sizing: border-box; }
  .acts, .pick { display: flex; flex-wrap: wrap; gap: 6px 10px; align-items: flex-end; }
  .pick { flex-basis: 100%; }
  .hint, .said { flex-basis: 100%; margin: 0; font-size: 12.5px; color: var(--text-muted); overflow-wrap: anywhere; }
  .said { color: var(--text); }
  .problem { padding: 6px 8px; color: var(--warn-text); background: var(--warn-bg); border: 1px solid var(--warn-border); border-radius: 6px; }
</style>

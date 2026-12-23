// what the first load may import. a module the entry imports arrives whole (Rollup never splits a module between
// chunks), so one static import of the map's slot factory from a page puts `@oceanmetrics/map`'s `gridSlot` in the first
// load: 5.6 kB that failed the deploy's size line on 2026-12-20 (README "Size budget"). the walk below follows the
// static imports from main.ts; `import('…')` and `import type` are not followed, as the bundler does not.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const SRC = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** the static import specifiers of a source file: `import … from 'x'`, `export … from 'x'`, `import 'x'`; never `import type` or `import('x')` */
export function staticImports(code: string): string[] {
  const out: string[] = []
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  for (const m of bare.matchAll(/^\s*(import|export)\s+(?!type\b)([^'"()]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) {
    // `import { type A, type B } from 'x'` brings no code either: braces alone, every name a type
    const clause = (m[2] ?? '').replace(/\sfrom\s+$/, '')
    const braces = /\{([^}]*)\}/.exec(clause)
    const outside = clause.replace(/\{[^}]*\}/, '').replace(/,/g, '').trim()
    if (braces && !outside && braces[1].split(',').map((n) => n.trim()).filter(Boolean).every((n) => /^type\s/.test(n))) continue
    out.push(m[3])
  }
  return out
}

function fileOf(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null
  const base = resolve(dirname(from), spec.replace(/\?.*$/, ''))
  for (const f of [base, `${base}.ts`, `${base}.svelte.ts`, `${base}/index.ts`]) if (existsSync(f) && !f.endsWith('/')) { try { readFileSync(f); return f } catch { /* a directory */ } }
  return null
}

/** every file and package the entry reaches by static imports alone */
function firstLoad(entry: string): { files: Set<string>; packages: Set<string> } {
  const files = new Set<string>(), packages = new Set<string>(), queue = [entry]
  while (queue.length) {
    const f = queue.pop()!
    if (files.has(f)) continue
    files.add(f)
    for (const spec of staticImports(readFileSync(f, 'utf8'))) {
      const next = fileOf(f, spec)
      if (next) queue.push(next)
      else if (!spec.startsWith('.')) packages.add(spec)
    }
  }
  return { files, packages }
}

describe('staticImports: what the bundler follows into the same chunk', () => {
  it('reads imports, re-exports and side-effect imports', () => {
    expect(staticImports(`import { a } from './a'\nimport b, { c } from "../b"\nexport { d } from './d'\nimport './e.css'\n  import { f } from './f'`))
      .toEqual(['./a', '../b', './d', './e.css', './f'])
  })
  it('leaves out type imports, dynamic imports and comments', () => {
    expect(staticImports(`import type { A } from './a'\nimport { type B, type C } from './b'\nconst m = import('./c')\n// import { d } from './d'\nexport type { E } from './e'`)).toEqual([])
  })
  it('keeps an import that brings a value beside its types', () => {
    expect(staticImports(`import { type A, b } from './ab'\nimport c, { type D } from './cd'`)).toEqual(['./ab', './cd'])
  })
})

/** the data layer's rules (map 0.7.0): the one part of the map package the first load may take (the grids' list, the key, the words) */
const LAYER_RULES_PKG = '@oceanmetrics/map/layers'

describe('the first load', () => {
  const { files, packages } = firstLoad(resolve(SRC, 'main.ts'))
  const names = [...files].map((f) => f.slice(SRC.length + 1))

  it('is found: the walk reaches the place page and its helpers', () => {
    expect(names).toContain('pages/Place.svelte')
    expect(names).toContain('lib/map/erddapLayers.ts')
  })
  it('never imports the slot factory, the engine or the map package (regression: 2026-12-20, the deploy failed on entry JS)', () => {
    expect(names.filter((n) => /^lib\/map\/(gridKind|gridSource|gridStep)\.ts$/.test(n) || n === 'lib/PlacesMap.svelte')).toEqual([])
    expect([...packages].filter((p) => /^(@oceanmetrics\/(map|engine)|maplibre-gl|@duckdb\/|apache-arrow)/.test(p) && p !== LAYER_RULES_PKG)).toEqual([])
  })
  it('takes the layer\'s rules from `@oceanmetrics/map/layers` and nothing else of the map package (map 0.7.0: plain rules moved from this site, no MapLibre, no slot)', () => {
    expect([...packages].filter((p) => p.startsWith('@oceanmetrics/map'))).toEqual([LAYER_RULES_PKG])
  })
  it('never imports the Copernicus Marine tile kind: a lazy chunk with its own size line (0.5.0)', () => {
    expect(names.filter((n) => n === 'lib/map/cmems.ts')).toEqual([])
    expect([...packages].filter((p) => p.startsWith('@oceanmetrics/map') && p !== LAYER_RULES_PKG)).toEqual([])
  })
  it('never imports the place picker\'s rules, the search or the layer tree: lazy chunks with their own size line (0.6.0)', () => {
    expect(names.filter((n) => n === 'lib/searchIndex.ts' || n === 'lib/layerTree.ts')).toEqual([])
    expect([...packages].filter((p) => p.startsWith('@oceanmetrics/places-ui'))).toEqual([])
  })
  it('holds no rule only the search uses: computedPrefer and computedFirst sit in the search\'s lazy chunk (regression: 0.7.0, the entry was 9 bytes over)', () => {
    const held = [...files].filter((f) => /export (function|const) (computedPrefer|computedFirst)\b/.test(readFileSync(f, 'utf8')))
    expect(held.map((f) => f.slice(SRC.length + 1))).toEqual([])
  })
  it('never imports the layer page\'s places by region: a lazy chunk with its own size line (0.4.0)', () => {
    expect(names.filter((n) => n === 'lib/LayerRegions.svelte' || n === 'lib/layerRegions.ts')).toEqual([])
  })
  it('never imports the place page\'s time cursor, its rules or its state: a lazy chunk with its own size line (0.8.0)', () => {
    expect(names.filter((n) => n === 'lib/cursor.ts' || n.startsWith('lib/cursor/'))).toEqual([])
  })
  it('never imports a layer added from a URL, its form or its readers: lazy chunks, the reader with its own size line (0.10.2)', () => {
    expect(names.filter((n) => n === 'lib/map/urlLayer.ts' || n === 'lib/UrlLayerForm.svelte')).toEqual([])
  })
  it('never imports the browser\'s Copernicus Marine computation: a lazy chunk with its own size line, loaded on "Compute in your browser" (0.9.0)', () => {
    expect(names.filter((n) => /^lib\/map\/arco(Words)?\.ts$/.test(n))).toEqual([])
    expect([...packages].filter((p) => p.startsWith('@oceanmetrics/engine'))).toEqual([])
  })
  it('never imports the layers\' styles, their control or their grammar: a lazy chunk with its own size line (0.10.0)', () => {
    expect(names.filter((n) => n.startsWith('lib/style/'))).toEqual([])
    expect([...packages].filter((p) => p === '@oceanmetrics/places/style')).toEqual([])
  })
})

describe('the style chunk', () => {
  it('is one root, asked for by data.svelte.ts alone: a second root moved the places client out of the entry (regression: 0.10.0, +1.2 kB)', () => {
    const asks = (rel: string) => [...readFileSync(resolve(SRC, rel), 'utf8').matchAll(/(?<!typeof )import\('([^']*style\/[^']*)'\)/g)].map((m) => m[1])
    expect(asks('lib/data.svelte.ts')).toEqual(['./style/index'])
    for (const rel of ['lib/PlacesMap.svelte', 'pages/Home.svelte', 'pages/LayerPage.svelte', 'pages/Place.svelte']) expect(asks(rel)).toEqual([])
  })
})

describe('the time bar', () => {
  it('reaches the computation only by import(): "Compute in your browser" loads it, the bar does not', () => {
    const { files, packages } = firstLoad(resolve(SRC, 'lib/TimeBar.svelte'))
    expect([...files].map((f) => f.slice(SRC.length + 1)).filter((n) => n.startsWith('lib/map/arco'))).toEqual([])
    expect([...packages].filter((p) => p.startsWith('@oceanmetrics/engine'))).toEqual([])
    expect(readFileSync(resolve(SRC, 'lib/TimeBar.svelte'), 'utf8')).toContain("await import('./map/arco')")
  })
})

describe('a layer added from a URL (0.10.2)', () => {
  const rel = (fs: Set<string>) => [...fs].map((x) => x.slice(SRC.length + 1))
  it('its reader is reached only by import(), from the control under the map, the time bar and the grid kind', () => {
    for (const f of ['lib/LayerUnder.svelte', 'lib/TimeBar.svelte', 'lib/map/gridKind.ts']) {
      const { files, packages } = firstLoad(resolve(SRC, f))
      expect(rel(files).filter((n) => n === 'lib/map/urlLayer.ts')).toEqual([])
      expect([...packages].filter((p) => p === '@oceanmetrics/engine')).toEqual([])
      expect(readFileSync(resolve(SRC, f), 'utf8')).toContain("import('./map/urlLayer')".replace('./map/', f.startsWith('lib/map/') ? './' : './map/'))
    }
  })
  it('its reader imports none of the first load\'s modules: the page hands its rules in (navSuggest.ts: a module both reach can be split out of the entry)', () => {
    const entry = firstLoad(resolve(SRC, 'main.ts')).files
    expect(rel(firstLoad(resolve(SRC, 'lib/map/urlLayer.ts')).files).filter((n) => entry.has(resolve(SRC, n)))).toEqual([])
  })
  it('its form is part of the control under the map, not a root of its own (regression: 0.10.2, a root of its own split the places client out of the entry, +1.5 kB)', () => {
    const asks = [...readFileSync(resolve(SRC, 'lib/LayerUnder.svelte'), 'utf8').matchAll(/import\('([^']*UrlLayerForm[^']*)'\)/g)]
    expect(asks).toEqual([])
    expect(rel(firstLoad(resolve(SRC, 'lib/UrlLayerForm.svelte')).files)).toEqual(['lib/UrlLayerForm.svelte'])
  })
})

describe('the colour scale\'s range (0.10.5)', () => {
  const rel = (fs: Set<string>) => [...fs].map((x) => x.slice(SRC.length + 1))
  it('is never in the first load, nor are its rules (`@oceanmetrics/map/scale`) or the statistics Item read it shares with the time bar', () => {
    const { files, packages } = firstLoad(resolve(SRC, 'main.ts'))
    expect(rel(files).filter((n) => n.startsWith('lib/range/') || n === 'lib/statsItem.ts')).toEqual([])
    expect([...packages].filter((p) => p === '@oceanmetrics/map/scale')).toEqual([])
  })
  it('is reached only by import(): the chooser\'s state from the control under the map (web 0.10.6), the domain from the map', () => {
    for (const [f, ask] of [['lib/LayerUnder.svelte', "import('./range/state')"], ['lib/PlacesMap.svelte', "import('./range')"]]) {
      expect(rel(firstLoad(resolve(SRC, f)).files).filter((n) => n.startsWith('lib/range/'))).toEqual([])
      expect(readFileSync(resolve(SRC, f), 'utf8')).toContain(ask)
    }
  })
  it('its state is plain TS, no Svelte component: mounting one from the control\'s chunk put two of Svelte\'s block helpers in the entry\'s exports', () => {
    expect(rel(firstLoad(resolve(SRC, 'lib/range/state.ts')).files).filter((n) => n.endsWith('.svelte'))).toEqual([])
  })
  it('one control in every app (web 0.10.6): the scale is chosen in <om-ramp>\'s own chooser; no separate picker is left', () => {
    const under = readFileSync(resolve(SRC, 'lib/LayerUnder.svelte'), 'utf8')
    expect(under).toContain('onscalechange={chooseScale}')
    expect(under).toContain('scale-modes=')
    expect(existsSync(resolve(SRC, 'lib/range/picker.ts'))).toBe(false)
  })
})

describe('a page left open over a deploy', () => {
  it('regression (2026-12-22): main.ts calls `@oceanmetrics/nav/fresh` reloadOnStaleChunks() before it mounts the app, so a chunk of the old build that 404s reloads the page once (the Dashboards\' Map stayed on "Loading the map...")', () => {
    const main = readFileSync(resolve(SRC, 'main.ts'), 'utf8')
    expect(staticImports(main)).toContain('@oceanmetrics/nav/fresh')
    const call = main.indexOf('reloadOnStaleChunks()'), mount = main.indexOf('mount(App')
    expect(call).toBeGreaterThan(-1)
    expect(call).toBeLessThan(mount)
  })
})

// one alias: the two slugs and the two id prefixes of the sanctuaries are @oceanmetrics/places' (its `alias` module).
// no source of the app or of its scripts spells one as a value, so no rule can special-case a place or copy the alias.
// comments may name them (they say what a rule does); tests and fixtures are data and are not read here.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const WEB = new URL('../../', import.meta.url).pathname
const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name)
  if (statSync(path).isDirectory()) return name === 'fixtures' ? [] : sources(path)
  return /\.(ts|mjs|svelte)$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : []
})
/** the code of a source: block, line and html comments removed (a `//` inside a url goes too: that only reads less) */
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\/.*$/gm, '')

const RULES: [string, RegExp][] = [
  ['a literal that starts with a sanctuary id prefix', /['"`]O?NMS:/],
  ['the new slug', /noaa_sanctuaries/],
  ['the old slug as a value', /(['"`])places\1/],
  ['the old slug in a rule or a parameter', /coll[:=]places/],
]
// the two places where the word is not the slug
const ALLOWED: Record<string, RegExp> = {
  'src/App.svelte': /current="places"/,          // the shared bar's name for this app
  'scripts/shell-lib.mjs': /: 'places'/,        // the plural noun of a layer's description ("18 places")
}

describe('the sanctuaries are named once, in @oceanmetrics/places', () => {
  const files = [...sources(join(WEB, 'src')), ...sources(join(WEB, 'scripts'))]

  it('reads the sources of the app and of its scripts', () => {
    expect(files.length).toBeGreaterThan(40)
    expect(files.map((f) => relative(WEB, f))).toEqual(expect.arrayContaining(['src/lib/searchRank.ts', 'src/pages/Place.svelte', 'scripts/shell-lib.mjs']))
  })

  it('no source spells a sanctuary slug or id prefix as a value', () => {
    const found: string[] = []
    for (const f of files) {
      const rel = relative(WEB, f)
      let text = code(readFileSync(f, 'utf8'))
      if (ALLOWED[rel]) text = text.replace(ALLOWED[rel], '')
      for (const [what, re] of RULES) if (re.test(text)) found.push(`${rel}: ${what}`)
    }
    expect(found).toEqual([])
  })

  it('regression: the rule catches a copy of the alias, an id in an example and a slug in a link', () => {
    const hit = (line: string) => RULES.filter(([, re]) => re.test(code(line))).length > 0
    expect(hit(`const pi = o.coll === 'places' ? 'coll:places' : enc(o.place)`)).toBe(true)
    expect(hit(`to: placePath('NMS:CINMS'),`)).toBe(true)
    expect(hit('{ id: `ONMS:FGBNMS`, query: "" }')).toBe(true)
    expect(hit(`export const SANCTUARIES_COLL = 'noaa_sanctuaries'`)).toBe(true)
    expect(hit(`const x = 1   // NMS:<CODE> of 'places', then noaa_sanctuaries`)).toBe(false)
    expect(hit(`import { SANCTUARIES_COLL } from '@oceanmetrics/places/alias'`)).toBe(false)
  })
})

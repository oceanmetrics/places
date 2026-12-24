import { describe, expect, it } from 'vitest'
import { DEFAULT_BASE, placeHref } from './helpers'
import { NAV_SUGGEST_MAX, navSuggestions } from './navSuggest'

describe("the bar's place suggestions (nav 0.5.0)", () => {
  const title = (c: string) => ({ noaa_sanctuaries: 'NOAA National Marine Sanctuaries', mr_eez: 'Marine Regions EEZ' } as Record<string, string>)[c] ?? c
  it('a hit is its name, its layer and id, and its page on this site (the colon readable)', () => {
    expect(navSuggestions([
      { place_id: 'ONMS:FKNMS', name: 'Florida Keys National Marine Sanctuary', collection: 'noaa_sanctuaries' },
      { place_id: 'MRGID:5670', name: 'Albanian Exclusive Economic Zone', collection: 'mr_eez' },
    ], title, (id) => placeHref(id, DEFAULT_BASE, 'https://oceanmetrics.io'))).toEqual([
      { label: 'Florida Keys National Marine Sanctuary', detail: 'NOAA National Marine Sanctuaries · ONMS:FKNMS', href: 'https://oceanmetrics.io/p/ONMS:FKNMS' },
      { label: 'Albanian Exclusive Economic Zone', detail: 'Marine Regions EEZ · MRGID:5670', href: 'https://oceanmetrics.io/p/MRGID:5670' },
    ])
  })
  it('an id seen twice is listed once; a nameless place by its id; a layer not in the manifest by its slug', () => {
    expect(navSuggestions([
      { place_id: 'A:1', name: '', collection: 'x_layer' },
      { place_id: 'A:1', name: 'again', collection: 'mr_eez' },
    ], title, (id) => placeHref(id, DEFAULT_BASE, 'http://localhost:5191')).map((s) => [s.label, s.detail, s.href])).toEqual([['A:1', 'x_layer · A:1', 'http://localhost:5191/p/A:1']])
  })
  it('a staging gazetteer stays selected on the place it goes to (`base=`, as every link of the page)', () => {
    expect(navSuggestions([{ place_id: 'A:1', name: 'a', collection: 'mr_eez' }], title, (id) => placeHref(id, 'https://example.org/gaz/', 'http://localhost:5191'))[0].href)
      .toBe('http://localhost:5191/p/A:1?base=https://example.org/gaz/')
  })
  it(`at most ${NAV_SUGGEST_MAX}`, () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ place_id: `P:${i}`, name: `P ${i}`, collection: 'mr_eez' }))
    expect(navSuggestions(many, title, (id) => placeHref(id, DEFAULT_BASE, 'https://oceanmetrics.io'))).toHaveLength(NAV_SUGGEST_MAX)
  })
})

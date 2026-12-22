import { describe, expect, it } from 'vitest'
import type { Layer } from '@oceanmetrics/places'
import { buildSearch, parseLayers, parseView } from '../grammar'
import { drawnLooks, hasFill, hasLegacy, legacyStyle, migrate, nearestWidth, stylesFrom } from './styleQuery'

const PAINT = { fill: { 'fill-color': '#e08a1e', 'fill-opacity': 0.45 }, line: { 'line-color': '#a85f00', 'line-width': 1 } }
const L = (o: Partial<Layer>): Layer => ({
  slug: 's', title: 'S', collection: 's', pmtiles: '', source_layer: 's', geom_type: 'MultiPolygon', n: 10, updated: null,
  version: null, paint: PAINT, authority: null, place_type: null, bbox: null, attribution: '', attribution_html: '',
  license: null, license_url: null, citation: '', access: 'public', ...o,
} as Layer)
const LAYERS = [
  L({ slug: 'a' }), L({ slug: 'b' }),
  L({ slug: 'thick', paint: { line: { 'line-color': '#0b6e99', 'line-width': 2 } }, geom_type: 'MultiLineString' }),
  L({ slug: 'tiles', kind: 'raster' } as Partial<Layer>),
  L({ slug: 'noaa_sanctuaries' }),
]
const sel = (v: string) => parseLayers(v) ?? []

describe('an old link\'s width, as the nearest outline step', () => {
  it('reads thin as the layer\'s own width, then 2.5 and 4 px; a tie takes the thinner', () => {
    expect([0.5, 1, 1.5, 1.75, 2, 2.5, 3, 3.25, 3.5, 4].map((w) => nearestWidth(w))).toEqual([1, 1, 1, 1, 2, 2, 2, 2, 3, 3])
    // a layer drawn 2 px thin: 2 is thin, 2.25 a tie (thin), 3 medium
    expect([2, 2.25, 3, 3.5].map((w) => nearestWidth(w, 2))).toEqual([1, 1, 2, 3])
  })
})

describe('an old link\'s fields as a style', () => {
  it('carries the colour and the width step; the opacity is not carried', () => {
    expect(legacyStyle({ colour: '#ff0000', width: null })).toEqual({ color: '#ff0000' })
    expect(legacyStyle({ colour: '#ff0000', width: 2 })).toEqual({ color: '#ff0000', width: 2 })
    expect(legacyStyle({ colour: null, width: 4 })).toEqual({ width: 3 })
    // thin is the default: nothing is left
    expect(legacyStyle({ colour: null, width: 1 })).toBeNull()
    expect(legacyStyle({ colour: null, width: null })).toBeNull()
  })

  it('tells a selection with old fields from one without', () => {
    expect(hasLegacy(sel('a,b'))).toBe(false)
    expect(hasLegacy(sel('a::0.5'))).toBe(true)
    expect(hasLegacy(sel('a,b:ff0000'))).toBe(true)
    expect(hasLegacy([])).toBe(false)
  })
})

describe('a page\'s styles, from ovs= and an old link\'s layers= fields', () => {
  // the old links' forms (grammar.ts: slug[:colour][:opacity][:width], `#` accepted, upper case read as lower)
  it.each([
    ['a:ff0000', { a: { color: '#ff0000' } }],
    ['a:%231B7F9E', { a: { color: '#1b7f9e' } }],
    ['a:ff0000:0.5:2', { a: { color: '#ff0000', width: 2 } }],
    ['a:::4', { a: { width: 3 } }],
    ['a:::3.5,b:00ff00', { a: { width: 3 }, b: { color: '#00ff00' } }],
    ['a::0.4', undefined],
    ['a:zzz:7:9', undefined],
    ['a,b', undefined],
  ])('layers=%s', (v, want) => {
    const view = parseView(`?layers=${v}`)
    expect(stylesFrom(view.ovs, view.layers ?? [], LAYERS)).toEqual(want)
  })

  it('reads a width against the layer\'s own: 2 px on a layer drawn 2 px is thin', () => {
    expect(stylesFrom(null, sel('thick:::2'), LAYERS)).toBeUndefined()
    expect(stylesFrom(null, sel('thick:::3'), LAYERS)).toEqual({ thick: { width: 2 } })
  })

  it('gives a raster layer no style from its old fields', () => {
    expect(stylesFrom(null, sel('tiles:ff0000:0.5:3'), LAYERS)).toBeUndefined()
  })

  it('keeps a layer\'s ovs= style over its old fields, and the old fields of the others', () => {
    expect(stylesFrom('a:c56b4e9', sel('a:ff0000,b:::4'), LAYERS)).toEqual({ a: { color: '#56b4e9' }, b: { width: 3 } })
  })

  it('reads ovs= as the Atlas writes it, a version first or not', () => {
    const want = { noaa_sanctuaries: { ramp: 'okabe', places: { 'ONMS:CINMS': '#d55e00' } } }
    expect(stylesFrom('noaa_sanctuaries:rokabe,pd55e00ONMS:CINMS', sel('noaa_sanctuaries'), LAYERS)).toEqual(want)
    expect(stylesFrom('v1;noaa_sanctuaries:rokabe,pd55e00ONMS:CINMS', sel('noaa_sanctuaries'), LAYERS)).toEqual(want)
    expect(stylesFrom('v9;a:c56b4e9', sel('a'), LAYERS)).toBeUndefined()
    expect(stylesFrom(null, [], LAYERS)).toBeUndefined()
  })

  it('reads an old slug of ovs= as the manifest lists it now, its places\' ids too; the canonical entry wins', () => {
    expect(stylesFrom('places:pd55e00NMS:CINMS', sel('noaa_sanctuaries'), LAYERS))
      .toEqual({ noaa_sanctuaries: { places: { 'ONMS:CINMS': '#d55e00' } } })
    expect(stylesFrom('noaa_sanctuaries:w3;places:c56b4e9', sel('noaa_sanctuaries'), LAYERS)).toEqual({ noaa_sanctuaries: { width: 3 } })
    // a manifest that still lists the old slug keeps it as given
    expect(stylesFrom('places:c56b4e9', sel('places'), [L({ slug: 'places' })])).toEqual({ places: { color: '#56b4e9' } })
  })
})

describe('an old link\'s address, rewritten', () => {
  it('writes layers= slugs only and the colour and width in ovs=, the opacity dropped', () => {
    const view = parseView('?layers=a:ff0000:0.5:2,b::0.3,tiles:00ff00&place=X:1')
    const next = migrate(view.ovs, view.layers!, LAYERS)
    expect(next).toEqual({
      layers: [
        { slug: 'a', colour: null, opacity: null, width: null },
        { slug: 'b', colour: null, opacity: null, width: null },
        { slug: 'tiles', colour: null, opacity: null, width: null },
      ],
      ovs: 'a:cff0000,w2',
    })
    expect(buildSearch(next, '?layers=a:ff0000:0.5:2,b::0.3,tiles:00ff00&place=X:1')).toBe('?layers=a,b,tiles&place=X:1&ovs=a:cff0000,w2')
  })

  it('keeps what ovs= says, and drops it when nothing is left', () => {
    expect(migrate('b:rviridis', sel('a:::4,b'), LAYERS).ovs).toBe('a:w3;b:rviridis')
    expect(migrate(null, sel('a::0.5'), LAYERS).ovs).toBeNull()
  })
})

describe('the layers a style colours', () => {
  it('lists the drawn layers in the link\'s order, each once, without raster, unknown or undrawable ones', () => {
    const layers = [...LAYERS, L({ slug: 'derived', kind: 'derived', display: { via: 'missing', id_from: 'source_id' } } as Partial<Layer>)]
    expect(drawnLooks(sel('b,tiles,nope,a,derived,b'), layers)).toEqual([
      { slug: 'b', n: 10, fillColor: '#e08a1e', lineColor: '#a85f00', lineWidth: 1 },
      { slug: 'a', n: 10, fillColor: '#e08a1e', lineColor: '#a85f00', lineWidth: 1 },
    ])
  })

  it('offers the fill steps for polygons and mixed geometry, not for lines or points', () => {
    expect(['MultiPolygon', 'Polygon', 'Mixed', 'MultiLineString', 'LineString', 'Point', 'MultiPoint'].map((g) => hasFill({ geom_type: g })))
      .toEqual([true, true, true, false, false, false, false])
  })
})

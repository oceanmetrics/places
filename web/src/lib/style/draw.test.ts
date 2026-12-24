import { describe, expect, it } from 'vitest'
import type { Layer } from '@oceanmetrics/places'
import { parseLayers } from '../grammar'
import { optionsOf, planOf, rampsToMake } from './draw'

const PAINT = { fill: { 'fill-color': '#e08a1e', 'fill-opacity': 0.45 }, line: { 'line-color': '#a85f00', 'line-width': 1 } }
const L = (o: Partial<Layer>): Layer => ({
  slug: 's', title: 'S', collection: 's', pmtiles: '', source_layer: 's', geom_type: 'MultiPolygon', n: 18, updated: null,
  version: null, paint: PAINT, authority: null, place_type: null, bbox: null, attribution: '', attribution_html: '',
  license: null, license_url: null, citation: '', access: 'public', ...o,
} as Layer)
const LAYERS = [L({ slug: 'a' }), L({ slug: 'b' }), L({ slug: 'big', n: 13061 }), L({ slug: 'tiles', kind: 'raster' } as Partial<Layer>)]
const sel = (v: string) => parseLayers(v) ?? []

describe('what the map draws each layer with', () => {
  it('draws every layer in the Atlas\'s look: a faint fill, the first in its published colours, the next in the palette\'s', () => {
    const plan = planOf(null, sel('a,b'), LAYERS)
    expect(optionsOf(plan, 'a', {})).toEqual({ fillOpacity: 0.12 })
    expect(optionsOf(plan, 'b', {})).toEqual({ colour: '#56b4e9', fillOpacity: 0.12 })
  })

  it('gives a raster layer, or one not drawn, no options', () => {
    const plan = planOf(null, sel('tiles,a'), LAYERS)
    expect(optionsOf(plan, 'tiles', {})).toBeNull()
    expect(optionsOf(plan, 'nope', {})).toBeNull()
    // the raster layer takes no draw position: `a` is the first drawn
    expect(optionsOf(plan, 'a', {})).toEqual({ fillOpacity: 0.12 })
  })

  it('draws ovs= and an old link\'s fields', () => {
    const plan = planOf('b:cd55e00,w3,f2', sel('a:::4,b'), LAYERS)
    expect(optionsOf(plan, 'a', {})).toEqual({ width: 4, fillOpacity: 0.12 })
    expect(optionsOf(plan, 'b', {})).toEqual({ colour: '#d55e00', width: 4, fillOpacity: 0.35 })
  })

  it('draws a ramp in one colour until its colours are made, then each place in its own', () => {
    const plan = planOf('a:rokabe,pcc79a7A:3', sel('a'), LAYERS)
    expect(optionsOf(plan, 'a', {})).toEqual({ fillOpacity: 0.12, placeColours: new Map([['A:3', '#cc79a7']]) })
    expect(rampsToMake(plan, {})).toEqual([{ slug: 'a', ramp: 'okabe' }])
    const made = { a: { ramp: 'okabe', colors: new Map([['A:1', '#56b4e9'], ['A:2', '#009e73']]) } }
    expect(rampsToMake(plan, made)).toEqual([])
    expect(optionsOf(plan, 'a', made)).toEqual({ fillOpacity: 0.12, placeColours: new Map([['A:1', '#56b4e9'], ['A:2', '#009e73'], ['A:3', '#cc79a7']]) })
    // colours made for another ramp are not used, and are made again
    const stale = { a: { ramp: 'viridis', colors: new Map([['A:1', '#440154']]) } }
    expect(rampsToMake(plan, stale)).toEqual([{ slug: 'a', ramp: 'okabe' }])
  })

  it('makes no ramp for a layer over the ramp\'s cap', () => {
    expect(rampsToMake(planOf('big:rviridis', sel('big'), LAYERS), {})).toEqual([])
  })
})

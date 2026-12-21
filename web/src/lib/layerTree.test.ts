import { describe, expect, it } from 'vitest'
import type { Layer } from '@oceanmetrics/places'
import { layerGroups } from './layerTree'

const L = (o: Partial<Layer>): Layer => ({
  slug: 's', title: 'S', collection: 's', pmtiles: '', source_layer: 's', geom_type: 'MultiPolygon', n: null, updated: null,
  version: null, paint: {}, authority: null, place_type: null, bbox: null, attribution: '', attribution_html: '',
  license: null, license_url: null, citation: '', access: 'public', ...o,
})

describe('the layer list by publisher', () => {
  it('groups by authority, Other last, titles sorted', () => {
    const g = layerGroups([
      L({ slug: 'a', title: 'Zed', authority: 'NOAA' }), L({ slug: 'b', title: 'Alpha', authority: 'NOAA' }),
      L({ slug: 'c', title: 'C', authority: null }), L({ slug: 'd', title: 'D', authority: 'BOEM' }),
    ])
    expect(g.map((x) => x.authority)).toEqual(['BOEM', 'NOAA', 'Other'])
    expect(g.map((x) => x.label)).toEqual(['BOEM', 'NOAA', 'Other'])
    expect(g[1].layers.map((l) => l.title)).toEqual(['Alpha', 'Zed'])
  })

  // the place picker's tree (@oceanmetrics/places-ui authorityGroups, audit PLT-01): the same headings as in every app
  const MR = { href: 'https://www.marineregions.org/', title: 'Marine Regions (VLIZ)' }
  const tree = [
    L({ slug: 'mr_eez', title: 'Exclusive Economic Zones', authority: 'MRGID', place_type: 'eez', source_link: MR } as Partial<Layer>),
    L({ slug: 'mr_goas', title: 'Global Oceans and Seas', authority: 'MRGID', place_type: 'ocean_sea', source_link: MR } as Partial<Layer>),
    L({ slug: 'nmfs_a', title: 'Essential Fish Habitat', authority: 'NMFS', place_type: 'habitat', source_link: { href: 'https://a', title: 'EFH Mapper' } } as Partial<Layer>),
    L({ slug: 'nmfs_b', title: 'Biologically Important Areas', authority: 'NMFS', place_type: 'habitat', source_link: { href: 'https://b', title: 'NOAA BIAs' } } as Partial<Layer>),
    L({ slug: 'boem_wind_planning_rescinded', title: 'Wind planning areas', authority: 'BOEM', place_type: 'planning_area', status_label: 'rescinded 2025-07-30' } as Partial<Layer>),
  ]

  it('a heading is the publisher\'s name when most of its layers share it, else the code; the headings A-Z; the layer objects kept', () => {
    const g = layerGroups(tree)
    expect(g.map((x) => [x.label, x.authority])).toEqual([['BOEM', 'BOEM'], ['Marine Regions (VLIZ)', 'MRGID'], ['NMFS', 'NMFS']])
    expect(g[2].layers.map((l) => l.slug)).toEqual(['nmfs_b', 'nmfs_a'])
    expect(g[1].layers[0]).toBe(tree[0])
  })

  it('the filter keeps a layer when every word is in its title (with its status), slug, kind of place or heading, in any order', () => {
    const slugs = (q: string) => layerGroups(tree, q).flatMap((g) => g.layers.map((l) => l.slug))
    expect(slugs('zones economic')).toEqual(['mr_eez'])                 // words in any order (was one run of text)
    expect(slugs('marine regions')).toEqual(['mr_eez', 'mr_goas'])      // the heading
    expect(slugs('ocean sea')).toEqual(['mr_goas'])                     // the kind of place, in words
    expect(slugs('rescinded')).toEqual(['boem_wind_planning_rescinded'])
    expect(slugs('ÉCONOMIC')).toEqual(['mr_eez'])                       // accents and case
    expect(slugs('nothing like it')).toEqual([])
  })

})

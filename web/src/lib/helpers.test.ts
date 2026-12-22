import { describe, expect, it } from 'vitest'
import type { Layer } from '@oceanmetrics/places'
import {
  authorityOf, calcofiLink, countLine, defaultColour, erddapLink, fmtDate, fmtN, fmtValue, geojsonSql,
  DEFAULT_BASE, derivedHighlight, derivedLine, drawable, drawnElsewhere, fileLinks, keepsGeometry, noFileLine, offersFiles, layerForPlace, matchRoute, navSearchTarget, queryOf, pieceProps, viaTitle, parquetUrl, placePath, sanitizeHtml, stacRoot, withBase,
} from './helpers'

const L = (o: Partial<Layer>): Layer => ({
  slug: 's', title: 'S', collection: 's', pmtiles: '', source_layer: 's', geom_type: 'MultiPolygon', n: null, updated: null,
  version: null, paint: {}, authority: null, place_type: null, bbox: null, attribution: '', attribution_html: '',
  license: null, license_url: null, citation: '', access: 'public', ...o,
})

describe('routes', () => {
  it('matches the five pages', () => {
    expect(matchRoute('/')).toEqual({ name: 'home' })
    expect(matchRoute('/credits/')).toEqual({ name: 'credits' })
    expect(matchRoute('/docs')).toEqual({ name: 'docs' })
    expect(matchRoute('/l/boem_wind_leases')).toEqual({ name: 'layer', slug: 'boem_wind_leases' })
    expect(matchRoute('/nope')).toEqual({ name: 'notfound' })
  })

  it('keeps the colon of a place id, raw or encoded, and decodes a slash', () => {
    expect(matchRoute('/p/NMS:PMNM')).toEqual({ name: 'place', id: 'NMS:PMNM' })
    expect(matchRoute('/p/NMS%3APMNM')).toEqual({ name: 'place', id: 'NMS:PMNM' })
    expect(matchRoute('/p/MR%3A8439%2Fa')).toEqual({ name: 'place', id: 'MR:8439/a' })
  })

  it('serves under an app base prefix (GitHub Pages /places/)', () => {
    expect(matchRoute('/places/', '/places')).toEqual({ name: 'home' })
    expect(matchRoute('/places', '/places')).toEqual({ name: 'home' })
    expect(matchRoute('/places/credits', '/places')).toEqual({ name: 'credits' })
    expect(matchRoute('/places/p/NMS:PMNM', '/places')).toEqual({ name: 'place', id: 'NMS:PMNM' })
    expect(withBase('/l/a', DEFAULT_BASE, undefined, '/places')).toBe('/places/l/a')
    expect(withBase('/?layers=a', 'http://h/', undefined, '/places')).toBe('/places/?layers=a&base=http://h/')
  })

  it('round-trips a place id through placePath', () => {
    for (const id of ['NMS:PMNM', 'AOA:N 1', 'X:a/b']) expect(matchRoute(placePath(id))).toEqual({ name: 'place', id })
    expect(placePath('NMS:PMNM')).toBe('/p/NMS:PMNM')
  })
})

describe('urls', () => {
  it('builds data urls whatever the trailing slash', () => {
    expect(parquetUrl('https://x/g', 'a')).toBe('https://x/g/a/places.parquet')
    expect(stacRoot('https://x/g/')).toBe('https://x/g/catalog.json')
  })

  it('links the browsable collection page, not the raw README.md', async () => {
    const { collectionDir } = await import('./helpers')
    expect(collectionDir('https://storage.oceanmetrics.io/gazetteer', 'boem_program_11_draft'))
      .toBe('https://storage.oceanmetrics.io/gazetteer/boem_program_11_draft/')
  })

  it('carries a non-default base through internal links only', () => {
    expect(withBase('/l/a', DEFAULT_BASE)).toBe('/l/a')
    expect(withBase('/l/a', 'http://localhost:8080/')).toBe('/l/a?base=http://localhost:8080/')
    expect(withBase('/?layers=a', 'http://h/')).toBe('/?layers=a&base=http://h/')
  })

  it('builds the use-in deep links', () => {
    expect(calcofiLink('boem_wind_leases')).toBe('https://calcofi.io/explore/?layers=boem_wind_leases')
    expect(erddapLink('NMS:PMNM')).toBe('https://oceanmetrics.io/erddap-places/#place=NMS:PMNM')
  })
})

describe('layers', () => {
  it('finds the default colour in fill, line then circle, else a fallback', () => {
    expect(defaultColour(L({ paint: { fill: { 'fill-color': '#112233' } } }))).toBe('#112233')
    expect(defaultColour(L({ paint: { line: { 'line-color': '#AABBCC' } } }))).toBe('#aabbcc')
    expect(defaultColour(L({ paint: { circle: { 'circle-color': 'red' } } }))).toBe('#e08a1e')
    expect(defaultColour(undefined)).toBe('#e08a1e')
  })

  it('picks the layer of a place by authority prefix, then place_type', () => {
    const ls = [L({ slug: 'a', authority: 'BOEM', place_type: 'lease' }), L({ slug: 'b', authority: 'BOEM', place_type: 'area' }), L({ slug: 'c', authority: 'NMS' })]
    expect(authorityOf('BOEM:x:1')).toBe('BOEM')
    expect(layerForPlace(ls, 'NMS:PMNM')?.slug).toBe('c')
    expect(layerForPlace(ls, 'BOEM:1', { place_type: 'area' })?.slug).toBe('b')
    expect(layerForPlace(ls, 'BOEM:1')?.slug).toBe('a')
    expect(layerForPlace(ls, 'ZZZ:1')).toBeUndefined()
  })

  it('the feature collection wins over the authority guess (regression: NMS:PMNM in the authority-less legacy places layer)', () => {
    const ls = [L({ slug: 'noaa_sanctuaries', collection: 'noaa_sanctuaries', authority: 'ONMS' }), L({ slug: 'places', collection: 'places', authority: null })]
    expect(layerForPlace(ls, 'NMS:PMNM', {}, 'places')?.slug).toBe('places')
    expect(layerForPlace(ls, 'NMS:PMNM')).toBeUndefined()          // no collection, no authority match: undefined, not a guess
    expect(layerForPlace(ls, 'ONMS:MBNMS', {}, 'nope')?.slug).toBe('noaa_sanctuaries')   // unknown collection falls back
  })
})

describe('theme', () => {
  it('an explicit choice wins, else the OS preference', async () => {
    const { effectiveDark } = await import('./helpers')
    expect(effectiveDark('dark', false)).toBe(true)
    expect(effectiveDark('light', true)).toBe(false)
    expect(effectiveDark(null, true)).toBe(true)
    expect(effectiveDark(undefined, false)).toBe(false)
    expect(effectiveDark('garbage', true)).toBe(true)   // an unknown value is no choice
  })
})

describe('position label', () => {
  it('formats lon/lat with hemispheres and wraps an unwrapped longitude', async () => {
    const { fmtLonLat } = await import('./helpers')
    expect(fmtLonLat([-81.42, 24.63])).toBe('24.6°N 81.4°W')
    expect(fmtLonLat([188, -14.3])).toBe('14.3°S 172.0°W')
    expect(fmtLonLat(null)).toBe('')
  })
})

describe('formatting and sql', () => {
  it('formats counts, dates and values', () => {
    expect(fmtN(12345)).toBe('12,345')
    expect(fmtN(null)).toBe('–')
    expect(fmtDate('2026-09-30T12:00:00Z')).toBe('2026-09-30')
    expect(fmtDate(null)).toBe('–')
    expect(fmtValue(null)).toBe('–')
    expect(fmtValue({ a: 1 })).toBe('{"a":1}')
    expect(fmtValue(3)).toBe('3')
  })

  it('writes a GeoJSON copy-SQL with quotes escaped', () => {
    const sql = geojsonSql('https://x/g/a/places.parquet', "AOA:O'Brien")
    expect(sql).toContain("read_parquet('https://x/g/a/places.parquet')")
    expect(sql).toContain("WHERE place_id = 'AOA:O''Brien'")
    expect(sql).toContain("TO 'AOA_O_Brien.geojson'")
  })
})

describe('sanitizeHtml', () => {
  it('keeps text and https links, forcing a new tab', () => {
    expect(sanitizeHtml('BOEM, <a href="https://www.boem.gov/">data</a>. Processed by <b>Ocean Metrics</b>.'))
      .toBe('BOEM, <a href="https://www.boem.gov/" target="_blank" rel="noopener noreferrer">data</a>. Processed by <b>Ocean Metrics</b>.')
  })

  it('drops script and event handlers (regression: a ?base= manifest must not run code)', () => {
    expect(sanitizeHtml('<script>alert(1)</script>x')).toBe('alert(1)x')
    expect(sanitizeHtml('<img src=x onerror=alert(1)>y')).toBe('y')
    expect(sanitizeHtml('<a href="javascript:alert(1)" onclick="e()">z</a>')).toBe('<a>z</a>')
    expect(sanitizeHtml('<b onmouseover="e()">q</b>')).toBe('<b>q</b>')
  })

  it('escapes a stray angle bracket', () => {
    expect(sanitizeHtml('a < b')).toBe('a &lt; b')
  })
})

describe('derived layers', () => {
  const via = L({ slug: 'fao_major_areas', title: 'FAO major fishing areas', pmtiles: 'https://x/fao_major_areas/places.pmtiles' })
  const hs = L({ slug: 'fao_high_seas', title: 'High seas by FAO area', kind: 'derived', pmtiles: null, source_layer: null,
    display: { via: 'fao_major_areas', id_from: 'fao_id' }, place_type: 'high_seas_piece' })

  it('says what draws the layer and that its geometry stays internal', () => {
    expect(derivedLine(hs, [via, hs])).toBe('Drawn by FAO major fishing areas; the geometry of these places stays internal.')
    expect(viaTitle(hs, [via, hs])).toBe('FAO major fishing areas')
  })
  it('a derived place is drawn as its one via feature, under its own id and name (FAOHS:47 as FAO:47)', () => {
    const fao47 = { type: 'Feature' as const, id: 'FAO:47', collection: 'fao_major_areas', bbox: [-20, -50, 30, -6] as [number, number, number, number],
      geometry: { type: 'Polygon' as const, coordinates: [[[-20, -50], [30, -50], [30, -6], [-20, -50]]] }, properties: { place_id: 'FAO:47', name: 'Atlantic, Southeast', f_code: '47' } }
    const hl = derivedHighlight(fao47, { place_id: 'FAOHS:47', name: 'High seas, Atlantic, Southeast (FAO 47)', collection: 'fao_high_seas' })
    expect(hl.id).toBe('FAOHS:47')
    expect(hl.collection).toBe('fao_high_seas')
    expect(hl.properties).toEqual({ place_id: 'FAOHS:47', name: 'High seas, Atlantic, Southeast (FAO 47)', f_code: '47' })
    expect(hl.geometry).toBe(fao47.geometry)
    expect(hl.bbox).toEqual([-20, -50, 30, -6])
    // a row without a name keeps the via feature's
    expect(derivedHighlight(fao47, { place_id: 'FAOHS:47', collection: 'fao_high_seas' }).properties.name).toBe('Atlantic, Southeast')
  })
  it('CalCOFI explore and the Atlas are offered only for a layer whose boundary they can read', () => {
    expect(drawnElsewhere(hs)).toBe(false)
    expect(drawnElsewhere(L({ slug: 'mr_eez', kind: 'raster' }))).toBe(false)
    expect(drawnElsewhere(via)).toBe(true)
    expect(drawnElsewhere(undefined)).toBe(false)
  })
  it('a missing via: listed, not drawable, one line says so, nothing throws', () => {
    expect(drawable(hs, [hs])).toBe(false)
    expect(derivedLine(hs, [hs])).toBe('Not drawn: it is drawn by fao_major_areas, which is not published yet.')
    expect(viaTitle(hs, [hs])).toBe('fao_major_areas')
    expect(drawable(hs, [via, hs])).toBe(true)
  })
  it('a via without tiles of its own (a raster) is not drawable either', () => {
    expect(drawable(hs, [L({ slug: 'fao_major_areas', kind: 'raster', pmtiles: null, source_layer: null }), hs])).toBe(false)
  })
  it('other layers are always drawable and have no derived line', () => {
    expect(drawable(via, [via])).toBe(true)
    expect(derivedLine(via, [via])).toBe('')
  })
  it('raster and derived layers keep no geometry here; vector layers do', () => {
    expect(keepsGeometry(hs)).toBe(true)
    expect(keepsGeometry(L({ kind: 'raster' }))).toBe(true)
    expect(keepsGeometry(via)).toBe(false)
  })
  it('a clicked FAO area stands for the derived place, not the FAO area', () => {
    expect(pieceProps({ place_id: 'FAOHS:21', source_id: 'FAO:21', name: 'High seas of FAO area 21', url: null, bbox: null }, hs))
      .toEqual({ name: 'High seas of FAO area 21', place_id: 'FAOHS:21', url: null, place_type: 'high_seas_piece' })
  })
})

describe('the shared bar\'s place search', () => {
  const here = 'https://oceanmetrics.io'
  it('routes a url on this origin in-app, with its query', () => {
    expect(navSearchTarget('https://oceanmetrics.io/places/?q=channel+islands', here, '/places')).toBe('/places/?q=channel+islands')
    expect(navSearchTarget('http://localhost:5180/?q=fgb', 'http://localhost:5180', '')).toBe('/?q=fgb')
  })
  it('lets another origin fall through to the bar', () => {
    expect(navSearchTarget('https://oceanmetrics.io/places/?q=x', 'http://localhost:5180', '/places')).toBeNull()
    expect(navSearchTarget('https://example.org/places/?q=x', here, '/places')).toBeNull()
  })
  it('lets a same-origin url that is not one of this app\'s pages fall through, and a bad url too', () => {
    expect(navSearchTarget('https://oceanmetrics.io/atlas/?q=x', here, '/places')).toBeNull()
    expect(navSearchTarget('http://[bad', here, '/places')).toBeNull()
  })
  it('starts the home search from ?q=', () => {
    expect(queryOf('?q=channel+islands&layers=nms')).toBe('channel islands')
    expect(queryOf('?layers=nms')).toBe('')
    expect(queryOf('')).toBe('')
  })
})

describe('layers that are read in code but not offered as files (download: false)', () => {
  const mr = L({ slug: 'mr_eez', collection: 'mr_eez', pmtiles: 'https://x.test/g/mr_eez/places.pmtiles', title: 'Marine Regions EEZ',
                 source_link: { href: 'https://www.marineregions.org/', title: 'Marine Regions (VLIZ)' }, ...({ download: false } as object) })
  const ordinary = L({ slug: 'acme', collection: 'acme', pmtiles: 'https://x.test/g/acme/places.pmtiles' })
  it('only an explicit false withholds the files; a row without the key offers them', () => {
    expect(offersFiles(mr)).toBe(false)
    expect(offersFiles(ordinary)).toBe(true)
    expect(offersFiles(undefined)).toBe(true)
    expect(offersFiles({ download: true })).toBe(true)
  })
  it('no file link for a download: false layer, parquet and PMTiles alike', () => {
    expect(fileLinks(mr, 'https://x.test/g/')).toEqual({ parquet: null, pmtiles: null })
    expect(fileLinks(ordinary, 'https://x.test/g/')).toEqual({ parquet: 'https://x.test/g/acme/places.parquet', pmtiles: 'https://x.test/g/acme/places.pmtiles' })
    expect(fileLinks(undefined, 'https://x.test/g/')).toEqual({ parquet: null, pmtiles: null })
  })
  it('the one line names the source and that the files are the publisher\'s', () => {
    const line = noFileLine(mr)
    expect(line).toContain('Marine Regions (VLIZ)')
    expect(line).toContain('available from the publisher')
    expect(line).not.toMatch(/https?:|\.parquet|\.pmtiles/)
  })
  it('stays a drawable vector layer: it keeps its geometry and is not a raster row', () => {
    expect(keepsGeometry(mr)).toBe(false)
    expect(drawable(mr, [mr])).toBe(true)
  })
})

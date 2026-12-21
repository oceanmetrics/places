import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CARRIED } from '../grammar'
import {
  capsFetch, CMEMS_NOTE, cmemsCreditLine, cmemsHidden, cmemsInfo, cmemsMenu, cmemsSources, cmemsSpec, depthKey, depthLabel, depthOf, depthValue, gridToCmems, isSeaIce,
  LEVEL_PARAM, parseDepth, seaIceCanReach, spanOf, withDepth, withoutReplaced,
} from './cmems'
import { CMEMS_VARIABLES } from '@oceanmetrics/map/cmems'
import type { Box } from '../layers'
import { toErddapLayer } from './gridLayer'
import { layerChoices } from './layerControl'

// a product's capabilities cut down to their shape (the package's cmemsWmts.test.ts): the multi-year monthly dataset and its interim twin
const P = 'GLOBAL_MULTIYEAR_PHY_001_030'
const layer = (id: string, times: string[], elev: string[] | null) => `<Layer queryable="1"><ows:Identifier>${id}</ows:Identifier><ows:Title>t</ows:Title>`
  + `<Style isDefault="true"><ows:Identifier>cmap:haline</ows:Identifier></Style><Format>image/png</Format>`
  + `<Dimension><ows:Identifier>time</ows:Identifier><Default>x</Default>${times.map((t) => `<Value>${t}</Value>`).join('')}</Dimension>`
  + (elev ? `<Dimension><ows:Identifier>elevation</ows:Identifier><Default>${elev[0]}</Default>${elev.map((e) => `<Value>${e}</Value>`).join('')}</Dimension>` : '')
  + `<ows:Metadata><VariableInformation><Name>Salinity</Name><Unit>1e-3</Unit><MinimumValue>30</MinimumValue><MaximumValue>40</MaximumValue></VariableInformation></ows:Metadata></Layer>`
const XML = '<Capabilities><Contents>'
  + layer(`${P}/cmems_mod_glo_phy_my_0.083deg_P1M-m_202311/so`, ['1993-01-01T00:00:00Z', '1993-02-01T00:00:00Z', '2026-10-01T00:00:00Z'], ['-0.494', '-47.37', '-1062.44'])
  + layer(`${P}/cmems_mod_glo_phy_myint_0.083deg_P1M-m_202311/so`, ['2026-11-01T00:00:00Z/2027-01-01T00:00:00Z/P1M'], ['-0.494', '-47.37', '-1062.44'])
  + layer(`${P}/cmems_mod_glo_phy_my_0.083deg_P1M-m_202311/zos`, ['1993-01-01T00:00:00Z'], null)
  + '</Contents></Capabilities>'
const SO = 'cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:so'

/** a fake server: the capabilities of P, a count of each request */
function server(status = 200) {
  const asked: string[] = []
  const f = (async (u: RequestInfo | URL) => {
    asked.push(String(u))
    return /GetCapabilities/.test(String(u)) ? new Response(status === 200 ? XML : '<ExceptionReport/>', { status }) : new Response('{}', { status: 200 })
  }) as typeof fetch
  return { f, asked }
}

describe('one capabilities read a product, for the page', () => {
  it('asks a product\'s capabilities once, however many readers; other requests pass straight through', async () => {
    const { f, asked } = server()
    const page = capsFetch(f)
    const url = `https://wmts.marine.copernicus.eu/teroWmts/${P}?service=WMTS&request=GetCapabilities`
    const [a, b] = await Promise.all([page(url), page(url)])
    expect([await a.text(), await b.text()]).toEqual([XML, XML])
    await page('https://wmts.marine.copernicus.eu/teroWmts?SERVICE=WMTS&REQUEST=GetLegend&LAYER=x')
    await page('https://wmts.marine.copernicus.eu/teroWmts?SERVICE=WMTS&REQUEST=GetLegend&LAYER=x')
    expect(asked.filter((u) => /GetCapabilities/.test(u))).toHaveLength(1)
    expect(asked.filter((u) => /GetLegend/.test(u))).toHaveLength(2)
  })
  it('keeps no failed answer: the next reader asks again, and sees the status', async () => {
    const { f, asked } = server(503)
    const page = capsFetch(f)
    const url = `https://wmts.marine.copernicus.eu/teroWmts/${P}?service=WMTS&request=GetCapabilities`
    expect((await page(url)).status).toBe(503)
    await new Promise((r) => setTimeout(r, 0))
    expect((await page(url)).status).toBe(503)
    expect(asked).toHaveLength(2)
  })
})

describe('a cmems key', () => {
  it('reads `cmems:<dataset>:<variable>`, dots and hyphens in the dataset; nothing else', () => {
    expect(cmemsSpec(SO)).toEqual({ id: 'cmems_mod_glo_phy_my_0.083deg_P1M-m', variable: 'so' })
    expect(cmemsSpec('cmems:cmems_mod_glo_bgc-car_anfc_0.25deg_P1M-m:dissic')).toEqual({ id: 'cmems_mod_glo_bgc-car_anfc_0.25deg_P1M-m', variable: 'dissic' })
    expect([cmemsSpec('grid:cmems_salinity:so'), cmemsSpec('cmems:x'), cmemsSpec(null)]).toEqual([null, null, null])
  })
  it('a removed grid\'s link opens its tile equivalent (the package\'s table): grid: and erddap:, with or without the variable', () => {
    expect(gridToCmems('grid:cmems_salinity:so')).toBe(SO)
    expect(gridToCmems('erddap:cmems_salinity:so')).toBe(SO)
    expect(gridToCmems('grid:cmems_salinity')).toBe(SO)
    expect(gridToCmems('grid:cmems_biogeochem_nutrients:no3')).toBe('cmems:cmems_mod_glo_bgc_my_0.25deg_P1M-m:no3')
    expect([gridToCmems('grid:jplMURSST41mday:sst'), gridToCmems('grid:cmems_biogeochem_nutrients'), gridToCmems(SO)]).toEqual([null, null, null])
  })
})

describe('what a layer holds', () => {
  it('spans the months of the multi-year dataset and its interim twin, and lists the levels of a 3-D variable from the top, in metres down', () => {
    const ls = [{ months: ['1993-01', '2026-10'], elevations: [-0.494, -47.37] }, { months: ['2026-11', '2027-01'], elevations: [-0.494, -47.37] }]
    expect(spanOf(ls, 'surface')).toEqual({ first: '1993-01-01', last: '2027-01-01', depths: [0.494, 47.37] })
    expect(spanOf(ls, 'field').depths).toEqual([])
    expect(spanOf([], 'surface')).toEqual({ first: null, last: null, depths: [] })
  })
  it('reads them from the product\'s capabilities: the title, the product, the months and depths', async () => {
    const { f } = server()
    const i = await cmemsInfo(SO, capsFetch(f))
    expect(i).toMatchObject({ title: 'Salinity, Global Ocean Physics Reanalysis', first: '1993-01-01', last: '2027-01-01', depths: [0.494, 47.37, 1062.44] })
    // what the time bar reads to find the published series or compute one in the browser (0.9.0)
    expect(i).toMatchObject({ dataset: 'cmems_mod_glo_phy_my_0.083deg_P1M-m', variable: 'so', unit: 'PSU', level: 'surface' })
    expect(i?.product).toMatchObject({ id: P, doi: '10.48670/moi-00021' })
    expect((await cmemsInfo('cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:zos', capsFetch(f)))?.depths).toEqual([])
  })
  it('null for a key not offered; a server that fails says its status', async () => {
    expect(await cmemsInfo('cmems:nothing:so', capsFetch(server().f))).toBeNull()
    await expect(cmemsInfo(SO, capsFetch(server(503).f))).rejects.toThrow('HTTP 503')
  })
})

describe('the depth', () => {
  it('takes metres down from 0 to 11,000 from `lvl=` (the Dashboards Map\'s name: its `depth=` is another thing); anything else is the top level', () => {
    expect(LEVEL_PARAM).toBe('lvl')
    expect(['0', '47.37', '1062', '11000'].map(parseDepth)).toEqual([0, 47.37, 1062, 11000])
    expect(['-5', '11001', 'deep', '', null].map(parseDepth)).toEqual([null, null, null, null, null])
    expect(depthOf('?layer=x&lvl=500')).toBe(500)
    expect(depthOf('?layer=x&depth=500')).toBeNull()
  })
  it('writes `lvl=` into the query and keeps the rest readable; null drops it', () => {
    expect(withDepth(`?layer=${SO}&t=2024-07`, 47.37)).toBe(`?layer=${SO}&t=2024-07&lvl=47.37`)
    expect(withDepth(`?layer=${SO}&lvl=47.37`, null)).toBe(`?layer=${SO}`)
    expect(withDepth('?lvl=1', null)).toBe('')
  })
  it('names the level `lvl` wherever it is read or carried: grammar.ts carries it, PlacesMap.svelte reads it (a literal there, so the chunk stays lazy)', () => {
    expect(CARRIED).toContain(LEVEL_PARAM)
    const map = readFileSync(new URL('../PlacesMap.svelte', import.meta.url), 'utf8')
    expect(map).toContain(`.get('${LEVEL_PARAM}')`)
    expect(map).not.toContain(".get('depth')")
  })
  it('the select shows the listed depth the slot draws (the nearest), to the centimetre, and the top level as none asked', () => {
    const ds = [0.494, 47.37, 77.85385131835938, 1062.44]
    expect([depthValue(null, ds), depthValue(0, ds), depthValue(40, ds), depthValue(77.85, ds), depthValue(900, ds), depthValue(5, [])])
      .toEqual(['', '', '47.37', '77.85', '1062.44', ''])
    expect([depthKey(77.85385131835938), depthKey(541.0889), depthKey(5)]).toEqual(['77.85', '541.09', '5'])
  })
  it('names a depth in metres, the first as the top level', () => {
    expect([depthLabel(0.494, true), depthLabel(47.37, false), depthLabel(1062.44, false)]).toEqual(['0.49 m (the top level)', '47.4 m', '1062 m'])
  })
})

describe('the choices', () => {
  const SAL = toErddapLayer('cmems_salinity', { title: 'CMEMS salinity', 'cube:variables': { so: { type: 'data', description: 'salinity' } } })
  const MUR = toErddapLayer('jplMURSST41mday', { title: 'MUR SST', 'cube:variables': { sst: { type: 'data', description: 'sea surface temperature' } } })

  it('leaves out a grid whose every variable a tile layer replaces, and keeps every other grid as it is', () => {
    expect(withoutReplaced([SAL, MUR])).toEqual([MUR])
  })
  it('offers none, the grids, then the 30 Copernicus Marine layers grouped by product, each with its code', () => {
    const cs = cmemsMenu(layerChoices(withoutReplaced([SAL, MUR]), null))
    expect(cs.slice(0, 2).map((c) => c.value)).toEqual(['', 'grid:jplMURSST41mday:sst'])
    const tiles = cs.filter((c) => c.value.startsWith('cmems:'))
    expect(tiles).toHaveLength(30)
    expect(tiles.find((c) => c.value === SO)).toEqual({ value: SO, label: 'Salinity (PSU)', group: 'Copernicus Marine Global Ocean Physics Reanalysis, monthly', code: 'cmems_mod_glo_phy_my_0.083deg_P1M-m:so' })
    expect([...new Set(tiles.map((c) => c.group))]).toHaveLength(4)
  })
  it('a cmems key the link names is listed once, under its product, not again as "From the link"', () => {
    const cs = cmemsMenu(layerChoices([MUR], SO))
    expect(cs.filter((c) => c.value === SO)).toHaveLength(1)
    expect(cs.some((c) => c.group === 'From the link')).toBe(false)
  })
})

describe('sea ice only where it can occur', () => {
  const ICE = ['siconc', 'sithick', 'usi', 'vsi', 'sialb', 'siage', 'ist', 'sivelo', 'sisnthick']
  const iceOf = (box: Box | null, current: string | null = null) =>
    cmemsMenu(layerChoices([], current), box, current).filter((c) => c.value.startsWith('cmems:') && ICE.includes(c.value.split(':')[2])).map((c) => c.value.split(':')[2]).sort()
  const FKNMS: Box = [-83.1, 24.3, -80.1, 25.8], BOHAI: Box = [117.5, 37.1, 122.3, 41.0], OKHOTSK: Box = [135, 43.5, 157, 62]
  const ANTARCTIC: Box = [-60, -78, -20, -60], ARCTIC: Box = [-170, 66, -140, 75], STRADDLE: Box = [-125, 30, -118, 35.2]
  const ALL = [...ICE].sort()

  it('names the sea-ice fields by their CF standard names (the 9 of the physics products), and nothing else', () => {
    expect(CMEMS_VARIABLES.filter(isSeaIce).map((v) => v.variable).sort()).toEqual(ALL)
    expect(isSeaIce({ standardName: 'mole_concentration_of_silicate_in_sea_water' })).toBe(false)
    expect(isSeaIce({ standardName: null })).toBe(false)
  })
  it('the Florida Keys get none of them, and the count of layers not offered says so', () => {
    expect(iceOf(FKNMS)).toEqual([])
    expect(cmemsHidden(FKNMS)).toBe(9)
  })
  it('the Bohai Sea, the Sea of Okhotsk, the Antarctic and the Arctic keep them all', () => {
    for (const b of [BOHAI, OKHOTSK, ANTARCTIC, ARCTIC]) expect(iceOf(b)).toEqual(ALL)
    expect(cmemsHidden(BOHAI)).toBe(0)
  })
  it('a place whose box only reaches 35 N (or 50 S) keeps them; one just short does not', () => {
    expect(iceOf(STRADDLE)).toEqual(ALL)
    expect(seaIceCanReach([-125, 30, -118, 34.9])).toBe(false)
    expect(seaIceCanReach([150, -50, 160, -45])).toBe(true)
    expect(seaIceCanReach([150, -49.9, 160, -45])).toBe(false)
  })
  it('no box keeps them, and a sea-ice layer the link names is kept at any place', () => {
    expect(iceOf(null)).toEqual(ALL)
    const SICONC = 'cmems:cmems_mod_glo_phy_my_0.083deg_P1M-m:siconc'
    expect(iceOf(FKNMS, SICONC)).toEqual(['siconc'])
    expect(cmemsHidden(FKNMS, SICONC)).toBe(8)
  })
})

describe('the words', () => {
  const phy = { title: 'Global Ocean Physics Reanalysis', doi: '10.48670/moi-00021' }
  it('links the product by its DOI', () => {
    expect(cmemsSources(phy)).toEqual([{ label: 'Global Ocean Physics Reanalysis, Copernicus Marine (DOI 10.48670/moi-00021)', href: 'https://doi.org/10.48670/moi-00021' }])
  })
  it('credits Copernicus Marine Service, the product and its DOI', () => {
    expect(cmemsCreditLine(phy)).toBe("E.U. Copernicus Marine Service Information; Global Ocean Physics Reanalysis; https://doi.org/10.48670/moi-00021; tiles from Copernicus Marine's WMTS")
  })
  it('says plainly that the tiles are not cut to the place and are in Copernicus Marine\'s own colours', () => {
    expect(CMEMS_NOTE).toMatch(/not cut to the place/)
    expect(CMEMS_NOTE).toMatch(/its own colours/)
    expect(CMEMS_NOTE).toMatch(/computed in your browser/)
  })
})

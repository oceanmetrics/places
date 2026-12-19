// old links (oldLinks.ts): the rules on plain values, then the client of @oceanmetrics/places in front of a gazetteer
// in the three states of the rollout, since the page follows what the client read
import { createClient } from '@oceanmetrics/places'
import { parquetWriteBuffer } from 'hyparquet-writer'
import { describe, expect, it } from 'vitest'
import { parseLayers, serializeLayers } from './grammar'
import { layerPath, matchRoute, placePath } from './helpers'
import { currentLayers, currentSlug, handOver, movedPlace, movedUrl, readAliased, takeOver } from './oldLinks'
import { replacedBy } from './searchRank'

describe('an old place link', () => {
  it('moves to the id the client read when it is the same place under its canonical id', () => {
    expect(movedPlace('NMS:FKNMS', 'ONMS:FKNMS')).toBe('ONMS:FKNMS')
  })
  it('stays when the client read the id as asked: the old id is still published, or the id is not an old one', () => {
    expect(movedPlace('NMS:FKNMS', 'NMS:FKNMS')).toBeNull()
    expect(movedPlace('ONMS:FKNMS', 'ONMS:FKNMS')).toBeNull()
    expect(movedPlace('MRGID:8371', 'MRGID:8371')).toBeNull()
  })
  it('stays when nothing was read, and never moves to another place', () => {
    expect(movedPlace('NMS:FKNMS', null)).toBeNull()
    expect(movedPlace('NMS:FKNMS', undefined)).toBeNull()
    expect(movedPlace('NMS:FKNMS', 'ONMS:CINMS')).toBeNull()
    expect(movedPlace('NMS:FKNMS', 'MPAINV:NMS4')).toBeNull()
  })
  it('regression: a canonical id is never moved back to the old one', () => {
    expect(movedPlace('ONMS:FKNMS', 'NMS:FKNMS')).toBeNull()
    expect(movedPlace('ONMS:florida-keys-national-marine-sanctuary', 'ONMS:FKNMS')).toBeNull()   // a long id is not aliased
  })
})

describe('an old layer slug', () => {
  const OLD = new Set(['places', 'mr_eez']), BOTH = new Set(['places', 'noaa_sanctuaries', 'mr_eez']), NEW = new Set(['noaa_sanctuaries', 'mr_eez'])

  it('is read as given while the manifest lists it, alone or beside the new one', () => {
    expect(currentSlug('places', OLD)).toBe('places')
    expect(currentSlug('places', BOTH)).toBe('places')
  })
  it('is its canonical slug once the manifest lists only that one', () => {
    expect(currentSlug('places', NEW)).toBe('noaa_sanctuaries')
  })
  it('stays as given before the manifest is read, and when the manifest knows neither name', () => {
    expect(currentSlug('places', null)).toBe('places')
    expect(currentSlug('places', new Set(['mr_eez']))).toBe('places')
  })
  it('leaves every other slug alone, the new one included', () => {
    for (const s of ['noaa_sanctuaries', 'mr_eez', 'nope']) for (const m of [OLD, BOTH, NEW, null]) expect(currentSlug(s, m), s).toBe(s)
  })

  it('?layers=: the old slug moves with its colour, opacity and width, in its place in the draw order', () => {
    const sel = parseLayers('mr_eez,places:ff0000:0.5:2')!
    expect(serializeLayers(currentLayers(sel, NEW))).toBe('mr_eez,noaa_sanctuaries:ff0000:0.5:2')
  })
  it('?layers=: the same array when nothing moved, so the address is left alone', () => {
    const sel = parseLayers('mr_eez,places')!
    for (const m of [OLD, BOTH, null]) expect(currentLayers(sel, m)).toBe(sel)
    const now = parseLayers('noaa_sanctuaries')!
    expect(currentLayers(now, NEW)).toBe(now)
  })
  it('?layers=: an old slug beside its new one is one layer, the first of the two', () => {
    expect(serializeLayers(currentLayers(parseLayers('places:ff0000,mr_eez,noaa_sanctuaries')!, NEW))).toBe('noaa_sanctuaries:ff0000,mr_eez')
    expect(serializeLayers(currentLayers(parseLayers('noaa_sanctuaries:00ff00,places')!, NEW))).toBe('noaa_sanctuaries:00ff00')
  })
})

describe('the canonical url of an old link', () => {
  it('keeps the trailing slash of a prerendered shell, the query and the hash', () => {
    const at = { pathname: '/places/p/NMS:CINMS/', search: '?layer=grid:jplMURSST41mday:sst&t=2024-07', hash: '#species' }
    expect(movedUrl(placePath('ONMS:CINMS'), at, '/places')).toBe('/places/p/ONMS:CINMS/?layer=grid:jplMURSST41mday:sst&t=2024-07#species')
  })
  it('adds no slash to a path without one, under any app base', () => {
    expect(movedUrl(placePath('ONMS:CINMS'), { pathname: '/p/NMS:CINMS', search: '', hash: '' }, '')).toBe('/p/ONMS:CINMS')
    expect(movedUrl(layerPath('noaa_sanctuaries'), { pathname: '/places/l/places', search: '?proj=mercator', hash: '' }, '/places')).toBe('/places/l/noaa_sanctuaries?proj=mercator')
  })
  it('is a url the router reads as the canonical page', () => {
    expect(matchRoute('/places/p/ONMS:CINMS/', '/places')).toEqual({ name: 'place', id: 'ONMS:CINMS' })
    expect(matchRoute('/places/l/noaa_sanctuaries/', '/places')).toEqual({ name: 'layer', slug: 'noaa_sanctuaries' })
  })
})

describe('what was read goes with the address', () => {
  it('is taken once, by the page of the same key', () => {
    handOver('p/ONMS:FKNMS', { name: 'Florida Keys' })
    expect(takeOver('p/ONMS:FKNMS')).toEqual({ name: 'Florida Keys' })
    expect(takeOver('p/ONMS:FKNMS')).toBeNull()
  })
  it('is dropped when another page opens first', () => {
    handOver('p/ONMS:FKNMS', 1)
    expect(takeOver('p/ONMS:CINMS')).toBeNull()
    expect(takeOver('p/ONMS:FKNMS')).toBeNull()
  })
})

// the client in front of one gazetteer in three states ----
const NAME = 'Florida Keys National Marine Sanctuary'
const SQUARE = { type: 'Polygon', coordinates: [[[-82, 24], [-80, 24], [-80, 26], [-82, 26], [-82, 24]]] }
const col = (name: string, data: unknown[], type: 'STRING' | 'DOUBLE' | 'GEOMETRY' = 'STRING') => ({ name, data, type, nullable: true })
const indexFile = (rows: { place_id: string; collection: string }[]) => parquetWriteBuffer({ columnData: [
  col('place_id', rows.map((r) => r.place_id)), col('name', rows.map(() => NAME)), col('collection', rows.map((r) => r.collection)),
  col('group_id', rows.map(() => 'noaa_sanctuaries/ONMS:FKNMS')), col('area_km2', rows.map(() => 9800), 'DOUBLE'),
] })
const placesFile = (id: string) => parquetWriteBuffer({ columnData: [col('place_id', [id]), col('name', [NAME]), col('geometry', [SQUARE], 'GEOMETRY')] })
const NMS = { place_id: 'NMS:FKNMS', collection: 'places' }, ONMS = { place_id: 'ONMS:FKNMS', collection: 'noaa_sanctuaries' }
const STATES = { old: [NMS], both: [ONMS, NMS], cut: [ONMS] }

/** a client over the state's index and manifest; `asked` lists every file it requests. the store keeps the old folder in every state */
function gazetteer(state: keyof typeof STATES) {
  const rows = STATES[state], asked: string[] = []
  const files: Record<string, ArrayBuffer | string> = {
    'index/places_index.parquet': indexFile(rows),
    'index/layers.json': JSON.stringify(rows.map((r) => ({ slug: r.collection, collection: r.collection, title: r.collection, kind: 'vector', access: 'public' }))),
    'places/places.parquet': placesFile('NMS:FKNMS'),
    'noaa_sanctuaries/places.parquet': placesFile('ONMS:FKNMS'),
  }
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).replace('https://gaz.test/', '')
    const f = files[path]
    if (!asked.includes(path)) asked.push(path)
    if (f === undefined) return new Response('not found', { status: 404 })
    if (typeof f === 'string') return new Response(f, { status: 200 })
    if (init?.method === 'HEAD') return new Response(null, { status: 200, headers: { 'content-length': String(f.byteLength) } })
    const m = /bytes=(\d+)-(\d*)/.exec(new Headers(init?.headers).get('Range') ?? '')
    if (!m) return new Response(f, { status: 200, headers: { 'content-length': String(f.byteLength) } })
    const start = Number(m[1]), end = m[2] === '' ? f.byteLength - 1 : Math.min(Number(m[2]), f.byteLength - 1)
    return new Response(f.slice(start, end + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${f.byteLength}` } })
  }) as typeof globalThis.fetch
  return { client: createClient({ base: 'https://gaz.test/', fetch }), asked }
}

describe('/p/NMS:<CODE> in the three states of the gazetteer', () => {
  it('the client alone, before noaa_sanctuaries 2.0.0 and while both are published: an old id is read as given', async () => {
    for (const state of ['old', 'both'] as const) {
      const f = await gazetteer(state).client.getPlace('NMS:FKNMS')
      expect(f?.id, state).toBe('NMS:FKNMS')
      expect(movedPlace('NMS:FKNMS', f?.id), state).toBeNull()
    }
  })

  // the page reads through readAliased: the canonical place first ----
  const pageRead = async (state: keyof typeof STATES, asked: string) => {
    const g = gazetteer(state), ids: string[] = []
    const f = await readAliased(asked, (i) => { ids.push(i); return g.client.getPlace(i) }, (r) => r?.id)
    return { id: f?.id ?? null, collection: f?.collection ?? null, to: movedPlace(asked, f?.id), ids, asked: g.asked }
  }

  it('the page, before noaa_sanctuaries 2.0.0: no canonical place to read, so the old id is its own page', async () => {
    const r = await pageRead('old', 'NMS:FKNMS')
    expect([r.id, r.collection, r.to]).toEqual(['NMS:FKNMS', 'places', null])
    expect(r.ids).toEqual(['ONMS:FKNMS', 'NMS:FKNMS'])
  })

  it('regression: while both are published the old link opens the canonical place and the address moves (the old page had no indicators once the catalog switched, 2026-12-19)', async () => {
    const r = await pageRead('both', 'NMS:FKNMS')
    expect([r.id, r.collection, r.to]).toEqual(['ONMS:FKNMS', 'noaa_sanctuaries', 'ONMS:FKNMS'])
    expect(r.ids).toEqual(['ONMS:FKNMS'])                                  // one read: the old row is not asked for
    expect(r.asked.filter((p) => p.startsWith('places/'))).toEqual([])    // nor is the old folder
  })

  it('the page, after the cut: the same canonical place, in one read', async () => {
    const r = await pageRead('cut', 'NMS:FKNMS')
    expect([r.id, r.to, r.ids]).toEqual(['ONMS:FKNMS', 'ONMS:FKNMS', ['ONMS:FKNMS']])
  })

  it('an id that is its own canonical form is read once, as itself: a new sanctuary id, and a place that was never renamed', async () => {
    const r = await pageRead('both', 'ONMS:FKNMS')
    expect([r.id, r.to, r.ids]).toEqual(['ONMS:FKNMS', null, ['ONMS:FKNMS']])
    const ids: string[] = []
    expect(await readAliased('MRGID:8456', async (i) => { ids.push(i); return { id: i } }, (x) => x.id)).toEqual({ id: 'MRGID:8456' })
    expect(ids).toEqual(['MRGID:8456'])
  })

  it('a canonical read that fails, or returns another place, falls back to the id as asked', async () => {
    const failing = async (i: string) => { if (i.startsWith('ONMS:')) throw new Error('HTTP 503'); return { id: i } }
    expect(await readAliased('NMS:FKNMS', failing, (x) => x.id)).toEqual({ id: 'NMS:FKNMS' })
    const other = async (i: string) => ({ id: i.startsWith('ONMS:') ? 'ONMS:CINMS' : i })
    expect(await readAliased('NMS:FKNMS', other, (x) => x.id)).toEqual({ id: 'NMS:FKNMS' })
    // a failure of the id as asked is the page's to report
    await expect(readAliased('NMS:FKNMS', async () => { throw new Error('HTTP 503') }, () => null)).rejects.toThrow('HTTP 503')
  })

  it('after the cut: the canonical place opens, the address moves to it, and the retired folder is never read', async () => {
    const g = gazetteer('cut')
    const f = await g.client.getPlace('NMS:FKNMS')
    expect([f?.id, f?.collection, f?.properties.name]).toEqual(['ONMS:FKNMS', 'noaa_sanctuaries', NAME])
    const to = movedPlace('NMS:FKNMS', f?.id)
    expect(to).toBe('ONMS:FKNMS')
    expect(movedUrl(placePath(to!), { pathname: '/places/p/NMS:FKNMS/', search: '', hash: '#indicators' }, '/places')).toBe('/places/p/ONMS:FKNMS/#indicators')
    expect(g.asked.filter((p) => p.startsWith('places/'))).toEqual([])
    // the index row and the copies of the page are the canonical place's too
    expect((await g.client.search('NMS:FKNMS')).map((h) => h.place_id)).toEqual(['ONMS:FKNMS'])
    expect(await g.client.samePlace('NMS:FKNMS', { slug: f!.collection })).toEqual([])
  })

  it('the twin notice: the old page says it is replaced while both are published, and nothing is left to say after the cut', async () => {
    const notice = async (state: 'both' | 'cut', asked: string) => {
      const { client } = gazetteer(state)
      const f = (await client.getPlace(asked))!
      return replacedBy({ collection: f.collection, place_id: f.id }, await client.samePlace(f.id, { slug: f.collection }))?.place_id ?? null
    }
    expect(await notice('both', 'NMS:FKNMS')).toBe('ONMS:FKNMS')
    expect(await notice('both', 'ONMS:FKNMS')).toBeNull()
    expect(await notice('cut', 'NMS:FKNMS')).toBeNull()    // the old link opens the canonical place: no notice
    expect(await notice('cut', 'ONMS:FKNMS')).toBeNull()
  })

  it('a new link is read as itself in every state that holds it', async () => {
    for (const state of ['both', 'cut'] as const) {
      const f = await gazetteer(state).client.getPlace('ONMS:FKNMS')
      expect(movedPlace('ONMS:FKNMS', f?.id), state).toBeNull()
      expect(f?.collection, state).toBe('noaa_sanctuaries')
    }
  })
})

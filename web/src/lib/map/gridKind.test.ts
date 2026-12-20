// the `grid` slot's slice as the place page hears it: what it is doing (gridLayer.ts `GridProgress`), the step it draws,
// and the instant it asks the engine for. the map package and the lazy engine chunk are stand-ins: no MapLibre, no DuckDB.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { GridProgress } from './gridLayer'

const asked: (string | null)[] = []      // the periods the time axis was asked for
const sliced: (string | null)[] = []     // the instants the engine was asked to slice
let stepFails = false
let hold: Promise<void> | null = null    // when set, the engine's slice waits on it

vi.mock('@oceanmetrics/map', () => ({
  defaultRampFor: () => null,
  gridSlot: (_spec: unknown, source: { slice: (t: string | null, signal?: AbortSignal) => Promise<unknown[]> }) => source,
}))
vi.mock('./gridSource', () => ({
  prepareGridSource: async (_c: unknown, _name: string, _place: string, onstage?: (s: string) => void) => {
    onstage?.('grid'); onstage?.('cells')
    return {
      cells: 3, lobes: 1, latest: '2026-11-16',
      stepFor: async (t: string | null) => {
        asked.push(t)
        if (stepFails) throw new Error('the time axis did not answer')
        return t === null ? { day: '2026-11-16', at: '2026-11-16T00:00:00Z', inPeriod: true } : { day: `${t.slice(0, 7)}-16`, at: `${t.slice(0, 7)}-16T00:00:00Z`, inPeriod: true }
      },
      source: { slice: async (at: string | null) => { sliced.push(at); if (hold) await hold; return [{ lon: 0, lat: 0, weight: 1, value: 1 }] } },
    }
  },
}))

const { gridKind } = await import('./gridKind')

const collection = (step: string) => ({
  title: 'A grid', 'erddap:protocol': 'griddap', 'erddap:base_url': 'https://erddap.example.org/erddap',
  'cube:variables': { sst: { type: 'data', description: 'sea surface temperature', unit: 'degree_C' } }, 'cube:dimensions': { time: { step } },
})
const fetchOf = (step: string) => (async () => new Response(JSON.stringify(collection(step)))) as unknown as typeof fetch
type Source = { slice: (t: string | null, signal?: AbortSignal) => Promise<unknown[]> }
async function slot(id: string, step: string, heard: GridProgress[]): Promise<Source> {
  const make = gridKind('ONMS:TEST', (p) => heard.push(p))
  return (await make({ kind: 'grid', id, variable: 'sst' } as never, { fetch: fetchOf(step) } as never)) as unknown as Source
}

beforeEach(() => { asked.length = 0; sliced.length = 0; stepFails = false; hold = null })

describe('the grid slice, as the page hears it', () => {
  it('says each stage in turn, then the step drawn and the record\'s last day; the latest is left to the engine', async () => {
    const heard: GridProgress[] = []
    const s = await slot('monthly_a', 'P1M', heard)
    await s.slice(null)
    expect(heard.map((p) => p.stage)).toEqual(['grid', 'grid', 'cells', 'slice', null])
    expect(heard.at(-1)).toEqual({ stage: null, step: { day: '2026-11-16', at: '2026-11-16T00:00:00Z', inPeriod: true }, latest: '2026-11-16', kind: 'month' })
    expect(heard[3].step?.day).toBe('2026-11-16')            // known before the slice is read, so the line can name it
    expect([asked, sliced]).toEqual([[null], [null]])
  })

  it('regression: a month on a monthly layer asks the engine for that month\'s own step, not for its first day', async () => {
    const s = await slot('monthly_b', 'P1M', [])
    await s.slice('2026-03-01')
    expect([asked, sliced]).toEqual([['2026-03'], ['2026-03-16T00:00:00Z']])
  })

  it('a day on a daily layer is looked up as that day', async () => {
    const s = await slot('daily_a', 'P1D', [])
    await s.slice('2026-03-01')
    expect(asked).toEqual(['2026-03-01'])
  })

  it('asks for the date as it is when the time axis does not answer', async () => {
    stepFails = true
    const heard: GridProgress[] = []
    const s = await slot('monthly_c', 'P1M', heard)
    await s.slice('2026-03-01')
    expect(sliced).toEqual(['2026-03-01'])
    expect(heard.at(-1)).toEqual({ stage: null, step: null, latest: '2026-11-16', kind: 'month' })
  })

  it('only the newest slice speaks: one that a new period superseded says nothing more', async () => {
    const heard: GridProgress[] = []
    const s = await slot('monthly_d', 'P1M', heard)
    let release = () => {}
    hold = new Promise<void>((r) => { release = r })
    const first = s.slice('2026-03-01')
    await vi.waitFor(() => expect(sliced).toHaveLength(1))
    hold = null
    await s.slice('2026-04-01')
    const said = heard.length
    expect(heard.at(-1)?.step?.day).toBe('2026-04-16')
    release()
    await first
    expect(heard).toHaveLength(said)
  })

  it('says it is done when the slice fails', async () => {
    const heard: GridProgress[] = []
    const make = gridKind('ONMS:TEST', (p) => heard.push(p))
    const s = (await make({ kind: 'grid', id: 'monthly_e', variable: 'sst' } as never, { fetch: fetchOf('P1M') } as never)) as unknown as Source
    hold = Promise.reject(new Error('https://erddap.example.org/erddap/griddap/x.parquet: 503'))
    hold.catch(() => {})
    await expect(s.slice(null)).rejects.toThrow('erddap.example.org did not answer (HTTP 503)')
    expect(heard.at(-1)?.stage).toBeNull()
  }, 20_000)
})

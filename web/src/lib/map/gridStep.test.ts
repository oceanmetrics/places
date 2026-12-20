import { describe, expect, it } from 'vitest'
import { periodDays, pickStep, stepWindow } from './gridStep'

describe('the step a period draws', () => {
  // the monthly MUR record as the server holds it: mid-month instants, and no December 2025
  const MONTHLY = ['2025-10-16', '2025-11-16', '2026-01-16', '2026-02-16', '2026-03-16', '2026-04-16'].map((d) => `${d}T00:00:00Z`)
  const DAILY = ['2026-12-14', '2026-12-15', '2026-12-16'].map((d) => `${d}T12:00:00Z`)
  const EIGHT = ['2026-06-02', '2026-06-10', '2026-06-18'].map((d) => `${d}T00:00:00Z`)

  it('a period runs from its first day to its last: a year, a month (February by its year), a day', () => {
    expect(['2026', '2026-02', '2024-02', '2026-12', '2026-03-16'].map(periodDays)).toEqual([
      ['2026-01-01', '2026-12-31'], ['2026-02-01', '2026-02-28'], ['2024-02-01', '2024-02-29'], ['2026-12-01', '2026-12-31'], ['2026-03-16', '2026-03-16']])
    expect(periodDays('March')).toBeNull()
  })

  it('reads the time axis 45 days either side of the period', () => {
    expect(stepWindow('2026-03')).toEqual(['2026-01-15', '2026-05-15'])
    expect(stepWindow('2026-12-16', 2)).toEqual(['2026-12-14', '2026-12-18'])
    expect(stepWindow('x')).toBeNull()
  })

  it('regression: March on a record held at mid-month draws March, not the February step that is nearer its first day', () => {
    // the first of March at noon is 13.5 days after 16 Feb and 14.5 before 16 Mar: ERDDAP's nearest step was February
    expect(pickStep(MONTHLY, '2026-03')).toEqual({ day: '2026-03-16', at: '2026-03-16T00:00:00Z', inPeriod: true })
    expect(pickStep([...MONTHLY].reverse(), '2026-02')).toEqual({ day: '2026-02-16', at: '2026-02-16T00:00:00Z', inPeriod: true })
  })

  it('a month the record skips draws the step nearest its first day, and says it is not in the period', () => {
    expect(pickStep(MONTHLY, '2025-12')).toEqual({ day: '2025-11-16', at: '2025-11-16T00:00:00Z', inPeriod: false })
  })

  it('a day draws its own step at the hour the server holds it; a day between steps draws the nearest', () => {
    expect(pickStep(DAILY, '2026-12-15')).toEqual({ day: '2026-12-15', at: '2026-12-15T12:00:00Z', inPeriod: true })
    expect(pickStep(EIGHT, '2026-06-13')).toEqual({ day: '2026-06-10', at: '2026-06-10T00:00:00Z', inPeriod: false })
    expect(pickStep(DAILY, '2026-12')).toEqual({ day: '2026-12-14', at: '2026-12-14T12:00:00Z', inPeriod: true })   // a month on a daily record: its first step
    expect(pickStep([], '2026-12-15')).toBeNull()
    expect(pickStep(DAILY, 'soon')).toBeNull()
  })
})

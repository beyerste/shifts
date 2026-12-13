import { describe, expect, it } from 'vitest'
import { addDays, addMonths, days, mondayOf, monthEnd, weekday, weekStartOf } from '../src/dates'

describe('Datumsrechnung', () => {
  it('rechnet über Monats- und Jahresgrenzen', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2027-03-01', -1)).toBe('2027-02-28')
    expect(addMonths('2027-01-31', 1)).toBe('2027-02-01')
    expect(monthEnd('2028-02-10')).toBe('2028-02-29')
  })

  it('beginnt Wochen am Montag, auch über die Zeitumstellung', () => {
    expect(weekday('2027-01-04')).toBe(0)
    expect(mondayOf('2027-03-28')).toBe('2027-03-22')
    expect(days('2027-03-27', '2027-03-29')).toEqual(['2027-03-27', '2027-03-28', '2027-03-29'])
  })

  it('beginnt Wochen am eingestellten Wochentag', () => {
    expect(weekStartOf('2026-12-13', 0)).toBe('2026-12-07')
    expect(weekStartOf('2026-12-13', 6)).toBe('2026-12-13')
    expect(weekStartOf('2026-12-14', 6)).toBe('2026-12-13')
    expect(weekStartOf('2026-12-15', 2)).toBe('2026-12-09')
  })
})

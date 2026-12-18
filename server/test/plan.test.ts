// Prüfwerte aus docs/planregeln.md. Ändert sich dort ein Wert, ändert er sich hier mit.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createPlanner, coverCandidates, vacationDays, type Shift, type Task, type TeamRules } from '../src/plan/engine.ts'
import { easterSunday, holidaysForYear, legalHolidays } from '../src/holidays/calc.ts'

const A = 'anna'
const B = 'ben'
const C = 'clara'
const D = 'dirk'
const MO_FR = 0b0011111
const MO_SO = 0b1111111

function shift(over: Partial<Shift> & { id: string }): Shift {
  return {
    name: over.id,
    color: '#3b6ea5',
    kind: 'regular',
    startTime: '06:00',
    endTime: '14:00',
    weekdays: MO_FR,
    breaks: [],
    validFrom: '2027-01-04',
    validTo: null,
    critical: false,
    onHoliday: 'skip',
    holidayScope: 'all',
    holidayKeys: [],
    holidayWorks: true,
    assignment: 'rotation',
    userId: null,
    rotationGroupId: 'abc',
    sourceShiftId: null,
    rotationOffset: 0,
    ...over,
  }
}

function team(over: Partial<TeamRules>): TeamRules {
  return {
    timezone: 'Europe/Berlin',
    holidayMode: 'holiday_shifts',
    subdivision: 'DE-NW',
    customHolidays: [],
    groups: [{ id: 'abc', unit: 'day', length: 1, segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }] }],
    shifts: [shift({ id: 'frueh' })],
    ...over,
  }
}

/** Person je Tag für eine Schicht */
function who(rules: TeamRules, shiftId: string, from: string, to: string): Record<string, string | null> {
  const result: Record<string, string | null> = {}
  for (const e of createPlanner(rules).plan(from, to).entries) if (e.shiftId === shiftId) result[e.date] = e.userId
  return result
}

describe('1. Grundsätze', () => {
  const night = (date: string) =>
    createPlanner(team({ shifts: [shift({ id: 'nacht', startTime: '22:00', endTime: '06:00', weekdays: MO_SO, validFrom: '2027-01-01' })] })).plan(date, date)
      .entries[0]!

  test('Nachtdienst gehört zum Starttag, 8 Stunden', () => {
    const e = night('2027-01-08')
    assert.equal(e.date, '2027-01-08')
    assert.equal(e.start, '2027-01-08T22:00:00+01:00')
    assert.equal(e.end, '2027-01-09T06:00:00+01:00')
    assert.equal(e.durationMinutes, 8 * 60)
  })
  test('Umstellung auf Sommerzeit: 7 Stunden', () => {
    const e = night('2027-03-27')
    assert.equal(e.end, '2027-03-28T06:00:00+02:00')
    assert.equal(e.durationMinutes, 7 * 60)
  })
  test('Umstellung auf Winterzeit: 9 Stunden', () => {
    assert.equal(night('2027-10-30').durationMinutes, 9 * 60)
  })
  test('vor dem Startdatum kein Einsatz', () => {
    assert.deepEqual(createPlanner(team({})).plan('2027-01-03', '2027-01-03').entries, [])
  })
  test('Pausen werden von der Arbeitszeit abgezogen', () => {
    const e = createPlanner(team({ shifts: [shift({ id: 'frueh', breaks: [{ minutes: 30 }] })] })).plan('2027-01-04', '2027-01-04').entries[0]!
    assert.equal(e.durationMinutes, 480)
    assert.equal(e.workMinutes, 450)
  })
  test('abweichende Zeiten pro Wochentag: Freitag 06:00–12:00', () => {
    const rules = team({ shifts: [shift({ id: 'frueh', dayTimes: [{ weekday: 4, startTime: '06:00', endTime: '12:00' }] })] })
    const [mo, , , , fr] = createPlanner(rules).plan('2027-01-04', '2027-01-08').entries
    assert.equal(mo!.end, '2027-01-04T14:00:00+01:00')
    assert.equal(fr!.start, '2027-01-08T06:00:00+01:00')
    assert.equal(fr!.end, '2027-01-08T12:00:00+01:00')
    assert.equal(fr!.durationMinutes, 6 * 60)
  })
})

describe('2. Rotation', () => {
  test('täglich Mo–Fr zählt nur Einsatztage', () => {
    assert.deepEqual(who(team({}), 'frueh', '2027-01-04', '2027-01-12'), {
      '2027-01-04': A, '2027-01-05': B, '2027-01-06': C, '2027-01-07': A, '2027-01-08': B, '2027-01-11': C, '2027-01-12': A,
    })
  })
  test('täglich Mo–So (auch am Wochenende)', () => {
    const r = who(team({ shifts: [shift({ id: 'pforte', weekdays: MO_SO })] }), 'pforte', '2027-01-08', '2027-01-11')
    assert.deepEqual(r, { '2027-01-08': B, '2027-01-09': C, '2027-01-10': A, '2027-01-11': B })
  })
  test('dieselbe Rotation mit Versatz 1', () => {
    const rules = team({ shifts: [shift({ id: 'frueh' }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', rotationOffset: 1 })] })
    assert.deepEqual(who(rules, 'frueh', '2027-01-04', '2027-01-06'), { '2027-01-04': A, '2027-01-05': C, '2027-01-06': B })
    // Wer Frühdienst hatte, hat am nächsten Tag Spätdienst
    assert.deepEqual(who(rules, 'spaet', '2027-01-04', '2027-01-06'), { '2027-01-04': B, '2027-01-05': A, '2027-01-06': C })
  })
  test('fünf Schichten, fünf Personen, wöchentlich: am Start n-te Schicht = n-te Person, dann eine Schicht weiter', () => {
    const ids = ['F', '7', '8', 'S', 'B']
    const rules = team({
      groups: [{ id: 'abc', unit: 'week', length: 1, segments: [{ validFrom: '2027-01-04', userIds: ['SO', 'SB', 'DR', 'DS', 'JO'] }] }],
      shifts: ids.map((id, i) => shift({ id, sort: i })),
    })
    const week = (d: string) => ids.map((id) => who(rules, id, d, d)[d])
    assert.deepEqual(week('2027-01-04'), ['SO', 'SB', 'DR', 'DS', 'JO'])
    assert.deepEqual(week('2027-01-11'), ['JO', 'SO', 'SB', 'DR', 'DS'])
    assert.deepEqual(week('2027-01-18'), ['DS', 'JO', 'SO', 'SB', 'DR'])
  })
  test('Versatz aus der Reihenfolge der Schichten, nicht aus der Anfangszeit', () => {
    const rules = team({ shifts: [shift({ id: 'frueh', sort: 1 }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', sort: 0 })] })
    assert.deepEqual(who(rules, 'spaet', '2027-01-04', '2027-01-06'), { '2027-01-04': A, '2027-01-05': C, '2027-01-06': B })
    assert.deepEqual(who(rules, 'frueh', '2027-01-04', '2027-01-06'), { '2027-01-04': B, '2027-01-05': A, '2027-01-06': C })
  })
  test('wöchentlich ab Mittwoch: Woche beginnt am Montag', () => {
    const rules = team({
      groups: [{ id: 'abc', unit: 'week', length: 1, segments: [{ validFrom: '2027-01-06', userIds: [A, B] }] }],
      shifts: [shift({ id: 'bereitschaft', weekdays: MO_SO, validFrom: '2027-01-06' })],
    })
    const r = who(rules, 'bereitschaft', '2027-01-06', '2027-01-24')
    assert.equal(r['2027-01-06'], A)
    assert.equal(r['2027-01-10'], A)
    assert.equal(r['2027-01-11'], B)
    assert.equal(r['2027-01-17'], B)
    assert.equal(r['2027-01-18'], A)
    assert.equal(r['2027-01-24'], A)
  })
  test('wöchentlich mit Wechsel am Mittwoch', () => {
    const rules = team({
      groups: [{ id: 'abc', unit: 'week', length: 1, changeWeekday: 2, segments: [{ validFrom: '2027-01-06', userIds: [A, B] }] }],
      shifts: [shift({ id: 'bereitschaft', weekdays: MO_SO, validFrom: '2027-01-06' })],
    })
    const r = who(rules, 'bereitschaft', '2027-01-06', '2027-01-26')
    assert.equal(r['2027-01-06'], A)
    assert.equal(r['2027-01-12'], A)
    assert.equal(r['2027-01-13'], B)
    assert.equal(r['2027-01-19'], B)
    assert.equal(r['2027-01-20'], A)
  })
  test('Wechsel am Mittwoch, Start am Montag: erste Woche ist kurz', () => {
    const rules = team({
      groups: [{ id: 'abc', unit: 'week', length: 1, changeWeekday: 2, segments: [{ validFrom: '2027-01-04', userIds: [A, B] }] }],
      shifts: [shift({ id: 'bereitschaft', weekdays: MO_SO })],
    })
    const r = who(rules, 'bereitschaft', '2027-01-04', '2027-01-20')
    assert.equal(r['2027-01-04'], A)
    assert.equal(r['2027-01-05'], A)
    assert.equal(r['2027-01-06'], B)
    assert.equal(r['2027-01-12'], B)
    assert.equal(r['2027-01-13'], A)
  })
  test('alle 2 Wochen', () => {
    const rules = team({
      groups: [{ id: 'abc', unit: 'week', length: 2, segments: [{ validFrom: '2027-01-04', userIds: [A, B] }] }],
      shifts: [shift({ id: 'bereitschaft', weekdays: MO_SO })],
    })
    const r = who(rules, 'bereitschaft', '2027-01-04', '2027-02-14')
    assert.equal(r['2027-01-04'], A)
    assert.equal(r['2027-01-17'], A)
    assert.equal(r['2027-01-18'], B)
    assert.equal(r['2027-01-31'], B)
    assert.equal(r['2027-02-01'], A)
    assert.equal(r['2027-02-14'], A)
  })
  test('Änderung der Gruppe: weiter nach der zuletzt eingeteilten Person', () => {
    const rules = team({
      groups: [{
        id: 'abc', unit: 'day', length: 1,
        segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }, { validFrom: '2027-01-11', userIds: [A, B, C, D] }],
      }],
    })
    assert.deepEqual(who(rules, 'frueh', '2027-01-07', '2027-01-14'), {
      '2027-01-07': A, '2027-01-08': B, '2027-01-11': C, '2027-01-12': D, '2027-01-13': A, '2027-01-14': B,
    })
  })
  test('Änderung der Gruppe: zuletzt eingeteilte Person fällt weg', () => {
    const rules = team({
      groups: [{
        id: 'abc', unit: 'day', length: 1,
        segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }, { validFrom: '2027-01-11', userIds: [A, C, D] }],
      }],
    })
    // Fr 8.1. war B dran; B fällt weg, in der alten Reihenfolge wäre C als Nächstes dran gewesen.
    assert.deepEqual(who(rules, 'frueh', '2027-01-11', '2027-01-13'), { '2027-01-11': C, '2027-01-12': D, '2027-01-13': A })
  })
  describe('Richtung rückwärts', () => {
    const back = (over: Partial<TeamRules['groups'][number]> = {}) => [{ id: 'abc', unit: 'day' as const, length: 1, direction: 'backward' as const, segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }], ...over }]
    test('täglich Mo–Fr', () => {
      assert.deepEqual(who(team({ groups: back() }), 'frueh', '2027-01-04', '2027-01-12'), {
        '2027-01-04': A, '2027-01-05': C, '2027-01-06': B, '2027-01-07': A, '2027-01-08': C, '2027-01-11': B, '2027-01-12': A,
      })
    })
    test('mit Versatz 1: wer Spätdienst hatte, hat am nächsten Tag Frühdienst', () => {
      const rules = team({ groups: back(), shifts: [shift({ id: 'frueh' }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', rotationOffset: 1 })] })
      assert.deepEqual(who(rules, 'frueh', '2027-01-04', '2027-01-06'), { '2027-01-04': A, '2027-01-05': B, '2027-01-06': C })
      assert.deepEqual(who(rules, 'spaet', '2027-01-04', '2027-01-06'), { '2027-01-04': B, '2027-01-05': C, '2027-01-06': A })
    })
    test('Änderung der Gruppe: weiter mit der Person vor der zuletzt eingeteilten', () => {
      const rules = team({ groups: back({ segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }, { validFrom: '2027-01-11', userIds: [A, B, C, D] }] }) })
      // Fr 8.1. war C dran; rückwärts kommt danach B
      assert.deepEqual(who(rules, 'frueh', '2027-01-08', '2027-01-14'), {
        '2027-01-08': C, '2027-01-11': B, '2027-01-12': A, '2027-01-13': D, '2027-01-14': C,
      })
    })
  })
})

describe('3. Feiertage', () => {
  test('Ostersonntag', () => {
    assert.equal(easterSunday(2027), '2027-03-28')
    assert.equal(easterSunday(2026), '2026-04-05')
    assert.equal(easterSunday(2028), '2028-04-16')
  })
  test('gesetzliche Feiertage NRW 2027', () => {
    assert.deepEqual(
      legalHolidays(2027, 'DE-NW').map((h) => `${h.date} ${h.key}`),
      [
        '2027-01-01 new_year', '2027-03-26 good_friday', '2027-03-29 easter_monday', '2027-05-01 labour_day',
        '2027-05-06 ascension', '2027-05-17 whit_monday', '2027-05-27 corpus_christi', '2027-10-03 german_unity',
        '2027-11-01 all_saints', '2027-12-25 christmas', '2027-12-26 boxing_day',
      ],
    )
  })
  test('andere Regionen', () => {
    const keys = (sub: string) => legalHolidays(2027, sub).map((h) => h.key)
    assert.ok(!keys('DE-BE').includes('corpus_christi'))
    assert.ok(keys('DE-BE').includes('womens_day'))
    assert.ok(keys('DE-NI').includes('reformation'))
    const repentance = legalHolidays(2027, 'DE-SN').find((h) => h.key === 'repentance')
    assert.equal(repentance?.date, '2027-11-17')
    assert.equal(legalHolidays(2026, 'DE-SN').find((h) => h.key === 'repentance')?.date, '2026-11-18')
    assert.ok(keys('DE-BY').includes('epiphany'))
  })
  test('eigene freie Tage und ausgeblendete Feiertage', () => {
    const list = holidaysForYear(2027, 'DE-NW', [
      { id: 'x', kind: 'extra', date: '2020-12-24', yearly: true, name: 'Heiligabend' },
      { id: 'y', kind: 'suppress', holidayKey: 'corpus_christi' },
    ])
    assert.ok(list.some((h) => h.date === '2027-12-24' && h.key === 'custom:x'))
    assert.ok(!list.some((h) => h.date === '2027-05-27'))
  })

  describe('Feiertagsmodus des Teams (Ostermontag 29.3.2027)', () => {
    const on = (rules: TeamRules) => who(rules, 'frueh', '2027-03-29', '2027-03-29')['2027-03-29']
    test('Feiertagsschichten, keine angelegt: frei', () => assert.equal(on(team({ holidayMode: 'holiday_shifts' })), undefined))
    test('frei', () => assert.equal(on(team({ holidayMode: 'off' })), undefined))
    test('normale Schichten: A', () => assert.equal(on(team({ holidayMode: 'regular' })), A))
    test('pro Schicht, findet statt: A', () =>
      assert.equal(on(team({ holidayMode: 'per_shift', shifts: [shift({ id: 'frueh', onHoliday: 'run' })] })), A))
    test('pro Schicht, entfällt', () => assert.equal(on(team({ holidayMode: 'per_shift' })), undefined))
  })

  describe('Feiertagsschichten', () => {
    const bereitschaft = (over: Partial<Shift>) =>
      shift({ id: 'fb', kind: 'holiday', startTime: '09:00', endTime: '13:00', validFrom: '2027-01-01', ...over })

    test('„andere Schicht“: wer Frühdienst gehabt hätte', () => {
      const rules = team({ shifts: [shift({ id: 'frueh' }), bereitschaft({ assignment: 'shift', sourceShiftId: 'frueh', rotationGroupId: null })] })
      const r = who(rules, 'fb', '2027-03-29', '2027-05-01')
      assert.equal(r['2027-03-29'], A)
      // 1.5. ist ein Samstag, Frühdienst nur Mo–Fr: wer ihn hätte, fände er am Samstag statt
      // (85 Einsatztage vor dem 1.5., 85 mod 3 = 1)
      assert.equal(r['2027-05-01'], B)
      const may1 = createPlanner(rules).plan('2027-05-01', '2027-05-01').entries.find((e) => e.shiftId === 'fb')!
      assert.equal(may1.status, 'assigned')
    })
    test('„andere Schicht“ am Wochenende: wer sie hätte, fände sie an dem Tag statt', () => {
      // Sonntag 26.12.2027, Frühdienst nur Mo–Fr: theoretische Besetzung des Frühdiensts an diesem Tag
      const daily = team({ shifts: [shift({ id: 'frueh' }), bereitschaft({ assignment: 'shift', sourceShiftId: 'frueh', rotationGroupId: null })] })
      const theoretical = createPlanner(daily).ruleAssignee(daily.shifts[0]!, '2027-12-26')
      assert.ok(theoretical)
      assert.equal(who(daily, 'fb', '2027-12-26', '2027-12-26')['2027-12-26'], theoretical)
      // Wöchentliche Rotation: wer in dieser Woche Frühdienst hat
      const weekly = team({
        groups: [{ id: 'w', unit: 'week', length: 1, segments: [{ validFrom: '2027-01-04', userIds: [A, B, C] }] }],
        shifts: [shift({ id: 'frueh', rotationGroupId: 'w' }), bereitschaft({ assignment: 'shift', sourceShiftId: 'frueh', rotationGroupId: null })],
      })
      const w = createPlanner(weekly)
      assert.equal(who(weekly, 'fb', '2027-05-01', '2027-05-01')['2027-05-01'], w.ruleAssignee(weekly.shifts[0]!, '2027-04-26'))
      // Beginnt der Frühdienst erst nach dem Feiertag, hätte ihn niemand gehabt
      const later = team({ shifts: [shift({ id: 'frueh', validFrom: '2027-05-03' }), bereitschaft({ assignment: 'shift', sourceShiftId: 'frueh', critical: true })] })
      assert.equal(createPlanner(later).plan('2027-05-01', '2027-05-01').entries[0]!.status, 'unstaffed')
    })
    test('Feiertagsrotation, gezählt in Feiertagen', () => {
      const rules = team({
        groups: [{ id: 'fr', unit: 'holiday', length: 1, segments: [{ validFrom: '2027-01-01', userIds: [A, B] }] }],
        shifts: [bereitschaft({ rotationGroupId: 'fr' })],
      })
      assert.deepEqual(who(rules, 'fb', '2027-01-01', '2027-05-31'), {
        '2027-01-01': A, '2027-03-26': B, '2027-03-29': A, '2027-05-01': B, '2027-05-06': A, '2027-05-17': B, '2027-05-27': A,
      })
    })
    test('nur ausgewählte Feiertage', () => {
      const rules = team({
        groups: [{ id: 'fr', unit: 'holiday', length: 1, segments: [{ validFrom: '2027-01-01', userIds: [A, B] }] }],
        shifts: [bereitschaft({ rotationGroupId: 'fr', holidayScope: 'selected', holidayKeys: ['christmas', 'boxing_day'] })],
      })
      assert.deepEqual(who(rules, 'fb', '2027-01-01', '2027-12-31'), { '2027-12-25': A, '2027-12-26': B })
    })
    test('„wird nicht gearbeitet“: kein Einsatz', () => {
      const rules = team({ shifts: [bereitschaft({ holidayWorks: false, assignment: 'none', rotationGroupId: null })] })
      assert.deepEqual(createPlanner(rules).plan('2027-03-29', '2027-03-29').entries, [])
    })
    test('im Modus „frei“ gelten keine Feiertagsschichten', () => {
      const rules = team({ holidayMode: 'off', shifts: [bereitschaft({ assignment: 'fixed', userId: A, rotationGroupId: null })] })
      assert.deepEqual(createPlanner(rules).plan('2027-03-29', '2027-03-29').entries, [])
    })
  })

  test('eigener freier Tag zählt wie ein Feiertag, ausgeblendeter Feiertag ist normaler Tag', () => {
    const rules = team({
      shifts: [shift({ id: 'frueh', weekdays: MO_SO })],
      customHolidays: [
        { id: 'h', kind: 'extra', date: '2027-12-24', yearly: false, name: 'Heiligabend' },
        { id: 's', kind: 'suppress', holidayKey: 'corpus_christi' },
      ],
    })
    const r = who(rules, 'frueh', '2027-05-27', '2027-05-27')
    assert.ok(r['2027-05-27'])
    assert.equal(who(rules, 'frueh', '2027-12-24', '2027-12-24')['2027-12-24'], undefined)
  })
})

describe('4. Ausnahmen', () => {
  test('Tausch A ↔ B', () => {
    const rules = team({
      overrides: [
        { shiftId: 'frueh', date: '2027-01-04', reason: 'swap', userId: B },
        { shiftId: 'frueh', date: '2027-01-05', reason: 'swap', userId: A },
      ],
    })
    const r = who(rules, 'frueh', '2027-01-04', '2027-01-05')
    assert.deepEqual(r, { '2027-01-04': B, '2027-01-05': A })
  })
  test('Übernahme ohne Gegenleistung', () => {
    const rules = team({ overrides: [{ shiftId: 'frueh', date: '2027-01-04', reason: 'swap', userId: B }] })
    assert.deepEqual(who(rules, 'frueh', '2027-01-04', '2027-01-05'), { '2027-01-04': B, '2027-01-05': B })
  })
  test('Reihenfolge: manuell, Tausch, Vertretung, Abwesenheit', () => {
    const rules = team({
      overrides: [
        { shiftId: 'frueh', date: '2027-01-04', reason: 'swap', userId: B },
        { shiftId: 'frueh', date: '2027-01-04', reason: 'manual', userId: C },
      ],
      absences: [{ userId: B, from: '2027-01-04', to: '2027-01-04', kind: 'sick' }],
    })
    const e = createPlanner(rules).plan('2027-01-04', '2027-01-04').entries[0]!
    // Tausch kommt nach der manuellen Änderung, B ist krank: fällt aus
    assert.equal(e.plannedUserId, B)
    assert.equal(e.status, 'dropped')
    assert.equal(e.reason, 'swap')
  })
})

describe('5. Abwesenheit und Vertretung', () => {
  const vacationA = [{ userId: A, from: '2027-01-04', to: '2027-01-04', kind: 'vacation' as const }]

  test('normale Schicht fällt aus, Rotation läuft weiter', () => {
    const plan = createPlanner(team({ absences: vacationA })).plan('2027-01-04', '2027-01-05')
    assert.equal(plan.entries[0]!.status, 'dropped')
    assert.equal(plan.entries[0]!.userId, null)
    assert.equal(plan.entries[1]!.userId, B)
  })
  test('wichtige Schicht ist unbesetzt', () => {
    const rules = team({ absences: vacationA, shifts: [shift({ id: 'frueh', critical: true })] })
    assert.equal(createPlanner(rules).plan('2027-01-04', '2027-01-04').entries[0]!.status, 'unstaffed')
  })
  test('Vertretung durch C', () => {
    const rules = team({
      absences: vacationA,
      shifts: [shift({ id: 'frueh', critical: true })],
      overrides: [{ shiftId: 'frueh', date: '2027-01-04', reason: 'cover', userId: C }],
    })
    const e = createPlanner(rules).plan('2027-01-04', '2027-01-04').entries[0]!
    assert.equal(e.userId, C)
    assert.equal(e.status, 'assigned')
    assert.equal(e.reason, 'cover')
  })
  test('Vorschlag für die Vertretung: C (B hat Spätdienst)', () => {
    const rules = team({
      absences: vacationA,
      shifts: [shift({ id: 'frueh', critical: true }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', rotationOffset: 1 })],
    })
    const plan = createPlanner(rules).plan('2027-01-04', '2027-01-04')
    assert.deepEqual(coverCandidates(plan.entries, '2027-01-04', [A, B, C], vacationA), [C])
  })
  test('Urlaubstage', () => {
    const planner = createPlanner(team({}))
    assert.equal(vacationDays('2027-03-29', '2027-04-02', MO_FR, planner.holidayOn), 4)
    assert.equal(vacationDays('2027-05-03', '2027-05-09', MO_FR, planner.holidayOn), 4)
    assert.equal(vacationDays('2027-05-03', '2027-05-09', 0b0111111, planner.holidayOn), 5)
  })
})

describe('Schicht teilen', () => {
  test('Schicht B macht, wer Schicht A hat, auch nach Vertretung', () => {
    const shifts = [
      shift({ id: 'frueh' }),
      shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', sort: 1 }),
      shift({ id: 'post', startTime: '09:00', endTime: '09:30', sort: 2, assignment: 'shift', rotationGroupId: null, sourceShiftId: 'spaet' }),
    ]
    const at = (rules: TeamRules, date: string) => {
      const entries = createPlanner(rules).plan(date, date).entries
      return Object.fromEntries(entries.map((e) => [e.shiftId, e.userId]))
    }
    for (const date of ['2027-01-04', '2027-01-05', '2027-01-06']) {
      const day = at(team({ shifts }), date)
      assert.equal(day.post, day.spaet)
      assert.ok(day.post)
    }
    // Die geteilte Schicht zählt nicht zur Rotation: Früh und Spät bleiben wie ohne sie
    const without = at(team({ shifts: shifts.slice(0, 2) }), '2027-01-05')
    const withShared = at(team({ shifts }), '2027-01-05')
    assert.equal(withShared.frueh, without.frueh)
    assert.equal(withShared.spaet, without.spaet)
    // Vertretung in Spät: auch die geteilte Schicht geht an die Vertretung
    const day = at(team({ shifts }), '2027-01-04')
    const sick = team({
      shifts: shifts.map((s) => (s.id === 'spaet' ? { ...s, critical: true } : s)),
      absences: [{ userId: day.spaet!, from: '2027-01-04', to: '2027-01-04', kind: 'sick' }],
      overrides: [{ shiftId: 'spaet', date: '2027-01-04', reason: 'cover', userId: day.frueh! }],
    })
    assert.equal(at(sick, '2027-01-04').post, day.frueh)
    // Ohne Vertretung fällt sie mit aus
    const dropped = createPlanner(team({ shifts, absences: [{ userId: day.spaet!, from: '2027-01-04', to: '2027-01-04', kind: 'sick' }] })).plan('2027-01-04', '2027-01-04').entries
    const post = dropped.find((e) => e.shiftId === 'post')!
    assert.equal(post.userId, null)
    assert.equal(post.status, 'dropped')
  })

  test('Findet Schicht A an dem Tag nicht statt, macht B, wer A theoretisch hätte', () => {
    // Spät arbeitet nicht mittwochs, die geteilte Schicht schon
    const shifts = [
      shift({ id: 'frueh' }),
      shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', sort: 1, weekdays: MO_FR & ~(1 << 2) }),
      shift({ id: 'post', startTime: '09:00', endTime: '09:30', sort: 2, assignment: 'shift', rotationGroupId: null, sourceShiftId: 'spaet' }),
    ]
    const rules = team({ shifts })
    const planner = createPlanner(rules)
    const entries = planner.plan('2027-01-06', '2027-01-06').entries
    assert.equal(entries.find((e) => e.shiftId === 'spaet'), undefined)
    const post = entries.find((e) => e.shiftId === 'post')!
    assert.ok(post.userId)
    assert.equal(post.userId, planner.ruleAssignee(shifts[1]!, '2027-01-06'))
  })
})

describe('6. Aufgaben', () => {
  const post = (over: Partial<Task> = {}): Task => ({
    id: 'post', name: 'Post holen', weekdays: MO_FR, validFrom: '2027-01-04', validTo: null, onHoliday: 'skip', requiresConfirmation: false,
    target: 'rotation', shiftId: null, rotationGroupId: 'abc', shiftIds: [], ...over,
  })
  const tasks = (rules: TeamRules, task: Task, from = '2027-01-04', to = '2027-01-08') => {
    const planner = createPlanner(rules)
    const result: Record<string, string | null> = {}
    for (const t of planner.tasks([task], planner.plan(from, to).entries, from, to)) result[t.date] = t.userId
    return result
  }
  const sickB = (to: string): TeamRules['absences'] => [{ userId: B, from: '2027-01-05', to, kind: 'sick' }]

  test('Rotation A, B, C täglich, regulär', () => {
    assert.deepEqual(tasks(team({}), post()), { '2027-01-04': A, '2027-01-05': B, '2027-01-06': C, '2027-01-07': A, '2027-01-08': B })
  })
  test('B krank Di–Do: nächste anwesende Person', () => {
    assert.deepEqual(tasks(team({ absences: sickB('2027-01-07') }), post()), { '2027-01-04': A, '2027-01-05': C, '2027-01-06': C, '2027-01-07': A, '2027-01-08': B })
  })
  test('verlängert bis Fr: auch Fr an C', () => {
    assert.equal(tasks(team({ absences: sickB('2027-01-08') }), post())['2027-01-08'], C)
  })
  test('verkürzt auf Di: nur Di an C', () => {
    assert.deepEqual(tasks(team({ absences: sickB('2027-01-05') }), post()), { '2027-01-04': A, '2027-01-05': C, '2027-01-06': C, '2027-01-07': A, '2027-01-08': B })
  })
  test('an eine Schicht gebunden: wer den Einsatz hat; bei Ausfall Vertretung, sonst offen', () => {
    const base = { shifts: [shift({ id: 'frueh', critical: true })], absences: [{ userId: A, from: '2027-01-04', to: '2027-01-07', kind: 'sick' as const }] }
    const task = post({ target: 'shift', shiftId: 'frueh', rotationGroupId: null })
    const withCover = team({ ...base, overrides: [{ shiftId: 'frueh', date: '2027-01-04', reason: 'cover', userId: C }] })
    const result = tasks(withCover, task)
    assert.equal(result['2027-01-04'], C)
    assert.equal(result['2027-01-05'], B)
    assert.equal(result['2027-01-07'], null)
  })
  test('Schicht unbesetzt: Aufgabe geht an die nächste besetzte Schicht', () => {
    const rules = team({
      shifts: [shift({ id: 'frueh' }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', sort: 1 })],
      absences: [{ userId: A, from: '2027-01-04', to: '2027-01-04', kind: 'sick' }],
    })
    const planner = createPlanner(rules)
    const entries = planner.plan('2027-01-04', '2027-01-04').entries
    const spaet = entries.find((e) => e.shiftId === 'spaet')!.userId
    const frueh = entries.find((e) => e.shiftId === 'frueh')!
    assert.equal(frueh.userId, null)
    const [t] = planner.tasks([post({ target: 'shift', shiftId: 'frueh', rotationGroupId: null })], entries, '2027-01-04', '2027-01-04')
    assert.equal(t!.userId, spaet)
    assert.equal(t!.movedToShiftId, 'spaet')
    // Spät unbesetzt: reihum zurück zu Früh
    const back = createPlanner(team({ ...rules, absences: [{ userId: spaet!, from: '2027-01-04', to: '2027-01-04', kind: 'sick' }] }))
    const e2 = back.plan('2027-01-04', '2027-01-04').entries
    const [t2] = back.tasks([post({ target: 'shift', shiftId: 'spaet', rotationGroupId: null })], e2, '2027-01-04', '2027-01-04')
    assert.equal(t2!.userId, e2.find((e) => e.shiftId === 'frueh')!.userId)
  })
  test('Schicht findet an dem Tag nicht statt: Aufgabe geht an die nächste besetzte Schicht', () => {
    // Früh nur Mo–Do; Fr 8.1. hat die Aufgabe, wer Spät hat
    const rules = team({ shifts: [shift({ id: 'frueh', weekdays: 15 }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', sort: 1 })] })
    const planner = createPlanner(rules)
    const entries = planner.plan('2027-01-08', '2027-01-08').entries
    assert.equal(entries.some((e) => e.shiftId === 'frueh'), false)
    const [t] = planner.tasks([post({ target: 'shift_rotation', rotationGroupId: null, shiftIds: ['frueh', 'spaet'], validFrom: '2027-01-08' })], entries, '2027-01-08', '2027-01-08')
    assert.equal(t!.userId, entries.find((e) => e.shiftId === 'spaet')!.userId)
    assert.equal(t!.movedToShiftId, 'spaet')
    assert.equal(t!.reassigned, undefined)
  })
  test('Rotation über Schichten: Mo Früh, Di Spät, …', () => {
    const rules = team({ shifts: [shift({ id: 'frueh' }), shift({ id: 'spaet', startTime: '14:00', endTime: '22:00', rotationOffset: 1 })] })
    const task = post({ target: 'shift_rotation', rotationGroupId: null, shiftIds: ['frueh', 'spaet'] })
    // Früh: A C B A C, Spät: B A C B A → Mo Früh A, Di Spät A, Mi Früh B, Do Spät B, Fr Früh C
    assert.deepEqual(tasks(rules, task), { '2027-01-04': A, '2027-01-05': A, '2027-01-06': B, '2027-01-07': B, '2027-01-08': C })
  })
  test('an Feiertagen: entfällt oder findet statt', () => {
    const easter = (onHoliday: Task['onHoliday']) => tasks(team({}), post({ onHoliday }), '2027-03-29', '2027-03-29')['2027-03-29']
    assert.equal(easter('skip'), undefined)
    assert.notEqual(easter('run'), undefined)
  })
})

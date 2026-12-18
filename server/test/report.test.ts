// Auswertung nach Schichten und Personen sowie die Exportformate (ohne Datenbank)
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { inflateRawSync, inflateSync } from 'node:zlib'
import { createPlanner, type Shift, type TeamRules } from '../src/plan/engine.ts'
import { buildReport, type ReportInput } from '../src/reports/report.ts'
import { reportTables } from '../src/reports/tables.ts'
import { toCsv } from '../src/reports/csv.ts'
import { columnName, toXlsx } from '../src/reports/xlsx.ts'
import { textWidth, toPdf } from '../src/reports/pdf.ts'

const MO_FR = 0b0011111

function shift(over: Partial<Shift> & { id: string }): Shift {
  return {
    name: over.id,
    color: '#3b6ea5',
    kind: 'regular',
    startTime: '06:00',
    endTime: '14:00',
    weekdays: MO_FR,
    breaks: [],
    validFrom: '2027-01-01',
    validTo: null,
    critical: false,
    onHoliday: 'skip',
    holidayScope: 'all',
    holidayKeys: [],
    holidayWorks: true,
    assignment: 'fixed',
    userId: null,
    rotationGroupId: null,
    sourceShiftId: null,
    rotationOffset: 0,
    ...over,
  }
}

// Januar 2027 in NRW: Neujahr Fr 1.1.; Frühdienst Mo–Fr Anna (wichtig, 30 Min Pause), Wochenende Sa+So Ben
const rules: TeamRules = {
  timezone: 'Europe/Berlin',
  holidayMode: 'per_shift',
  subdivision: 'DE-NW',
  customHolidays: [],
  groups: [],
  shifts: [
    shift({ id: 'frueh', name: 'Frühdienst', userId: 'anna', critical: true, breaks: [{ minutes: 30 }], sort: 0 }),
    shift({ id: 'we', name: 'Wochenende', startTime: '08:00', endTime: '16:00', weekdays: 0b1100000, userId: 'ben', sort: 1, onHoliday: 'run' }),
  ],
  overrides: [
    { shiftId: 'frueh', date: '2027-01-12', reason: 'cover', userId: 'cem' },
    { shiftId: 'we', date: '2027-01-09', reason: 'swap', userId: 'anna' },
  ],
  absences: [
    { userId: 'anna', from: '2027-01-11', to: '2027-01-13', kind: 'sick' },
    { userId: 'ben', from: '2027-01-16', to: '2027-01-17', kind: 'vacation' },
  ],
}

function input(over: Partial<ReportInput> = {}): ReportInput {
  const planner = createPlanner(rules)
  const from = over.from ?? '2027-01-01'
  const to = over.to ?? '2027-01-17'
  const plan = planner.plan(from, to)
  return {
    from,
    to,
    entries: plan.entries,
    holidays: plan.holidays,
    shifts: [
      { id: 'frueh', name: 'Frühdienst', color: '#000', kind: 'regular', critical: true },
      { id: 'we', name: 'Wochenende', color: '#000', kind: 'regular', critical: false },
    ],
    people: [
      { id: 'anna', displayName: 'Anna', color: '#000', placeholder: false },
      { id: 'ben', displayName: 'Ben', color: '#000', placeholder: false },
      { id: 'cem', displayName: 'Cem', color: '#000', placeholder: false },
      { id: 'dora', displayName: 'Dora', color: '#000', placeholder: true },
    ],
    members: ['anna', 'ben', 'dora'],
    absences: rules.absences!,
    tasks: [
      { date: '2027-01-04', userId: 'anna', done: true },
      { date: '2027-01-05', userId: 'anna', done: false },
    ],
    workdays: MO_FR,
    holidayOn: planner.holidayOn,
    ...over,
  }
}

describe('Auswertung', () => {
  test('nach Schichten: Tage, Besetzung, Stunden, Änderungen, Personen', () => {
    const r = buildReport(input())
    const frueh = r.shifts.find((s) => s.shiftId === 'frueh')!
    // Mo–Fr 4.–15.1. = 10 Tage (Neujahr fällt aus); 11. und 13. krank (unbesetzt), 12. Vertretung Cem
    assert.equal(frueh.days, 10)
    assert.equal(frueh.staffed, 8)
    assert.equal(frueh.unstaffed, 2)
    assert.equal(frueh.workMinutes, 8 * 450)
    assert.deepEqual(frueh.changes, { manual: 0, swap: 0, cover: 1 })
    assert.deepEqual(frueh.people.map((p) => [p.displayName, p.count]), [['Anna', 7], ['Cem', 1]])
    const we = r.shifts.find((s) => s.shiftId === 'we')!
    // Sa/So 2./3., 9./10., 16./17. – Neujahr ist ein Freitag; 16./17. Ben im Urlaub (fällt aus)
    assert.deepEqual([we.days, we.staffed, we.dropped, we.open], [6, 4, 2, 0])
    assert.deepEqual(we.people.map((p) => [p.displayName, p.count]), [['Ben', 3], ['Anna', 1]])
    assert.deepEqual([r.totals.entries, r.totals.staffed, r.totals.unstaffed, r.totals.dropped], [16, 12, 2, 2])
  })

  test('nach Personen: Einsätze, Wochenende, Abwesenheit in Arbeitstagen, Aufgaben', () => {
    const r = buildReport(input())
    assert.deepEqual(r.people.map((p) => p.displayName), ['Anna', 'Ben', 'Cem', 'Dora'])
    const anna = r.people.find((p) => p.userId === 'anna')!
    assert.deepEqual(
      [anna.shifts, anna.workMinutes, anna.weekendShifts, anna.swapsTaken, anna.missed, anna.sickDays, anna.vacationDays, anna.tasks, anna.tasksDone],
      [8, 7 * 450 + 480, 1, 1, 2, 3, 0, 2, 1],
    )
    assert.deepEqual(anna.perShift.map((s) => [s.shiftId, s.count]), [['frueh', 7], ['we', 1]])
    const ben = r.people.find((p) => p.userId === 'ben')!
    // Urlaub am Wochenende zählt keine Arbeitstage
    assert.deepEqual([ben.shifts, ben.missed, ben.vacationDays], [3, 2, 0])
    const cem = r.people.find((p) => p.userId === 'cem')!
    assert.equal(cem.covers, 1)
    // Eingeplant ohne Einsatz: erscheint mit 0
    assert.equal(r.people.find((p) => p.userId === 'dora')!.shifts, 0)
  })

  test('Abwesenheit wird auf den Zeitraum gekürzt', () => {
    const r = buildReport(input({ from: '2027-01-12', to: '2027-01-17' }))
    assert.equal(r.people.find((p) => p.userId === 'anna')!.sickDays, 2)
  })

  test('Filter Person: nur ihre Einsätze, auch die, an denen sie abwesend war', () => {
    const r = buildReport(input({ userId: 'anna' }))
    assert.deepEqual(r.people.map((p) => p.userId), ['anna'])
    assert.equal(r.entries.length, 10)
    assert.ok(r.entries.every((e) => e.userId === 'anna' || e.plannedUserId === 'anna'))
    assert.deepEqual(r.shifts.map((s) => [s.shiftId, s.staffed]), [['frueh', 7], ['we', 1]])
  })

  test('Filter Schicht: nur diese Schicht und die Personen darin', () => {
    const r = buildReport(input({ shiftId: 'we' }))
    assert.deepEqual(r.shifts.map((s) => s.shiftId), ['we'])
    assert.ok(r.entries.every((e) => e.shiftId === 'we'))
    assert.deepEqual(r.people.map((p) => p.displayName), ['Anna', 'Ben'])
  })
})

describe('Export', () => {
  const report = buildReport(input())

  test('Tabellen: Summenzeile bei Schichten, eine Spalte je Schicht bei Personen', () => {
    const [shifts, people, entries] = reportTables(report, 'de')
    assert.deepEqual(shifts!.rows.at(-1)!.slice(0, 7), ['Summe', 16, 12, 0, 2, 2, 8 * 7.5 + 4 * 8])
    assert.deepEqual(people!.columns.slice(-2).map((c) => c.label), ['Frühdienst', 'Wochenende'])
    assert.equal(people!.rows[3]![0], 'Dora (Platzhalter)')
    assert.deepEqual(entries!.rows[0], ['2027-01-02', 'Sa', 'Wochenende', '08:00', '16:00', 8, 'Ben', 'Ben', 'Besetzt', null, null, null])
  })

  test('CSV: BOM, Semikolon und Dezimalkomma auf Deutsch, Komma auf Englisch, keine Formeln', () => {
    const de = toCsv(reportTables(report, 'de', ['entries'])[0]!, 'de')
    assert.ok(de.startsWith('\uFEFFDatum;Wochentag;Schicht;'))
    assert.match(de, /\r\n11\.01\.2027;Mo;Frühdienst;06:00;14:00;0,00;;Anna;Unbesetzt;;Krank;\r\n/)
    const en = toCsv(reportTables(report, 'en', ['shifts'])[0]!, 'en')
    assert.match(en, /^\uFEFFShift,Days,Staffed,/)
    assert.match(en, /\r\nFrühdienst,10,8,0,0,2,60\.00,1,0,0\r\n/)
    const evil = toCsv({ view: 'shifts', title: 'x', columns: [{ label: 'a', kind: 'text' }], rows: [['=HYPERLINK("x")'], ['-5']] }, 'de')
    assert.match(evil, /\r\n"'=HYPERLINK\(""x""\)"\r\n-5\r\n$/)
  })

  test('Excel: gültiges ZIP mit einem Blatt je Ansicht, Zahlen und Datum als Werte', () => {
    const file = toXlsx(reportTables(report, 'de'), 'Auswertung')
    const entries = readZip(file)
    assert.deepEqual(Object.keys(entries).filter((n) => n.startsWith('xl/worksheets/')), ['xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml', 'xl/worksheets/sheet3.xml'])
    assert.match(entries['xl/workbook.xml']!, /<sheet name="Nach Schichten" sheetId="1"/)
    // 2.1.2027 = Excel-Tag 46389, Stunden als Zahl mit Format
    assert.match(entries['xl/worksheets/sheet3.xml']!, /<c r="A2" s="2"><v>46389<\/v><\/c>/)
    assert.match(entries['xl/worksheets/sheet3.xml']!, /<c r="F2" s="3"><v>8<\/v><\/c>/)
    assert.match(entries['xl/worksheets/sheet1.xml']!, /<t xml:space="preserve">Frühdienst<\/t>/)
    assert.deepEqual([0, 25, 26, 27, 701, 702].map(columnName), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA'])
  })

  test('PDF: Seiten, Umlaute in WinAnsi, Seitenzahlen', () => {
    const many = buildReport(input({ from: '2027-01-01', to: '2027-03-31' }))
    const file = toPdf({ title: 'Auswertung Leitstelle', subtitle: ['01.01.2027 – 31.03.2027'], tables: reportTables(many, 'de'), footer: 'Shifts', locale: 'de' })
    const text = file.toString('latin1')
    assert.ok(text.startsWith('%PDF-1.4'))
    assert.ok(text.trimEnd().endsWith('%%EOF'))
    const pages = Number(/\/Count (\d+)/.exec(text)![1])
    assert.ok(pages >= 3, `${pages} Seiten`)
    const content = pdfContent(file)
    assert.match(content, /\(Fr\\374hdienst\) Tj/)
    assert.match(content, new RegExp(`\\(Seite ${pages} von ${pages}\\) Tj`))
    // Startxref zeigt auf die Tabelle
    const xref = Number(/startxref\n(\d+)/.exec(text)![1])
    assert.equal(text.slice(xref, xref + 4), 'xref')
    assert.ok(textWidth('Wochenende', 10) > textWidth('Woche', 10))
  })
})

/** Dateien eines ZIP-Archivs als Text (nur, was zip() schreibt) */
function readZip(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (buf.readUInt32LE(i) === 0x04034b50) {
    const size = buf.readUInt32LE(i + 18)
    const nameLen = buf.readUInt16LE(i + 26)
    const name = buf.subarray(i + 30, i + 30 + nameLen).toString('utf8')
    const start = i + 30 + nameLen
    out[name] = inflateRawSync(buf.subarray(start, start + size)).toString('utf8')
    i = start + size
  }
  return out
}

/** Alle Seiteninhalte eines PDF entpackt */
function pdfContent(buf: Buffer): string {
  const text = buf.toString('latin1')
  const parts: string[] = []
  const re = /\/Length (\d+) \/Filter \/FlateDecode >>\nstream\n/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length
    parts.push(inflateSync(buf.subarray(start, start + Number(m[1]))).toString('latin1'))
  }
  return parts.join('\n')
}

/**
 * Schlichte PDF-Datei ohne fremde Bibliothek: A4 quer, Helvetica (in jedem PDF-Programm vorhanden,
 * Zeichensatz WinAnsi mit Umlauten), Tabellen mit Kopfzeile auf jeder Seite und Seitenzahlen.
 */
import { deflateSync } from 'node:zlib'
import type { Locale } from '../validate.ts'
import { formatCell, type Table } from './tables.ts'

const PAGE_W = 842
const PAGE_H = 595
const MARGIN = 36
const FONT_SIZE = 8.5
const ROW_H = 14
const PAD = 4
const LINE_H = 10

// Zeichenbreiten der Standardschrift Helvetica (1/1000 der Schriftgröße) für ASCII 32–126
const REGULAR = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
const BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
]

/** Zeichen außerhalb von Latin-1, die WinAnsi trotzdem kennt */
const WIN_ANSI: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 }

function charWidth(ch: string, bold: boolean): number {
  const code = ch.charCodeAt(0)
  if (code >= 32 && code <= 126) return (bold ? BOLD : REGULAR)[code - 32]!
  if (ch === 'ß') return 611
  if (ch === '…' || ch === '—') return 1000
  if (ch === '·' || ch === '•') return 278
  // Umlaute und Akzente: Breite des Grundbuchstabens
  const base = ch.normalize('NFD')[0]!
  if (base !== ch && base.charCodeAt(0) >= 32 && base.charCodeAt(0) <= 126) return charWidth(base, bold)
  return 556
}

export function textWidth(text: string, size: number, bold = false): number {
  let w = 0
  for (const ch of text) w += charWidth(ch, bold)
  return (w * size) / 1000
}

/** Kürzen mit „…“, bis der Text in die Breite passt */
function fit(text: string, width: number, size: number, bold: boolean): string {
  if (textWidth(text, size, bold) <= width) return text
  let s = [...text]
  while (s.length && textWidth(s.join('') + '…', size, bold) > width) s = s.slice(0, -1)
  return s.join('') + '…'
}

/** Text als PDF-String in WinAnsi; unbekannte Zeichen werden zu „?“ */
function pdfString(text: string): string {
  let out = ''
  for (const ch of text) {
    const code = WIN_ANSI[ch] ?? ch.charCodeAt(0)
    const byte = code <= 255 && ch.length === 1 && (WIN_ANSI[ch] !== undefined || code < 0x80 || code >= 0xa0) ? code : 63
    if (byte === 0x28 || byte === 0x29 || byte === 0x5c) out += '\\' + String.fromCharCode(byte)
    else if (byte < 32 || byte > 126) out += '\\' + byte.toString(8).padStart(3, '0')
    else out += String.fromCharCode(byte)
  }
  return `(${out})`
}

/** Überschrift auf Zeilen umbrechen; zu lange Wörter werden gekürzt */
function wrap(text: string, width: number, size: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (!line || textWidth(next, size, true) <= width) line = next
    else {
      lines.push(fit(line, width, size, true))
      line = word
    }
  }
  if (line) lines.push(fit(line, width, size, true))
  return lines
}

type Page = string[]

export type PdfDoc = { title: string; subtitle: string[]; tables: Table[]; footer: string; locale: Locale }

export function toPdf(doc: PdfDoc): Buffer {
  const pages: Page[] = []
  let page: Page = []
  let y = 0
  const newPage = () => {
    page = []
    pages.push(page)
    y = PAGE_H - MARGIN
  }
  const text = (x: number, yy: number, s: string, size: number, bold = false, color = '0 g') =>
    page.push(`BT ${color} /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(2)} ${yy.toFixed(2)} Td ${pdfString(s)} Tj ET`)
  const rect = (x: number, yy: number, w: number, h: number, gray: string) => page.push(`${gray} g ${x.toFixed(2)} ${yy.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`)

  newPage()
  y -= 14
  text(MARGIN, y, doc.title, 16, true)
  for (const line of doc.subtitle) {
    y -= 14
    text(MARGIN, y, line, 10, false, '0.3 g')
  }
  y -= 10

  const usable = PAGE_W - 2 * MARGIN
  for (const table of doc.tables) {
    const cells = table.rows.map((r) => r.map((v, i) => formatCell(v, table.columns[i]!.kind, doc.locale)))
    // Spaltenbreiten nach Inhalt; Überschriften dürfen umbrechen (breitestes Wort zählt).
    // Passt es nicht, zuerst Textspalten schmaler (bis 60 pt), dann alles anteilig.
    const sum = (ws: number[]) => ws.reduce((a, b) => a + b, 0)
    const naturalAt = (sz: number) =>
      table.columns.map((c, i) => {
        const word = Math.max(...c.label.split(' ').map((w) => textWidth(w, sz, true)))
        const content = Math.max(word, ...cells.map((r) => textWidth(r[i]!, sz)))
        return Math.min(c.kind === 'text' ? 180 : 90, content) + 2 * PAD
      })
    // Breite Tabellen (viele Schichten als Spalten) in kleinerer Schrift, höchstens bis 6 pt
    let size = FONT_SIZE
    while (size > 6 && sum(naturalAt(size)) > usable) size -= 0.25
    let widths = naturalAt(size)
    if (sum(widths) > usable) {
      const fixed = sum(widths.filter((_, i) => table.columns[i]!.kind !== 'text'))
      const flexible = sum(widths) - fixed
      const factor = Math.max(0, (usable - fixed) / flexible)
      widths = widths.map((w, i) => (table.columns[i]!.kind === 'text' ? Math.max(Math.min(w, 60), w * factor) : w))
    }
    if (sum(widths) > usable) widths = widths.map((w) => (w * usable) / sum(widths))
    const tableW = sum(widths)
    const right = (i: number) => table.columns[i]!.kind === 'count' || table.columns[i]!.kind === 'hours'
    const headerLines = table.columns.map((c, i) => wrap(c.label, widths[i]! - 2 * PAD, size))
    const headerH = Math.max(...headerLines.map((l) => l.length)) * LINE_H + ROW_H - LINE_H

    const header = () => {
      rect(MARGIN, y - headerH + 3, tableW, headerH, '0.91')
      let x = MARGIN
      headerLines.forEach((lines, i) => {
        lines.forEach((line, n) => {
          const tx = right(i) ? x + widths[i]! - PAD - textWidth(line, size, true) : x + PAD
          text(tx, y - ROW_H + 7 - n * LINE_H, line, size, true)
        })
        x += widths[i]!
      })
      y -= headerH
    }

    if (y - 18 - headerH - ROW_H < MARGIN + 20) newPage()
    y -= 18
    text(MARGIN, y, table.title, 12, true)
    y -= 8
    header()
    cells.forEach((row, n) => {
      if (y - ROW_H < MARGIN + 20) {
        newPage()
        header()
      }
      if (n % 2 === 1) rect(MARGIN, y - ROW_H + 3, tableW, ROW_H, '0.97')
      let x = MARGIN
      // Summenzeile fett
      const bold = n === cells.length - 1 && table.view === 'shifts' && cells.length > 2
      row.forEach((value, i) => {
        const s = fit(value, widths[i]! - 2 * PAD, size, bold)
        const tx = right(i) ? x + widths[i]! - PAD - textWidth(s, size, bold) : x + PAD
        if (s) text(tx, y - ROW_H + 7, s, size, bold)
        x += widths[i]!
      })
      y -= ROW_H
    })
    if (!cells.length) {
      y -= ROW_H
      text(MARGIN + PAD, y + 7, '–', FONT_SIZE)
    }
  }

  // Fußzeile mit Seitenzahl
  pages.forEach((p, i) => {
    page = p
    const label = doc.locale === 'de' ? `Seite ${i + 1} von ${pages.length}` : `Page ${i + 1} of ${pages.length}`
    text(MARGIN, MARGIN - 14, doc.footer, 7.5, false, '0.45 g')
    text(PAGE_W - MARGIN - textWidth(label, 7.5), MARGIN - 14, label, 7.5, false, '0.45 g')
  })

  // Objekte: 1 Katalog, 2 Seitenbaum, 3/4 Schriften, 5 Info, danach je Seite Seite + Inhalt
  const objects: (string | Buffer)[] = []
  const kids = pages.map((_, i) => `${6 + i * 2} 0 R`).join(' ')
  objects.push('<< /Type /Catalog /Pages 2 0 R >>')
  objects.push(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`)
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>')
  objects.push(`<< /Title ${pdfString(doc.title)} /Producer (Shifts) >>`)
  pages.forEach((p, i) => {
    const content = deflateSync(Buffer.from(p.join('\n'), 'latin1'))
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${7 + i * 2} 0 R >>`)
    objects.push(Buffer.concat([Buffer.from(`<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), content, Buffer.from('\nendstream', 'latin1')]))
  })

  const parts: Buffer[] = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')]
  let offset = parts[0]!.length
  const offsets: number[] = []
  objects.forEach((o, i) => {
    offsets.push(offset)
    const body = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`, 'latin1'), typeof o === 'string' ? Buffer.from(o, 'latin1') : o, Buffer.from('\nendobj\n', 'latin1')])
    parts.push(body)
    offset += body.length
  })
  const xref = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`)].join('')
  parts.push(Buffer.from(`${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${offset}\n%%EOF\n`, 'latin1'))
  return Buffer.concat(parts)
}

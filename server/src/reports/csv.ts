import type { Locale } from '../validate.ts'
import { formatCell, type Table } from './tables.ts'

/**
 * CSV für Excel und andere Tabellenprogramme: UTF-8 mit BOM, damit Umlaute stimmen. Deutsch mit
 * Semikolon und Dezimalkomma (so öffnet ein deutsches Excel die Datei direkt), Englisch mit Komma.
 */
export function toCsv(table: Table, locale: Locale): string {
  const sep = locale === 'de' ? ';' : ','
  const quote = (text: string) => {
    // Formeln nicht ausführen lassen (CSV-Injection): führendes =, +, -, @ als Text kennzeichnen
    const safe = /^[=+\-@\t\r]/.test(text) && !/^-?\d/.test(text) ? `'${text}` : text
    return /["\n\r]/.test(safe) || safe.includes(sep) ? `"${safe.replace(/"/g, '""')}"` : safe
  }
  const lines = [table.columns.map((c) => quote(c.label)).join(sep)]
  for (const row of table.rows) lines.push(row.map((v, i) => quote(formatCell(v, table.columns[i]!.kind, locale))).join(sep))
  return '\uFEFF' + lines.join('\r\n') + '\r\n'
}

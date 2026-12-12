import { describe, expect, it } from 'vitest'
import de from '../../shared/localization/de.json'
import en from '../../shared/localization/en.json'

// Quelltext aller Seiten und Komponenten, um die verwendeten Schlüssel zu finden
const files = import.meta.glob<string>('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true })
const sources = () => Object.values(files)

describe('Übersetzungen', () => {
  it('Deutsch und Englisch haben dieselben Schlüssel', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(de).sort())
  })

  it('jeder feste Schlüssel aus dem Code ist übersetzt', () => {
    expect(Object.keys(files).length).toBeGreaterThan(10)
    const code = sources().join('\n')
    const keys = [...code.matchAll(/\bt\('([^']+)'/g)].map((m) => m[1]!)
    const missing = [...new Set(keys)].filter((k) => !(k in de))
    expect(missing).toEqual([])
  })

  it('zusammengesetzte Schlüssel haben Einträge', () => {
    const code = sources().join('\n')
    const prefixes = [...code.matchAll(/\bt\(`([^`$]+)\$\{/g)].map((m) => m[1]!)
    for (const prefix of new Set(prefixes)) {
      expect(Object.keys(de).some((k) => k.startsWith(prefix)), prefix).toBe(true)
    }
  })

  it('Platzhalter stimmen in beiden Sprachen überein', () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort()
    for (const [key, text] of Object.entries(de)) {
      expect(vars((en as Record<string, string>)[key]!), key).toEqual(vars(text))
    }
  })
})

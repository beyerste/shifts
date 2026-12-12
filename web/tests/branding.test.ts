import { describe, expect, it } from 'vitest'
import { DEFAULT_ACCENT, DEFAULT_PRIMARY, MIN_CONTRAST, contrast, textOn } from '../src/branding'

describe('Branding', () => {
  it('Standardfarben sind mit weißer Schrift gut lesbar', () => {
    expect(contrast(DEFAULT_PRIMARY, '#ffffff')).toBeGreaterThanOrEqual(MIN_CONTRAST)
    expect(contrast(DEFAULT_ACCENT, '#ffffff')).toBeGreaterThanOrEqual(MIN_CONTRAST)
  })

  it('wählt dunkle Schrift auf hellen Farben', () => {
    expect(textOn('#ffe066')).toBe('#1b1f24')
    expect(textOn('#123456')).toBe('#ffffff')
  })
})

/** Kontrast nach WCAG 2.2 für die Firmenfarben (weiße Schrift auf der Farbe). */
export const HEX = /^#[0-9a-f]{6}$/

function channel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

export function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
}

export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]
  return (x + 0.05) / (y + 0.05)
}

/** Mindestkontrast für normalen Text (WCAG AA) */
export const MIN_CONTRAST = 4.5

/** Dunkelt die Farbe schrittweise ab, bis weiße Schrift darauf gut lesbar ist. */
export function readableOnWhiteText(hex: string): string {
  let n = parseInt(hex.slice(1), 16)
  let [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  for (let i = 0; i < 100; i++) {
    const candidate = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`
    if (contrast(candidate, '#ffffff') >= MIN_CONTRAST) return candidate
    ;[r, g, b] = [r, g, b].map((v) => Math.floor(v * 0.95)) as [number, number, number]
  }
  return '#000000'
}

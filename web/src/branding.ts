/** Firmenfarben zur Laufzeit als CSS-Variablen; alles andere (Abstände, Statusfarben) bleibt fest. */
export const DEFAULT_PRIMARY = '#2f5d8a'
export const DEFAULT_ACCENT = '#2f7d5b'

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

export const MIN_CONTRAST = 4.5

export function applyBranding(primary: string | null | undefined, accent: string | null | undefined): void {
  const root = document.documentElement.style
  root.setProperty('--brand', primary ?? DEFAULT_PRIMARY)
  root.setProperty('--accent', accent ?? DEFAULT_ACCENT)
}

/** Text, der auf einer Farbe gut lesbar ist */
export function textOn(hex: string): string {
  return contrast(hex, '#ffffff') >= MIN_CONTRAST ? '#ffffff' : '#1b1f24'
}

/** Palette für Personen im Plan: gut unterscheidbar und mit weißer wie dunkler Schrift lesbar genug für Kürzel */
export const MEMBER_COLORS = [
  '#4e79a7', '#f28e2b', '#59a14f', '#e15759', '#76b7b2', '#edc948',
  '#b07aa1', '#ff9da7', '#9c755f', '#86bcb6', '#d37295', '#a0cbe8',
] as const

/** Gespeicherte Farbe oder eine feste Farbe aus der Palette, abgeleitet aus der ID (bleibt stabil) */
export function memberColor(userId: string, stored: string | null | undefined): string {
  if (stored) return stored
  let hash = 0
  for (const ch of userId) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return MEMBER_COLORS[hash % MEMBER_COLORS.length]!
}

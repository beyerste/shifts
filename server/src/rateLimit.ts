/** Einfache Begrenzung im Speicher: höchstens `limit` Versuche je Schlüssel und Zeitfenster. */
export class RateLimiter {
  private hits = new Map<string, { count: number; resetAt: number }>()
  private limit: number
  private windowMs: number
  private now: () => number

  constructor(limit: number, windowMs: number, now: () => number = Date.now) {
    this.limit = limit
    this.windowMs = windowMs
    this.now = now
  }

  /** Zählt einen Versuch. Gibt die Wartezeit in Sekunden zurück, wenn das Limit erreicht ist. */
  hit(key: string): number | undefined {
    const now = this.now()
    if (this.hits.size > 10_000) {
      for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k)
    }
    let entry = this.hits.get(key)
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.windowMs }
      this.hits.set(key, entry)
    }
    entry.count += 1
    return entry.count > this.limit ? Math.ceil((entry.resetAt - now) / 1000) : undefined
  }

  reset(key: string): void {
    this.hits.delete(key)
  }
}

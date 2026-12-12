import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto'
import { Problem } from '../problem.ts'

// scrypt nach OWASP-Empfehlung (N = 2^17, r = 8, p = 1), braucht ca. 128 MB pro Aufruf.
const PARAMS = { N: 2 ** 17, r: 8, p: 1 }
const KEY_LENGTH = 32
export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 200

/**
 * Begrenzt gleichzeitige Passwortprüfungen (Issue #58): Jede braucht ~128 MB und einen Thread aus
 * dem libuv-Pool, den sich die API mit Dateizugriffen und DNS teilt. Höchstens `running` laufen
 * gleichzeitig, bis zu `waiting` warten (ohne Speicher zu belegen), alles darüber bekommt sofort
 * 503 server_busy statt einer immer längeren Schlange.
 */
export class PasswordGate {
  private active = 0
  private readonly queue: Array<() => void> = []
  readonly running: number
  readonly waiting: number

  constructor(running: number, waiting: number) {
    this.running = running
    this.waiting = waiting
  }

  get stats() {
    return { active: this.active, queued: this.queue.length }
  }

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.running) {
      if (this.queue.length >= this.waiting) throw serverBusy()
      await new Promise<void>((resolve) => this.queue.push(resolve))
    } else {
      this.active++
    }
    try {
      return await task()
    } finally {
      // Platz direkt an den Nächsten weitergeben, sonst freigeben.
      const next = this.queue.shift()
      if (next) next()
      else this.active--
    }
  }
}

export const serverBusy = () =>
  new Problem(503, 'server_busy', 'Der Server ist gerade ausgelastet', 'Bitte in ein paar Sekunden erneut versuchen.', {
    'Retry-After': '5',
  })

/** 2 gleichzeitig ≈ 256 MB; 2 von 4 Threads im libuv-Pool bleiben für den Rest der API frei. */
export const passwordGate = new PasswordGate(2, 32)

function derive(password: string, salt: Buffer, params: typeof PARAMS): Promise<Buffer> {
  const options: ScryptOptions = { ...params, maxmem: 256 * params.N * params.r }
  return passwordGate.run(
    () =>
      new Promise((resolve, reject) => {
        scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (error, key) => (error ? reject(error) : resolve(key)))
      }),
  )
}

/** Ergebnis z. B. "scrypt$131072$8$1$<salt>$<hash>" (Base64url). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, PARAMS)
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64url'), key.toString('base64url')].join('$')
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, n, r, p, salt, hash] = stored.split('$')
  if (scheme !== 'scrypt' || !salt || !hash) return false
  const expected = Buffer.from(hash, 'base64url')
  const key = await derive(password, Buffer.from(salt, 'base64url'), { N: Number(n), r: Number(r), p: Number(p) })
  return key.length === expected.length && timingSafeEqual(key, expected)
}

// Für unbekannte E-Mail-Adressen wird trotzdem gerechnet, damit die Antwortzeit nichts verrät.
let dummyHash: Promise<string> | undefined
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword('shifts-dummy-passwort')
  await verifyPassword(password, await dummyHash)
}

/** Kurze Prüfung, die alle Clients gleich zeigen: Länge 10 bis 200 Zeichen. */
export function passwordProblem(password: string): string | undefined {
  const length = [...password].length
  if (length < PASSWORD_MIN) return `Das Passwort braucht mindestens ${PASSWORD_MIN} Zeichen.`
  if (length > PASSWORD_MAX) return `Das Passwort darf höchstens ${PASSWORD_MAX} Zeichen haben.`
  return undefined
}

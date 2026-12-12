import { problems } from './problem.ts'
import { isIsoDate, type IsoDate } from './plan/dates.ts'
import { HEX } from './colors.ts'

/** Kleine Prüfhelfer für Anfragen; Fehlermeldungen auf Deutsch, Codes für die Clients. */
export type Obj = Record<string, unknown>

export function body(value: unknown): Obj {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw problems.invalidInput('JSON-Objekt erwartet.')
  return value as Obj
}

export function string(obj: Obj, key: string, opts: { optional?: boolean; max?: number; min?: number } = {}): string | undefined {
  const value = obj[key]
  if (value === undefined || value === null) {
    if (opts.optional) return undefined
    throw problems.invalidInput(`Feld "${key}" fehlt.`)
  }
  if (typeof value !== 'string') throw problems.invalidInput(`Feld "${key}" muss Text sein.`)
  if (opts.max && [...value].length > opts.max) throw problems.invalidInput(`Feld "${key}" ist zu lang.`)
  if (opts.min && [...value.trim()].length < opts.min) throw problems.invalidInput(`Feld "${key}" ist zu kurz.`)
  return value
}

export function name(obj: Obj, key = 'name', max = 100, optional = false): string | undefined {
  const value = string(obj, key, { optional, max: max * 2 })
  if (value === undefined) return undefined
  const clean = value.trim().replace(/\s+/g, ' ')
  if (clean.length < 1 || [...clean].length > max) throw problems.invalidInput(`Feld "${key}" braucht 1 bis ${max} Zeichen.`)
  return clean
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export function email(obj: Obj, key = 'email'): string {
  const value = string(obj, key, { max: 254 })!.trim().toLowerCase()
  if (!EMAIL.test(value)) throw problems.invalidInput('Bitte eine gültige E-Mail-Adresse eingeben.')
  return value
}

export function boolean(obj: Obj, key: string): boolean | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw problems.invalidInput(`Feld "${key}" muss true oder false sein.`)
  return value
}

export function integer(obj: Obj, key: string, min: number, max: number): number | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw problems.invalidInput(`Feld "${key}" muss eine ganze Zahl von ${min} bis ${max} sein.`)
  }
  return value
}

export function oneOf<T extends string>(obj: Obj, key: string, values: readonly T[]): T | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !(values as readonly string[]).includes(value)) {
    throw problems.invalidInput(`Feld "${key}" muss einer dieser Werte sein: ${values.join(', ')}.`)
  }
  return value as T
}

export function date(obj: Obj, key: string, optional = false): IsoDate | undefined {
  const value = obj[key]
  if (value === undefined || value === null) {
    if (optional) return undefined
    throw problems.invalidInput(`Feld "${key}" fehlt.`)
  }
  if (typeof value !== 'string' || !isIsoDate(value)) throw problems.invalidInput(`Feld "${key}" muss ein Datum (JJJJ-MM-TT) sein.`)
  return value
}

export function dateParam(value: unknown, key: string): IsoDate {
  if (typeof value !== 'string' || !isIsoDate(value)) throw problems.invalidInput(`Parameter "${key}" muss ein Datum (JJJJ-MM-TT) sein.`)
  return value
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
export function time(obj: Obj, key: string): string | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !TIME.test(value)) throw problems.invalidInput(`Feld "${key}" muss eine Uhrzeit (HH:MM) sein.`)
  return value
}

export function color(obj: Obj, key: string): string | null | undefined {
  const value = obj[key]
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value !== 'string' || !HEX.test(value.toLowerCase())) throw problems.invalidInput(`Feld "${key}" muss eine Farbe (#rrggbb) sein.`)
  return value.toLowerCase()
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value)
}

export function uuid(obj: Obj, key: string, optional = false): string | null | undefined {
  const value = obj[key]
  if (value === undefined || value === null) {
    if (optional) return value as null | undefined
    throw problems.invalidInput(`Feld "${key}" fehlt.`)
  }
  if (!isUuid(value)) throw problems.invalidInput(`Feld "${key}" muss eine ID sein.`)
  return value.toLowerCase()
}

/** Pfadparameter, die keine ID sind, führen zu 404 statt zu einem Datenbankfehler. */
export function idParam(value: unknown): string {
  if (!isUuid(value)) throw problems.notFound()
  return value.toLowerCase()
}

export const LOCALES = ['de', 'en'] as const
export type Locale = (typeof LOCALES)[number]

/** Bilder für Logos kommen als Rohdaten (PUT mit Content-Type image/png usw.) */
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const

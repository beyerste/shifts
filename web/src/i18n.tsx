import { createContext, useContext, type ReactNode } from 'react'
import de from '../../shared/localization/de.json'
import en from '../../shared/localization/en.json'
import type { Locale, LocalizedName } from './types'

export const DICTIONARIES: Record<Locale, Record<string, string>> = { de, en }

/** Sprache des Browsers, falls Deutsch oder Englisch */
export function browserLocale(): Locale | undefined {
  for (const lang of navigator.languages ?? [navigator.language]) {
    const code = lang.slice(0, 2).toLowerCase()
    if (code === 'de' || code === 'en') return code
  }
  return undefined
}

export type T = (key: string, vars?: Record<string, string | number>) => string

export function translator(locale: Locale): T {
  const dict = DICTIONARIES[locale]
  return (key, vars) => {
    const text = dict[key] ?? DICTIONARIES.de[key] ?? key
    return vars ? text.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? '')) : text
  }
}

type Ctx = { locale: Locale; t: T }
const I18n = createContext<Ctx>({ locale: 'de', t: translator('de') })

export function I18nProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <I18n.Provider value={{ locale, t: translator(locale) }}>{children}</I18n.Provider>
}

export const useI18n = () => useContext(I18n)

export function localized(name: LocalizedName, locale: Locale): string {
  return typeof name === 'string' ? name : name[locale]
}

/** Fehlertext für einen Fehlercode der API */
export function errorText(t: T, error: unknown): string {
  const e = error as { code?: string; detail?: string; message?: string }
  if (e?.code && DICTIONARIES.de[`error.${e.code}`]) return t(`error.${e.code}`)
  if (e?.code === 'invalid_input' && e.detail) return e.detail
  return e?.detail ?? e?.message ?? t('error.generic')
}

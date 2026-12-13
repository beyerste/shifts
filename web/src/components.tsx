import { cloneElement, isValidElement, useCallback, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react'
import { errorText, useI18n } from './i18n'
import { weekdayNames } from './dates'

/** Daten laden mit Ladezustand und Fehler; `reload` lädt neu */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: unknown; loading: boolean; reload: () => void; setData: (d: T) => void } {
  const [data, setData] = useState<T>()
  const [error, setError] = useState<unknown>()
  const [loading, setLoading] = useState(true)
  const [tick, setTick] = useState(0)
  const current = useRef(0)
  useEffect(() => {
    const id = ++current.current
    setLoading(true)
    load().then(
      (d) => {
        if (id === current.current) {
          setData(d)
          setError(undefined)
          setLoading(false)
        }
      },
      (e) => {
        if (id === current.current) {
          setError(e)
          setLoading(false)
        }
      },
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick])
  const reload = useCallback(() => setTick((n) => n + 1), [])
  return { data, error, loading, reload, setData }
}

/** Aktion mit Fehleranzeige und „läuft“-Zustand (Knopf sperren) */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const run = useCallback(async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(undefined)
    try {
      await fn()
      return true
    } catch (e) {
      setError(e)
      return false
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}

export function ErrorMessage({ error }: { error: unknown }) {
  const { t } = useI18n()
  if (!error) return null
  return (
    <p className="error" role="alert">
      {errorText(t, error)}
    </p>
  )
}

export function Loading() {
  const { t } = useI18n()
  return <p className="muted">{t('common.loading')}</p>
}

/** Beschriftetes Eingabefeld; der Hinweis hängt per aria-describedby am Feld, nicht im Namen */
export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactElement<{ id?: string; 'aria-describedby'?: string }> }) {
  const id = useId()
  const control = isValidElement(children) && typeof children.type === 'string' ? cloneElement(children, { id, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) }) : children
  return (
    <div className="field">
      <label className="field-label" htmlFor={typeof children.type === 'string' ? id : undefined}>
        {label}
      </label>
      {control}
      {hint ? (
        <span className="field-hint" id={`${id}-hint`}>
          {hint}
        </span>
      ) : null}
    </div>
  )
}

export function Check({ label, checked, onChange, disabled }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="check">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  )
}

export function Tabs<K extends string>({ tabs, value, onChange }: { tabs: { key: K; label: string }[]; value: K; onChange: (k: K) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((tab) => (
        <button key={tab.key} type="button" role="tab" aria-selected={tab.key === value} className={tab.key === value ? 'tab active' : 'tab'} onClick={() => onChange(tab.key)}>
          {tab.label}
        </button>
      ))}
    </div>
  )
}

/** Wochentage als Bitmaske (Bit 0 = Montag) */
export function WeekdayPicker({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const { locale } = useI18n()
  const names = weekdayNames(locale)
  return (
    <div className="weekdays">
      {names.map((name, i) => (
        <button key={i} type="button" className={value & (1 << i) ? 'day on' : 'day'} aria-pressed={!!(value & (1 << i))} onClick={() => onChange(value ^ (1 << i))}>
          {name}
        </button>
      ))}
    </div>
  )
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (d && !d.open) d.showModal?.()
  }, [])
  return (
    <dialog ref={ref} className="dialog" onClose={onClose} onCancel={onClose}>
      <div className="dialog-head">
        <h2>{title}</h2>
        <button type="button" className="icon" aria-label="×" onClick={onClose}>
          ×
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function Swatch({ color }: { color: string }) {
  return <span className="swatch" style={{ background: color }} aria-hidden="true" />
}

/** Wie useState, merkt sich den Wert aber für diesen Tab (sessionStorage), damit er ein Neuladen übersteht */
export function useSessionState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = sessionStorage.getItem(key)
      return stored === null ? initial : (JSON.parse(stored) as T)
    } catch {
      return initial
    }
  })
  const set = (next: T) => {
    setValue(next)
    try {
      sessionStorage.setItem(key, JSON.stringify(next))
    } catch {
      // ohne Speicher geht es auch
    }
  }
  return [value, set]
}

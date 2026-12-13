import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { get, getSession, onSessionChange, post, setSession } from './api'
import type { Me } from './types'

type AppState = {
  me: Me | null
  /** true, solange beim Start noch geprüft wird, ob jemand angemeldet ist */
  loading: boolean
  reload: () => Promise<void>
  logout: () => Promise<void>
}

const Ctx = createContext<AppState>({ me: null, loading: true, reload: async () => {}, logout: async () => {} })

export function AppStateProvider({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null)
  const [loading, setLoading] = useState(!!getSession())
  const meRef = useRef<Me | null>(null)
  meRef.current = me

  const reload = useCallback(async () => {
    if (!getSession()) {
      setMe(null)
      setLoading(false)
      return
    }
    try {
      setMe(await get<Me>('/v1/me'))
    } catch {
      setMe(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void reload()
    return onSessionChange((s) => {
      if (!s) setMe(null)
      else if (meRef.current) {
        // Token erneuert (alle paar Minuten) oder anderer Tab: still nachladen, ohne die Seite neu aufzubauen
        void reload()
      } else {
        // Nach dem Anmelden erst „lädt“, damit nicht kurz die Anmeldeseite erscheint
        setLoading(true)
        void reload()
      }
    })
  }, [reload])

  const logout = useCallback(async () => {
    try {
      await post('/v1/auth/logout')
    } catch {
      // abmelden auch ohne Verbindung
    }
    setSession(null)
  }, [])

  return <Ctx.Provider value={{ me, loading, reload, logout }}>{children}</Ctx.Provider>
}

export const useApp = () => useContext(Ctx)

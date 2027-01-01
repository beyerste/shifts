import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setSession } from '../src/api'
import { App } from '../src/App'
import type { UpdateState } from '../src/types'

const state: UpdateState = {
  version: '0.1.0',
  commit: 'a'.repeat(40),
  commitUrl: 'https://github.com/beyerste/shifts/commit/a',
  branch: 'main',
  source: 'main',
  available: true,
  result: {
    changes: [
      { kind: 'feature', text: 'Kalender pro Firma und Team', url: 'https://github.com/beyerste/shifts/pull/68', date: '2026-12-14T10:00:00Z' },
      { kind: 'fix', text: 'Geteilte Schicht lässt sich speichern', url: 'https://github.com/beyerste/shifts/pull/60', date: '2026-12-13T10:00:00Z' },
    ],
    internal: 1,
    release: null,
    newer: false,
  },
  checkedAt: '2026-12-15T10:00:00Z',
  error: null,
  checking: false,
  autoCheck: true,
  canInstall: true,
  run: { status: 'none', reason: null, log: '', at: null },
}

const asked: string[] = []

/** Seite /update als System-Admin oder andere Person öffnen; alle Antworten der API sind vorgegeben */
function open(update: Partial<UpdateState>, systemAdmin = true) {
  vi.stubGlobal('fetch', async (path: string) => {
    asked.push(path)
    const body = path === '/v1/me'
      ? { user: { id: 'u', displayName: 'Test', locale: 'de', systemAdmin, orgAdmin: !systemAdmin }, organization: null, teams: [] }
      : path.startsWith('/v1/system/update') ? { ...state, ...update } : { items: [], unread: 0 }
    return new Response(JSON.stringify(body), { status: 200 })
  })
  setSession({ accessToken: 'a', refreshToken: 'r' })
  history.replaceState(null, '', '/update')
  render(<App />)
}

describe('Seite Update', () => {
  beforeEach(() => void (asked.length = 0))
  afterEach(() => {
    cleanup()
    setSession(null)
    vi.unstubAllGlobals()
  })

  it('zeigt Änderungen nach Art getrennt, die Marke „neu“ und den Button', async () => {
    open({})
    const link = await screen.findByRole('link', { name: 'Kalender pro Firma und Team' })
    expect(link.getAttribute('href')).toBe('https://github.com/beyerste/shifts/pull/68')
    expect(screen.getByText('Neue Funktionen')).toBeTruthy()
    expect(screen.getByText('Fehlerbehebungen')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Jetzt aktualisieren' })).toBeTruthy()
    await waitFor(() => expect(screen.getByRole('link', { name: /^Update/ }).textContent).toBe('Updateneu'))
  })

  it('ohne Dienst steht dort der Befehl statt des Buttons', async () => {
    open({ canInstall: false })
    expect(await screen.findByText('sudo shifts-deploy')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Jetzt aktualisieren' })).toBeNull()
  })

  it('schon neuer als die letzte Version: Hinweis statt Update', async () => {
    open({ source: 'version', available: false, result: { changes: [], internal: 0, release: 'v1.0.0', newer: true } })
    expect(await screen.findByText(/schon neuer als die letzte Version v1\.0\.0/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Jetzt aktualisieren' })).toBeNull()
    expect(screen.queryByText('neu')).toBeNull()
  })

  it('andere Personen sehen weder Menüpunkt noch Seite, und es wird nichts abgefragt', async () => {
    open({}, false)
    expect(await screen.findByText('Dafür fehlt dir die Berechtigung.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: /^Update/ })).toBeNull()
    expect(asked.filter((p) => p.startsWith('/v1/system'))).toEqual([])
  })
})

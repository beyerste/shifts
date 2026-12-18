/** Zugriff auf die Shifts-API mit automatischem Erneuern der Anmeldung (Refresh-Token). */

export type Session = { accessToken: string; refreshToken: string }

export class ApiError extends Error {
  status: number
  code: string
  detail?: string
  extra: Record<string, unknown>
  constructor(status: number, code: string, title: string, detail?: string, extra: Record<string, unknown> = {}) {
    super(title)
    this.status = status
    this.code = code
    this.detail = detail
    this.extra = extra
  }
}

const KEY = 'shifts.session'
let session: Session | null = load()
const listeners = new Set<(s: Session | null) => void>()

function load(): Session | null {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as Session) : null
  } catch {
    return null
  }
}

export function getSession(): Session | null {
  return session
}

export function setSession(next: Session | null): void {
  session = next
  if (next) localStorage.setItem(KEY, JSON.stringify({ accessToken: next.accessToken, refreshToken: next.refreshToken }))
  else localStorage.removeItem(KEY)
  for (const l of listeners) l(next)
}

export function onSessionChange(listener: (s: Session | null) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

// Andere Tabs melden sich mit an bzw. ab
window.addEventListener('storage', (e) => {
  if (e.key === KEY) {
    session = load()
    for (const l of listeners) l(session)
  }
})

let refreshing: Promise<boolean> | null = null
async function refresh(): Promise<boolean> {
  const current = session
  if (!current) return false
  refreshing ??= (async () => {
    try {
      const res = await fetch('/v1/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shifts-client': 'web' },
        body: JSON.stringify({ refreshToken: current.refreshToken }),
      })
      if (!res.ok) {
        // Nur abmelden, wenn das Token wirklich nicht mehr gilt (nicht bei Netzwerkfehlern)
        if (res.status === 401 || res.status === 403) setSession(null)
        return false
      }
      setSession((await res.json()) as Session)
      return true
    } catch {
      return false
    } finally {
      refreshing = null
    }
  })()
  return refreshing
}

async function toError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as { code?: string; title?: string; detail?: string } & Record<string, unknown>
    const { code, title, detail, status: _s, type: _t, ...extra } = body
    return new ApiError(res.status, code ?? 'error', title ?? res.statusText, detail, extra)
  } catch {
    return new ApiError(res.status, 'error', res.statusText)
  }
}

export async function api<T = unknown>(method: string, path: string, body?: unknown, contentType?: string): Promise<T> {
  const send = () =>
    fetch(path, {
      method,
      headers: {
        'x-shifts-client': 'web',
        ...(body !== undefined ? { 'content-type': contentType ?? 'application/json' } : {}),
        ...(session ? { authorization: `Bearer ${session.accessToken}` } : {}),
      },
      ...(body !== undefined ? { body: contentType ? (body as BodyInit) : JSON.stringify(body) } : {}),
    })
  let res = await send()
  if (res.status === 401 && session && !path.startsWith('/v1/auth/')) {
    if (await refresh()) res = await send()
  }
  if (!res.ok) throw await toError(res)
  if (res.status === 204) return undefined as T
  return (await res.json()) as T
}

export const get = <T>(path: string) => api<T>('GET', path)
export const post = <T>(path: string, body?: unknown) => api<T>('POST', path, body ?? {})
export const patch = <T>(path: string, body: unknown) => api<T>('PATCH', path, body)
export const put = <T>(path: string, body: unknown) => api<T>('PUT', path, body)
export const del = <T = void>(path: string) => api<T>('DELETE', path)

/** Datei von der API laden (mit Anmeldung) und im Browser speichern; Dateiname aus Content-Disposition */
export async function download(path: string, fallbackName: string): Promise<void> {
  const send = () => fetch(path, { headers: { 'x-shifts-client': 'web', ...(session ? { authorization: `Bearer ${session.accessToken}` } : {}) } })
  let res = await send()
  if (res.status === 401 && session && (await refresh())) res = await send()
  if (!res.ok) throw await toError(res)
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName
  const url = URL.createObjectURL(await res.blob())
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

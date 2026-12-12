import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from 'react'

/** Kleiner Router über die History-API (Pfade wie /teams/<id>) */
const listeners = new Set<() => void>()

export function navigate(path: string, replace = false): void {
  if (replace) history.replaceState(null, '', path)
  else history.pushState(null, '', path)
  window.scrollTo(0, 0)
  for (const l of listeners) l()
}

window.addEventListener('popstate', () => {
  for (const l of listeners) l()
})

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const snapshot = () => location.pathname + location.search

/** Aktueller Pfad; useSyncExternalStore merkt auch Wechsel, die vor dem Abonnieren passiert sind */
export function useLocation(): { path: string; search: URLSearchParams } {
  const current = useSyncExternalStore(subscribe, snapshot)
  const i = current.indexOf('?')
  return { path: i < 0 ? current : current.slice(0, i), search: new URLSearchParams(i < 0 ? '' : current.slice(i)) }
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e)
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    navigate(href)
  }
  return <a href={href} onClick={handle} {...rest} />
}

/** Passt ein Pfad zu einem Muster wie /teams/:id? Gibt die Parameter zurück. */
export function match(pattern: string, path: string): Record<string, string> | undefined {
  const names: string[] = []
  const re = new RegExp(
    '^' + pattern.replace(/:(\w+)/g, (_, n: string) => {
      names.push(n)
      return '([^/]+)'
    }) + '/?$',
  )
  const m = re.exec(path)
  if (!m) return undefined
  return Object.fromEntries(names.map((n, i) => [n, decodeURIComponent(m[i + 1]!)]))
}

import { useEffect, useRef, useState } from 'react'
import { post, setSession, type Session } from '../api'
import { ErrorMessage, Loading } from '../components'
import { useI18n } from '../i18n'
import { Link, navigate } from '../router'
import { afterLogin } from './Login'

/** Rückkehr von Microsoft: der Server hängt #ergebnis=… oder #fehler=… an */
export function MicrosoftReturnPage() {
  const { t } = useI18n()
  const [error, setError] = useState<unknown>()
  const [mode, setMode] = useState<string | null>(null)
  const done = useRef(false)

  useEffect(() => {
    if (done.current) return
    done.current = true
    const params = new URLSearchParams(location.hash.slice(1))
    history.replaceState(null, '', location.pathname)
    const result = params.get('ergebnis')
    const failure = params.get('fehler')
    const m = params.get('modus')
    setMode(m)
    if (failure || !result) {
      setError({ code: failure ?? 'invalid_token' })
      return
    }
    post<Session | undefined>('/v1/auth/microsoft/complete', { result }).then(
      (session) => {
        if (m === 'link') {
          navigate('/konto?microsoft=verknuepft', true)
          return
        }
        if (session) setSession(session)
        afterLogin()
      },
      (e) => setError(e),
    )
  }, [])

  if (!error) return <Loading />
  return (
    <section className="card">
      <h1>{t('microsoft.failedTitle')}</h1>
      <ErrorMessage error={error} />
      <Link href={mode === 'link' ? '/konto' : '/anmelden'}>{mode === 'link' ? t('nav.account') : t('common.backToLogin')}</Link>
    </section>
  )
}

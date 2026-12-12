import { useEffect, useState, type FormEvent } from 'react'
import { get, post, setSession, type Session } from '../api'
import { ErrorMessage, Field, useAction } from '../components'
import { useI18n } from '../i18n'
import { Link, navigate, useLocation } from '../router'

const NEXT_KEY = 'shifts.next'

/** Nach der Anmeldung dorthin zurück, wo man hinwollte (nur eigene Pfade) */
export function afterLogin(next?: string | null): void {
  const target = next ?? sessionStorage.getItem(NEXT_KEY) ?? '/'
  sessionStorage.removeItem(NEXT_KEY)
  navigate(target.startsWith('/') && !target.startsWith('//') ? target : '/', true)
}

export async function startMicrosoft(mode: 'login' | 'invite' | 'link', invitationToken?: string): Promise<void> {
  const { url } = await post<{ url: string }>('/v1/auth/microsoft/start', { mode, ...(invitationToken ? { invitationToken } : {}) })
  location.href = url
}

export function MicrosoftButton({ onClick, busy, label }: { onClick: () => void; busy: boolean; label: string }) {
  return (
    <button type="button" className="secondary microsoft" disabled={busy} onClick={onClick}>
      <svg width="16" height="16" viewBox="0 0 21 21" aria-hidden="true">
        <rect x="1" y="1" width="9" height="9" fill="#f25022" />
        <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
        <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
        <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
      </svg>
      {label}
    </button>
  )
}

export function LoginPage() {
  const { t } = useI18n()
  const { search } = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [microsoft, setMicrosoft] = useState(false)
  const action = useAction()
  const next = search.get('weiter')

  useEffect(() => {
    get<{ microsoft: boolean }>('/v1/auth/providers').then((p) => setMicrosoft(p.microsoft), () => setMicrosoft(false))
  }, [])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      setSession(await post<Session>('/v1/auth/login', { email, password }))
      afterLogin(next)
    })
  }

  return (
    <section className="card">
      <h1>{t('login.title')}</h1>
      <form onSubmit={submit} className="stack">
        <Field label={t('common.email')}>
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label={t('common.password')}>
          <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <ErrorMessage error={action.error} />
        <button type="submit" disabled={action.busy}>
          {t('login.submit')}
        </button>
      </form>
      {microsoft ? (
        <>
          <p className="divider">{t('login.or')}</p>
          <MicrosoftButton
            busy={action.busy}
            label={t('login.microsoft')}
            onClick={() => {
              if (next) sessionStorage.setItem(NEXT_KEY, next)
              void action.run(() => startMicrosoft('login'))
            }}
          />
        </>
      ) : null}
      <p className="muted">
        <Link href="/passwort-vergessen">{t('login.forgot')}</Link>
      </p>
      <p className="muted small">{t('login.inviteOnly')}</p>
    </section>
  )
}

export function ForgotPasswordPage() {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [sent, setSent] = useState(false)
  const action = useAction()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post('/v1/auth/password/forgot', { email })
      setSent(true)
    })
  }
  return (
    <section className="card">
      <h1>{t('forgot.title')}</h1>
      {sent ? (
        <p>{t('forgot.sent', { email })}</p>
      ) : (
        <form onSubmit={submit} className="stack">
          <p className="muted">{t('forgot.intro')}</p>
          <Field label={t('common.email')}>
            <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <ErrorMessage error={action.error} />
          <button type="submit" disabled={action.busy}>
            {t('forgot.submit')}
          </button>
        </form>
      )}
      <p className="muted">
        <Link href="/anmelden">{t('common.backToLogin')}</Link>
      </p>
    </section>
  )
}

export function ResetPasswordPage({ token }: { token: string }) {
  const { t } = useI18n()
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const action = useAction()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (password !== repeat) {
      action.setError(new Error(t('password.mismatch')))
      return
    }
    void action.run(async () => {
      setSession(await post<Session>('/v1/auth/password/reset', { token, password }))
      afterLogin('/')
    })
  }
  return (
    <section className="card">
      <h1>{t('reset.title')}</h1>
      <form onSubmit={submit} className="stack">
        <PasswordFields password={password} repeat={repeat} setPassword={setPassword} setRepeat={setRepeat} />
        <ErrorMessage error={action.error} />
        <button type="submit" disabled={action.busy}>
          {t('reset.submit')}
        </button>
      </form>
    </section>
  )
}

export function PasswordFields(props: { password: string; repeat: string; setPassword: (v: string) => void; setRepeat: (v: string) => void; label?: string }) {
  const { t } = useI18n()
  return (
    <>
      <Field label={props.label ?? t('password.new')} hint={t('password.rules')}>
        <input type="password" autoComplete="new-password" required minLength={10} value={props.password} onChange={(e) => props.setPassword(e.target.value)} />
      </Field>
      <Field label={t('password.repeat')}>
        <input type="password" autoComplete="new-password" required value={props.repeat} onChange={(e) => props.setRepeat(e.target.value)} />
      </Field>
    </>
  )
}

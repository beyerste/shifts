import { useEffect, useState, type FormEvent } from 'react'
import { get, post, setSession, type Session } from '../api'
import { applyBranding } from '../branding'
import { ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { useI18n } from '../i18n'
import { Link } from '../router'
import type { InvitationInfo } from '../types'
import { MicrosoftButton, PasswordFields, afterLogin, startMicrosoft } from './Login'

export function InvitationPage({ token }: { token: string }) {
  const { t, locale } = useI18n()
  const info = useLoad(() => get<InvitationInfo>(`/v1/invitations/token/${encodeURIComponent(token)}`), [token])
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const action = useAction()

  useEffect(() => {
    if (info.data) applyBranding(info.data.organization.colorPrimary, info.data.organization.colorAccent)
  }, [info.data])

  if (info.loading) return <Loading />
  if (info.error || !info.data) {
    return (
      <section className="card">
        <h1>{t('invite.invalidTitle')}</h1>
        <p>{t('invite.invalid')}</p>
        <Link href="/anmelden">{t('common.backToLogin')}</Link>
      </section>
    )
  }
  const inv = info.data
  const org = inv.organization

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!inv.existingAccount && password !== repeat) {
      action.setError(new Error(t('password.mismatch')))
      return
    }
    void action.run(async () => {
      const body = inv.existingAccount ? { password } : { password, displayName, locale }
      setSession(await post<Session>(`/v1/invitations/token/${encodeURIComponent(token)}/accept`, body))
      afterLogin('/')
    })
  }

  const what = inv.team
    ? t(inv.teamAdmin ? 'invite.teamAdmin' : 'invite.team', { team: inv.team.name, org: org.name })
    : t('invite.orgAdmin', { org: org.name })

  return (
    <section className="card">
      {org.logos.includes('light') ? <img className="logo large" src={`/v1/organizations/${org.id}/logo/light`} alt={org.name} /> : null}
      <h1>{t('invite.title')}</h1>
      <p>{what}</p>
      <form onSubmit={submit} className="stack">
        <Field label={t('common.email')}>
          <input type="email" value={inv.email} readOnly autoComplete="username" />
        </Field>
        {inv.existingAccount ? (
          <>
            <p className="muted">{t('invite.existing')}</p>
            <Field label={t('common.password')}>
              <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
            </Field>
          </>
        ) : (
          <>
            <Field label={t('common.name')} hint={t('invite.nameHint')}>
              <input required maxLength={60} autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
            </Field>
            <PasswordFields password={password} repeat={repeat} setPassword={setPassword} setRepeat={setRepeat} label={t('common.password')} />
          </>
        )}
        <ErrorMessage error={action.error} />
        <button type="submit" disabled={action.busy}>
          {t('invite.accept')}
        </button>
      </form>
      {inv.microsoft && !inv.existingAccount ? (
        <>
          <p className="divider">{t('login.or')}</p>
          <MicrosoftButton busy={action.busy} label={t('invite.microsoft')} onClick={() => void action.run(() => startMicrosoft('invite', token))} />
        </>
      ) : null}
    </section>
  )
}

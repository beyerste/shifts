import { useState, type FormEvent } from 'react'
import { del, get, patch, post } from '../api'
import { ErrorMessage, Field, useAction, useLoad } from '../components'
import { useI18n } from '../i18n'
import { useLocation } from '../router'
import { useApp } from '../state'
import type { Locale } from '../types'
import { MicrosoftButton, PasswordFields, startMicrosoft } from './Login'
import { NotificationSettingsCard } from './Notifications'

export function AccountPage() {
  const { t } = useI18n()
  const { me, reload } = useApp()
  const { search } = useLocation()
  const user = me!.user
  const [name, setName] = useState(user.displayName)
  const [locale, setLocale] = useState<Locale | ''>(user.locale ?? '')
  const [saved, setSaved] = useState(false)
  const profile = useAction()
  const hasPassword = user.providers.includes('email')
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [pwSaved, setPwSaved] = useState(false)
  const pw = useAction()
  const ms = useAction()
  const linked = user.providers.includes('microsoft')
  const exporting = useAction()
  const download = () =>
    void exporting.run(async () => {
      const data = await get<{ exportedAt: string }>('/v1/me/export')
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }))
      const a = document.createElement('a')
      a.href = url
      a.download = `shifts-export-${data.exportedAt.slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
    })

  const saveProfile = (e: FormEvent) => {
    e.preventDefault()
    setSaved(false)
    void profile.run(async () => {
      await patch('/v1/me', { displayName: name, locale: locale || null })
      await reload()
      setSaved(true)
    })
  }
  const savePassword = (e: FormEvent) => {
    e.preventDefault()
    setPwSaved(false)
    if (password !== repeat) {
      pw.setError(new Error(t('password.mismatch')))
      return
    }
    void pw.run(async () => {
      await post('/v1/me/password', hasPassword ? { currentPassword: current, newPassword: password } : { newPassword: password })
      setCurrent('')
      setPassword('')
      setRepeat('')
      setPwSaved(true)
      await reload()
    })
  }
  const unlink = () =>
    void ms.run(async () => {
      await del('/v1/me/identities/microsoft')
      await reload()
    })

  return (
    <section className="stack narrow-content">
      <h1>{t('account.title')}</h1>
      <form className="card stack" onSubmit={saveProfile}>
        <Field label={t('common.name')}>
          <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('common.email')} hint={t('account.emailHint')}>
          <input value={user.email} readOnly />
        </Field>
        <Field label={t('account.language')}>
          <select value={locale} onChange={(e) => setLocale(e.target.value as Locale | '')}>
            <option value="">{t('account.languageAuto')}</option>
            <option value="de">Deutsch</option>
            <option value="en">English</option>
          </select>
        </Field>
        <ErrorMessage error={profile.error} />
        {saved ? <p className="success">{t('common.saved')}</p> : null}
        <div className="actions">
          <button type="submit" disabled={profile.busy}>
            {t('common.save')}
          </button>
        </div>
      </form>

      <form className="card stack" onSubmit={savePassword}>
        <h2>{hasPassword ? t('account.changePassword') : t('account.setPassword')}</h2>
        {hasPassword ? (
          <Field label={t('account.currentPassword')}>
            <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
          </Field>
        ) : null}
        <PasswordFields password={password} repeat={repeat} setPassword={setPassword} setRepeat={setRepeat} />
        <ErrorMessage error={pw.error} />
        {pwSaved ? <p className="success">{t('account.passwordSaved')}</p> : null}
        <div className="actions">
          <button type="submit" disabled={pw.busy}>
            {t('common.save')}
          </button>
        </div>
      </form>

      {me!.microsoft || linked ? (
        <div className="card stack">
          <h2>Microsoft</h2>
          {search.get('microsoft') === 'verknuepft' ? <p className="success">{t('account.microsoftLinked')}</p> : null}
          {linked ? (
            <>
              <p>{t('account.microsoftOn')}</p>
              <div className="actions">
                <button type="button" className="secondary" disabled={ms.busy || !hasPassword} onClick={unlink}>
                  {t('account.microsoftUnlink')}
                </button>
              </div>
              {!hasPassword ? <p className="muted small">{t('account.microsoftUnlinkHint')}</p> : null}
            </>
          ) : (
            <>
              <p className="muted">{t('account.microsoftOff')}</p>
              <MicrosoftButton busy={ms.busy} label={t('account.microsoftLink')} onClick={() => void ms.run(() => startMicrosoft('link'))} />
            </>
          )}
          <ErrorMessage error={ms.error} />
        </div>
      ) : null}

      {me!.organization ? <NotificationSettingsCard /> : null}
      {me!.organization ? <IcalCard /> : null}

      <div className="card stack">
        <h2>{t('privacy.title')}</h2>
        <p className="muted">{t('privacy.exportHint')}</p>
        <ErrorMessage error={exporting.error} />
        <div className="actions start">
          <button type="button" className="secondary" disabled={exporting.busy} onClick={download}>
            {t('privacy.export')}
          </button>
        </div>
      </div>
    </section>
  )
}

/** Kalender-Abo: privater iCal-Link mit den eigenen Schichten für Outlook, Google, Apple usw. */
function IcalCard() {
  const { t } = useI18n()
  const link = useLoad(() => get<{ url: string | null }>('/v1/me/ical'), [])
  const action = useAction()
  const [copied, setCopied] = useState(false)
  const url = link.data?.url
  const create = () =>
    void action.run(async () => {
      link.setData(await post<{ url: string }>('/v1/me/ical', {}))
    })
  const disable = () =>
    void action.run(async () => {
      await del('/v1/me/ical')
      link.setData({ url: null })
    })
  const copy = () =>
    void navigator.clipboard?.writeText(url!).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  return (
    <div className="card stack">
      <h2>{t('ical.title')}</h2>
      <p className="muted">{t('ical.hint')}</p>
      <ErrorMessage error={action.error ?? link.error} />
      {url ? (
        <>
          <div className="row ical-link">
            <input readOnly value={url} aria-label={t('ical.link')} onFocus={(e) => e.target.select()} />
            <button type="button" className="secondary" onClick={copy}>
              {copied ? t('invite.copied') : t('invite.copyLink')}
            </button>
          </div>
          <p className="muted small">{t('ical.private')}</p>
          <div className="actions start">
            <a className="button secondary" href={url.replace(/^https?:/, 'webcal:')}>
              {t('ical.subscribe')}
            </a>
            <button type="button" className="link" disabled={action.busy} onClick={create}>
              {t('ical.renew')}
            </button>
            <button type="button" className="link danger" disabled={action.busy} onClick={disable}>
              {t('ical.disable')}
            </button>
          </div>
        </>
      ) : link.data ? (
        <div className="actions start">
          <button type="button" disabled={action.busy} onClick={create}>
            {t('ical.create')}
          </button>
        </div>
      ) : null}
    </div>
  )
}

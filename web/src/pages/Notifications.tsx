import { useEffect, useState } from 'react'
import { get, post, put } from '../api'
import { ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { useI18n } from '../i18n'
import { Link } from '../router'
import type { NotificationList, NotificationSettings } from '../types'

/** Anzahl ungelesener Nachrichten, jede Minute neu */
export function useUnread(): [number, () => void] {
  const [count, setCount] = useState(0)
  const [tick, setTick] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () => void get<NotificationList>('/v1/me/notifications?limit=1').then((r) => alive && setCount(r.unread), () => undefined)
    load()
    const id = setInterval(load, 60_000)
    window.addEventListener('shifts:notifications-read', load)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener('shifts:notifications-read', load)
    }
  }, [tick])
  return [count, () => setTick((t) => t + 1)]
}

export function NotificationsPage() {
  const { t, locale } = useI18n()
  const list = useLoad(() => get<NotificationList>('/v1/me/notifications'), [])
  // Beim Öffnen alles als gelesen markieren; die Liste zeigt trotzdem, was neu war
  useEffect(() => {
    if (!list.data?.unread) return
    void post('/v1/me/notifications/read').then(() => window.dispatchEvent(new Event('shifts:notifications-read')))
  }, [list.data?.unread])
  const when = (iso: string) => new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))

  return (
    <section className="stack narrow-content">
      <div className="page-head">
        <h1>{t('notifications.title')}</h1>
        <Link className="button secondary" href="/konto#benachrichtigungen">
          {t('notifications.settings')}
        </Link>
      </div>
      <ErrorMessage error={list.error} />
      {!list.data ? <Loading /> : null}
      {list.data && !list.data.items.length ? <p className="muted">{t('notifications.empty')}</p> : null}
      {list.data?.items.length ? (
        <ul className="plain cards">
          {list.data.items.map((n) => (
            <li key={n.id} className={n.read ? 'card notification' : 'card notification unread'}>
              <div className="row">
                <strong className="grow">{n.link ? <Link href={n.link}>{n.title}</Link> : n.title}</strong>
                <span className="muted small nowrap">{when(n.createdAt)}</span>
              </div>
              <p>{n.text}</p>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}

/** Einstellungen im Konto: Anlass per E-Mail oder nur in der App, Vorlauf für Erinnerungen */
export function NotificationSettingsCard() {
  const { t } = useI18n()
  const settings = useLoad(() => get<NotificationSettings>('/v1/me/notification-settings'), [])
  const action = useAction()
  const [saved, setSaved] = useState(false)
  if (!settings.data) return settings.error ? <ErrorMessage error={settings.error} /> : <Loading />
  const s = settings.data
  const save = (changes: Partial<Pick<NotificationSettings, 'channels' | 'upcomingLeadMinutes'>>) => {
    setSaved(false)
    // Sofort anzeigen, dann speichern; bei einem Fehler den alten Stand zurückholen
    settings.setData({ ...s, ...changes })
    void action.run(async () => {
      const next = await put<NotificationSettings>('/v1/me/notification-settings', changes)
      settings.setData({ ...s, ...next })
      setSaved(true)
    }).then((ok) => {
      if (!ok) settings.setData(s)
    })
  }
  const lead = (m: number) => (m < 60 ? t('notifications.minutes', { count: String(m) }) : t('notifications.hours', { count: String(m / 60) }))
  return (
    <div className="card stack" id="benachrichtigungen">
      <h2>{t('notifications.settings')}</h2>
      <p className="muted small">{t('notifications.settingsHint')}</p>
      <table className="list">
        <thead>
          <tr>
            <th>{t('notifications.event')}</th>
            <th>{t('notifications.email')}</th>
          </tr>
        </thead>
        <tbody>
          {s.events.map((event) => (
            <tr key={event}>
              <td>{t(`notifications.event.${event}`)}</td>
              <td>
                <input
                  type="checkbox"
                  aria-label={`${t(`notifications.event.${event}`)}: ${t('notifications.email')}`}
                  checked={s.channels[event] === 'email'}
                  disabled={action.busy}
                  onChange={(e) => save({ channels: { ...s.channels, [event]: e.target.checked ? 'email' : 'off' } })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Field label={t('notifications.upcoming')}>
        <select
          value={s.upcomingLeadMinutes ?? ''}
          disabled={action.busy}
          onChange={(e) => save({ upcomingLeadMinutes: e.target.value ? Number(e.target.value) : null })}
        >
          <option value="">{t('notifications.upcomingOff')}</option>
          {s.leadOptions.map((m) => (
            <option key={m} value={m}>
              {t('notifications.before', { time: lead(m) })}
            </option>
          ))}
        </select>
      </Field>
      {saved ? <p className="success small">{t('common.saved')}</p> : null}
      <ErrorMessage error={action.error} />
    </div>
  )
}

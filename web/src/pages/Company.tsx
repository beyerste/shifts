import { useId, useState, type FormEvent } from 'react'
import { api, del, get, patch, post, ApiError } from '../api'
import { MIN_CONTRAST, contrast, DEFAULT_ACCENT, DEFAULT_PRIMARY, textOn } from '../branding'
import { Check, ErrorMessage, Field, Loading, Tabs, useAction, useLoad } from '../components'
import { formatDate } from '../dates'
import { useI18n } from '../i18n'
import { Link, navigate } from '../router'
import { useApp } from '../state'
import type { AuditEntry, CustomHoliday, InviteResult, Organization, OrgUser, Regions, Team } from '../types'
import { HolidayRegionSelect } from './TeamAdmin'
import { CalendarManager } from './Calendar'

type Tab = 'teams' | 'people' | 'settings' | 'branding' | 'holidays' | 'calendar' | 'audit'
const TABS: Tab[] = ['teams', 'people', 'settings', 'branding', 'holidays', 'calendar', 'audit']

export function CompanyPage() {
  const { t } = useI18n()
  const { me } = useApp()
  const [tab, setTab] = useState<Tab>('teams')
  const org = me?.organization
  if (!org || !me.user.orgAdmin) return <p className="error">{t('error.forbidden')}</p>
  return (
    <section>
      <div className="page-head">
        <h1>{org.name}</h1>
      </div>
      <Tabs<Tab> tabs={TABS.map((k) => ({ key: k, label: t(`company.tab.${k}`) }))} value={tab} onChange={setTab} />
      <div className="tab-body">
        {tab === 'teams' ? <TeamsTab org={org} /> : null}
        {tab === 'people' ? <PeopleTab org={org} /> : null}
        {tab === 'settings' ? <SettingsTab org={org} /> : null}
        {tab === 'branding' ? <BrandingTab org={org} /> : null}
        {tab === 'holidays' ? <CompanyHolidaysTab org={org} /> : null}
        {tab === 'calendar' ? <CalendarManager orgId={org.id} /> : null}
        {tab === 'audit' ? <AuditTab org={org} /> : null}
      </div>
    </section>
  )
}

function TeamsTab({ org }: { org: Organization }) {
  const { t } = useI18n()
  const { reload } = useApp()
  const teams = useLoad(() => get<Team[]>(`/v1/organizations/${org.id}/teams`), [org.id])
  const [name, setName] = useState('')
  const [color, setColor] = useState('#3b6ea5')
  const action = useAction()
  const create = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      const team = await post<Team>(`/v1/organizations/${org.id}/teams`, { name, color })
      await reload()
      navigate(`/teams/${team.id}/verwaltung`)
    })
  }
  return (
    <div className="stack">
      {teams.data ? (
        <ul className="plain cards">
          {teams.data.map((team) => (
            <li key={team.id} className="card row">
              <span className="dot big" style={{ background: team.color }} aria-hidden="true" />
              <strong className="grow">{team.name}</strong>
              <span className="muted small">{t('company.memberCount', { n: team.memberCount ?? 0 })}</span>
              <Link href={`/teams/${team.id}`}>{t('team.toPlan')}</Link>
              <Link href={`/teams/${team.id}/verwaltung`}>{t('team.manage')}</Link>
            </li>
          ))}
        </ul>
      ) : (
        <Loading />
      )}
      {teams.data?.length === 0 ? <p className="muted">{t('company.noTeams')}</p> : null}
      <form className="card stack" onSubmit={create}>
        <h2>{t('company.newTeam')}</h2>
        <div className="inline">
          <Field label={t('common.name')}>
            <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label={t('common.color')}>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
          </Field>
        </div>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('common.create')}
          </button>
        </div>
      </form>
    </div>
  )
}

function PeopleTab({ org }: { org: Organization }) {
  const { t } = useI18n()
  const { me, reload: reloadMe } = useApp()
  const users = useLoad(() => get<OrgUser[]>(`/v1/organizations/${org.id}/users`), [org.id])
  const [email, setEmail] = useState('')
  const [message, setMessage] = useState('')
  const action = useAction()
  const setAdmin = (u: OrgUser, orgAdmin: boolean) =>
    void action.run(async () => {
      await patch(`/v1/organizations/${org.id}/users/${u.id}`, { orgAdmin })
      users.reload()
      if (u.id === me!.user.id) await reloadMe()
    })
  const remove = (u: OrgUser) => {
    if (!confirm(t('company.removePersonConfirm', { name: u.displayName }))) return
    void action.run(async () => {
      await del(`/v1/organizations/${org.id}/users/${u.id}`)
      users.reload()
    })
  }
  const invite = (e: FormEvent) => {
    e.preventDefault()
    setMessage('')
    void action.run(async () => {
      const r = await post<InviteResult>(`/v1/organizations/${org.id}/invitations`, { email, orgAdmin: true })
      setMessage(r.status === 'added' ? t('invite.added', { email }) : t('invite.sent', { email }))
      setEmail('')
      users.reload()
    })
  }
  return (
    <div className="stack">
      <ErrorMessage error={action.error} />
      {users.data ? (
        <table className="list">
          <thead>
            <tr>
              <th>{t('common.name')}</th>
              <th>{t('common.email')}</th>
              <th>{t('company.teams')}</th>
              <th>{t('company.orgAdmin')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {users.data.map((u) => (
              <tr key={u.id}>
                <td>{u.displayName}</td>
                <td className="muted">{u.placeholder ? <span className="badge">{t('placeholder.badge')}</span> : u.email}</td>
                <td className="small">
                  {u.teams?.map((tm) => (
                    <span key={tm.id} className="badge">
                      {tm.name}
                      {tm.admin ? ` · ${t('member.adminShort')}` : ''}
                    </span>
                  ))}
                </td>
                <td>
                  <input type="checkbox" aria-label={t('company.orgAdmin')} checked={u.orgAdmin} disabled={action.busy || u.placeholder} onChange={(e) => setAdmin(u, e.target.checked)} />
                </td>
                <td className="right">
                  {u.id !== me!.user.id ? (
                    <button type="button" className="link danger" onClick={() => remove(u)}>
                      {t('common.remove')}
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <Loading />
      )}
      <p className="muted small">{t('company.peopleHint')}</p>
      <form className="card stack" onSubmit={invite}>
        <h2>{t('company.inviteAdmin')}</h2>
        <Field label={t('common.email')}>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {message ? <p className="success">{message}</p> : null}
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('invite.send')}
          </button>
        </div>
      </form>
    </div>
  )
}

const TIMEZONES = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : ['Europe/Berlin']

function SettingsTab({ org }: { org: Organization }) {
  const { t } = useI18n()
  const { reload } = useApp()
  const [name, setName] = useState(org.name)
  const [locale, setLocale] = useState(org.locale)
  const [timezone, setTimezone] = useState(org.timezone)
  const [subdivision, setSubdivision] = useState(org.holidaySubdivision)
  const [retention, setRetention] = useState<number | null>(org.absenceRetentionMonths)
  const [saved, setSaved] = useState(false)
  const action = useAction()
  const save = (e: FormEvent) => {
    e.preventDefault()
    setSaved(false)
    void action.run(async () => {
      await patch(`/v1/organizations/${org.id}`, { name, locale, timezone, holidaySubdivision: subdivision, absenceRetentionMonths: retention })
      await reload()
      setSaved(true)
    })
  }
  return (
    <form className="stack" onSubmit={save}>
      <Field label={t('common.name')}>
        <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className="inline">
        <Field label={t('company.defaultLanguage')} hint={t('company.defaultLanguageHint')}>
          <select value={locale} onChange={(e) => setLocale(e.target.value as Organization['locale'])}>
            <option value="de">Deutsch</option>
            <option value="en">English</option>
          </select>
        </Field>
        <Field label={t('company.timezone')}>
          <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
            {TIMEZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <Field label={t('company.holidayRegion')} hint={t('company.holidayRegionHint')}>
        <HolidayRegionSelect value={subdivision} onChange={setSubdivision} inheritLabel={t('company.nationalOnly')} />
      </Field>
      <Field label={t('company.retention')} hint={t('company.retentionHint')}>
        <select value={retention ?? ''} onChange={(e) => setRetention(e.target.value ? Number(e.target.value) : null)}>
          {[6, 12, 24, 36, 60, 120].map((m) => (
            <option key={m} value={m}>
              {t('company.retentionMonths', { count: m })}
            </option>
          ))}
          {retention !== null && ![6, 12, 24, 36, 60, 120].includes(retention) ? <option value={retention}>{t('company.retentionMonths', { count: retention })}</option> : null}
          <option value="">{t('company.retentionNever')}</option>
        </select>
      </Field>
      <ErrorMessage error={action.error} />
      {saved ? <p className="success">{t('common.saved')}</p> : null}
      <div className="actions">
        <button type="submit" disabled={action.busy}>
          {t('common.save')}
        </button>
      </div>
    </form>
  )
}

function ColorField({ label, value, fallback, onChange }: { label: string; value: string | null; fallback: string; onChange: (v: string | null) => void }) {
  const { t, locale } = useI18n()
  const id = useId()
  const color = value ?? fallback
  const ratio = contrast(color, '#ffffff').toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })
  const low = contrast(color, '#ffffff') < MIN_CONTRAST
  return (
    <div className="field">
      <label className="field-label" htmlFor={id}>
        {label}
      </label>
      <span className="row">
        <input id={id} type="color" value={color} aria-describedby={`${id}-hint`} onChange={(e) => onChange(e.target.value)} />
        <code>{color}</code>
        {value ? (
          <button type="button" className="link" onClick={() => onChange(null)}>
            {t('branding.default')}
          </button>
        ) : null}
      </span>
      <span id={`${id}-hint`} className={low ? 'field-hint error' : 'field-hint'}>
        {low ? t('branding.lowContrast', { ratio }) : t('branding.contrastOk', { ratio })}
      </span>
    </div>
  )
}

function BrandingTab({ org }: { org: Organization }) {
  const { t } = useI18n()
  const { reload } = useApp()
  const [primary, setPrimary] = useState(org.colorPrimary)
  const [accent, setAccent] = useState(org.colorAccent)
  const [saved, setSaved] = useState(false)
  const [version, setVersion] = useState(0)
  const action = useAction()
  const p = primary ?? DEFAULT_PRIMARY
  const a = accent ?? DEFAULT_ACCENT
  const save = (e: FormEvent) => {
    e.preventDefault()
    setSaved(false)
    void action.run(async () => {
      try {
        await patch(`/v1/organizations/${org.id}`, { colorPrimary: primary, colorAccent: accent })
      } catch (error) {
        // Server schlägt eine lesbare Farbe vor
        if (error instanceof ApiError && error.code === 'low_contrast') {
          const s = error.extra.suggestion as string
          if (error.extra.field === 'colorPrimary') setPrimary(s)
          else setAccent(s)
        }
        throw error
      }
      await reload()
      setSaved(true)
    })
  }
  const upload = (variant: 'light' | 'dark', file: File | undefined) => {
    if (!file) return
    void action.run(async () => {
      await api('PUT', `/v1/organizations/${org.id}/logo/${variant}`, file, file.type)
      await reload()
      setVersion((n) => n + 1)
    })
  }
  const removeLogo = (variant: 'light' | 'dark') =>
    void action.run(async () => {
      await del(`/v1/organizations/${org.id}/logo/${variant}`)
      await reload()
      setVersion((n) => n + 1)
    })
  return (
    <form className="stack" onSubmit={save}>
      <div className="inline">
        <ColorField label={t('branding.primary')} value={primary} fallback={DEFAULT_PRIMARY} onChange={setPrimary} />
        <ColorField label={t('branding.accent')} value={accent} fallback={DEFAULT_ACCENT} onChange={setAccent} />
      </div>
      <div className="preview card">
        <div className="preview-bar" style={{ background: p, color: textOn(p) }}>
          {org.name}
        </div>
        <div className="row">
          <span className="button-sample" style={{ background: p, color: textOn(p) }}>{t('common.save')}</span>
          <span className="button-sample" style={{ background: a, color: textOn(a) }}>{t('branding.accentSample')}</span>
        </div>
      </div>
      <ErrorMessage error={action.error} />
      {saved ? <p className="success">{t('common.saved')}</p> : null}
      <div className="actions">
        <button type="submit" disabled={action.busy}>
          {t('common.save')}
        </button>
      </div>
      <h2>{t('branding.logos')}</h2>
      <p className="muted small">{t('branding.logoHint')}</p>
      <div className="inline">
        {(['light', 'dark'] as const).map((variant) => (
          <div key={variant} className={`logo-box ${variant}`}>
            <span className="field-label">{t(`branding.logo.${variant}`)}</span>
            {org.logos.includes(variant) ? <img src={`/v1/organizations/${org.id}/logo/${variant}?v=${version}`} alt="" /> : <span className="muted small">{t('branding.noLogo')}</span>}
            <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => upload(variant, e.target.files?.[0])} aria-label={t(`branding.logo.${variant}`)} />
            {org.logos.includes(variant) ? (
              <button type="button" className="link danger" onClick={() => removeLogo(variant)}>
                {t('common.remove')}
              </button>
            ) : null}
          </div>
        ))}
      </div>
    </form>
  )
}

function CompanyHolidaysTab({ org }: { org: Organization }) {
  const { t, locale } = useI18n()
  const custom = useLoad(() => get<CustomHoliday[]>(`/v1/organizations/${org.id}/custom-holidays`), [org.id])
  const regions = useLoad(() => get<Regions>('/v1/holiday-regions'), [])
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [yearly, setYearly] = useState(false)
  const [suppress, setSuppress] = useState('')
  const action = useAction()
  const add = (body: object) =>
    void action.run(async () => {
      await post(`/v1/organizations/${org.id}/custom-holidays`, body)
      setDate('')
      setName('')
      setSuppress('')
      custom.reload()
    })
  const remove = (id: string) =>
    void action.run(async () => {
      await del(`/v1/custom-holidays/${id}`)
      custom.reload()
    })
  return (
    <div className="stack">
      <p className="muted">{t('company.holidaysIntro')}</p>
      <ErrorMessage error={action.error} />
      <ul className="plain">
        {custom.data?.map((c) => (
          <li key={c.id} className="row">
            {c.kind === 'extra' ? (
              <span className="grow">
                {formatDate(c.date, locale, c.yearly ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' })} · {c.name}
                {c.yearly ? ` (${t('holidays.yearly')})` : ''}
              </span>
            ) : (
              <span className="grow">{t('holidays.suppressed', { name: regions.data?.holidays.find((h) => h.key === c.holidayKey)?.name[locale] ?? c.holidayKey })}</span>
            )}
            <button type="button" className="link danger" onClick={() => remove(c.id)}>
              {t('common.remove')}
            </button>
          </li>
        ))}
      </ul>
      {custom.data?.length === 0 ? <p className="muted">{t('holidays.noneCustom')}</p> : null}
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); add({ kind: 'extra', date, name, yearly }) }}>
        <h3>{t('holidays.addExtra')}</h3>
        <div className="inline">
          <Field label={t('common.date')}>
            <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={t('common.name')}>
            <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
        </div>
        <Check label={t('holidays.yearly')} checked={yearly} onChange={setYearly} />
        <div className="actions">
          <button type="submit" disabled={action.busy}>{t('common.add')}</button>
        </div>
      </form>
      <form className="card stack" onSubmit={(e) => { e.preventDefault(); add({ kind: 'suppress', holidayKey: suppress }) }}>
        <h3>{t('holidays.addSuppress')}</h3>
        <select required value={suppress} onChange={(e) => setSuppress(e.target.value)}>
          <option value="">{t('common.choose')}</option>
          {regions.data?.holidays.map((h) => (
            <option key={h.key} value={h.key}>{h.name[locale]}</option>
          ))}
        </select>
        <div className="actions">
          <button type="submit" disabled={action.busy || !suppress}>{t('holidays.suppress')}</button>
        </div>
      </form>
    </div>
  )
}

function AuditTab({ org }: { org: Organization }) {
  const { t, locale } = useI18n()
  const entries = useLoad(() => get<AuditEntry[]>(`/v1/organizations/${org.id}/audit?limit=200`), [org.id])
  if (!entries.data) return entries.error ? <ErrorMessage error={entries.error} /> : <Loading />
  const fmt = new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium', timeStyle: 'short' })
  return (
    <table className="list small">
      <thead>
        <tr>
          <th>{t('audit.when')}</th>
          <th>{t('audit.who')}</th>
          <th>{t('audit.what')}</th>
        </tr>
      </thead>
      <tbody>
        {entries.data.map((e) => (
          <tr key={e.id}>
            <td className="nowrap">{fmt.format(new Date(e.createdAt))}</td>
            <td>{e.actor ?? '–'}</td>
            <td>
              {t(`audit.action.${e.action}`)} · {t(`audit.entity.${e.entity}`)}
              {e.data && typeof e.data === 'object' && 'name' in e.data ? ` „${String((e.data as { name: unknown }).name)}“` : ''}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

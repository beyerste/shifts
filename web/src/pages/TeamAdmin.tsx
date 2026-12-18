import { useEffect, useRef, useState, type FormEvent } from 'react'
import { del, get, patch, post } from '../api'
import { Check, Dialog, ErrorMessage, Field, Loading, Tabs, WeekdayPicker, useAction, useLoad } from '../components'
import { formatDate, todayIso, weekdayNames } from '../dates'
import { localized, useI18n } from '../i18n'
import { Link, navigate, useLocation } from '../router'
import { useApp } from '../state'
import type { CustomHoliday, Holiday, HolidayMode, Invitation, InviteResult, Member, OfficeDay, Regions, SickPolicy, Team } from '../types'
import { RotationsTab, ShiftsTab } from './ShiftEditor'
import { AbsencesTab } from './Absences'
import { SwapsTab } from './Swaps'
import { TasksTab } from './Tasks'
import { CalendarManager } from './Calendar'
import { ReportsTab } from './Reports'

type Tab = 'members' | 'absences' | 'swaps' | 'shifts' | 'rotations' | 'tasks' | 'holidays' | 'calendar' | 'reports' | 'settings'
const TABS: Tab[] = ['members', 'absences', 'swaps', 'shifts', 'rotations', 'tasks', 'holidays', 'calendar', 'reports', 'settings']

export function TeamAdminPage({ teamId }: { teamId: string }) {
  const { t } = useI18n()
  const { search } = useLocation()
  const initial = (search.get('tab') as Tab | null) ?? 'members'
  const [tab, setTab] = useState<Tab>(TABS.includes(initial) ? initial : 'members')
  const team = useLoad(() => get<Team>(`/v1/teams/${teamId}`), [teamId])
  const members = useLoad(() => get<Member[]>(`/v1/teams/${teamId}/members`), [teamId])

  if (team.error) return <ErrorMessage error={team.error} />
  if (!team.data || !members.data) return <Loading />
  if (!team.data.admin) return <p className="error">{t('error.forbidden')}</p>

  const change = (next: Tab) => {
    setTab(next)
    history.replaceState(null, '', `?tab=${next}`)
  }
  return (
    <section>
      <div className="page-head">
        <h1>
          <span className="dot big" style={{ background: team.data.color }} aria-hidden="true" />
          {team.data.name}
        </h1>
        <Link className="button secondary" href={`/teams/${teamId}`}>
          {t('team.toPlan')}
        </Link>
      </div>
      <Tabs<Tab> tabs={TABS.map((k) => ({ key: k, label: t(`team.tab.${k}`) }))} value={tab} onChange={change} />
      <div className="tab-body">
        {tab === 'members' ? <MembersTab team={team.data} members={members.data} reload={members.reload} /> : null}
        {tab === 'absences' ? <AbsencesTab team={team.data} members={members.data} /> : null}
        {tab === 'swaps' ? <SwapsTab teamId={teamId} /> : null}
        {tab === 'shifts' ? <ShiftsTab team={team.data} members={members.data} /> : null}
        {tab === 'rotations' ? <RotationsTab team={team.data} members={members.data} /> : null}
        {tab === 'tasks' ? <TasksTab team={team.data} members={members.data} /> : null}
        {tab === 'holidays' ? <HolidaysTab team={team.data} /> : null}
        {tab === 'calendar' ? <CalendarManager orgId={team.data.organizationId} teamId={team.data.id} /> : null}
        {tab === 'reports' ? <ReportsTab team={team.data} members={members.data} /> : null}
        {tab === 'settings' ? <SettingsTab team={team.data} onSaved={team.setData} /> : null}
      </div>
    </section>
  )
}

function MembersTab({ team, members, reload }: { team: Team; members: Member[]; reload: () => void }) {
  const { t, locale } = useI18n()
  const { me, reload: reloadMe } = useApp()
  const invitations = useLoad(() => get<Invitation[]>(`/v1/organizations/${team.organizationId}/invitations?teamId=${team.id}`), [team.id])
  const [email, setEmail] = useState('')
  const [admin, setAdmin] = useState(false)
  const [scheduled, setScheduled] = useState(true)
  const [replaces, setReplaces] = useState('')
  const [message, setMessage] = useState('')
  const [placeholderName, setPlaceholderName] = useState('')
  const [editing, setEditing] = useState<Member>()
  const action = useAction()
  const placeholders = members.filter((m) => m.placeholder)

  const update = (m: Member, changes: Partial<Pick<Member, 'admin' | 'scheduled' | 'color'>>) =>
    void action.run(async () => {
      await patch(`/v1/teams/${team.id}/members/${m.userId}`, changes)
      reload()
      if (m.userId === me!.user.id) await reloadMe()
    })
  const remove = (m: Member) => {
    if (!confirm(t('member.removeConfirm', { name: m.displayName }))) return
    void action.run(async () => {
      await del(`/v1/teams/${team.id}/members/${m.userId}`)
      reload()
      if (m.userId === me!.user.id) await reloadMe()
    })
  }
  const invite = (e: FormEvent) => {
    e.preventDefault()
    setMessage('')
    void action.run(async () => {
      const result = await post<InviteResult>(`/v1/organizations/${team.organizationId}/invitations`, {
        email, teamId: team.id, teamAdmin: admin, scheduled, ...(replaces ? { replacesUserId: replaces } : {}),
      })
      setMessage(result.status === 'added' ? t('invite.added', { email }) : t('invite.sent', { email }))
      setEmail('')
      setAdmin(false)
      setScheduled(true)
      setReplaces('')
      reload()
      invitations.reload()
    })
  }
  const addPlaceholder = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post(`/v1/teams/${team.id}/placeholders`, { displayName: placeholderName })
      setPlaceholderName('')
      reload()
    })
  }
  const revoke = (inv: Invitation) =>
    void action.run(async () => {
      await del(`/v1/invitations/${inv.id}`)
      invitations.reload()
    })

  return (
    <div className="stack">
      <ErrorMessage error={action.error} />
      <table className="list">
        <thead>
          <tr>
            <th>{t('common.name')}</th>
            <th>{t('common.email')}</th>
            <th>{t('member.admin')}</th>
            <th>{t('member.scheduled')}</th>
            <th>{t('common.color')}</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.userId}>
              <td>{m.displayName}</td>
              <td className="muted">{m.placeholder ? <span className="badge">{t('placeholder.badge')}</span> : m.email}</td>
              <td>
                <input type="checkbox" aria-label={t('member.admin')} checked={m.admin} disabled={action.busy || m.placeholder} onChange={(e) => update(m, { admin: e.target.checked })} />
              </td>
              <td>
                <input type="checkbox" aria-label={t('member.scheduled')} checked={m.scheduled} disabled={action.busy} onChange={(e) => update(m, { scheduled: e.target.checked })} />
              </td>
              <td>
                <MemberColor value={m.color} label={t('member.colorOf', { name: m.displayName })} onSave={(color) => update(m, { color })} />
              </td>
              <td className="right nowrap">
                {m.placeholder ? (
                  <button type="button" className="link" onClick={() => setEditing(m)}>
                    {t('common.edit')}
                  </button>
                ) : null}{' '}
                <button type="button" className="link danger" disabled={action.busy} onClick={() => remove(m)}>
                  {t('common.remove')}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {members.length === 0 ? <p className="muted">{t('member.none')}</p> : null}
      <p className="muted small">{t('member.scheduledHint')}</p>

      <form className="card stack" onSubmit={invite}>
        <h2>{t('invite.formTitle')}</h2>
        <Field label={t('common.email')}>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Check label={t('member.admin')} checked={admin} onChange={setAdmin} />
        <Check label={t('member.scheduled')} checked={scheduled} onChange={setScheduled} />
        {placeholders.length ? (
          <Field label={t('placeholder.inviteReplaces')} hint={t('placeholder.inviteReplacesHint')}>
            <select value={replaces} onChange={(e) => setReplaces(e.target.value)}>
              <option value="">{t('placeholder.noReplace')}</option>
              {placeholders.map((p) => (
                <option key={p.userId} value={p.userId}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {message ? <p className="success">{message}</p> : null}
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('invite.send')}
          </button>
        </div>
      </form>

      <form className="card stack" onSubmit={addPlaceholder}>
        <h2>{t('placeholder.title')}</h2>
        <p className="muted small">{t('placeholder.intro')}</p>
        <div className="inline">
          <Field label={t('common.name')}>
            <input required maxLength={60} value={placeholderName} placeholder={t('placeholder.example')} onChange={(e) => setPlaceholderName(e.target.value)} />
          </Field>
        </div>
        <div className="actions">
          <button type="submit" className="secondary" disabled={action.busy}>
            {t('placeholder.add')}
          </button>
        </div>
      </form>

      {editing ? (
        <PlaceholderDialog
          team={team}
          placeholder={editing}
          members={members.filter((m) => !m.placeholder)}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            reload()
          }}
        />
      ) : null}

      {invitations.data?.length ? (
        <>
          <h2>{t('invite.open')}</h2>
          <ul className="plain">
            {invitations.data.map((inv) => (
              <li key={inv.id} className="row">
                <span>{inv.email}</span>
                <span className="muted small">{t('invite.expires', { date: formatDate(inv.expiresAt.slice(0, 10), locale) })}</span>
                {inv.replacesUserId ? (
                  <span className="muted small">{t('placeholder.replacesLabel', { name: members.find((m) => m.userId === inv.replacesUserId)?.displayName ?? '?' })}</span>
                ) : null}
                <InvitationLink invitation={inv} onRenewed={invitations.reload} />
                <button type="button" className="link danger" onClick={() => revoke(inv)}>
                  {t('invite.revoke')}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  )
}

/** Link aus der Einladungs-E-Mail zum Kopieren; ältere Einladungen ohne gespeicherten Link bekommen einen neuen */
export function InvitationLink({ invitation, onRenewed }: { invitation: Invitation; onRenewed: () => void }) {
  const { t } = useI18n()
  const action = useAction()
  const [copied, setCopied] = useState(false)
  if (!invitation.link) {
    return (
      <button type="button" className="link" disabled={action.busy} title={t('invite.renewHint')} onClick={() => void action.run(async () => {
        await post(`/v1/invitations/${invitation.id}/link`, {})
        onRenewed()
      })}>
        {t('invite.renewLink')}
      </button>
    )
  }
  const link = invitation.link
  const copy = () =>
    void navigator.clipboard?.writeText(link).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    })
  return (
    <span className="row invitation-link">
      <input readOnly value={link} aria-label={t('invite.link')} onFocus={(e) => e.target.select()} />
      <button type="button" className="link" onClick={copy}>
        {copied ? t('invite.copied') : t('invite.copyLink')}
      </button>
    </span>
  )
}

/** Farbe einer Person; speichert kurz nach der letzten Änderung (der Farbwähler meldet jede Bewegung) */
function MemberColor({ value, label, onSave }: { value: string; label: string; onSave: (color: string) => void }) {
  const [color, setColor] = useState(value)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => setColor(value), [value])
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <input
      type="color"
      aria-label={label}
      value={color}
      onChange={(e) => {
        const next = e.target.value
        setColor(next)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => next !== value && onSave(next), 600)
      }}
    />
  )
}

/** Platzhalter umbenennen oder durch ein vorhandenes Mitglied ersetzen */
function PlaceholderDialog(props: { team: Team; placeholder: Member; members: Member[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [name, setName] = useState(props.placeholder.displayName)
  const [replaceWith, setReplaceWith] = useState('')
  const action = useAction()
  const rename = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await patch(`/v1/teams/${props.team.id}/members/${props.placeholder.userId}`, { displayName: name })
      props.onSaved()
    })
  }
  const replace = () => {
    const person = props.members.find((m) => m.userId === replaceWith)
    if (!person || !confirm(t('placeholder.replaceConfirm', { placeholder: props.placeholder.displayName, name: person.displayName }))) return
    void action.run(async () => {
      await post(`/v1/teams/${props.team.id}/placeholders/${props.placeholder.userId}/replace`, { userId: replaceWith })
      props.onSaved()
    })
  }
  return (
    <Dialog title={props.placeholder.displayName} onClose={props.onClose}>
      <div className="stack">
        <form className="stack" onSubmit={rename}>
          <Field label={t('common.name')}>
            <input required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <div className="actions">
            <button type="submit" disabled={action.busy}>
              {t('common.save')}
            </button>
          </div>
        </form>
        <h3>{t('placeholder.replaceTitle')}</h3>
        <p className="muted small">{t('placeholder.replaceIntro')}</p>
        <Field label={t('plan.person')}>
          <select value={replaceWith} onChange={(e) => setReplaceWith(e.target.value)}>
            <option value="">{t('common.choose')}</option>
            {props.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </Field>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" disabled={action.busy || !replaceWith} onClick={replace}>
            {t('placeholder.replace')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

export function HolidayRegionSelect({ value, onChange, inheritLabel }: { value: string | null; onChange: (v: string | null) => void; inheritLabel: string }) {
  const { locale } = useI18n()
  const regions = useLoad(() => get<Regions>('/v1/holiday-regions'), [])
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">{inheritLabel}</option>
      {regions.data?.regions.map((r) => (
        <option key={r.code} value={r.code}>
          {r.name[locale]}
        </option>
      ))}
    </select>
  )
}

function HolidaysTab({ team }: { team: Team }) {
  const { t, locale } = useI18n()
  const [year, setYear] = useState(Number(todayIso().slice(0, 4)))
  const holidays = useLoad(() => get<{ subdivision: string | null; holidays: Holiday[] }>(`/v1/teams/${team.id}/holidays?year=${year}`), [team.id, year])
  const custom = useLoad(() => get<CustomHoliday[]>(`/v1/organizations/${team.organizationId}/custom-holidays?teamId=${team.id}`), [team.id])
  const regions = useLoad(() => get<Regions>('/v1/holiday-regions'), [])
  const [date, setDate] = useState('')
  const [name, setName] = useState('')
  const [yearly, setYearly] = useState(false)
  const [suppress, setSuppress] = useState('')
  const action = useAction()
  const reload = () => {
    holidays.reload()
    custom.reload()
  }
  const add = (body: object) =>
    void action.run(async () => {
      await post(`/v1/organizations/${team.organizationId}/custom-holidays`, { ...body, teamId: team.id })
      setDate('')
      setName('')
      setYearly(false)
      setSuppress('')
      reload()
    })
  const remove = (id: string) =>
    void action.run(async () => {
      await del(`/v1/custom-holidays/${id}`)
      reload()
    })
  const holidayName = (key: string) => {
    const h = regions.data?.holidays.find((x) => x.key === key)
    return h ? h.name[locale] : key
  }
  const regionName = regions.data?.regions.find((r) => r.code === holidays.data?.subdivision)?.name[locale]

  return (
    <div className="stack">
      <div className="toolbar">
        <button type="button" className="secondary" onClick={() => setYear(year - 1)} aria-label={t('common.previous')}>
          ‹
        </button>
        <strong>{year}</strong>
        <button type="button" className="secondary" onClick={() => setYear(year + 1)} aria-label={t('common.next')}>
          ›
        </button>
        <span className="muted">{regionName ? t('holidays.region', { region: regionName }) : t('holidays.nationalOnly')}</span>
      </div>
      <ErrorMessage error={holidays.error ?? action.error} />
      <ul className="plain">
        {holidays.data?.holidays.map((h) => (
          <li key={h.date + h.key} className="row">
            <span className="date-col">{formatDate(h.date, locale, { weekday: 'short', day: 'numeric', month: 'long' })}</span>
            <span>{localized(h.name, locale)}</span>
            {h.custom ? <span className="badge">{t('holidays.custom')}</span> : null}
          </li>
        ))}
      </ul>

      <h2>{t('holidays.customTitle')}</h2>
      <ul className="plain">
        {custom.data?.map((c) => (
          <li key={c.id} className="row">
            {c.kind === 'extra' ? (
              <span>
                {formatDate(c.date, locale, c.yearly ? { day: 'numeric', month: 'long' } : { day: 'numeric', month: 'long', year: 'numeric' })} · {c.name}
                {c.yearly ? ` (${t('holidays.yearly')})` : ''}
              </span>
            ) : (
              <span>{t('holidays.suppressed', { name: holidayName(c.holidayKey) })}</span>
            )}
            <span className="muted small">{c.teamId ? t('holidays.forTeam') : t('holidays.forCompany')}</span>
            {c.teamId ? (
              <button type="button" className="link danger" onClick={() => remove(c.id)}>
                {t('common.remove')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault()
          add({ kind: 'extra', date, name, yearly })
        }}
      >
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
          <button type="submit" disabled={action.busy}>
            {t('common.add')}
          </button>
        </div>
      </form>
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault()
          add({ kind: 'suppress', holidayKey: suppress })
        }}
      >
        <h3>{t('holidays.addSuppress')}</h3>
        <select required value={suppress} onChange={(e) => setSuppress(e.target.value)}>
          <option value="">{t('common.choose')}</option>
          {/* Nur gesetzliche Feiertage, die für das Team gelten */}
          {holidays.data?.holidays
            .filter((h) => !h.custom)
            .map((h) => (
              <option key={h.key} value={h.key}>
                {localized(h.name, locale)}
              </option>
            ))}
        </select>
        <div className="actions">
          <button type="submit" disabled={action.busy || !suppress}>
            {t('holidays.suppress')}
          </button>
        </div>
      </form>
    </div>
  )
}

function SettingsTab({ team, onSaved }: { team: Team; onSaved: (t: Team) => void }) {
  const { t, locale } = useI18n()
  const { me, reload } = useApp()
  const [name, setName] = useState(team.name)
  const [weekStart, setWeekStart] = useState(team.weekStart ?? 0)
  const initialOffice = team.officeHours ?? []
  const [officeOn, setOfficeOn] = useState(initialOffice.length > 0)
  const [officeStart, setOfficeStart] = useState(initialOffice[0]?.startTime ?? '08:00')
  const [officeEnd, setOfficeEnd] = useState(initialOffice[0]?.endTime ?? '17:00')
  const [officeDays, setOfficeDays] = useState(initialOffice.length ? initialOffice.reduce((m, d) => m | (1 << d.weekday), 0) : team.workdays)
  const [officePerDay, setOfficePerDay] = useState(initialOffice.some((d) => d.startTime !== initialOffice[0]!.startTime || d.endTime !== initialOffice[0]!.endTime))
  const [officeTimes, setOfficeTimes] = useState<Record<number, { startTime: string; endTime: string }>>(
    Object.fromEntries(initialOffice.map((d) => [d.weekday, { startTime: d.startTime, endTime: d.endTime }])),
  )
  const officeHours = (): OfficeDay[] =>
    officeOn
      ? [0, 1, 2, 3, 4, 5, 6]
          .filter((i) => officeDays & (1 << i))
          .map((i) => ({ weekday: i, ...(officePerDay && officeTimes[i] ? officeTimes[i]! : { startTime: officeStart, endTime: officeEnd }) }))
      : []
  const setDayTime = (i: number, key: 'startTime' | 'endTime', value: string) =>
    setOfficeTimes((x) => ({ ...x, [i]: { ...(x[i] ?? { startTime: officeStart, endTime: officeEnd }), [key]: value } }))
  const [color, setColor] = useState(team.color)
  const [subdivision, setSubdivision] = useState(team.holidaySubdivision)
  const [holidayMode, setHolidayMode] = useState<HolidayMode>(team.holidayMode)
  const [workdays, setWorkdays] = useState(team.workdays)
  const [sickPolicy, setSickPolicy] = useState<SickPolicy>(team.sickReportPolicy)
  const [saved, setSaved] = useState(false)
  const action = useAction()
  const save = (e: FormEvent) => {
    e.preventDefault()
    setSaved(false)
    void action.run(async () => {
      onSaved(await patch<Team>(`/v1/teams/${team.id}`, { name, color, holidaySubdivision: subdivision, holidayMode, workdays, weekStart, officeHours: officeHours(), sickReportPolicy: sickPolicy }))
      setSaved(true)
      await reload()
    })
  }
  const remove = () => {
    if (!confirm(t('team.deleteConfirm', { name: team.name }))) return
    void action.run(async () => {
      await del(`/v1/teams/${team.id}`)
      await reload()
      navigate('/firma')
    })
  }
  return (
    <form className="stack" onSubmit={save}>
      <div className="inline">
        <Field label={t('common.name')}>
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t('common.color')}>
          <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
        </Field>
      </div>
      <Field label={t('team.holidayRegion')}>
        <HolidayRegionSelect value={subdivision} onChange={setSubdivision} inheritLabel={t('team.regionFromCompany')} />
      </Field>
      <fieldset className="stack">
        <legend>{t('team.holidayMode')}</legend>
        {(['holiday_shifts', 'off', 'regular', 'per_shift'] as const).map((mode) => (
          <label key={mode} className="radio">
            <input type="radio" name="holidayMode" checked={holidayMode === mode} onChange={() => setHolidayMode(mode)} />
            <span>
              <strong>{t(`holidayMode.${mode}`)}</strong>
              <span className="muted small block">{t(`holidayMode.${mode}.hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <Field label={t('team.weekStart')} hint={t('team.weekStartHint')}>
        <select value={weekStart} onChange={(e) => setWeekStart(Number(e.target.value))}>
          {weekdayNames(locale, 'long').map((day, i) => (
            <option key={i} value={i}>
              {day}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('team.workdays')} hint={t('team.workdaysHint')}>
        <WeekdayPicker value={workdays} onChange={(v) => v && setWorkdays(v)} />
      </Field>
      <fieldset className="stack">
        <legend>{t('team.officeHours')}</legend>
        <Check label={t('team.officeHoursOn')} checked={officeOn} onChange={setOfficeOn} />
        {officeOn ? (
          <>
            <WeekdayPicker value={officeDays} onChange={(v) => v && setOfficeDays(v)} />
            {officePerDay ? null : (
              <div className="inline">
                <Field label={t('shift.start')}>
                  <input type="time" required value={officeStart} onChange={(e) => setOfficeStart(e.target.value)} />
                </Field>
                <Field label={t('shift.end')}>
                  <input type="time" required value={officeEnd} onChange={(e) => setOfficeEnd(e.target.value)} />
                </Field>
              </div>
            )}
            <Check label={t('team.officePerDay')} checked={officePerDay} onChange={setOfficePerDay} />
            {officePerDay ? (
              <table className="list day-times">
                <tbody>
                  {weekdayNames(locale)
                    .map((name, i) => ({ name, i }))
                    .filter(({ i }) => officeDays & (1 << i))
                    .map(({ name, i }) => {
                      const x = officeTimes[i] ?? { startTime: officeStart, endTime: officeEnd }
                      return (
                        <tr key={i}>
                          <td>{name}</td>
                          <td>
                            <input type="time" required aria-label={`${name} ${t('shift.start')}`} value={x.startTime} onChange={(e) => setDayTime(i, 'startTime', e.target.value)} />
                          </td>
                          <td>
                            <input type="time" required aria-label={`${name} ${t('shift.end')}`} value={x.endTime} onChange={(e) => setDayTime(i, 'endTime', e.target.value)} />
                          </td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            ) : null}
            <p className="muted small">{t('team.officeHoursHint')}</p>
          </>
        ) : null}
      </fieldset>
      <fieldset className="stack">
        <legend>{t('team.sickPolicy')}</legend>
        {(['members', 'self_and_admins', 'admins'] as const).map((p) => (
          <label key={p} className="radio">
            <input type="radio" name="sickPolicy" checked={sickPolicy === p} onChange={() => setSickPolicy(p)} />
            <span>{t(`sickPolicy.${p}`)}</span>
          </label>
        ))}
      </fieldset>
      <ErrorMessage error={action.error} />
      {saved ? <p className="success">{t('common.saved')}</p> : null}
      <div className="actions">
        {me!.user.orgAdmin ? (
          <button type="button" className="secondary danger" disabled={action.busy} onClick={remove}>
            {t('team.delete')}
          </button>
        ) : null}
        <button type="submit" disabled={action.busy}>
          {t('common.save')}
        </button>
      </div>
    </form>
  )
}

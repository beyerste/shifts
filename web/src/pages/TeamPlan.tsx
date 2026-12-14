import { useState } from 'react'
import { del, get, put } from '../api'
import { Dialog, ErrorMessage, Loading, Tabs, useAction, useLoad, useSessionState } from '../components'
import { addDays, addMonths, days, formatDate, monthEnd, monthStart, timeOf, todayIso, weekday, weekStartOf } from '../dates'
import { localized, useI18n } from '../i18n'
import { Link } from '../router'
import { useApp } from '../state'
import { DayTimeline } from './DayTimeline'
import { TaskCheck, taskTimes } from './Tasks'
import { SickDialog } from './Absences'
import { CalendarDayDialog, CalendarItem, calendarLabel, entriesOn } from './Calendar'
import type { CoverCandidate, Entry, Member, Team, TeamPlan, PlannedTask } from '../types'

type View = 'day' | 'week' | 'month'

export function TeamPlanPage({ teamId }: { teamId: string }) {
  const { t, locale } = useI18n()
  const { me } = useApp()
  // Ansicht und Datum überstehen ein Neuladen der Seite
  const [view, setView] = useSessionState<View>(`plan.${teamId}.view`, 'week')
  const [anchor, setAnchor] = useSessionState(`plan.${teamId}.anchor`, todayIso())
  const team = useLoad(() => get<Team>(`/v1/teams/${teamId}`), [teamId])
  // Tagesansicht lädt den Vortag mit, damit Nachtdienste von gestern sichtbar sind; die Woche beginnt am Wochenbeginn des Teams
  const from = view === 'day' ? addDays(anchor, -1) : view === 'week' ? weekStartOf(anchor, team.data?.weekStart ?? 0) : monthStart(anchor)
  const to = view === 'day' ? anchor : view === 'week' ? addDays(from, 6) : monthEnd(anchor)
  const members = useLoad(() => get<Member[]>(`/v1/teams/${teamId}/members`), [teamId])
  const plan = useLoad(
    // Erst laden, wenn das Team (und damit der Wochenbeginn) bekannt ist
    () => (team.data ? get<TeamPlan>(`/v1/teams/${teamId}/plan?from=${from}&to=${to}`) : new Promise<TeamPlan>(() => undefined)),
    [teamId, from, to, !!team.data],
  )
  const [editing, setEditing] = useState<Entry>()
  const [editingTask, setEditingTask] = useState<PlannedTask>()
  const [sick, setSick] = useState(false)
  const [calendarDay, setCalendarDay] = useState<string>()

  if (team.error) return <ErrorMessage error={team.error} />
  if (!team.data) return <Loading />
  const admin = !!team.data.admin
  const step = (dir: number) => setAnchor(view === 'day' ? addDays(anchor, dir) : view === 'week' ? addDays(anchor, 7 * dir) : addMonths(anchor, dir))
  const names = new Map((plan.data?.people ?? []).map((p) => [p.id, p.displayName]))
  const colors = new Map((plan.data?.people ?? []).map((p) => [p.id, p.color]))
  for (const m of members.data ?? []) {
    names.set(m.userId, m.displayName)
    colors.set(m.userId, m.color)
  }
  const range = days(from, to)
  const holidays = new Map<string, string>()
  for (const h of plan.data?.holidays ?? []) holidays.set(h.date, localized(h.name, locale))
  const cell = new Map<string, Entry>()
  for (const e of plan.data?.entries ?? []) cell.set(`${e.shiftId}|${e.date}`, e)
  // Nur Schichten zeigen, die im Zeitraum vorkommen
  const shifts = (plan.data?.shifts ?? []).filter((s) => range.some((d) => cell.has(`${s.id}|${d}`)))
  /** Was eine Person an einem Tag hat: Schichten, sonst Grund (Urlaub, krank, abwesend, keine Schicht) */
  const personDay = (userId: string, date: string) => {
    const own = (plan.data?.entries ?? []).filter((e) => e.date === date && e.userId === userId && e.status === 'assigned')
    if (own.length) return { shifts: own }
    const away = (plan.data?.absences ?? []).find((a) => a.userId === userId && a.from <= date && a.to >= date)
    return { reason: away ? (away.kind ?? 'away') : 'free' } as const
  }
  // Nur abwesende Personen (Urlaub, krank): in der Woche/im Monat alle, die an mindestens einem Tag abwesend sind
  const isAway = (id: string, d: string) => {
    const x = personDay(id, d)
    return !x.shifts && x.reason !== 'free'
  }
  const freeMembers = (plan.data?.members ?? []).filter((id) => range.some((d) => isAway(id, d)))
  const freeToday = (plan.data?.members ?? []).filter((id) => isAway(id, anchor))
  const taskCell = new Map<string, PlannedTask>()
  const taskRows = new Map<string, string>()
  for (const x of plan.data?.tasks ?? []) {
    taskCell.set(`${x.taskId}|${x.date}`, x)
    taskRows.set(x.taskId, x.name)
  }
  const calendar = plan.data?.calendar ?? []
  const hasCalendar = range.some((d) => d >= from && entriesOn(calendar, d).length > 0)
  const openCritical = (plan.data?.entries ?? []).filter((e) => (view !== 'day' || e.date === anchor) && e.critical && (e.status === 'dropped' || e.status === 'unstaffed' || e.status === 'open'))

  return (
    <section>
      <div className="page-head">
        <h1>
          <span className="dot big" style={{ background: team.data.color }} aria-hidden="true" />
          {team.data.name}
        </h1>
        {admin ? (
          <Link className="button secondary" href={`/teams/${teamId}/verwaltung`}>
            {t('team.manage')}
          </Link>
        ) : null}
      </div>
      <div className="toolbar">
        <Tabs<View> tabs={[{ key: 'day', label: t('plan.day') }, { key: 'week', label: t('plan.week') }, { key: 'month', label: t('plan.month') }]} value={view} onChange={setView} />
        <button type="button" className="secondary" onClick={() => step(-1)} aria-label={t('common.previous')}>
          ‹
        </button>
        <input type="date" value={anchor} onChange={(e) => e.target.value && setAnchor(e.target.value)} aria-label={t('plan.goTo')} />
        <button type="button" className="secondary" onClick={() => step(1)} aria-label={t('common.next')}>
          ›
        </button>
        <button type="button" className="link" onClick={() => setAnchor(todayIso())}>
          {t('common.today')}
        </button>
        {admin || team.data.sickReportPolicy !== 'admins' ? (
          <button type="button" className="secondary push-right" onClick={() => setSick(true)}>
            {t('absence.reportSick')}
          </button>
        ) : null}
      </div>
      {admin && openCritical.length ? (
        <p className="notice warn">{t('plan.openCritical', { count: openCritical.length })}</p>
      ) : null}
      <ErrorMessage error={plan.error} />
      {!plan.data ? <Loading /> : null}
      {plan.data && view === 'day' ? (
        <>
          <h2 className="day-title">
            {formatDate(anchor, locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            {holidays.has(anchor) ? <span className="badge">{holidays.get(anchor)}</span> : null}
          </h2>
          {entriesOn(calendar, anchor).length ? (
            <ul className="plain stack calendar-day" aria-label={t('calendar.title')}>
              {entriesOn(calendar, anchor).map((c) => (
                <CalendarItem key={c.id} entry={c} />
              ))}
            </ul>
          ) : null}
          <DayTimeline
            day={anchor}
            plan={plan.data}
            timezone={me!.organization?.timezone ?? 'Europe/Berlin'}
            names={names}
            colors={colors}
            meId={me!.user.id}
            admin={admin}
            onEdit={setEditing}
            officeHours={team.data?.officeHours ?? []}
          />
          {freeToday.length ? (
            <div className="stack day-section">
              <h3>{t('plan.peopleFree')}</h3>
              <ul className="plain people-day">
                {freeToday.map((userId) => {
                  const reason = personDay(userId, anchor).reason ?? 'free'
                  return (
                    <li key={userId} className={`row person-${reason}`}>
                      <span className="dot" style={{ background: colors.get(userId) }} aria-hidden="true" />
                      <strong>{names.get(userId) ?? '?'}</strong>
                      <span className="muted">{t(`plan.reasonOf.${reason}`)}</span>
                    </li>
                  )
                })}
              </ul>
            </div>
          ) : null}
          {(plan.data.tasks ?? []).some((x) => x.date === anchor) ? (
            <div className="stack day-section">
              <h3>{t('task.title')}</h3>
              <ul className="plain task-list">
                {plan.data.tasks
                  .filter((x) => x.date === anchor)
                  .map((x) => (
                    <li key={x.taskId}>
                      {x.userId === me!.user.id || admin ? (
                        <TaskCheck task={x} label={`${taskTimes(x) ? `${taskTimes(x)} ` : ''}${x.name} · ${x.userId ? names.get(x.userId) ?? '?' : t('task.open')}`} onChanged={() => undefined} />
                      ) : (
                        <span>{`${taskTimes(x) ? `${taskTimes(x)} ` : ''}${x.name} · ${x.userId ? names.get(x.userId) ?? '?' : t('task.open')}`}{x.done ? ' ✓' : ''}</span>
                      )}
                      {x.manual ? <span className="badge small">{t('plan.reason.manual')}</span> : x.reassigned ? <span className="badge small">{t('task.reassigned')}</span> : null}
                      {admin ? (
                        <button type="button" className="link small" onClick={() => setEditingTask(x)}>
                          {t('task.assignOther')}
                        </button>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}
      {plan.data && view !== 'day' && shifts.length === 0 && taskRows.size === 0 && !hasCalendar ? <p className="muted">{t('plan.empty')}</p> : null}
      {plan.data && view !== 'day' && (shifts.length || taskRows.size || hasCalendar) ? (
        <div className="grid-wrap">
          <table className={`plan-grid ${view}`}>
            <thead>
              <tr>
                <th scope="col">{t('plan.shift')}</th>
                {range.map((d) => (
                  <th key={d} scope="col" className={[d === todayIso() ? 'today' : '', weekday(d) >= 5 ? 'weekend' : '', holidays.has(d) ? 'holiday' : ''].join(' ')} title={holidays.get(d)}>
                    {formatDate(d, locale, view === 'week' ? { weekday: 'short', day: 'numeric', month: 'numeric' } : { weekday: 'narrow', day: 'numeric' })}
                    {view === 'week' && holidays.has(d) ? <span className="holiday-name">{holidays.get(d)}</span> : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {hasCalendar ? (
                <tr className="calendar-line">
                  <th scope="row">{t('calendar.title')}</th>
                  {range.map((d) => {
                    const list = entriesOn(calendar, d)
                    if (!list.length) return <td key={d} className="empty" />
                    const titles = list.map((c) => calendarLabel(c, t)).join(', ')
                    return (
                      <td key={d} className="calendar-cell">
                        <button type="button" className="slot-button" title={titles} aria-label={`${t('calendar.title')}: ${titles}`} onClick={() => setCalendarDay(d)}>
                          {view === 'week'
                            ? list.map((c) => (
                                <span key={c.id} className="calendar-entry">
                                  {calendarLabel(c, t)}
                                </span>
                              ))
                            : list.length}
                        </button>
                      </td>
                    )
                  })}
                </tr>
              ) : null}
              {shifts.map((s) => (
                <tr key={s.id}>
                  <th scope="row">
                    <span className="dot" style={{ background: s.color }} aria-hidden="true" />
                    {s.name}
                    {s.critical ? <span className="badge critical small">!</span> : null}
                  </th>
                  {range.map((d) => {
                    const e = cell.get(`${s.id}|${d}`)
                    if (!e) return <td key={d} className="empty" />
                    const label = e.userId ? names.get(e.userId) ?? '?' : t(`plan.status.${e.status}`)
                    const short = e.userId ? initials(label) : '–'
                    const mine = e.userId === me!.user.id
                    const classes = ['slot', e.status, mine ? 'mine' : '', e.critical && e.status !== 'assigned' ? 'alert' : '', e.reason ? 'changed' : ''].join(' ')
                    const title = [
                      `${timeOf(e.start)}–${timeOf(e.end)}`,
                      e.absence ? t('plan.absent', { name: names.get(e.absence.userId) ?? '?' }) + (e.absence.kind ? ` (${t(`absence.${e.absence.kind}`)})` : '') : '',
                      e.reason ? t(`plan.reason.${e.reason}`) : '',
                    ].filter(Boolean).join(' · ')
                    return (
                      <td key={d} className={classes} title={title} style={personStyle(e.userId && e.status === 'assigned' ? colors.get(e.userId) : undefined)}>
                        {admin ? (
                          <button type="button" className="slot-button" onClick={() => setEditing(e)}>
                            {view === 'week' ? label : short}
                          </button>
                        ) : view === 'week' ? label : short}
                      </td>
                    )
                  })}
                </tr>
              ))}
              {freeMembers.length ? (
                <tr className="task-head">
                  <th scope="rowgroup" colSpan={range.length + 1}>
                    {t('plan.peopleFree')}
                  </th>
                </tr>
              ) : null}
              {freeMembers.map((userId) => (
                <tr key={userId} className="person-row">
                  <th scope="row">
                    <span className="dot" style={{ background: colors.get(userId) }} aria-hidden="true" />
                    {names.get(userId) ?? '?'}
                  </th>
                  {range.map((d) => {
                    const x = personDay(userId, d)
                    if (x.shifts || x.reason === 'free') return <td key={d} className="empty" />
                    const label = t(`plan.reasonOf.${x.reason}`)
                    return (
                      <td key={d} className={`slot person-${x.reason}`} title={label}>
                        {view === 'week' ? label : t(`plan.reasonShort.${x.reason}`)}
                      </td>
                    )
                  })}
                </tr>
              ))}
              {taskRows.size ? (
                <tr className="task-head">
                  <th scope="rowgroup" colSpan={range.length + 1}>
                    {t('task.title')}
                  </th>
                </tr>
              ) : null}
              {[...taskRows].map(([taskId, name]) => (
                <tr key={taskId} className="task-row">
                  <th scope="row">{name}</th>
                  {range.map((d) => {
                    const x = taskCell.get(`${taskId}|${d}`)
                    if (!x) return <td key={d} className="empty" />
                    const label = x.userId ? names.get(x.userId) ?? '?' : t('task.open')
                    const title = [label, x.manual ? t('plan.reason.manual') : x.reassigned ? t('task.reassigned') : '', x.done ? t('task.done') : ''].filter(Boolean).join(' · ')
                    const text = `${view === 'week' ? label : x.userId ? initials(label) : '–'}${x.done ? ' ✓' : ''}`
                    return (
                      <td key={d} className={['slot', x.status, x.reassigned || x.manual ? 'changed' : ''].join(' ')} title={title} style={personStyle(x.userId ? colors.get(x.userId) : undefined)}>
                        {admin ? (
                          <button type="button" className="slot-button" onClick={() => setEditingTask(x)}>
                            {text}
                          </button>
                        ) : (
                          text
                        )}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <ul className="legend muted small">
        <li><span className="slot-sample assigned" /> {t('plan.legend.assigned')}</li>
        <li><span className="slot-sample changed" /> {t('plan.legend.changed')}</li>
        <li><span className="slot-sample alert" /> {t('plan.legend.alert')}</li>
      </ul>
      {calendarDay ? <CalendarDayDialog date={calendarDay} entries={entriesOn(calendar, calendarDay)} onClose={() => setCalendarDay(undefined)} /> : null}
      {sick ? (
        <SickDialog
          people={
            admin || team.data.sickReportPolicy === 'members'
              ? (members.data ?? []).map((m) => ({ userId: m.userId, displayName: m.placeholder ? `${m.displayName} (${t('placeholder.badge')})` : m.displayName }))
              : undefined
          }
          onClose={() => setSick(false)}
          onSaved={() => {
            setSick(false)
            plan.reload()
          }}
        />
      ) : null}
      {editingTask && admin ? (
        <TaskAssignDialog
          task={editingTask}
          members={members.data ?? []}
          names={names}
          onClose={() => setEditingTask(undefined)}
          onSaved={() => {
            setEditingTask(undefined)
            plan.reload()
          }}
        />
      ) : null}
      {editing && admin ? (
        <AssignDialog
          teamId={teamId}
          entry={editing}
          members={members.data ?? []}
          shiftName={plan.data?.shifts.find((s) => s.id === editing.shiftId)?.name ?? ''}
          names={names}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            plan.reload()
          }}
        />
      ) : null}
    </section>
  )
}

/** Zelle in der Farbe der Person: zarter Hintergrund, kräftiger Rand links */
function personStyle(color: string | undefined) {
  if (!color) return undefined
  return { background: `color-mix(in srgb, ${color} 30%, white)`, borderLeft: `4px solid ${color}` }
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join('')
}

function TaskAssignDialog(props: { task: PlannedTask; members: Member[]; names: Map<string, string>; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n()
  const { task } = props
  const [userId, setUserId] = useState<string>(task.userId ?? '')
  const action = useAction()
  const save = () =>
    void action.run(async () => {
      await put(`/v1/tasks/${task.taskId}/assignments/${task.date}`, { userId: userId || null })
      props.onSaved()
    })
  const reset = () =>
    void action.run(async () => {
      await del(`/v1/tasks/${task.taskId}/assignments/${task.date}`)
      props.onSaved()
    })
  return (
    <Dialog title={`${task.name} · ${formatDate(task.date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}`} onClose={props.onClose}>
      <div className="stack">
        {task.plannedUserId && !task.manual ? <p className="muted">{t('plan.planned', { name: props.names.get(task.plannedUserId) ?? '?' })}</p> : null}
        <label className="field">
          <span className="field-label">{t('plan.person')}</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{t('task.open')}</option>
            {props.members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
                {m.placeholder ? ` (${t('placeholder.badge')})` : ''}
              </option>
            ))}
          </select>
        </label>
        <ErrorMessage error={action.error} />
        <div className="actions">
          {task.manual ? (
            <button type="button" className="secondary" disabled={action.busy} onClick={reset}>
              {t('plan.reset')}
            </button>
          ) : null}
          <button type="button" disabled={action.busy} onClick={save}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

function AssignDialog(props: { teamId: string; entry: Entry; members: Member[]; shiftName: string; names: Map<string, string>; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n()
  const { entry } = props
  const [userId, setUserId] = useState<string>(entry.userId ?? '')
  const action = useAction()
  const save = () =>
    void action.run(async () => {
      await put(`/v1/teams/${props.teamId}/plan/overrides`, { shiftId: entry.shiftId, date: entry.date, userId: userId || null })
      props.onSaved()
    })
  const reset = () =>
    void action.run(async () => {
      await del(`/v1/teams/${props.teamId}/plan/overrides?shiftId=${entry.shiftId}&date=${entry.date}`)
      props.onSaved()
    })
  const absent = entry.absence?.userId
  // Fällt eine wichtige Schicht durch Abwesenheit aus, trägt der Admin eine Vertretung ein
  const coverMode = entry.critical && (!!absent || entry.reason === 'cover')
  const candidates = useLoad(
    () => (coverMode ? get<CoverCandidate[]>(`/v1/teams/${props.teamId}/plan/cover-candidates?date=${entry.date}`) : Promise.resolve([])),
    [coverMode, props.teamId, entry.date],
  )
  const cover = (id: string) =>
    void action.run(async () => {
      await put(`/v1/teams/${props.teamId}/plan/covers`, { shiftId: entry.shiftId, date: entry.date, userId: id })
      props.onSaved()
    })
  const uncover = () =>
    void action.run(async () => {
      await del(`/v1/teams/${props.teamId}/plan/covers?shiftId=${entry.shiftId}&date=${entry.date}`)
      props.onSaved()
    })
  return (
    <Dialog title={`${props.shiftName} · ${formatDate(entry.date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}`} onClose={props.onClose}>
      <div className="stack">
        <p className="muted">
          {timeOf(entry.start)}–{timeOf(entry.end)}
          {entry.plannedUserId ? ` · ${t('plan.planned', { name: props.names.get(entry.plannedUserId) ?? '?' })}` : ''}
        </p>
        {absent ? <p className="notice">{t('plan.absent', { name: props.names.get(absent) ?? '?' })}</p> : null}
        {coverMode ? (
          <div className="stack">
            <h3>{t('plan.cover')}</h3>
            {entry.reason === 'cover' && entry.userId ? (
              <p>
                {t('plan.coveredBy', { name: props.names.get(entry.userId) ?? '?' })}{' '}
                <button type="button" className="link" disabled={action.busy} onClick={uncover}>
                  {t('plan.removeCover')}
                </button>
              </p>
            ) : (
              <p className="muted small">{t('plan.coverHint')}</p>
            )}
            {candidates.data?.length ? (
              <div className="actions start">
                {candidates.data.map((c) => (
                  <button key={c.userId} type="button" className="secondary" disabled={action.busy} onClick={() => cover(c.userId)}>
                    {c.displayName}
                  </button>
                ))}
              </div>
            ) : candidates.data ? (
              <p className="muted small">{t('plan.noCandidates')}</p>
            ) : null}
            <h3>{t('plan.manual')}</h3>
          </div>
        ) : null}
        <label className="field">
          <span className="field-label">{t('plan.person')}</span>
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{t('plan.nobody')}</option>
            {props.members
              .filter((m) => m.userId !== absent)
              .map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                  {m.placeholder ? ` (${t('placeholder.badge')})` : ''}
                  {m.scheduled ? '' : ` (${t('member.notScheduled')})`}
                </option>
              ))}
          </select>
        </label>
        <ErrorMessage error={action.error} />
        <div className="actions">
          {entry.reason === 'manual' ? (
            <button type="button" className="secondary" disabled={action.busy} onClick={reset}>
              {t('plan.reset')}
            </button>
          ) : null}
          <button type="button" disabled={action.busy} onClick={save}>
            {t('common.save')}
          </button>
        </div>
      </div>
    </Dialog>
  )
}

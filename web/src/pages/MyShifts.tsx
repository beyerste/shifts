import { useState } from 'react'
import { get } from '../api'
import { ErrorMessage, Loading, useLoad, useSessionState } from '../components'
import { addDays, days, formatDate, hours, timeOf, todayIso } from '../dates'
import { localized, useI18n } from '../i18n'
import { Link } from '../router'
import { useApp } from '../state'
import type { MyEntry, MyPlan, MyTask } from '../types'
import { SwapDialog, SwapInbox } from './Swaps'
import { TaskCheck, taskTimes } from './Tasks'
import { CalendarItem, entriesOn } from './Calendar'

const SPAN = 28

/** Eigene Einsätze über alle Teams, ab heute oder ab einem gewählten Tag in der Zukunft */
export function MyShiftsPage() {
  const { t, locale } = useI18n()
  const { me } = useApp()
  const [from, setFrom] = useSessionState('my.from', todayIso())
  const to = addDays(from, SPAN - 1)
  const plan = useLoad(() => get<MyPlan>(`/v1/me/plan?from=${from}&to=${to}`), [from])
  const [swapping, setSwapping] = useState<MyEntry>()
  const [inbox, setInbox] = useState(0)

  const userId = me!.user.id
  const byDate = new Map<string, MyEntry[]>()
  for (const e of plan.data?.entries ?? []) {
    const list = byDate.get(e.date) ?? []
    list.push(e)
    byDate.set(e.date, list)
  }
  const tasksByDate = new Map<string, MyTask[]>()
  for (const x of plan.data?.tasks ?? []) tasksByDate.set(x.date, [...(tasksByDate.get(x.date) ?? []), x])
  const holidayNames = (date: string) => {
    const names = new Set<string>()
    for (const list of Object.values(plan.data?.holidays ?? {})) for (const h of list) if (h.date === date) names.add(localized(h.name, locale))
    return [...names]
  }
  const total = (plan.data?.entries ?? []).filter((e) => e.userId === userId).reduce((sum, e) => sum + e.workMinutes, 0)

  return (
    <section>
      <div className="page-head">
        <h1>{t('my.title')}</h1>
        <div className="toolbar">
          <button type="button" className="secondary" onClick={() => setFrom(addDays(from, -SPAN))} aria-label={t('common.previous')}>
            ‹
          </button>
          <input type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} aria-label={t('my.from')} />
          <button type="button" className="secondary" onClick={() => setFrom(addDays(from, SPAN))} aria-label={t('common.next')}>
            ›
          </button>
          {from !== todayIso() ? (
            <button type="button" className="link" onClick={() => setFrom(todayIso())}>
              {t('common.today')}
            </button>
          ) : null}
        </div>
      </div>
      <p className="muted">
        {t('my.range', { from: formatDate(from, locale), to: formatDate(to, locale) })}
        {plan.data ? ` · ${t('my.total', { hours: hours(total) })}` : null}
      </p>
      {me!.teams.length === 0 ? <p className="notice">{t('my.noTeams')}</p> : null}
      <SwapInbox key={inbox} onChanged={plan.reload} />
      <ErrorMessage error={plan.error} />
      {plan.loading && !plan.data ? <Loading /> : null}
      {plan.data ? (
        <ol className="day-list">
          {days(from, to).map((date) => {
            const entries = byDate.get(date) ?? []
            const holidays = holidayNames(date)
            const tasks = tasksByDate.get(date) ?? []
            const infos = entriesOn(plan.data?.calendar, date)
            if (!entries.length && !holidays.length && !tasks.length && !infos.length) return null
            return (
              <li key={date} className={date === todayIso() ? 'day-row today' : 'day-row'}>
                <div className="day-label">
                  <strong>{formatDate(date, locale)}</strong>
                  {holidays.map((h) => (
                    <span key={h} className="badge holiday">
                      {h}
                    </span>
                  ))}
                </div>
                {infos.length ? (
                  <ul className="plain stack calendar-day" aria-label={t('calendar.title')}>
                    {infos.map((c) => (
                      <CalendarItem key={c.id} entry={c} />
                    ))}
                  </ul>
                ) : null}
                <ul className="entries">
                  {entries.map((e) => {
                    const mine = e.userId === userId
                    return (
                      <li key={e.shiftId + e.date} className={mine ? 'entry' : 'entry dropped'} style={{ borderColor: e.shiftColor }}>
                        <span className="entry-time">
                          {timeOf(e.start)}–{timeOf(e.end)}
                        </span>
                        <span className="entry-name">{e.shiftName}</span>
                        {e.critical ? <span className="badge critical">{t('shift.critical')}</span> : null}
                        <Link className="entry-team" href={`/teams/${e.teamId}`}>
                          <span className="dot" style={{ background: e.teamColor }} aria-hidden="true" />
                          {e.teamName}
                        </Link>
                        {!mine ? <span className="muted small">{t('my.notYou')}</span> : null}
                        {mine && e.date >= todayIso() ? (
                          <button type="button" className="link small push-right" onClick={() => setSwapping(e)}>
                            {t('swap.action')}
                          </button>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
                {tasks.length ? (
                  <ul className="plain task-list" aria-label={t('task.title')}>
                    {tasks.map((x) => (
                      <li key={x.taskId}>
                        <TaskCheck task={x} label={taskTimes(x) ? `${taskTimes(x)} ${x.name}` : x.name} onChanged={() => undefined} />
                        {x.reassigned ? <span className="badge small">{t('task.reassigned')}</span> : null}
                        {plan.data!.teams.length > 1 ? <span className="muted small"> · {x.teamName}</span> : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </li>
            )
          })}
        </ol>
      ) : null}
      {plan.data && plan.data.entries.length === 0 && plan.data.tasks.length === 0 ? <p className="muted">{t('my.empty')}</p> : null}
      {swapping ? (
        <SwapDialog
          entry={swapping}
          mine={(plan.data?.entries ?? []).filter((e) => e.userId === userId)}
          onClose={() => setSwapping(undefined)}
          onSaved={() => {
            setSwapping(undefined)
            plan.reload()
            setInbox((n) => n + 1)
          }}
        />
      ) : null}
    </section>
  )
}

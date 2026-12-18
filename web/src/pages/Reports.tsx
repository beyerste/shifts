import { useState } from 'react'
import { download, get } from '../api'
import { ErrorMessage, Field, Loading, Tabs, useAction, useLoad, useSessionState } from '../components'
import { addDays, addMonths, formatDate, isoWeek, monthEnd, monthStart, quarterStart, timeOf, todayIso, weekStartOf } from '../dates'
import { useI18n } from '../i18n'
import type { Member, Report, Team } from '../types'

type Period = 'week' | 'month' | 'quarter' | 'year' | 'custom'
type View = 'shifts' | 'people' | 'entries'
type Format = 'csv' | 'xlsx' | 'pdf' | 'json'

const PERIODS: Period[] = ['week', 'month', 'quarter', 'year', 'custom']
const VIEWS: View[] = ['shifts', 'people', 'entries']
/** Wie die API: höchstens 400 Tage */
const MAX_DAYS = 400

/** Zeitraum aus Art und Stichtag; frei gewählt aus von/bis */
export function periodRange(period: Period, anchor: string, weekStart: number, custom: { from: string; to: string }): { from: string; to: string } {
  switch (period) {
    case 'week': {
      const from = weekStartOf(anchor, weekStart)
      return { from, to: addDays(from, 6) }
    }
    case 'month':
      return { from: monthStart(anchor), to: monthEnd(anchor) }
    case 'quarter': {
      const from = quarterStart(anchor)
      return { from, to: monthEnd(addMonths(from, 2)) }
    }
    case 'year':
      return { from: `${anchor.slice(0, 4)}-01-01`, to: `${anchor.slice(0, 4)}-12-31` }
    default:
      return custom
  }
}

const hoursText = (minutes: number, locale: string) =>
  (minutes / 60).toLocaleString(locale === 'en' ? 'en-GB' : 'de-DE', { minimumFractionDigits: 0, maximumFractionDigits: 2 })

export function ReportsTab({ team, members }: { team: Team; members: Member[] }) {
  const { t, locale } = useI18n()
  const [period, setPeriod] = useSessionState<Period>(`report.${team.id}.period`, 'month')
  const [anchor, setAnchor] = useSessionState(`report.${team.id}.anchor`, todayIso())
  const [custom, setCustom] = useSessionState(`report.${team.id}.custom`, { from: monthStart(todayIso()), to: todayIso() })
  const [view, setView] = useSessionState<View>(`report.${team.id}.view`, 'shifts')
  const [shiftId, setShiftId] = useState('')
  const [userId, setUserId] = useState('')
  const exporting = useAction()

  const { from, to } = periodRange(period, anchor, team.weekStart, custom)
  const tooLong = (Date.parse(to) - Date.parse(from)) / 86_400_000 >= MAX_DAYS
  const invalid = !from || !to || to < from || tooLong
  const query = `from=${from}&to=${to}${shiftId ? `&shiftId=${shiftId}` : ''}${userId ? `&userId=${userId}` : ''}`
  const shifts = useLoad(() => get<{ id: string; name: string }[]>(`/v1/teams/${team.id}/shifts?all=true`), [team.id])
  const report = useLoad(
    () => (invalid ? new Promise<Report>(() => undefined) : get<Report>(`/v1/teams/${team.id}/report?${query}`)),
    [team.id, query, invalid],
  )

  const step = (dir: number) =>
    setAnchor(period === 'week' ? addDays(anchor, 7 * dir) : period === 'month' ? addMonths(anchor, dir) : period === 'quarter' ? addMonths(anchor, 3 * dir) : `${Number(anchor.slice(0, 4)) + dir}-01-01`)
  const label =
    period === 'week'
      ? `${t('report.weekNo', { week: String(isoWeek(from)) })} · ${formatDate(from, locale, { day: 'numeric', month: 'numeric' })} – ${formatDate(to, locale, { day: 'numeric', month: 'numeric', year: 'numeric' })}`
      : period === 'month'
        ? formatDate(from, locale, { month: 'long', year: 'numeric' })
        : period === 'quarter'
          ? t('report.quarterNo', { quarter: String(Math.floor(Number(from.slice(5, 7)) / 3) + 1), year: from.slice(0, 4) })
          : from.slice(0, 4)

  const exportAs = (format: Format) =>
    void exporting.run(() =>
      download(
        `/v1/teams/${team.id}/report/export?${query}&format=${format}&locale=${locale}${format === 'csv' || format === 'pdf' ? `&view=${view}` : ''}`,
        `report.${format}`,
      ),
    )

  const r = report.data
  const shiftName = new Map((r?.shifts ?? []).map((s) => [s.shiftId, s.name]))
  const day = { weekday: 'short', day: 'numeric', month: 'numeric', year: 'numeric' } as const

  return (
    <div className="stack report">
      <div className="toolbar">
        <Tabs<Period> tabs={PERIODS.map((k) => ({ key: k, label: t(`report.period.${k}`) }))} value={period} onChange={setPeriod} />
        {period === 'custom' ? (
          <>
            <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} aria-label={t('report.from')} />
            <span>–</span>
            <input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} aria-label={t('report.to')} />
          </>
        ) : (
          <>
            <button type="button" className="secondary" onClick={() => step(-1)} aria-label={t('common.previous')}>
              ‹
            </button>
            <strong className="report-period">{label}</strong>
            <button type="button" className="secondary" onClick={() => step(1)} aria-label={t('common.next')}>
              ›
            </button>
            <button type="button" className="link" onClick={() => setAnchor(todayIso())}>
              {t('report.current')}
            </button>
          </>
        )}
      </div>
      <div className="row wrap report-filters">
        <Field label={t('report.shift')}>
          <select value={shiftId} onChange={(e) => setShiftId(e.target.value)}>
            <option value="">{t('report.allShifts')}</option>
            {(shifts.data ?? []).map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('report.person')}>
          <select value={userId} onChange={(e) => setUserId(e.target.value)}>
            <option value="">{t('report.allPeople')}</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {m.displayName}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {tooLong ? <p className="error">{t('report.tooLong', { days: String(MAX_DAYS) })}</p> : null}
      {!tooLong && invalid ? <p className="error">{t('report.invalidRange')}</p> : null}
      <ErrorMessage error={report.error} />
      {!invalid && !r && !report.error ? <Loading /> : null}
      {r && !invalid ? (
        <>
          <ul className="report-totals" aria-label={t('report.summary')}>
            <li>
              <strong>{r.totals.entries}</strong>
              <span>{t('report.total.entries')}</span>
            </li>
            <li>
              <strong>{r.totals.staffed}</strong>
              <span>{t('report.total.staffed')}</span>
            </li>
            <li>
              <strong>{hoursText(r.totals.workMinutes, locale)}</strong>
              <span>{t('report.total.hours')}</span>
            </li>
            <li className={r.totals.unstaffed ? 'warn' : undefined}>
              <strong>{r.totals.unstaffed}</strong>
              <span>{t('report.total.unstaffed')}</span>
            </li>
            <li>
              <strong>{r.totals.dropped + r.totals.open}</strong>
              <span>{t('report.total.notWorked')}</span>
            </li>
            <li>
              <strong>{r.totals.vacationDays}</strong>
              <span>{t('report.total.vacation')}</span>
            </li>
            <li>
              <strong>{r.totals.sickDays}</strong>
              <span>{t('report.total.sick')}</span>
            </li>
          </ul>

          <div className="toolbar">
            <Tabs<View> tabs={VIEWS.map((k) => ({ key: k, label: t(`report.view.${k}`) }))} value={view} onChange={setView} />
            <div className="row push-right export-buttons" role="group" aria-label={t('report.export')}>
              <span className="muted small">{t('report.export')}:</span>
              {(['xlsx', 'csv', 'pdf', 'json'] as Format[]).map((f) => (
                <button key={f} type="button" className="secondary" disabled={exporting.busy} onClick={() => exportAs(f)} title={t(`report.format.${f}.hint`)}>
                  {t(`report.format.${f}`)}
                </button>
              ))}
            </div>
          </div>
          <ErrorMessage error={exporting.error} />

          <div className="table-scroll">
            {view === 'shifts' ? (
              <table className="list report-table">
                <thead>
                  <tr>
                    <th>{t('report.shift')}</th>
                    <th className="num">{t('report.col.days')}</th>
                    <th className="num">{t('report.col.staffed')}</th>
                    <th className="num">{t('report.col.open')}</th>
                    <th className="num">{t('report.col.dropped')}</th>
                    <th className="num">{t('report.col.unstaffed')}</th>
                    <th className="num">{t('report.col.hours')}</th>
                    <th className="num">{t('report.col.changes')}</th>
                    <th>{t('report.col.people')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.shifts.map((s) => (
                    <tr key={s.shiftId}>
                      <td>
                        <span className="dot" style={{ background: s.color }} aria-hidden="true" /> {s.name}
                        {s.critical ? <span className="badge critical">{t('shift.critical')}</span> : null}
                      </td>
                      <td className="num">{s.days}</td>
                      <td className="num">{s.staffed}</td>
                      <td className="num">{s.open}</td>
                      <td className="num">{s.dropped}</td>
                      <td className={s.unstaffed ? 'num warn' : 'num'}>{s.unstaffed}</td>
                      <td className="num">{hoursText(s.workMinutes, locale)}</td>
                      <td className="num" title={t('report.changesHint', { cover: String(s.changes.cover), swap: String(s.changes.swap), manual: String(s.changes.manual) })}>
                        {s.changes.cover + s.changes.swap + s.changes.manual}
                      </td>
                      <td className="small breakdown">{s.people.map((p) => `${p.displayName} ${p.count}×`).join('\n')}</td>
                    </tr>
                  ))}
                  {!r.shifts.length ? (
                    <tr>
                      <td colSpan={9} className="muted">
                        {t('report.empty')}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : null}

            {view === 'people' ? (
              <table className="list report-table">
                <thead>
                  <tr>
                    <th>{t('report.person')}</th>
                    <th className="num">{t('report.col.shifts')}</th>
                    <th className="num">{t('report.col.hours')}</th>
                    <th className="num">{t('report.col.weekend')}</th>
                    <th className="num">{t('report.col.holiday')}</th>
                    <th className="num">{t('report.col.covers')}</th>
                    <th className="num">{t('report.col.missed')}</th>
                    <th className="num">{t('report.col.vacation')}</th>
                    <th className="num">{t('report.col.sick')}</th>
                    <th className="num">{t('report.col.tasks')}</th>
                    <th>{t('report.col.perShift')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.people.map((p) => (
                    <tr key={p.userId}>
                      <td>
                        <span className="dot" style={{ background: p.color }} aria-hidden="true" /> {p.displayName}
                        {p.placeholder ? <span className="badge">{t('placeholder.badge')}</span> : null}
                      </td>
                      <td className="num">{p.shifts}</td>
                      <td className="num">{hoursText(p.workMinutes, locale)}</td>
                      <td className="num">{p.weekendShifts}</td>
                      <td className="num">{p.holidayShifts}</td>
                      <td className="num">{p.covers}</td>
                      <td className="num">{p.missed}</td>
                      <td className="num">{p.vacationDays}</td>
                      <td className="num">{p.sickDays}</td>
                      <td className="num">{p.tasks ? `${p.tasksDone}/${p.tasks}` : 0}</td>
                      <td className="small breakdown">{p.perShift.map((s) => `${shiftName.get(s.shiftId) ?? ''} ${s.count}×`).join('\n')}</td>
                    </tr>
                  ))}
                  {!r.people.length ? (
                    <tr>
                      <td colSpan={11} className="muted">
                        {t('report.empty')}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : null}

            {view === 'entries' ? (
              <table className="list report-table">
                <thead>
                  <tr>
                    <th>{t('report.col.date')}</th>
                    <th>{t('report.shift')}</th>
                    <th>{t('report.col.time')}</th>
                    <th className="num">{t('report.col.hours')}</th>
                    <th>{t('report.person')}</th>
                    <th>{t('report.col.status')}</th>
                  </tr>
                </thead>
                <tbody>
                  {r.entries.map((e) => (
                    <tr key={`${e.shiftId}|${e.date}`}>
                      <td>
                        {formatDate(e.date, locale, day)}
                        {e.holiday ? <span className="badge holiday">{t('report.col.holiday')}</span> : null}
                      </td>
                      <td>{e.shiftName}</td>
                      <td>
                        {timeOf(e.start)}–{timeOf(e.end)}
                      </td>
                      <td className="num">{e.status === 'assigned' ? hoursText(e.workMinutes, locale) : '–'}</td>
                      <td>
                        {e.displayName ?? <span className="muted">{e.plannedName ? t('report.wasPlanned', { name: e.plannedName }) : '–'}</span>}
                      </td>
                      <td>
                        <span className={e.status === 'assigned' ? 'badge ok' : e.status === 'unstaffed' ? 'badge critical' : 'badge warn'}>{t(`report.status.${e.status}`)}</span>
                        {e.reason ? <span className="badge">{t(`report.reason.${e.reason}`)}</span> : null}
                        {e.absence ? <span className="badge">{t(`report.absence.${e.absence}`)}</span> : null}
                      </td>
                    </tr>
                  ))}
                  {!r.entries.length ? (
                    <tr>
                      <td colSpan={6} className="muted">
                        {t('report.empty')}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : null}
          </div>
          <p className="muted small">{t('report.note')}</p>
        </>
      ) : null}
    </div>
  )
}

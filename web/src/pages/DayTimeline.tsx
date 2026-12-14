import { useEffect, useState, type CSSProperties } from 'react'
import { addDays, timeOf, weekday } from '../dates'
import { useI18n } from '../i18n'
import type { Entry, OfficeDay, PlannedTask, TeamPlan } from '../types'

const DAY_MINUTES = 24 * 60

/** Minuten seit Mitternacht von `day` (Ortszeit, wie im Zeitstempel angegeben); Folgetag = über 1440 */
function minutesFrom(stamp: string, day: string): number {
  const diff = Math.round((Date.parse(`${stamp.slice(0, 10)}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000)
  return diff * DAY_MINUTES + Number(stamp.slice(11, 13)) * 60 + Number(stamp.slice(14, 16))
}

/** Datum und Minute „jetzt“ in der Zeitzone der Firma, jede halbe Minute neu */
function useNow(timezone: string): { date: string; minutes: number } {
  const read = () => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date())
        .map((p) => [p.type, p.value]),
    )
    return { date: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) }
  }
  const [now, setNow] = useState(read)
  useEffect(() => {
    const id = setInterval(() => setNow(read()), 30_000)
    return () => clearInterval(id)
  }, [timezone])
  return now
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5))

type TimedTask = { task: PlannedTask; start: number; end: number; lane: number }

/** Ungefähre Breite der Beschriftung in Minuten auf dem Zeitstrahl (der Text darf über das Ende hinausragen) */
const LABEL_MINUTES_PER_CHAR = 17

/** Aufgaben mit Zeiten auf Spuren verteilen, damit sich überlappende nicht verdecken */
function inLanes(tasks: PlannedTask[], withPerson = false, names?: Map<string, string>): { items: TimedTask[]; lanes: number } {
  const items: TimedTask[] = []
  const laneEnds: number[] = []
  const timed = tasks
    .map((task) => {
      const start = toMinutes(task.startTime!)
      let end = toMinutes(task.endTime!)
      if (end <= start) end += DAY_MINUTES
      return { task, start, end }
    })
    .sort((a, b) => a.start - b.start)
  for (const x of timed) {
    let lane = laneEnds.findIndex((end) => end <= x.start)
    if (lane < 0) lane = laneEnds.length
    const chars = x.task.name.length + (withPerson && x.task.userId ? (names?.get(x.task.userId)?.length ?? 1) + 3 : 0) + 2
    laneEnds[lane] = Math.max(x.end, x.start + chars * LABEL_MINUTES_PER_CHAR)
    items.push({ ...x, lane })
  }
  return { items, lanes: laneEnds.length }
}

const LANE_REM = 1.4

const pct = (minutes: number) => `${(Math.min(Math.max(minutes, 0), DAY_MINUTES) / DAY_MINUTES) * 100}%`

export type DayTimelineProps = {
  day: string
  plan: TeamPlan
  timezone: string
  names: Map<string, string>
  colors: Map<string, string>
  meId: string
  admin: boolean
  onEdit: (e: Entry) => void
  /** Bürozeiten des Teams; leer = keine Schattierung */
  officeHours?: OfficeDay[]
}

/** Tagesansicht: jede Schicht als Balken auf einem Zeitstrahl von 0 bis 24 Uhr, mit Markierung für „jetzt“ */
export function DayTimeline({ day, plan, timezone, names, colors, meId, admin, onEdit, officeHours = [] }: DayTimelineProps) {
  const { t } = useI18n()
  const now = useNow(timezone)
  const yesterday = addDays(day, -1)
  // Einsätze dieses Tages und Nachtdienste vom Vortag, die in den Tag hineinreichen
  const visible = plan.entries.filter((e) => e.date === day || (e.date === yesterday && minutesFrom(e.end, day) > 0))
  const shiftRows = plan.shifts.map((s) => ({ shift: s, entries: visible.filter((e) => e.shiftId === s.id) })).filter((r) => r.entries.length)
  const hours = Array.from({ length: 13 }, (_, i) => i * 2)
  const showNow = now.date === day
  // Außerhalb der Bürozeiten anders hinterlegen; an geschlossenen Tagen den ganzen Tag
  const office = officeHours.length ? officeHours.find((d) => d.weekday === weekday(day)) ?? null : undefined
  const offRanges: [number, number][] =
    office === undefined ? [] : office === null ? [[0, DAY_MINUTES]] : [[0, toMinutes(office.startTime)], [toMinutes(office.endTime), DAY_MINUTES]]
  const offHours = offRanges
    .filter(([a, b]) => b > a)
    .map(([a, b]) => <span key={a} className="timeline-off" style={{ left: pct(a), width: `calc(${pct(b)} - ${pct(a)})` }} aria-hidden="true" />)

  // Aufgaben mit Zeiten erscheinen in der Zeile der Schicht, die die zuständige Person an dem Tag hat
  const timedTasks = (plan.tasks ?? []).filter((x) => x.date === day && x.startTime && x.endTime)
  const tasksByShift = new Map<string, PlannedTask[]>()
  const otherTasks: PlannedTask[] = []
  for (const x of timedTasks) {
    const own = x.userId ? visible.find((e) => e.userId === x.userId && e.date === day) ?? visible.find((e) => e.userId === x.userId) : undefined
    if (own && shiftRows.some((r) => r.shift.id === own.shiftId)) tasksByShift.set(own.shiftId, [...(tasksByShift.get(own.shiftId) ?? []), x])
    else otherTasks.push(x)
  }

  if (!shiftRows.length && !otherTasks.length) return <p className="muted">{t('plan.emptyDay')}</p>

  const chips = (tasks: PlannedTask[], withPerson: boolean) => {
    const { items } = inLanes(tasks, withPerson, names)
    return items.map(({ task, start, end, lane }) => {
      const person = task.userId ? names.get(task.userId) ?? '?' : t('task.open')
      const label = `${task.name}${withPerson ? ` · ${person}` : ''}${task.done ? ' ✓' : ''}`
      const title = `${task.name}: ${person}, ${task.startTime}–${task.endTime}${task.done ? ` · ${t('task.done')}` : ''}`
      const color = task.userId ? colors.get(task.userId) : undefined
      const style: CSSProperties = {
        left: pct(start),
        width: `calc(${pct(end)} - ${pct(start)})`,
        bottom: `${0.25 + lane * LANE_REM}rem`,
        ...(color ? { borderLeftColor: color } : {}),
      }
      return (
        <div key={task.taskId} className={`timeline-task${task.userId ? '' : ' open'}${task.done ? ' done' : ''}`} style={style} title={title}>
          <span className="timeline-task-label">{label}</span>
        </div>
      )
    })
  }
  const rowStyle = (lanes: number): CSSProperties | undefined => (lanes ? { minHeight: `${2.6 + lanes * LANE_REM}rem` } : undefined)

  return (
    <div className="timeline" role="table" aria-label={t('plan.day')}>
      <div className="timeline-row timeline-head" role="row">
        <div className="timeline-label" role="columnheader">
          {t('plan.shift')}
        </div>
        <div className="timeline-track" role="columnheader">
          {hours.map((h) =>
            // Stunden direkt neben der Jetzt-Marke ausblenden, damit sich nichts überlappt
            showNow && Math.abs(h * 60 - now.minutes) < 45 ? null : (
              <span key={h} className={`timeline-hour${h === 0 ? ' first' : h === 24 ? ' last' : ''}`} style={{ left: pct(h * 60) }}>
                {String(h).padStart(2, '0')}
              </span>
            ),
          )}
          {showNow ? (
            <span className="timeline-now-label" style={{ left: pct(now.minutes) }}>
              {String(Math.floor(now.minutes / 60)).padStart(2, '0')}:{String(now.minutes % 60).padStart(2, '0')}
            </span>
          ) : null}
        </div>
      </div>
      {shiftRows.map(({ shift, entries }) => {
        // Zeiten der Schicht an diesem Tag (können je Wochentag abweichen)
        const own = entries.find((e) => e.date === day) ?? entries[0]!
        const rowTasks = tasksByShift.get(shift.id) ?? []
        const lanes = inLanes(rowTasks, false, names).lanes
        return (
        <div key={shift.id} className="timeline-row" role="row" style={rowStyle(lanes)}>
          <div className="timeline-label" role="rowheader">
            <span className="dot" style={{ background: shift.color }} aria-hidden="true" />
            <span className="timeline-name">
              <span>
                {shift.name}
                {shift.critical ? <span className="badge critical small">!</span> : null}
              </span>
              <span className="muted small">
                {timeOf(own.start)}–{timeOf(own.end)}
              </span>
            </span>
          </div>
          <div className="timeline-track" role="cell">
            {offHours}
            {showNow ? <span className="timeline-now" style={{ left: pct(now.minutes) }} aria-hidden="true" /> : null}
            {entries.map((e) => {
              const start = minutesFrom(e.start, day)
              const end = minutesFrom(e.end, day)
              const label = e.userId ? names.get(e.userId) ?? '?' : t(`plan.status.${e.status}`)
              const color = e.userId && e.status === 'assigned' ? colors.get(e.userId) : undefined
              const active = showNow && now.minutes >= start && now.minutes < end
              const classes = [
                'timeline-bar',
                e.status,
                e.userId === meId ? 'mine' : '',
                e.critical && e.status !== 'assigned' ? 'alert' : '',
                e.reason ? 'changed' : '',
                start < 0 ? 'from-before' : '',
                end > DAY_MINUTES ? 'to-after' : '',
                active ? 'active' : '',
              ].join(' ')
              const style: CSSProperties = {
                left: pct(start),
                width: `calc(${pct(end)} - ${pct(start)})`,
                ...(color ? { background: `color-mix(in srgb, ${color} 30%, white)`, borderLeftColor: color } : {}),
                // Unter dem Balken Platz für die Aufgaben lassen
                ...(lanes ? { bottom: `${0.3 + lanes * LANE_REM}rem` } : {}),
              }
              // Zeiten stehen links unter dem Schichtnamen und im Tooltip
              const text = <strong>{label}</strong>
              const title = `${shift.name}: ${label}, ${timeOf(e.start)}–${timeOf(e.end)}${e.reason ? ` · ${t(`plan.reason.${e.reason}`)}` : ''}`
              return admin ? (
                <button key={e.date} type="button" className={classes} style={style} title={title} onClick={() => onEdit(e)}>
                  {text}
                </button>
              ) : (
                <div key={e.date} className={classes} style={style} title={title}>
                  {text}
                </div>
              )
            })}
            {chips(rowTasks, false)}
          </div>
        </div>
        )
      })}
      {otherTasks.length ? (
        <div className="timeline-row" role="row" style={{ minHeight: `${0.6 + inLanes(otherTasks, true, names).lanes * LANE_REM}rem` }}>
          <div className="timeline-label" role="rowheader">
            {t('plan.otherTasks')}
          </div>
          <div className="timeline-track" role="cell">
            {offHours}
            {showNow ? <span className="timeline-now" style={{ left: pct(now.minutes) }} aria-hidden="true" /> : null}
            {chips(otherTasks, true)}
          </div>
        </div>
      ) : null}
    </div>
  )
}

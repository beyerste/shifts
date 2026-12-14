import { useState, type FormEvent } from 'react'
import { del, get, patch, post } from '../api'
import { Check, Dialog, ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { formatDate } from '../dates'
import { useI18n } from '../i18n'
import type { CalendarEntry } from '../types'

/** Einträge, die an diesem Tag gelten (Firma zuerst, wie vom Server sortiert) */
export function entriesOn(list: CalendarEntry[] | undefined, date: string): CalendarEntry[] {
  return (list ?? []).filter((c) => c.from <= date && c.to >= date)
}

/** Uhrzeit eines Eintrags: „09:00–11:30“, „ab 09:00“ oder leer bei ganztägig */
export function calendarTime(entry: CalendarEntry, t: (key: string, vars?: Record<string, string>) => string): string {
  if (!entry.startTime) return ''
  return entry.endTime ? `${entry.startTime}–${entry.endTime}` : t('calendar.fromTime', { time: entry.startTime })
}

/** Titel mit Uhrzeit davor, für knappe Anzeigen im Plan */
export function calendarLabel(entry: CalendarEntry, t: (key: string, vars?: Record<string, string>) => string): string {
  const time = calendarTime(entry, t)
  return time ? `${time} ${entry.title}` : entry.title
}

/** Zeitraum eines Eintrags, ein Tag oder von–bis */
export function CalendarRange({ entry }: { entry: CalendarEntry }) {
  const { locale } = useI18n()
  return <>{entry.from === entry.to ? formatDate(entry.from, locale) : `${formatDate(entry.from, locale)} – ${formatDate(entry.to, locale)}`}</>
}

/** Ein Eintrag mit Ebene (Firma oder Team) und Notiz */
export function CalendarItem({ entry, showRange = false }: { entry: CalendarEntry; showRange?: boolean }) {
  const { t } = useI18n()
  return (
    <li className="calendar-item">
      <div className="row">
        {entry.startTime ? <span className="calendar-time">{calendarTime(entry, t)}</span> : null}
        <strong>{entry.title}</strong>
        <span className="badge small">{entry.teamId ? entry.teamName : t('calendar.company')}</span>
        {showRange || entry.from !== entry.to ? (
          <span className="muted small">
            <CalendarRange entry={entry} />
          </span>
        ) : null}
      </div>
      {entry.note ? <p className="calendar-note">{entry.note}</p> : null}
    </li>
  )
}

/** Alle Einträge eines Tages zum Nachlesen (aus dem Plan) */
export function CalendarDayDialog({ date, entries, onClose }: { date: string; entries: CalendarEntry[]; onClose: () => void }) {
  const { t, locale } = useI18n()
  return (
    <Dialog title={`${t('calendar.title')} · ${formatDate(date, locale, { weekday: 'long', day: 'numeric', month: 'long' })}`} onClose={onClose}>
      <ul className="plain stack">
        {entries.map((c) => (
          <CalendarItem key={c.id} entry={c} />
        ))}
      </ul>
    </Dialog>
  )
}

type Draft = { from: string; to: string; title: string; note: string; allDay: boolean; startTime: string; endTime: string }
const EMPTY: Draft = { from: '', to: '', title: '', note: '', allDay: true, startTime: '', endTime: '' }

/** Zeiten für die API: ganztägig = keine Zeiten */
const times = (d: Draft) => (d.allDay ? { startTime: null, endTime: null } : { startTime: d.startTime, endTime: d.endTime || null })

/** Verwaltung der kommenden Einträge der Firma (ohne teamId) oder eines Teams */
export function CalendarManager({ orgId, teamId }: { orgId: string; teamId?: string }) {
  const { t } = useI18n()
  const query = teamId ? `?teamId=${teamId}` : ''
  const list = useLoad(() => get<CalendarEntry[]>(`/v1/organizations/${orgId}/calendar${query}`), [orgId, teamId])
  const [draft, setDraft] = useState<Draft>(EMPTY)
  const [editing, setEditing] = useState<CalendarEntry>()
  const action = useAction()
  const add = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post(`/v1/organizations/${orgId}/calendar`, { ...(teamId ? { teamId } : {}), from: draft.from, to: draft.to || undefined, title: draft.title, note: draft.note || undefined, ...times(draft) })
      setDraft(EMPTY)
      list.reload()
    })
  }
  const remove = (id: string) =>
    void action.run(async () => {
      await del(`/v1/calendar/${id}`)
      list.reload()
    })
  return (
    <div className="stack">
      <p className="muted">{t(teamId ? 'calendar.introTeam' : 'calendar.introCompany')}</p>
      <ErrorMessage error={action.error} />
      {!list.data ? <Loading /> : null}
      {list.data?.length === 0 ? <p className="muted">{t('calendar.none')}</p> : null}
      <ul className="plain stack">
        {list.data?.map((c) => (
          <li key={c.id} className="row calendar-row">
            <span className="muted small calendar-date">
              <CalendarRange entry={c} />
            </span>
            <span className="grow">
              <span className="calendar-time">{c.startTime ? calendarTime(c, t) : t('calendar.allDay')}</span> <strong>{c.title}</strong>
              {c.note ? <span className="calendar-note">{c.note}</span> : null}
            </span>
            <button type="button" className="link" onClick={() => setEditing(c)}>
              {t('common.edit')}
            </button>
            <button type="button" className="link danger" onClick={() => remove(c.id)}>
              {t('common.remove')}
            </button>
          </li>
        ))}
      </ul>
      <form className="card stack" onSubmit={add}>
        <h3>{t('calendar.add')}</h3>
        <CalendarFields draft={draft} onChange={setDraft} />
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('common.add')}
          </button>
        </div>
      </form>
      {editing ? (
        <EditDialog
          entry={editing}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            list.reload()
          }}
        />
      ) : null}
    </div>
  )
}

function CalendarFields({ draft, onChange }: { draft: Draft; onChange: (d: Draft) => void }) {
  const { t } = useI18n()
  return (
    <>
      <div className="inline">
        <Field label={t('calendar.from')}>
          <input type="date" required value={draft.from} onChange={(e) => onChange({ ...draft, from: e.target.value })} />
        </Field>
        <Field label={t('calendar.to')}>
          <input type="date" min={draft.from || undefined} value={draft.to} onChange={(e) => onChange({ ...draft, to: e.target.value })} />
        </Field>
      </div>
      <Check label={t('calendar.allDay')} checked={draft.allDay} onChange={(allDay) => onChange({ ...draft, allDay })} />
      {!draft.allDay ? (
        <div className="inline">
          <Field label={t('calendar.startTime')}>
            <input type="time" required value={draft.startTime} onChange={(e) => onChange({ ...draft, startTime: e.target.value })} />
          </Field>
          <Field label={t('calendar.endTime')}>
            <input type="time" value={draft.endTime} onChange={(e) => onChange({ ...draft, endTime: e.target.value })} />
          </Field>
        </div>
      ) : null}
      <Field label={t('calendar.entryTitle')}>
        <input required maxLength={100} value={draft.title} onChange={(e) => onChange({ ...draft, title: e.target.value })} />
      </Field>
      <Field label={t('calendar.note')}>
        <textarea rows={3} maxLength={1000} value={draft.note} onChange={(e) => onChange({ ...draft, note: e.target.value })} />
      </Field>
    </>
  )
}

function EditDialog({ entry, onClose, onSaved }: { entry: CalendarEntry; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [draft, setDraft] = useState<Draft>({ from: entry.from, to: entry.to === entry.from ? '' : entry.to, title: entry.title, note: entry.note ?? '', allDay: !entry.startTime, startTime: entry.startTime ?? '', endTime: entry.endTime ?? '' })
  const action = useAction()
  const save = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await patch(`/v1/calendar/${entry.id}`, { from: draft.from, to: draft.to || draft.from, title: draft.title, note: draft.note, ...times(draft) })
      onSaved()
    })
  }
  return (
    <Dialog title={t('calendar.edit')} onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <CalendarFields draft={draft} onChange={setDraft} />
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={action.busy}>
            {t('common.save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

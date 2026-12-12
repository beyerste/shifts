import { useEffect, useState, type FormEvent } from 'react'
import { get, patch, post } from '../api'
import { Dialog, ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { addDays, formatDate, todayIso } from '../dates'
import { useI18n } from '../i18n'
import { useApp } from '../state'
import type { Absence, AbsenceImpact, Member, Team, TeamAbsence } from '../types'

const short = { weekday: 'short', day: 'numeric', month: 'short' } as const

/** „Mo., 4. Jan.“ oder „Mo., 4. Jan. – Fr., 8. Jan.“ */
export function Period({ from, to }: { from: string; to: string }) {
  const { locale } = useI18n()
  return <>{from === to ? formatDate(from, locale, short) : `${formatDate(from, locale, short)} – ${formatDate(to, locale, short)}`}</>
}

export function StatusBadge({ a }: { a: Absence }) {
  const { t } = useI18n()
  const cls = a.status === 'approved' ? 'badge ok' : a.status === 'requested' ? 'badge warn' : 'badge'
  return <span className={cls}>{t(`absence.status.${a.kind === 'sick' && a.status === 'approved' ? 'sick' : a.status}`)}</span>
}

/** Hinweis: wichtige Schichten, die durch die Abwesenheit unbesetzt sind bzw. wären */
export function CriticalHint({ impact }: { impact: AbsenceImpact }) {
  const { t, locale } = useI18n()
  if (!impact.criticalShifts.length) return null
  return (
    <p className="notice warn small">
      {t('absence.criticalHint', { count: String(impact.criticalShifts.length), team: impact.teamName })}{' '}
      {impact.criticalShifts.slice(0, 6).map((c) => `${c.shiftName} ${formatDate(c.date, locale, { day: 'numeric', month: 'numeric' })}`).join(', ')}
      {impact.criticalShifts.length > 6 ? ' …' : ''}
    </p>
  )
}

/** Eigene Abwesenheiten: Urlaub beantragen, krank und gesund melden */
export function AbsencesPage() {
  const { t } = useI18n()
  const list = useLoad(() => get<Absence[]>('/v1/me/absences'), [])
  const [dialog, setDialog] = useState<'vacation' | 'sick'>()
  const action = useAction()
  const today = todayIso()
  const act = (path: string) => void action.run(async () => {
    await post(path)
    list.reload()
  })
  return (
    <section className="stack narrow-content">
      <div className="page-head">
        <h1>{t('absence.title')}</h1>
        <div className="actions">
          <button type="button" onClick={() => setDialog('vacation')}>
            {t('absence.requestVacation')}
          </button>
          <button type="button" className="secondary" onClick={() => setDialog('sick')}>
            {t('absence.reportSick')}
          </button>
        </div>
      </div>
      <ErrorMessage error={list.error ?? action.error} />
      {!list.data ? <Loading /> : null}
      {list.data && !list.data.length ? <p className="muted">{t('absence.none')}</p> : null}
      {list.data?.length ? (
        <ul className="plain cards">
          {list.data.map((a) => (
            <li key={a.id} className="card stack">
              <div className="row">
                <strong className="grow">
                  {t(`absence.${a.kind}`)}: <Period from={a.from} to={a.to} />
                </strong>
                <StatusBadge a={a} />
              </div>
              {a.note ? <p className="muted small">{a.note}</p> : null}
              {a.kind === 'vacation' && a.approvals.length > 1 ? (
                <ul className="plain small">
                  {a.approvals.map((p) => (
                    <li key={p.teamId}>
                      {p.teamName}: {t(`absence.approval.${p.status}`)}
                      {p.decidedBy ? ` (${p.decidedBy})` : ''}
                    </li>
                  ))}
                </ul>
              ) : null}
              <div className="actions">
                {a.kind === 'vacation' && (a.status === 'requested' || a.status === 'approved') && a.to >= today ? (
                  <button type="button" className="secondary" disabled={action.busy} onClick={() => confirm(t('absence.withdrawConfirm')) && act(`/v1/absences/${a.id}/cancel`)}>
                    {t('absence.withdraw')}
                  </button>
                ) : null}
                {a.kind === 'sick' && a.status === 'approved' && a.to >= today ? (
                  <button type="button" className="secondary" disabled={action.busy} onClick={() => act(`/v1/absences/${a.id}/end`)}>
                    {t('absence.reportHealthy')}
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {dialog === 'vacation' ? <VacationDialog onClose={() => setDialog(undefined)} onSaved={() => { setDialog(undefined); list.reload() }} /> : null}
      {dialog === 'sick' ? <SickDialog onClose={() => setDialog(undefined)} onSaved={() => { setDialog(undefined); list.reload() }} /> : null}
    </section>
  )
}

function VacationDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [from, setFrom] = useState(addDays(todayIso(), 7))
  const [to, setTo] = useState(addDays(todayIso(), 11))
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<AbsenceImpact[]>()
  const action = useAction()
  // Vorschau kurz nach der letzten Änderung laden
  useEffect(() => {
    setPreview(undefined)
    if (!from || !to || to < from) return
    const id = setTimeout(() => void get<AbsenceImpact[]>(`/v1/me/absences/preview?from=${from}&to=${to}`).then(setPreview, () => undefined), 300)
    return () => clearTimeout(id)
  }, [from, to])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post('/v1/me/absences', { kind: 'vacation', from, to, note: note || undefined })
      onSaved()
    })
  }
  return (
    <Dialog title={t('absence.requestVacation')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="inline">
          <Field label={t('absence.from')}>
            <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label={t('absence.to')}>
            <input type="date" required min={from} value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <Field label={t('absence.note')}>
          <input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {preview?.map((p) => (
          <div key={p.teamId} className="stack">
            <p className="muted small">{t('absence.days', { count: String(p.days), team: p.teamName })}</p>
            <CriticalHint impact={p} />
          </div>
        ))}
        <p className="muted small">{t('absence.approvalHint')}</p>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('absence.submitRequest')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Krankmeldung; Person wählbar, wenn man andere krankmelden darf */
export function SickDialog({ people, onClose, onSaved }: { people?: { userId: string; displayName: string }[]; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const { me } = useApp()
  // Ohne mich in der Liste (z. B. Admin, der nicht eingeplant ist) die erste Person vorwählen
  const [userId, setUserId] = useState(!people?.length || people.some((p) => p.userId === me!.user.id) ? me!.user.id : people[0]!.userId)
  const [from, setFrom] = useState(todayIso())
  const [to, setTo] = useState(todayIso())
  const action = useAction()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post('/v1/absences/sick', { userId, from, to })
      onSaved()
    })
  }
  return (
    <Dialog title={t('absence.reportSick')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        {people && people.some((p) => p.userId !== me!.user.id) ? (
          <Field label={t('plan.person')}>
            <select value={userId} onChange={(e) => setUserId(e.target.value)}>
              {people.map((p) => (
                <option key={p.userId} value={p.userId}>
                  {p.displayName}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <div className="inline">
          <Field label={t('absence.from')}>
            <input type="date" required value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
          <Field label={t('absence.to')}>
            <input type="date" required min={from} value={to} onChange={(e) => setTo(e.target.value)} />
          </Field>
        </div>
        <p className="muted small">{t('absence.sickHint')}</p>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="submit" disabled={action.busy}>
            {t('absence.reportSick')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Team-Verwaltung: offene Urlaubsanträge entscheiden, Krankmeldungen pflegen */
export function AbsencesTab({ team, members }: { team: Team; members: Member[] }) {
  const { t } = useI18n()
  const list = useLoad(() => get<TeamAbsence[]>(`/v1/teams/${team.id}/absences`), [team.id])
  const [sick, setSick] = useState(false)
  const [extend, setExtend] = useState<{ id: string; to: string }>()
  const action = useAction()
  const run = (fn: () => Promise<unknown>) => void action.run(async () => {
    await fn()
    list.reload()
  })
  if (!list.data) return list.error ? <ErrorMessage error={list.error} /> : <Loading />
  const pending = list.data.filter((a) => a.kind === 'vacation' && a.status === 'requested')
  const vacations = list.data.filter((a) => a.kind === 'vacation' && a.status === 'approved')
  const sickList = list.data.filter((a) => a.kind === 'sick')
  const mine = (a: TeamAbsence) => a.approvals.find((p) => p.teamId === team.id)
  return (
    <div className="stack">
      <ErrorMessage error={action.error} />
      <h2>{t('absence.pending')}</h2>
      {!pending.length ? <p className="muted">{t('absence.noPending')}</p> : null}
      <ul className="plain cards">
        {pending.map((a) => (
          <li key={a.id} className="card stack">
            <div className="row">
              <strong className="grow">
                {a.displayName}: <Period from={a.from} to={a.to} />
              </strong>
              <span className="muted small">{t('absence.days', { count: String(a.impact.days), team: team.name })}</span>
            </div>
            {a.note ? <p className="muted small">{a.note}</p> : null}
            <CriticalHint impact={a.impact} />
            {a.approvals.length > 1 ? (
              <p className="muted small">{a.approvals.map((p) => `${p.teamName}: ${t(`absence.approval.${p.status}`)}`).join(' · ')}</p>
            ) : null}
            {mine(a)?.status === 'pending' ? (
              <div className="actions">
                <button type="button" className="secondary" disabled={action.busy} onClick={() => run(() => post(`/v1/absences/${a.id}/decision`, { teamId: team.id, approve: false }))}>
                  {t('absence.reject')}
                </button>
                <button type="button" disabled={action.busy} onClick={() => run(() => post(`/v1/absences/${a.id}/decision`, { teamId: team.id, approve: true }))}>
                  {t('absence.approve')}
                </button>
              </div>
            ) : (
              <p className="muted small">{t('absence.waitingOthers')}</p>
            )}
          </li>
        ))}
      </ul>

      <div className="row">
        <h2 className="grow">{t('absence.sickList')}</h2>
        <button type="button" className="secondary" onClick={() => setSick(true)}>
          {t('absence.reportSick')}
        </button>
      </div>
      {!sickList.length ? <p className="muted">{t('absence.noSick')}</p> : null}
      <ul className="plain cards">
        {sickList.map((a) => (
          <li key={a.id} className="card stack">
            <div className="row">
              <strong className="grow">
                {a.displayName}: <Period from={a.from} to={a.to} />
              </strong>
            </div>
            <CriticalHint impact={a.impact} />
            {extend?.id === a.id ? (
              <form
                className="inline"
                onSubmit={(e) => {
                  e.preventDefault()
                  run(async () => {
                    await patch(`/v1/absences/${a.id}`, { to: extend.to })
                    setExtend(undefined)
                  })
                }}
              >
                <Field label={t('absence.to')}>
                  <input type="date" required min={a.from} value={extend.to} onChange={(e) => setExtend({ id: a.id, to: e.target.value })} />
                </Field>
                <button type="submit" disabled={action.busy}>
                  {t('common.save')}
                </button>
              </form>
            ) : (
              <div className="actions">
                <button type="button" className="secondary" onClick={() => setExtend({ id: a.id, to: a.to })}>
                  {t('absence.changeEnd')}
                </button>
                <button type="button" className="secondary" disabled={action.busy} onClick={() => confirm(t('absence.revokeConfirm')) && run(() => post(`/v1/absences/${a.id}/cancel`))}>
                  {t('absence.revoke')}
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>

      <h2>{t('absence.vacations')}</h2>
      {!vacations.length ? <p className="muted">{t('absence.noVacations')}</p> : null}
      <ul className="plain">
        {vacations.map((a) => (
          <li key={a.id}>
            {a.displayName}: <Period from={a.from} to={a.to} /> <span className="muted small">({t('absence.days', { count: String(a.impact.days), team: team.name })})</span>
          </li>
        ))}
      </ul>
      {sick ? (
        <SickDialog
          people={members.map((m) => ({ userId: m.userId, displayName: m.placeholder ? `${m.displayName} (${t('placeholder.badge')})` : m.displayName }))}
          onClose={() => setSick(false)}
          onSaved={() => {
            setSick(false)
            list.reload()
          }}
        />
      ) : null}
    </div>
  )
}

import { useState, type FormEvent } from 'react'
import { get, post } from '../api'
import { Dialog, ErrorMessage, Field, Loading, useAction, useLoad } from '../components'
import { addDays, formatDate, timeOf, todayIso } from '../dates'
import { useI18n } from '../i18n'
import { useApp } from '../state'
import type { CoverCandidate, MyEntry, Swap, TeamPlan } from '../types'

const DAY = { weekday: 'short', day: 'numeric', month: 'numeric' } as const

/** „Frühdienst Mo., 4.1.“ – Einsätze einer Anfrage, getrennt nach abgeben und übernehmen */
function Items({ swap, viewer }: { swap: Swap; viewer: string }) {
  const { t, locale } = useI18n()
  const text = (dir: 'give' | 'take') =>
    swap.items
      .filter((i) => i.direction === dir)
      .map((i) => `${i.shiftName} ${formatDate(i.date, locale, DAY)}`)
      .join(', ')
  const give = text('give')
  const take = text('take')
  const fromMe = swap.from.userId === viewer
  return (
    <p className="small">
      {fromMe ? t('swap.youGive', { items: give }) : t('swap.youGet', { items: give })}
      {take ? <> · {fromMe ? t('swap.youGet', { items: take }) : t('swap.youGive', { items: take })}</> : null}
    </p>
  )
}

export function SwapStatusBadge({ status }: { status: Swap['status'] }) {
  const { t } = useI18n()
  return <span className={status === 'open' ? 'badge warn' : status === 'accepted' ? 'badge ok' : 'badge'}>{t(`swap.status.${status}`)}</span>
}

/** Offene Anfragen an mich und von mir, darunter der Verlauf */
export function SwapInbox({ onChanged }: { onChanged: () => void }) {
  const { t } = useI18n()
  const { me } = useApp()
  const list = useLoad(() => get<Swap[]>('/v1/me/swaps'), [])
  const action = useAction()
  const act = (id: string, what: 'accept' | 'decline' | 'withdraw') =>
    void action.run(async () => {
      await post(`/v1/swaps/${id}/${what}`)
      list.reload()
      onChanged()
    })
  if (!list.data?.length) return list.error ? <ErrorMessage error={list.error} /> : null
  const viewer = me!.user.id
  const open = list.data.filter((s) => s.status === 'open')
  const done = list.data.filter((s) => s.status !== 'open').slice(0, 10)
  return (
    <div className="stack swap-inbox">
      <ErrorMessage error={action.error} />
      {open.map((s) => (
        <div key={s.id} className="card stack">
          <div className="row">
            <strong className="grow">
              {s.from.userId === viewer ? t('swap.requestTo', { name: s.to.displayName }) : t('swap.requestFrom', { name: s.from.displayName })} · {s.teamName}
            </strong>
            <SwapStatusBadge status={s.status} />
          </div>
          <Items swap={s} viewer={viewer} />
          {s.message ? <p className="muted small">„{s.message}“</p> : null}
          <div className="actions">
            {s.to.userId === viewer ? (
              <>
                <button type="button" className="secondary" disabled={action.busy} onClick={() => act(s.id, 'decline')}>
                  {t('swap.decline')}
                </button>
                <button type="button" disabled={action.busy} onClick={() => act(s.id, 'accept')}>
                  {t('swap.accept')}
                </button>
              </>
            ) : (
              <button type="button" className="secondary" disabled={action.busy} onClick={() => act(s.id, 'withdraw')}>
                {t('swap.withdraw')}
              </button>
            )}
          </div>
        </div>
      ))}
      {done.length ? (
        <details>
          <summary className="muted small">{t('swap.history')}</summary>
          <SwapHistory swaps={done} viewer={viewer} />
        </details>
      ) : null}
    </div>
  )
}

export function SwapHistory({ swaps, viewer }: { swaps: Swap[]; viewer?: string }) {
  const { t, locale } = useI18n()
  return (
    <ul className="plain small swap-history">
      {swaps.map((s) => (
        <li key={s.id}>
          <SwapStatusBadge status={s.status} /> {s.from.displayName} → {s.to.displayName}:{' '}
          {s.items.map((i) => `${i.direction === 'take' ? '↩ ' : ''}${i.shiftName} ${formatDate(i.date, locale, DAY)}`).join(', ')}
          {viewer ? null : <span className="muted"> · {formatDate(s.createdAt.slice(0, 10), locale, DAY)}</span>}
        </li>
      ))}
      {!swaps.length ? <li className="muted">{t('swap.noHistory')}</li> : null}
    </ul>
  )
}

/** Tausch anfragen: eigene Einsätze abgeben, optional Einsätze der anderen Person übernehmen */
export function SwapDialog({ entry, mine, onClose, onSaved }: { entry: MyEntry; mine: MyEntry[]; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n()
  const today = todayIso()
  const key = (e: { shiftId: string; date: string }) => `${e.shiftId}|${e.date}`
  // Weitere eigene Einsätze im selben Team, z. B. für einen ganzen Block
  const from = addDays(entry.date, -7) < today ? today : addDays(entry.date, -7)
  const to = addDays(entry.date, 14)
  const own = mine.filter((e) => e.teamId === entry.teamId && e.date >= from && e.date <= to && e.status === 'assigned')
  const [give, setGive] = useState<Set<string>>(new Set([key(entry)]))
  const [take, setTake] = useState<Set<string>>(new Set())
  const [toUserId, setToUserId] = useState('')
  const [message, setMessage] = useState('')
  const action = useAction()
  const candidates = useLoad(() => get<CoverCandidate[]>(`/v1/teams/${entry.teamId}/swap-candidates?date=${entry.date}`), [entry.teamId, entry.date])
  const theirs = useLoad(
    () => (toUserId ? get<TeamPlan>(`/v1/teams/${entry.teamId}/plan?from=${from}&to=${to}`) : Promise.resolve(undefined)),
    [toUserId, entry.teamId, from, to],
  )
  const theirEntries = (theirs.data?.entries ?? []).filter((e) => e.userId === toUserId && e.date >= today)
  const shiftName = (id: string) => theirs.data?.shifts.find((s) => s.id === id)?.name ?? ''
  const toggle = (set: Set<string>, k: string, update: (s: Set<string>) => void) => {
    const next = new Set(set)
    if (next.has(k)) next.delete(k)
    else next.add(k)
    update(next)
  }
  const parse = (k: string) => {
    const [shiftId, date] = k.split('|')
    return { shiftId: shiftId!, date: date! }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      await post(`/v1/teams/${entry.teamId}/swaps`, { toUserId, give: [...give].map(parse), take: [...take].map(parse), message: message || undefined })
      onSaved()
    })
  }
  return (
    <Dialog title={t('swap.title')} onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <fieldset className="stack">
          <legend>{t('swap.give')}</legend>
          {own.map((e) => (
            <label key={key(e)} className="check">
              <input type="checkbox" checked={give.has(key(e))} onChange={() => toggle(give, key(e), setGive)} />
              <span>
                {formatDate(e.date, locale, DAY)} · {e.shiftName} {timeOf(e.start)}–{timeOf(e.end)}
              </span>
            </label>
          ))}
        </fieldset>
        <Field label={t('swap.to')}>
          <select required value={toUserId} onChange={(e) => (setToUserId(e.target.value), setTake(new Set()))}>
            <option value="">{t('swap.choose')}</option>
            {(candidates.data ?? []).map((c) => (
              <option key={c.userId} value={c.userId}>
                {c.displayName}
              </option>
            ))}
          </select>
        </Field>
        {toUserId ? (
          <fieldset className="stack">
            <legend>{t('swap.take')}</legend>
            <p className="muted small">{t('swap.takeHint')}</p>
            {theirs.loading ? <Loading /> : null}
            {theirEntries.map((e) => (
              <label key={key(e)} className="check">
                <input type="checkbox" checked={take.has(key(e))} onChange={() => toggle(take, key(e), setTake)} />
                <span>
                  {formatDate(e.date, locale, DAY)} · {shiftName(e.shiftId)} {timeOf(e.start)}–{timeOf(e.end)}
                </span>
              </label>
            ))}
            {theirs.data && !theirEntries.length ? <p className="muted small">{t('swap.noTheirs')}</p> : null}
          </fieldset>
        ) : null}
        <Field label={t('swap.message')}>
          <input maxLength={500} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="submit" disabled={action.busy || !give.size || !toUserId}>
            {take.size ? t('swap.sendSwap') : t('swap.sendGive')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Team-Verwaltung: Verlauf aller Tausche im Team */
export function SwapsTab({ teamId }: { teamId: string }) {
  const list = useLoad(() => get<Swap[]>(`/v1/teams/${teamId}/swaps`), [teamId])
  if (!list.data) return list.error ? <ErrorMessage error={list.error} /> : <Loading />
  return <SwapHistory swaps={list.data} />
}

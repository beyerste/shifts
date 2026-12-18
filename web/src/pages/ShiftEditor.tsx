import { useState, type FormEvent } from 'react'
import { del, get, patch, post, put } from '../api'
import { Check, Dialog, ErrorMessage, Field, Loading, Swatch, WeekdayPicker, useAction, useLoad } from '../components'
import { formatDate, todayIso, weekdayNames } from '../dates'
import { localized, useI18n } from '../i18n'
import type { DayTime, Holiday, Member, RotationGroup, Shift, Team } from '../types'

type Draft = Omit<Shift, 'id' | 'breaks'> & { breakMinutes: number }

const NEW_SHIFT: Draft = {
  name: '', color: '#3b6ea5', kind: 'regular', startTime: '08:00', endTime: '16:00', weekdays: 31, dayTimes: [], breakMinutes: 0,
  validFrom: todayIso(), validTo: null, critical: false, onHoliday: 'skip', holidayScope: 'all', holidayKeys: [], holidayWorks: true,
  assignment: 'none', userId: null, rotationGroupId: null, sourceShiftId: null, rotationOffset: 0,
}

function toDraft(s: Shift): Draft {
  const { id: _id, breaks, ...rest } = s
  return { ...rest, breakMinutes: breaks.reduce((sum, b) => sum + b.minutes, 0) }
}

export function ShiftsTab({ team, members }: { team: Team; members: Member[] }) {
  const { t, locale } = useI18n()
  const shifts = useLoad(() => get<Shift[]>(`/v1/teams/${team.id}/shifts`), [team.id])
  const groups = useLoad(() => get<RotationGroup[]>(`/v1/teams/${team.id}/rotation-groups`), [team.id])
  const [editing, setEditing] = useState<{ shift?: Shift; draft: Draft }>()
  const [dragId, setDragId] = useState<string>()
  const [overId, setOverId] = useState<string>()
  const action = useAction()
  const names = weekdayNames(locale)
  const memberName = (id: string | null) => members.find((m) => m.userId === id)?.displayName ?? '?'

  if (!shifts.data || !groups.data) return shifts.error ? <ErrorMessage error={shifts.error} /> : <Loading />
  const regular = shifts.data.filter((s) => s.kind === 'regular')
  const holiday = shifts.data.filter((s) => s.kind === 'holiday')
  const usesHolidayShifts = team.holidayMode === 'holiday_shifts' || team.holidayMode === 'per_shift'

  /** Schicht `id` vor `beforeId` einsortieren (oder ans Ende) und die Reihenfolge speichern */
  const reorder = (items: Shift[], id: string, beforeId: string | null) => {
    const moved = items.find((s) => s.id === id)
    if (!moved || id === beforeId) return
    const rest = items.filter((s) => s.id !== id)
    const at = beforeId ? rest.findIndex((s) => s.id === beforeId) : rest.length
    rest.splice(at < 0 ? rest.length : at, 0, moved)
    const others = shifts.data!.filter((s) => s.kind !== moved.kind)
    const all = moved.kind === 'regular' ? [...rest, ...others] : [...others, ...rest]
    void action.run(async () => {
      shifts.setData(all)
      shifts.setData(await put<Shift[]>(`/v1/teams/${team.id}/shifts/order`, { shiftIds: all.map((s) => s.id) }))
    })
  }
  /** Platz einer Schicht in ihrer Rotation (1 = Versatz 0) */
  const rotationPlace = (s: Shift) => regular.filter((x) => x.assignment === 'rotation' && x.rotationGroupId === s.rotationGroupId).findIndex((x) => x.id === s.id) + 1

  const end = (s: Shift) => {
    const from = todayIso()
    if (!confirm(s.validFrom >= from ? t('shift.deleteConfirm', { name: s.name }) : t('shift.endConfirm', { name: s.name, date: formatDate(from, locale) }))) return
    void action.run(async () => {
      await del(`/v1/shifts/${s.id}?from=${from}`)
      shifts.reload()
    })
  }

  const who = (s: Shift) => {
    switch (s.assignment) {
      case 'fixed':
        return memberName(s.userId)
      case 'rotation':
        return (
          t('shift.byRotation', { name: groups.data!.find((g) => g.id === s.rotationGroupId)?.name ?? '?' }) +
          (s.kind === 'regular' && rotationPlace(s) > 0 ? ` · ${t('shift.rotationPlace', { n: rotationPlace(s) })}` : '')
        )
      case 'shift':
        return t('shift.bySource', { name: shifts.data!.find((x) => x.id === s.sourceShiftId)?.name ?? t('shift.ended') })
      default:
        return t('shift.unassigned')
    }
  }

  const list = (items: Shift[]) => (
    <ul className="plain cards">
      {items.map((s, i) => (
        <li
          key={s.id}
          className={`card row${dragId === s.id ? ' dragging' : ''}${overId === s.id && dragId !== s.id ? ' drop-target' : ''}`}
          draggable
          onDragStart={(e) => {
            setDragId(s.id)
            e.dataTransfer.effectAllowed = 'move'
            e.dataTransfer.setData('text/plain', s.id)
          }}
          onDragOver={(e) => {
            if (!dragId || !items.some((x) => x.id === dragId)) return
            e.preventDefault()
            setOverId(s.id)
          }}
          onDrop={(e) => {
            e.preventDefault()
            if (dragId) {
              const from = items.findIndex((x) => x.id === dragId)
              // Nach unten gezogen: hinter das Ziel, nach oben: davor
              reorder(items, dragId, from < i ? (items[i + 1]?.id ?? null) : s.id)
            }
            setDragId(undefined)
            setOverId(undefined)
          }}
          onDragEnd={() => {
            setDragId(undefined)
            setOverId(undefined)
          }}
        >
          <span className="drag-handle" aria-hidden="true" title={t('shift.dragHint')}>
            ⠿
          </span>
          <Swatch color={s.color} />
          <div className="grow">
            <strong>{s.name}</strong> {s.critical ? <span className="badge critical">{t('shift.critical')}</span> : null}
            <div className="muted small">
              {s.kind === 'regular' && s.dayTimes.length
                ? s.dayTimes.filter((x) => s.weekdays & (1 << x.weekday)).map((x) => `${names[x.weekday]} ${x.startTime}–${x.endTime}`).join(', ')
                : `${s.startTime}–${s.endTime}`}
              {s.kind === 'regular' && !s.dayTimes.length ? ` · ${names.filter((_, i) => s.weekdays & (1 << i)).join(', ')}` : ''}
              {s.kind === 'holiday' && !s.holidayWorks ? ` · ${t('shift.noWork')}` : ''}
              {' · '}
              {who(s)}
              {s.validFrom > todayIso() ? ` · ${t('shift.from', { date: formatDate(s.validFrom, locale) })}` : ''}
              {s.validTo ? ` · ${t('shift.until', { date: formatDate(s.validTo, locale) })}` : ''}
            </div>
          </div>
          <button type="button" className="icon" aria-label={t('common.up')} disabled={i === 0} onClick={() => reorder(items, s.id, items[i - 1]!.id)}>
            ↑
          </button>
          <button type="button" className="icon" aria-label={t('common.down')} disabled={i === items.length - 1} onClick={() => reorder(items, s.id, items[i + 2]?.id ?? null)}>
            ↓
          </button>
          <button type="button" className="link" onClick={() => setEditing({ shift: s, draft: toDraft(s) })}>
            {t('common.edit')}
          </button>
          <button type="button" className="link danger" onClick={() => end(s)}>
            {t('common.remove')}
          </button>
        </li>
      ))}
    </ul>
  )

  return (
    <div className="stack">
      <ErrorMessage error={action.error} />
      <div className="page-head">
        <h2>{t('shift.regular')}</h2>
        <button type="button" onClick={() => setEditing({ draft: { ...NEW_SHIFT } })}>
          {t('shift.add')}
        </button>
      </div>
      {regular.length > 1 ? <p className="muted small">{t('shift.orderHint')}</p> : null}
      {regular.length ? list(regular) : <p className="muted">{t('shift.none')}</p>}
      {usesHolidayShifts ? (
        <>
          <div className="page-head">
            <h2>{t('shift.holiday')}</h2>
            <button type="button" className="secondary" onClick={() => setEditing({ draft: { ...NEW_SHIFT, kind: 'holiday', weekdays: 127, assignment: 'shift', critical: true } })}>
              {t('shift.addHoliday')}
            </button>
          </div>
          <p className="muted small">{t('shift.holidayIntro')}</p>
          {holiday.length ? list(holiday) : <p className="muted">{t('shift.noneHoliday')}</p>}
        </>
      ) : (
        <p className="muted small">{t(`shift.holidayModeNote.${team.holidayMode}`)}</p>
      )}
      {editing ? (
        <ShiftDialog
          team={team}
          members={members}
          groups={groups.data}
          shifts={regular}
          shift={editing.shift}
          initial={editing.draft}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            shifts.reload()
          }}
        />
      ) : null}
    </div>
  )
}

function ShiftDialog(props: { team: Team; members: Member[]; groups: RotationGroup[]; shifts: Shift[]; shift?: Shift; initial: Draft; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n()
  const [d, setD] = useState<Draft>(props.initial)
  const today = todayIso()
  // Änderungen an laufenden Schichten gelten ab einem Stichtag; die Vergangenheit bleibt
  const running = !!props.shift && props.shift.validFrom < today
  const [effectiveFrom, setEffectiveFrom] = useState(today)
  // Nur die Feiertage, die für das Team gelten (Bundesland, eigene freie Tage, ausgeblendete), dieses und nächstes Jahr
  const year = Number(today.slice(0, 4))
  const teamHolidays = useLoad(
    () => Promise.all([year, year + 1].map((y) => get<{ holidays: Holiday[] }>(`/v1/teams/${props.team.id}/holidays?year=${y}`))),
    [props.team.id, year],
  )
  const holidayOptions = (() => {
    const seen = new Map<string, string>()
    for (const list of teamHolidays.data ?? []) for (const h of list.holidays) if (!seen.has(h.key)) seen.set(h.key, localized(h.name, locale))
    // Schon gewählte Feiertage, die nicht mehr gelten, bleiben sichtbar, damit man sie abwählen kann
    for (const k of d.holidayKeys) if (!seen.has(k)) seen.set(k, k)
    return [...seen].map(([key, name]) => ({ key, name }))
  })()
  const action = useAction()
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((x) => ({ ...x, [key]: value }))
  const holiday = d.kind === 'holiday'
  const names = weekdayNames(locale)
  const perDay = !holiday && d.dayTimes.length > 0
  const selectedDays = [0, 1, 2, 3, 4, 5, 6].filter((i) => d.weekdays & (1 << i))
  const timesOf = (weekday: number): DayTime => d.dayTimes.find((x) => x.weekday === weekday) ?? { weekday, startTime: d.startTime, endTime: d.endTime }
  const setDay = (weekday: number, key: 'startTime' | 'endTime', value: string) =>
    set('dayTimes', [...d.dayTimes.filter((x) => x.weekday !== weekday), { ...timesOf(weekday), [key]: value }].sort((a, b) => a.weekday - b.weekday))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const { breakMinutes, validFrom, kind, ...rest } = d
    // Zeiten pro Wochentag: für jeden gewählten Tag ein Eintrag; Standardzeit = erster Tag (für die Sortierung)
    const days = perDay ? selectedDays.map(timesOf) : []
    const body = {
      ...rest,
      dayTimes: days,
      ...(days.length ? { startTime: days[0]!.startTime, endTime: days[0]!.endTime } : {}),
      breaks: breakMinutes > 0 ? [{ minutes: breakMinutes }] : [],
      // An Feiertagen wird nicht gearbeitet: keine übernehmende Schicht nötig
      ...(kind === 'holiday' && !d.holidayWorks ? { assignment: 'none' as const, critical: false, userId: null, rotationGroupId: null, sourceShiftId: null } : {}),
      ...(props.shift ? (running ? { effectiveFrom } : { validFrom }) : { kind, validFrom }),
    }
    // Nur das Ablaufdatum geändert: direkt an der Fassung, ohne neue Fassung ab Stichtag
    const onlyEnd = !!props.shift && JSON.stringify({ ...d, validTo: null }) === JSON.stringify({ ...props.initial, validTo: null })
    void action.run(async () => {
      if (props.shift && onlyEnd) await patch(`/v1/shifts/${props.shift.id}`, { validTo: d.validTo })
      else if (props.shift) await patch(`/v1/shifts/${props.shift.id}`, body)
      else await post(`/v1/teams/${props.team.id}/shifts`, body)
      props.onSaved()
    })
  }

  return (
    <Dialog title={props.shift ? t('shift.edit') : holiday ? t('shift.addHoliday') : t('shift.add')} onClose={props.onClose}>
      <form className="stack" onSubmit={submit}>
        <div className="inline">
          <Field label={t('common.name')}>
            <input required maxLength={100} value={d.name} onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label={t('common.color')}>
            <input type="color" value={d.color} onChange={(e) => set('color', e.target.value)} />
          </Field>
        </div>
        {holiday ? <Check label={t('shift.holidayWorks')} checked={d.holidayWorks} onChange={(v) => set('holidayWorks', v)} /> : null}
        {!holiday || d.holidayWorks ? (
          <>
            <div className="inline">
              {perDay ? null : (
                <>
                  <Field label={t('shift.start')}>
                    <input type="time" required value={d.startTime} onChange={(e) => set('startTime', e.target.value)} />
                  </Field>
                  <Field label={t('shift.end')} hint={d.endTime <= d.startTime ? t('shift.overnight') : undefined}>
                    <input type="time" required value={d.endTime} onChange={(e) => set('endTime', e.target.value)} />
                  </Field>
                </>
              )}
              <Field label={t('shift.breakMinutes')}>
                <input type="number" min={0} max={240} value={d.breakMinutes} onChange={(e) => set('breakMinutes', Number(e.target.value))} />
              </Field>
            </div>
            {!holiday ? (
              <Field label={t('shift.weekdays')}>
                <WeekdayPicker value={d.weekdays} onChange={(v) => set('weekdays', v)} />
              </Field>
            ) : null}
            {!holiday ? <Check label={t('shift.perDay')} checked={perDay} onChange={(on) => set('dayTimes', on ? selectedDays.map(timesOf) : [])} /> : null}
            {perDay ? (
              <table className="list day-times">
                <thead>
                  <tr>
                    <th>{t('shift.weekday')}</th>
                    <th>{t('shift.start')}</th>
                    <th>{t('shift.end')}</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedDays.map((i) => {
                    const x = timesOf(i)
                    return (
                      <tr key={i}>
                        <td>{names[i]}</td>
                        <td>
                          <input type="time" required aria-label={`${names[i]} ${t('shift.start')}`} value={x.startTime} onChange={(e) => setDay(i, 'startTime', e.target.value)} />
                        </td>
                        <td>
                          <input type="time" required aria-label={`${names[i]} ${t('shift.end')}`} value={x.endTime} onChange={(e) => setDay(i, 'endTime', e.target.value)} />
                          {x.endTime <= x.startTime ? <span className="muted small"> {t('shift.overnight')}</span> : null}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : null}
            <Check label={t('shift.criticalLabel')} checked={d.critical} onChange={(v) => set('critical', v)} />
            {!holiday && props.team.holidayMode === 'per_shift' ? (
              <Check label={t('shift.runsOnHolidays')} checked={d.onHoliday === 'run'} onChange={(v) => set('onHoliday', v ? 'run' : 'skip')} />
            ) : null}
            <fieldset className="stack">
              <legend>{t('shift.assignment')}</legend>
              {(holiday ? (['shift', 'rotation', 'fixed', 'none'] as const) : (['fixed', 'rotation', 'shift', 'none'] as const)).map((a) => (
                <label key={a} className="radio">
                  <input type="radio" name="assignment" checked={d.assignment === a} onChange={() => set('assignment', a)} />
                  <span>{t(!holiday && a === 'shift' ? 'assignment.shared' : `assignment.${a}`)}</span>
                </label>
              ))}
            </fieldset>
            {d.assignment === 'fixed' ? (
              <Field label={t('plan.person')}>
                <select required value={d.userId ?? ''} onChange={(e) => set('userId', e.target.value || null)}>
                  <option value="">{t('common.choose')}</option>
                  {props.members.map((m) => (
                    <option key={m.userId} value={m.userId}>
                      {m.displayName}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
            {d.assignment === 'rotation' ? (
              <div className="inline">
                <Field label={t('rotation.group')} hint={props.groups.length ? t('shift.rotationOrderHint') : t('rotation.noneYet')}>
                  <select required value={d.rotationGroupId ?? ''} onChange={(e) => set('rotationGroupId', e.target.value || null)}>
                    <option value="">{t('common.choose')}</option>
                    {props.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            ) : null}
            {d.assignment === 'shift' ? (
              <Field label={t('shift.source')} hint={t(holiday ? 'shift.sourceHint' : 'shift.sharedHint')}>
                <select required value={d.sourceShiftId ?? ''} onChange={(e) => set('sourceShiftId', e.target.value || null)}>
                  <option value="">{t('common.choose')}</option>
                  {props.shifts.filter((s) => s.id !== props.shift?.id).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </>
        ) : null}
        {holiday ? (
          <fieldset className="stack">
            <legend>{t('shift.holidayScope')}</legend>
            <label className="radio">
              <input type="radio" name="scope" checked={d.holidayScope === 'all'} onChange={() => set('holidayScope', 'all')} />
              <span>{t('shift.scope.all')}</span>
            </label>
            <label className="radio">
              <input type="radio" name="scope" checked={d.holidayScope === 'selected'} onChange={() => set('holidayScope', 'selected')} />
              <span>{t('shift.scope.selected')}</span>
            </label>
            {d.holidayScope === 'selected' ? (
              <div className="check-grid">
                {holidayOptions.map((h) => (
                  <Check
                    key={h.key}
                    label={h.name}
                    checked={d.holidayKeys.includes(h.key)}
                    onChange={(v) => set('holidayKeys', v ? [...d.holidayKeys, h.key] : d.holidayKeys.filter((k) => k !== h.key))}
                  />
                ))}
              </div>
            ) : null}
          </fieldset>
        ) : null}
        {running ? (
          <Field label={t('shift.effectiveFrom')} hint={t('shift.effectiveFromHint')}>
            <input type="date" required min={today} value={effectiveFrom} onChange={(e) => setEffectiveFrom(e.target.value)} />
          </Field>
        ) : (
          <Field label={t('shift.validFrom')}>
            <input type="date" required value={d.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
          </Field>
        )}
        <Field label={t('shift.validTo')} hint={t('shift.validToHint')}>
          <input type="date" min={running ? effectiveFrom : d.validFrom} value={d.validTo ?? ''} onChange={(e) => set('validTo', e.target.value || null)} />
        </Field>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={props.onClose}>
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

export function RotationsTab({ team, members }: { team: Team; members: Member[] }) {
  const { t, locale } = useI18n()
  const groups = useLoad(() => get<RotationGroup[]>(`/v1/teams/${team.id}/rotation-groups`), [team.id])
  const [editing, setEditing] = useState<{ group?: RotationGroup }>()
  const action = useAction()
  const name = (id: string) => members.find((m) => m.userId === id)?.displayName ?? t('member.former')

  if (!groups.data) return groups.error ? <ErrorMessage error={groups.error} /> : <Loading />
  const remove = (g: RotationGroup) => {
    if (!confirm(t('rotation.deleteConfirm', { name: g.name }))) return
    void action.run(async () => {
      await del(`/v1/rotation-groups/${g.id}`)
      groups.reload()
    })
  }
  const removeSegment = (g: RotationGroup, validFrom: string) =>
    void action.run(async () => {
      await del(`/v1/rotation-groups/${g.id}/members/${validFrom}`)
      groups.reload()
    })

  return (
    <div className="stack">
      <div className="page-head">
        <p className="muted">{t('rotation.intro')}</p>
        <button type="button" onClick={() => setEditing({})}>
          {t('rotation.add')}
        </button>
      </div>
      <ErrorMessage error={action.error} />
      {groups.data.length === 0 ? <p className="muted">{t('rotation.none')}</p> : null}
      <ul className="plain cards">
        {groups.data.map((g) => (
          <li key={g.id} className="card stack">
            <div className="row">
              <strong className="grow">{g.name}</strong>
              <button type="button" className="link" onClick={() => setEditing({ group: g })}>
                {t('rotation.changeOrder')}
              </button>
              <button type="button" className="link danger" onClick={() => remove(g)}>
                {t('common.remove')}
              </button>
            </div>
            <span className="muted small">
              {g.unit === 'week'
                ? t('rotation.every.week', { n: g.length, day: weekdayNames(locale, 'long')[g.changeWeekday] ?? '' })
                : t(`rotation.every.${g.unit}`, { n: g.length })}
              {g.direction === 'backward' ? ` · ${t('rotation.direction.backward')}` : ''}
              {' · '}
              {t('rotation.since', { date: formatDate(g.startDate, locale) })}
            </span>
            <ol className="segments">
              {g.segments.map((s) => (
                <li key={s.validFrom}>
                  <span className="muted small">{t('rotation.from', { date: formatDate(s.validFrom, locale) })}: </span>
                  {s.userIds.map(name).join(' → ')}
                  {s.validFrom !== g.startDate ? (
                    <button type="button" className="link danger small" onClick={() => removeSegment(g, s.validFrom)}>
                      {t('common.remove')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ul>
      {editing ? (
        <RotationDialog
          team={team}
          members={members}
          group={editing.group}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            groups.reload()
          }}
        />
      ) : null}
    </div>
  )
}

function RotationDialog(props: { team: Team; members: Member[]; group?: RotationGroup; onClose: () => void; onSaved: () => void }) {
  const { t, locale } = useI18n()
  const g = props.group
  const scheduled = props.members.filter((m) => m.scheduled)
  const [name, setName] = useState(g?.name ?? '')
  const [unit, setUnit] = useState<RotationGroup['unit']>(g?.unit ?? 'week')
  const [length, setLength] = useState(g?.length ?? 1)
  const [changeWeekday, setChangeWeekday] = useState(g?.changeWeekday ?? 0)
  const [direction, setDirection] = useState<RotationGroup['direction']>(g?.direction ?? 'forward')
  const [date, setDate] = useState(todayIso())
  const [order, setOrder] = useState<string[]>(g ? g.segments[g.segments.length - 1]!.userIds.filter((id) => props.members.some((m) => m.userId === id)) : scheduled.map((m) => m.userId))
  const action = useAction()
  const name_ = (id: string) => props.members.find((m) => m.userId === id)?.displayName ?? '?'
  const move = (i: number, dir: number) => {
    const next = [...order]
    const [x] = next.splice(i, 1)
    next.splice(i + dir, 0, x!)
    setOrder(next)
  }
  const [dragIndex, setDragIndex] = useState<number>()
  const [overIndex, setOverIndex] = useState<number>()
  /** Gezogene Person an die Stelle `to` setzen */
  const dropAt = (to: number) => {
    if (dragIndex === undefined || dragIndex === to) return
    const next = [...order]
    const [x] = next.splice(dragIndex, 1)
    next.splice(to, 0, x!)
    setOrder(next)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void action.run(async () => {
      if (g) {
        if (name !== g.name || direction !== g.direction) await patch(`/v1/rotation-groups/${g.id}`, { name, direction })
        await put(`/v1/rotation-groups/${g.id}/members`, { validFrom: date < g.startDate ? g.startDate : date, userIds: order })
      } else {
        await post(`/v1/teams/${props.team.id}/rotation-groups`, { name, unit, length, ...(unit === 'week' ? { changeWeekday } : {}), direction, startDate: date, userIds: order })
      }
      props.onSaved()
    })
  }
  const missing = props.members.filter((m) => !order.includes(m.userId))
  return (
    <Dialog title={g ? g.name : t('rotation.add')} onClose={props.onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={t('common.name')}>
          <input required maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        {!g ? (
          <div className="inline">
            <Field label={t('rotation.unit')}>
              <select value={unit} onChange={(e) => setUnit(e.target.value as RotationGroup['unit'])}>
                {(['day', 'week', 'holiday'] as const).map((u) => (
                  <option key={u} value={u}>
                    {t(`rotation.unit.${u}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('rotation.length')}>
              <input type="number" min={1} max={52} value={length} onChange={(e) => setLength(Number(e.target.value))} />
            </Field>
            {unit === 'week' ? (
              <Field label={t('rotation.changeWeekday')} hint={t('rotation.changeWeekdayHint')}>
                <select value={changeWeekday} onChange={(e) => setChangeWeekday(Number(e.target.value))}>
                  {weekdayNames(locale, 'long').map((day, i) => (
                    <option key={i} value={i}>
                      {day}
                    </option>
                  ))}
                </select>
              </Field>
            ) : null}
          </div>
        ) : null}
        {unit === 'week' ? <p className="muted small">{t('rotation.weekExplain', { day: weekdayNames(locale, 'long')[changeWeekday] ?? '', n: length })}</p> : unit === 'day' ? <p className="muted small">{t('rotation.dayExplain', { n: length })}</p> : <p className="muted small">{t('rotation.holidayExplain', { n: length })}</p>}
        <Field label={t('rotation.direction')} hint={t(g ? 'rotation.directionHintEdit' : 'rotation.directionHint')}>
          <select value={direction} onChange={(e) => setDirection(e.target.value as RotationGroup['direction'])}>
            <option value="forward">{t('rotation.direction.forward')}</option>
            <option value="backward">{t('rotation.direction.backward')}</option>
          </select>
        </Field>
        <Field label={g ? t('rotation.validFrom') : t('rotation.startDate')} hint={g ? t('rotation.validFromHint') : t('rotation.startHint')}>
          <input type="date" required value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <div className="field">
          <span className="field-label">{t('rotation.order')}</span>
          <ol className="order">
            {order.map((id, i) => (
              <li
                key={id}
                className={`row${dragIndex === i ? ' dragging' : ''}${overIndex === i && dragIndex !== i ? ' drop-target' : ''}`}
                draggable
                onDragStart={(e) => {
                  setDragIndex(i)
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('text/plain', id)
                }}
                onDragOver={(e) => {
                  if (dragIndex === undefined) return
                  e.preventDefault()
                  setOverIndex(i)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  dropAt(i)
                  setDragIndex(undefined)
                  setOverIndex(undefined)
                }}
                onDragEnd={() => {
                  setDragIndex(undefined)
                  setOverIndex(undefined)
                }}
              >
                <span className="drag-handle" aria-hidden="true" title={t('shift.dragHint')}>
                  ⠿
                </span>
                <span className="grow">{name_(id)}</span>
                <button type="button" className="icon" aria-label={t('common.up')} disabled={i === 0} onClick={() => move(i, -1)}>
                  ↑
                </button>
                <button type="button" className="icon" aria-label={t('common.down')} disabled={i === order.length - 1} onClick={() => move(i, 1)}>
                  ↓
                </button>
                <button type="button" className="icon" aria-label={t('common.remove')} onClick={() => setOrder(order.filter((x) => x !== id))}>
                  ×
                </button>
              </li>
            ))}
          </ol>
          {missing.length ? (
            <select value="" onChange={(e) => e.target.value && setOrder([...order, e.target.value])} aria-label={t('rotation.addPerson')}>
              <option value="">{t('rotation.addPerson')}</option>
              {missing.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {m.displayName}
                </option>
              ))}
            </select>
          ) : null}
        </div>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={action.busy || order.length === 0}>
            {t('common.save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

import { useState, type FormEvent } from 'react'
import { del, get, patch, post, put } from '../api'
import { Check, Dialog, ErrorMessage, Field, Loading, WeekdayPicker, useAction, useLoad } from '../components'
import { formatDate, todayIso, weekdayNames } from '../dates'
import { useI18n } from '../i18n'
import type { Member, PlannedTask, RotationGroup, Shift, Task, Team } from '../types'

type Draft = Omit<Task, 'id'>

const NEW_TASK: Draft = {
  name: '', description: null, weekdays: 31, validFrom: todayIso(), validTo: null, onHoliday: 'skip', requiresConfirmation: false,
  target: 'rotation', shiftId: null, rotationGroupId: null, shiftIds: [], startTime: null, endTime: null,
}

/** „09:00–09:30“ oder leer, wenn die Aufgabe keine Zeiten hat */
export function taskTimes(x: { startTime: string | null; endTime: string | null }): string {
  return x.startTime && x.endTime ? `${x.startTime}–${x.endTime}` : ''
}

/** Abhaken bzw. Haken entfernen */
export async function setTaskDone(task: Pick<PlannedTask, 'taskId' | 'date'>, done: boolean): Promise<void> {
  if (done) await put(`/v1/tasks/${task.taskId}/completions/${task.date}`, {})
  else await del(`/v1/tasks/${task.taskId}/completions/${task.date}`)
}

/** Haken für eine geplante Aufgabe: nur bei Aufgaben mit Bestätigung und nicht in der Zukunft */
export function TaskCheck({ task, onChanged, label }: { task: PlannedTask; onChanged: () => void; label: string }) {
  const { t } = useI18n()
  const action = useAction()
  const [done, setDone] = useState(task.done)
  if (!task.requiresConfirmation) return <span className="task-label">{label}</span>
  const future = task.date > todayIso()
  return (
    <span className="task-check">
      <Check
        label={label}
        checked={done}
        disabled={future || action.busy}
        onChange={(v) => {
          setDone(v)
          void action.run(async () => {
            await setTaskDone(task, v)
            onChanged()
          }).then((ok) => {
            if (!ok) setDone(!v)
          })
        }}
      />
      {future ? <span className="muted small"> {t('task.later')}</span> : null}
    </span>
  )
}

export function TasksTab({ team, members }: { team: Team; members: Member[] }) {
  const { t, locale } = useI18n()
  const tasks = useLoad(() => get<Task[]>(`/v1/teams/${team.id}/tasks`), [team.id])
  const shifts = useLoad(() => get<Shift[]>(`/v1/teams/${team.id}/shifts`), [team.id])
  const groups = useLoad(() => get<RotationGroup[]>(`/v1/teams/${team.id}/rotation-groups`), [team.id])
  const open = useLoad(() => get<PlannedTask[]>(`/v1/teams/${team.id}/tasks/unconfirmed?days=14`), [team.id])
  const [editing, setEditing] = useState<{ task?: Task; draft: Draft }>()
  const [dragId, setDragId] = useState<string>()
  const [overId, setOverId] = useState<string>()
  const action = useAction()
  const names = weekdayNames(locale)
  const memberName = (id: string | null) => (id ? members.find((m) => m.userId === id)?.displayName ?? '?' : t('task.open'))

  if (!tasks.data || !shifts.data || !groups.data) return tasks.error ? <ErrorMessage error={tasks.error} /> : <Loading />
  const regular = shifts.data.filter((s) => s.kind === 'regular')
  const shiftName = (id: string | null) => shifts.data!.find((s) => s.id === id)?.name ?? t('shift.ended')

  const target = (x: Task) => {
    if (x.target === 'shift') return t('task.byShift', { name: shiftName(x.shiftId) })
    if (x.target === 'rotation') return t('task.byRotation', { name: groups.data!.find((g) => g.id === x.rotationGroupId)?.name ?? '?' })
    return t('task.byShiftOrder', { names: x.shiftIds.map(shiftName).join(' → ') })
  }

  /** Aufgabe `id` vor `beforeId` einsortieren (oder ans Ende) und die Reihenfolge speichern */
  const reorder = (id: string, beforeId: string | null) => {
    const items = tasks.data!
    const moved = items.find((x) => x.id === id)
    if (!moved || id === beforeId) return
    const rest = items.filter((x) => x.id !== id)
    const at = beforeId ? rest.findIndex((x) => x.id === beforeId) : rest.length
    rest.splice(at < 0 ? rest.length : at, 0, moved)
    void action.run(async () => {
      tasks.setData(rest)
      tasks.setData(await put<Task[]>(`/v1/teams/${team.id}/tasks/order`, { taskIds: rest.map((x) => x.id) }))
    })
  }

  const remove = (x: Task) => {
    const from = todayIso()
    if (!confirm(x.validFrom >= from ? t('task.deleteConfirm', { name: x.name }) : t('task.endConfirm', { name: x.name, date: formatDate(from, locale) }))) return
    void action.run(async () => {
      await del(`/v1/tasks/${x.id}?from=${from}`)
      tasks.reload()
    })
  }

  return (
    <div className="stack">
      <ErrorMessage error={action.error} />
      {open.data?.length ? (
        <div className="card stack">
          <h2>{t('task.unconfirmed')}</h2>
          <p className="muted small">{t('task.unconfirmedHint')}</p>
          <ul className="plain">
            {open.data.map((x) => (
              <li key={x.taskId + x.date} className="row">
                <TaskCheck task={x} label={`${formatDate(x.date, locale)} · ${x.name} · ${memberName(x.userId)}`} onChanged={open.reload} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="page-head">
        <h2>{t('task.title')}</h2>
        <button type="button" onClick={() => setEditing({ draft: { ...NEW_TASK } })}>
          {t('task.add')}
        </button>
      </div>
      <p className="muted small">{t('task.intro')}</p>
      {tasks.data.length > 1 ? <p className="muted small">{t('task.orderHint')}</p> : null}
      {tasks.data.length ? (
        <ul className="plain cards">
          {tasks.data.map((x, i) => (
            <li
              key={x.id}
              className={`card row${dragId === x.id ? ' dragging' : ''}${overId === x.id && dragId !== x.id ? ' drop-target' : ''}`}
              draggable
              onDragStart={(e) => {
                setDragId(x.id)
                e.dataTransfer.effectAllowed = 'move'
                e.dataTransfer.setData('text/plain', x.id)
              }}
              onDragOver={(e) => {
                if (!dragId) return
                e.preventDefault()
                setOverId(x.id)
              }}
              onDrop={(e) => {
                e.preventDefault()
                if (dragId) {
                  const from = tasks.data!.findIndex((y) => y.id === dragId)
                  // Nach unten gezogen: hinter das Ziel, nach oben: davor
                  reorder(dragId, from < i ? (tasks.data![i + 1]?.id ?? null) : x.id)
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
              <div className="grow">
                <strong>{x.name}</strong> {x.requiresConfirmation ? <span className="badge">{t('task.confirmBadge')}</span> : null}
                <div className="muted small">
                  {names.filter((_, i) => x.weekdays & (1 << i)).join(', ')}
                  {' · '}
                  {target(x)}
                  {taskTimes(x) ? ` · ${taskTimes(x)}` : ''}
                  {x.validFrom > todayIso() ? ` · ${t('shift.from', { date: formatDate(x.validFrom, locale) })}` : ''}
                  {x.validTo ? ` · ${t('shift.until', { date: formatDate(x.validTo, locale) })}` : ''}
                </div>
                {x.description ? <div className="small">{x.description}</div> : null}
              </div>
              <button type="button" className="icon" aria-label={t('common.up')} disabled={i === 0} onClick={() => reorder(x.id, tasks.data![i - 1]!.id)}>
                ↑
              </button>
              <button type="button" className="icon" aria-label={t('common.down')} disabled={i === tasks.data!.length - 1} onClick={() => reorder(x.id, tasks.data![i + 2]?.id ?? null)}>
                ↓
              </button>
              <button type="button" className="link" onClick={() => setEditing({ task: x, draft: { ...x } })}>
                {t('common.edit')}
              </button>
              <button type="button" className="link danger" onClick={() => remove(x)}>
                {t('common.remove')}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">{t('task.none')}</p>
      )}
      {editing ? (
        <TaskDialog
          team={team}
          shifts={regular}
          groups={groups.data}
          task={editing.task}
          initial={editing.draft}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined)
            tasks.reload()
            open.reload()
          }}
        />
      ) : null}
    </div>
  )
}

function TaskDialog(props: { team: Team; shifts: Shift[]; groups: RotationGroup[]; task?: Task; initial: Draft; onClose: () => void; onSaved: () => void }) {
  const { t } = useI18n()
  const [d, setD] = useState<Draft>(props.initial)
  const action = useAction()
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setD((x) => ({ ...x, [key]: value }))

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const timed = !!(d.startTime && d.endTime)
    const body = { ...d, description: d.description?.trim() || null, startTime: timed ? d.startTime : null, endTime: timed ? d.endTime : null }
    void action.run(async () => {
      if (props.task) await patch(`/v1/tasks/${props.task.id}`, body)
      else await post(`/v1/teams/${props.team.id}/tasks`, body)
      props.onSaved()
    })
  }

  return (
    <Dialog title={props.task ? t('task.edit') : t('task.add')} onClose={props.onClose}>
      <form className="stack" onSubmit={submit}>
        <Field label={t('common.name')}>
          <input required maxLength={100} value={d.name} onChange={(e) => set('name', e.target.value)} />
        </Field>
        <Field label={t('task.description')}>
          <textarea maxLength={1000} rows={2} value={d.description ?? ''} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <Field label={t('shift.weekdays')}>
          <WeekdayPicker value={d.weekdays} onChange={(v) => set('weekdays', v)} />
        </Field>
        <fieldset className="stack">
          <legend>{t('task.target')}</legend>
          {(['rotation', 'shift', 'shift_rotation'] as const).map((x) => (
            <label key={x} className="radio">
              <input type="radio" name="target" checked={d.target === x} onChange={() => set('target', x)} />
              <span>{t(`task.targetOption.${x}`)}</span>
            </label>
          ))}
        </fieldset>
        {d.target === 'rotation' ? (
          <Field label={t('rotation.group')} hint={props.groups.length ? t('task.rotationHint') : t('rotation.noneYet')}>
            <select required value={d.rotationGroupId ?? ''} onChange={(e) => set('rotationGroupId', e.target.value || null)}>
              <option value="">{t('common.choose')}</option>
              {props.groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {d.target === 'shift' ? (
          <Field label={t('plan.shift')} hint={t('task.shiftHint')}>
            <select required value={d.shiftId ?? ''} onChange={(e) => set('shiftId', e.target.value || null)}>
              <option value="">{t('common.choose')}</option>
              {props.shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        {d.target === 'shift_rotation' ? (
          <div className="stack">
            <p className="muted small">{t('task.orderHint')}</p>
            {d.shiftIds.length ? (
              <ol className="order-list">
                {d.shiftIds.map((id, i) => (
                  <li key={`${id}-${i}`}>
                    {props.shifts.find((s) => s.id === id)?.name ?? '?'}{' '}
                    <button type="button" className="link danger small" onClick={() => set('shiftIds', d.shiftIds.filter((_, j) => j !== i))}>
                      {t('common.remove')}
                    </button>
                  </li>
                ))}
              </ol>
            ) : null}
            <Field label={t('task.addToOrder')}>
              <select value="" onChange={(e) => e.target.value && set('shiftIds', [...d.shiftIds, e.target.value])}>
                <option value="">{t('common.choose')}</option>
                {props.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        ) : null}
        <div className="row">
          <Field label={t('task.startTime')}>
            <input type="time" required={!!d.endTime} value={d.startTime ?? ''} onChange={(e) => set('startTime', e.target.value || null)} />
          </Field>
          <Field label={t('task.endTime')} hint={d.startTime && d.endTime && d.endTime <= d.startTime ? t('shift.overnight') : undefined}>
            <input type="time" required={!!d.startTime} value={d.endTime ?? ''} onChange={(e) => set('endTime', e.target.value || null)} />
          </Field>
        </div>
        <p className="muted small">{t('task.timesHint')}</p>
        <Check label={t('task.requiresConfirmation')} checked={d.requiresConfirmation} onChange={(v) => set('requiresConfirmation', v)} />
        <Check label={t('task.runsOnHolidays')} checked={d.onHoliday === 'run'} onChange={(v) => set('onHoliday', v ? 'run' : 'skip')} />
        <Field label={t('shift.validFrom')}>
          <input type="date" required value={d.validFrom} onChange={(e) => set('validFrom', e.target.value)} />
        </Field>
        <Field label={t('shift.validTo')} hint={t('task.validToHint')}>
          <input type="date" min={d.validFrom} value={d.validTo ?? ''} onChange={(e) => set('validTo', e.target.value || null)} />
        </Field>
        <ErrorMessage error={action.error} />
        <div className="actions">
          <button type="button" className="secondary" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" disabled={action.busy || (d.target === 'shift_rotation' && !d.shiftIds.length)}>
            {t('common.save')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

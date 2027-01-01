import { useEffect, useRef, useState } from 'react'
import { get, post, put } from '../api'
import { ErrorMessage, Loading, useAction, useLoad } from '../components'
import { useI18n } from '../i18n'
import { useApp } from '../state'
import type { UpdateRun, UpdateState } from '../types'

const CHANGED = 'shifts:update-state'
const isActive = (run: UpdateRun) => run.status === 'waiting' || run.status === 'running'

/** Gibt es eine neue Version? Nur für System-Admins; der Server prüft alle 6 Stunden, hier reicht stündlich. */
export function useUpdateAvailable(enabled: boolean): boolean {
  const [available, setAvailable] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let alive = true
    const load = () => void get<UpdateState>('/v1/system/update').then((s) => alive && setAvailable(s.available), () => undefined)
    // Die Seite „Update“ meldet, was sie gerade geladen hat
    const changed = (e: Event) => setAvailable((e as CustomEvent<boolean>).detail)
    load()
    const id = setInterval(load, 3600_000)
    window.addEventListener(CHANGED, changed)
    return () => {
      alive = false
      clearInterval(id)
      window.removeEventListener(CHANGED, changed)
    }
  }, [enabled])
  return enabled && available
}

/** System-Admins: neue Version ansehen, Quelle wählen und das Update auf dem Server starten */
export function UpdatePage() {
  const { t } = useI18n()
  const { me } = useApp()
  if (!me?.user.systemAdmin) return <p className="error">{t('error.forbidden')}</p>
  return <Update />
}

function Update() {
  const { t, locale } = useI18n()
  const load = useLoad(() => get<UpdateState>('/v1/system/update'), [])
  const action = useAction()
  const s = load.data
  const { setData, reload } = load
  const available = s?.available
  const checking = s?.checking
  useEffect(() => {
    if (available !== undefined) window.dispatchEvent(new CustomEvent(CHANGED, { detail: available }))
  }, [available])
  // Kurz nach dem Start des Servers läuft die erste Prüfung noch
  useEffect(() => {
    if (!checking) return
    const id = setInterval(reload, 2000)
    return () => clearInterval(id)
  }, [checking, reload])

  if (!s) return load.error ? <ErrorMessage error={load.error} /> : <Loading />
  const when = (iso: string) => new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  const day = (iso: string) => new Intl.DateTimeFormat(locale === 'en' ? 'en-GB' : 'de-DE', { dateStyle: 'medium' }).format(new Date(iso))
  const start = () =>
    void action.run(async () => {
      const run = await post<UpdateRun>('/v1/system/update/start')
      setData({ ...s, run })
    })

  if (isActive(s.run)) {
    return (
      <section className="stack narrow-content">
        <h1>{t('update.title')}</h1>
        <RunningUpdate initial={s.run} />
      </section>
    )
  }

  const r = s.result
  const release = r?.release ?? ''
  const pending = !!r && (r.changes.length > 0 || r.internal > 0)
  const features = r?.changes.filter((c) => c.kind === 'feature') ?? []
  const fixes = r?.changes.filter((c) => c.kind === 'fix') ?? []
  const unreleased = !!r && s.source === 'version' && !r.release
  const headline = !r
    ? t(s.checking ? 'update.checking' : 'update.unchecked')
    : s.available
      ? release ? t('update.availableRelease', { release }) : t('update.available')
      : t(unreleased ? 'update.noRelease' : 'update.current')
  const manual = (
    <>
      <p className="small">{t('update.manualHint')}</p>
      <pre className="command">sudo shifts-deploy</pre>
    </>
  )

  return (
    <section className="stack narrow-content">
      <h1>{t('update.title')}</h1>
      {s.error ? <p className="notice warn">{t('update.checkFailed', { reason: t(`update.error.${s.error}`) })}</p> : null}
      <LastRun run={s.run} when={when} />

      <div className="card stack update-card">
        <h2>{headline}</h2>
        <p>
          {t('update.installed', { version: s.version })}
          {s.commit ? (
            <>
              {' ('}
              {s.commitUrl ? (
                <a href={s.commitUrl} target="_blank" rel="noopener noreferrer">
                  {s.commit.slice(0, 7)}
                </a>
              ) : (
                s.commit.slice(0, 7)
              )}
              )
            </>
          ) : null}
          <span className="muted small block">{s.checkedAt ? t('update.checkedAt', { time: when(s.checkedAt) }) : t('update.neverChecked')}</span>
        </p>
        {r?.newer ? <p>{release ? t('update.newerRelease', { release }) : t('update.newerBranch', { branch: s.branch })}</p> : null}
        {unreleased ? <p>{t('update.noReleaseHint')}</p> : null}
        {r && pending && !s.available ? <p>{t('update.onlyInternal')}</p> : null}
        {pending || s.run.status === 'failed' ? (
          s.canInstall ? (
            <>
              <div className="row">
                <button type="button" disabled={action.busy} onClick={start}>
                  {t('update.start')}
                </button>
                <span className="muted small grow">{t('update.startHint')}</span>
              </div>
              <details>
                <summary>{t('update.manual')}</summary>
                {manual}
              </details>
            </>
          ) : (
            <>
              <p className="notice">{t('update.noService')}</p>
              {manual}
            </>
          )
        ) : null}
        <ErrorMessage error={action.error} />
      </div>

      {r && s.available ? (
        <div className="card stack update-card">
          <h2>{t('update.changes')}</h2>
          <Changes title={t('update.features')} items={features} day={day} />
          <Changes title={t('update.fixes')} items={fixes} day={day} />
          {r.internal ? <p className="muted small">{t('update.internal', { count: r.internal })}</p> : null}
        </div>
      ) : null}

      <SourceForm state={s} onState={setData} />
    </section>
  )
}

function Changes({ title, items, day }: { title: string; items: NonNullable<UpdateState['result']>['changes']; day: (iso: string) => string }) {
  if (!items.length) return null
  return (
    <div>
      <h3>{title}</h3>
      <ul className="update-changes">
        {items.map((c) => (
          <li key={c.url}>
            <a href={c.url} target="_blank" rel="noopener noreferrer">
              {c.text}
            </a>{' '}
            <span className="muted small nowrap">{day(c.date)}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function SourceForm({ state, onState }: { state: UpdateState; onState: (s: UpdateState) => void }) {
  const { t } = useI18n()
  const action = useAction()
  const choose = (source: UpdateState['source']) => void action.run(async () => onState(await put<UpdateState>('/v1/system/update/source', { source })))
  const option = (source: UpdateState['source'], label: string, hint: string) => (
    <label className="radio">
      <input type="radio" name="update-source" checked={state.source === source} disabled={action.busy} onChange={() => choose(source)} />
      <span>
        {label} <span className="muted small block">{hint}</span>
      </span>
    </label>
  )
  return (
    <div className="card stack update-card">
      <fieldset className="stack">
        <legend>{t('update.source')}</legend>
        {option('main', t('update.sourceBranch', { branch: state.branch }), t('update.sourceBranchHint'))}
        {option('version', t('update.sourceVersion'), t('update.sourceVersionHint'))}
      </fieldset>
      <div className="row">
        <button type="button" className="secondary" disabled={action.busy} onClick={() => void action.run(async () => onState(await post<UpdateState>('/v1/system/update/check')))}>
          {t(action.busy ? 'update.checking' : 'update.check')}
        </button>
        <span className="muted small grow">{t(state.autoCheck ? 'update.autoCheck' : 'update.autoCheckOff')}</span>
      </div>
      <ErrorMessage error={action.error} />
    </div>
  )
}

function LastRun({ run, when }: { run: UpdateRun; when: (iso: string) => string }) {
  const { t } = useI18n()
  if (run.status === 'none' || !run.at) return null
  const failed = run.status === 'failed'
  // Das Wichtige steht am Ende: Fehler oder „API läuft“
  const toEnd = (log: HTMLPreElement | null) => log && (log.scrollTop = log.scrollHeight)
  return (
    <details className={failed ? 'card update-run failed' : 'card update-run'} open={failed} onToggle={(e) => toEnd(e.currentTarget.querySelector('pre'))}>
      <summary>
        <strong>{t(failed ? 'update.lastFailed' : 'update.lastDone')}</strong> <span className="muted small">{when(run.at)}</span>
      </summary>
      {run.reason ? <p>{t(`update.reason.${run.reason}`)}</p> : null}
      {run.log ? <pre className="command log">{run.log}</pre> : null}
    </details>
  )
}

/** Protokoll mitlesen; beim Neustart der API schlagen die Abfragen kurz fehl, danach geht es weiter */
function RunningUpdate({ initial }: { initial: UpdateRun }) {
  const { t } = useI18n()
  const [run, setRun] = useState(initial)
  const [offline, setOffline] = useState(false)
  const log = useRef<HTMLPreElement>(null)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    let alive = true
    const poll = async () => {
      try {
        const next = await get<UpdateRun>('/v1/system/update/run')
        if (!alive) return
        // Neu laden statt nur den Zustand zu wechseln: Auch die Webseite selbst ist jetzt eine neue
        if (!isActive(next)) return location.reload()
        setRun(next)
        setOffline(false)
      } catch {
        if (alive) setOffline(true)
      }
      if (alive) timer = setTimeout(poll, 2000)
    }
    timer = setTimeout(poll, 1000)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [])
  useEffect(() => {
    if (log.current) log.current.scrollTop = log.current.scrollHeight
  }, [run.log])
  return (
    <div className="card stack update-card">
      <h2>{t('update.running')}</h2>
      <p role="status">{t(offline ? 'update.restarting' : 'update.runningHint')}</p>
      <pre className="command log" ref={log}>
        {run.log || t('update.waiting')}
      </pre>
    </div>
  )
}

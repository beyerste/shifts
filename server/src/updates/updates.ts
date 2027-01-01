import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Config } from '../config.ts'

/**
 * Neue Version auf GitHub erkennen und das Update auf dem Server anstoßen.
 * Verglichen wird der installierte Commit mit dem Stand, den `shifts-deploy` (infra/deploy.sh) holen würde.
 */

/** Woher Updates kommen: jeder neue Stand auf dem Zweig oder nur veröffentlichte GitHub-Releases */
export const SOURCES = ['main', 'version'] as const
export type Source = (typeof SOURCES)[number]

export type Change = { kind: 'feature' | 'fix'; text: string; url: string; date: string }

export type CheckResult = {
  /** Neue Funktionen und Fehlerbehebungen, Neuestes zuerst */
  changes: Change[]
  /** Anzahl der internen Änderungen (Doku, Tests …); allein lösen sie keinen Hinweis aus */
  internal: number
  /** Name des Releases, mit dem verglichen wurde (nur Quelle „version“) */
  release: string | null
  /** Der installierte Stand enthält schon mehr als die Quelle; das Update lässt ihn unverändert */
  newer: boolean
}

export type CheckErrorCode = 'no_commit' | 'no_github' | 'diverged' | 'unknown_commit' | 'rate_limited' | 'http' | 'offline' | 'unreadable'

export class CheckError extends Error {
  code: CheckErrorCode
  constructor(code: CheckErrorCode, detail = '') {
    super(detail ? `${code} (${detail})` : code)
    this.code = code
  }
}

export type Run = {
  status: 'none' | 'waiting' | 'running' | 'done' | 'failed'
  /** Warum es ohne Ergebnis endete: Dienst reagiert nicht, oder mittendrin abgebrochen (z. B. Neustart des Servers) */
  reason: 'no_response' | 'interrupted' | null
  log: string
  at: string | null
}

export const CHECK_MS = 6 * 3600_000
export const RETRY_MS = 3600_000
const PAGE_SIZE = 100
const MAX_PAGES = 10
const START_MS = 30_000
/** So lange darf ein Update höchstens dauern (TimeoutStartSec in shifts-update.service, siehe infra/install.sh) */
const MAX_RUN_MS = 30 * 60_000
const MAX_LOG_BYTES = 128 * 1024

/** Commit des Checkouts ohne git-Aufruf: git verweigert ein Verzeichnis, das einem anderen Benutzer gehört. */
export function readCommit(root: string): string {
  const git = join(root, '.git')
  const sha = (value: string | undefined) => (value && /^[0-9a-f]{40,64}$/.test(value) ? value : '')
  try {
    const head = readFileSync(join(git, 'HEAD'), 'utf8').trim()
    if (!head.startsWith('ref: ')) return sha(head)
    const ref = head.slice(5)
    if (existsSync(join(git, ref))) return sha(readFileSync(join(git, ref), 'utf8').trim())
    const line = readFileSync(join(git, 'packed-refs'), 'utf8').split('\n').find((l) => l.endsWith(` ${ref}`))
    return sha(line?.split(' ')[0])
  } catch {
    return ''
  }
}

/** "git@github.com:beyerste/shifts.git" oder "https://github.com/beyerste/shifts" → "beyerste/shifts" */
export function githubSlug(repo: string): string {
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(repo)?.[1] ?? ''
}

const FIX = /^(?:fix|revert|fehler|bugfix|hotfix)(?:\([^)]*\))?!?:\s*/i
const INTERNAL = /^(?:doku|docs?|tests?|ci|build|chore|refactor|style|intern|release)(?:\([^)]*\))?!?:/i
/** Vorsätze ohne Aussage für die Anzeige; Bereiche wie „Kalender:“ bleiben stehen */
const FEATURE_PREFIX = /^(?:feat|feature|perf)(?:\([^)]*\))?!?:\s*/i

/**
 * Titel eines Commits einordnen. Neue Titel folgen den Vorsätzen für release-please (README, „Titel von Pull
 * Requests“), ältere sind frei formuliert („Kalender: …“). Alles ohne bekannten Vorsatz zählt als neue Funktion.
 */
export function classify(title: string): { kind: Change['kind'] | 'internal'; text: string } {
  if (INTERNAL.test(title)) return { kind: 'internal', text: title }
  const kind = FIX.test(title) || /^Revert\b/.test(title) ? 'fix' : 'feature'
  const text = title.replace(FIX, '').replace(FEATURE_PREFIX, '')
  return { kind, text: text.charAt(0).toUpperCase() + text.slice(1) }
}

type GithubCommit = { sha: string; parents: { sha: string }[]; commit: { message: string; committer: { date: string } } }

/** Commits von GitHub (Älteste zuerst) in Änderungen übersetzen: ein Eintrag pro Squash- oder Merge-Commit des Zweigs. */
export function parseCommits(commits: GithubCommit[], repoUrl: string): Pick<CheckResult, 'changes' | 'internal'> {
  const bySha = new Map(commits.map((c) => [c.sha, c]))
  const changes: Change[] = []
  let internal = 0
  // Nur der Hauptlinie folgen, sonst stünden die einzelnen Commits eines gemergten Zweigs zusätzlich da
  for (let c = commits.at(-1); c; c = bySha.get(c.parents[0]?.sha ?? '')) {
    const lines = c.commit.message.split('\n')
    let title = lines[0]!.trim()
    let pr: string | undefined
    const merge = /^Merge pull request #(\d+) /.exec(title)
    if (merge) {
      pr = merge[1]
      title = lines.slice(1).find((l) => l.trim())?.trim() || title
    } else {
      pr = /\(#(\d+)\)$/.exec(title)?.[1]
    }
    title = title.replace(/\s*\(#\d+\)$/, '')
    const { kind, text } = classify(title)
    if (kind === 'internal') internal++
    else changes.push({ kind, text, url: pr ? `${repoUrl}/pull/${pr}` : `${repoUrl}/commit/${c.sha}`, date: c.commit.committer.date })
  }
  return { changes, internal }
}

/** GitHub abfragen; wirft CheckError */
async function githubJson(url: string): Promise<unknown> {
  let res: Response
  try {
    res = await fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'shifts' }, signal: AbortSignal.timeout(15_000) })
  } catch (error) {
    throw new CheckError('offline', (error as Error).message)
  }
  if (res.status === 404) throw new CheckError('unknown_commit')
  if (res.status === 403 || res.status === 429) throw new CheckError('rate_limited')
  if (!res.ok) throw new CheckError('http', String(res.status))
  try {
    return await res.json()
  } catch (error) {
    // Auch ein Abbruch mitten in der Antwort landet hier
    throw new CheckError('unreadable', (error as Error).message)
  }
}

export type UpdatesOptions = Config['updates'] & {
  /** Verzeichnis mit .git; Standard: das Repo, aus dem die API läuft */
  root?: string
  /** Protokoll von shifts-update; liegt in /var/log, wo die API nicht schreiben darf */
  logFile?: string
  /** Gibt es nur, solange der Dienst eingeschaltet ist */
  unitFile?: string
  fetchJson?: (url: string) => Promise<unknown>
  warn?: (msg: string) => void
}

export type Updates = ReturnType<typeof createUpdates>

export function createUpdates(options: UpdatesOptions) {
  const { branch, dataDir, autoCheck, fetchJson = githubJson, warn = () => {} } = options
  const root = options.root ?? join(import.meta.dirname, '..', '..', '..')
  const logFile = options.logFile ?? '/var/log/shifts-update.log'
  const unitFile = options.unitFile ?? '/etc/systemd/system/multi-user.target.wants/shifts-update.path'
  const slug = githubSlug(options.repo)
  const repoUrl = slug ? `https://github.com/${slug}` : ''
  const apiUrl = `https://api.github.com/repos/${slug}`

  // Beim Start lesen: shifts-deploy tauscht erst den Code aus und startet die API danach neu
  const commit = readCommit(root)
  const version = (JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version

  // Beide Namen stehen auch in infra/deploy.sh, infra/update.sh und infra/install.sh
  const sourceFile = join(dataDir, 'update-quelle')
  const requestFile = join(dataDir, 'update-anfordern')

  let result: CheckResult | null = null
  let checkedAt: string | null = null
  let error: CheckErrorCode | null = null
  let pending: Promise<void> | undefined
  /** Zählt Wechsel der Quelle; eine Antwort für die alte Quelle wird verworfen */
  let generation = 0
  let timer: NodeJS.Timeout | undefined
  let stopped = true

  const source = (): Source => {
    try {
      return readFileSync(sourceFile, 'utf8').trim() === 'version' ? 'version' : 'main'
    } catch {
      return 'main'
    }
  }

  const compare = async (): Promise<CheckResult> => {
    if (!slug) throw new CheckError('no_github')
    if (!commit) throw new CheckError('no_commit')
    let release: string | null = null
    if (source() === 'version') {
      try {
        release = ((await fetchJson(`${apiUrl}/releases/latest`)) as { tag_name: string }).tag_name
      } catch (e) {
        // 404: noch nie etwas veröffentlicht. shifts-deploy lässt den Stand dann ebenfalls unverändert.
        if (e instanceof CheckError && e.code === 'unknown_commit') return { changes: [], internal: 0, release: null, newer: false }
        throw e
      }
      if (typeof release !== 'string' || !release) throw new CheckError('unreadable')
    }
    const commits: GithubCommit[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const url = `${apiUrl}/compare/${commit}...${encodeURIComponent(release ?? branch)}?per_page=${PAGE_SIZE}&page=${page}`
      const data = (await fetchJson(url)) as { status: string; total_commits: number; commits: GithubCommit[] }
      if (data.status === 'diverged') throw new CheckError('diverged')
      if (data.status === 'behind') return { changes: [], internal: 0, release, newer: true }
      commits.push(...data.commits)
      if (!data.commits.length || commits.length >= data.total_commits) break
    }
    return { ...parseCommits(commits, repoUrl), release, newer: false }
  }

  /** Jetzt prüfen. Schlägt das fehl, bleibt das letzte Ergebnis neben der Fehlermeldung stehen. */
  const check = (): Promise<void> => {
    if (pending) return pending
    const mine = generation
    const run = (async () => {
      try {
        const next = await compare()
        if (mine !== generation) return
        result = next
        checkedAt = new Date().toISOString()
        error = null
      } catch (e) {
        if (mine !== generation) return
        // Alles andere ist eine Antwort in unerwarteter Form
        const problem = e instanceof CheckError ? e : new CheckError('unreadable', (e as Error).message)
        error = problem.code
        warn(`Prüfung auf neue Version: ${problem.message}`)
      } finally {
        if (mine === generation) pending = undefined
      }
    })()
    pending = run
    return run
  }

  const loop = async () => {
    await check()
    if (stopped) return
    timer = setTimeout(() => void loop(), error ? RETRY_MS : CHECK_MS)
    timer.unref()
  }

  /** Letzter Lauf des Updates, das über die Seite gestartet wurde */
  const lastRun = (): Run => {
    try {
      const requested = statSync(requestFile).mtimeMs
      const at = new Date(requested).toISOString()
      if (Date.now() - requested < START_MS) return { status: 'waiting', reason: null, log: '', at }
      return { status: 'failed', reason: 'no_response', log: '', at }
    } catch {
      // keine offene Anforderung: das Protokoll sagt, wie weit es ist
    }
    let text: string
    let written: number
    try {
      ;({ text, written } = readTail(logFile))
    } catch {
      return { status: 'none', reason: null, log: '', at: null }
    }
    const at = new Date(written).toISOString()
    // Farben und überschriebene Zeilen (Fortschrittsanzeigen) weglassen
    text = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/^.*\r(?!\n|$)/gm, '').replace(/\r/g, '')
    const end = /(?:^|\n)== Beendet: (\d+)\s*$/.exec(text)
    if (end) return { status: end[1] === '0' ? 'done' : 'failed', reason: null, log: text.slice(0, end.index).trim(), at }
    if (Date.now() - written < MAX_RUN_MS) return { status: 'running', reason: null, log: text.trim(), at }
    return { status: 'failed', reason: 'interrupted', log: text.trim(), at }
  }

  const active = (run: Run) => run.status === 'waiting' || run.status === 'running'

  return {
    check,
    lastRun,
    source,

    /** Regelmäßig im Hintergrund prüfen (beim Start, dann alle 6 Stunden, nach einem Fehler nach 1 Stunde) */
    start(): () => void {
      if (autoCheck) {
        stopped = false
        void loop()
      }
      return () => {
        stopped = true
        clearTimeout(timer)
      }
    },

    /** Auswahl speichern; das bisherige Ergebnis galt für die andere Quelle und wird verworfen */
    setSource(next: Source): void {
      if (next === source()) return
      writeFileSync(sourceFile, `${next}\n`)
      generation++
      pending = undefined
      result = null
      checkedAt = null
      error = null
    },

    canInstall: () => existsSync(unitFile),

    /**
     * Update anfordern: nur eine leere Datei anlegen, auf die shifts-update.path wartet. Was dann als root läuft,
     * steht fest und hängt nicht vom Inhalt ab. Gibt false zurück, wenn schon ein Update läuft.
     */
    requestInstall(): boolean {
      const run = lastRun()
      if (active(run)) return false
      // Liegengebliebene Anforderung, auf die der Dienst nicht reagiert hat
      if (run.reason === 'no_response') rmSync(requestFile, { force: true })
      try {
        // "wx": von zwei gleichzeitigen Klicks gewinnt einer
        closeSync(openSync(requestFile, 'wx'))
        return true
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
        throw e
      }
    },

    state() {
      return {
        version,
        commit: commit || null,
        commitUrl: commit && repoUrl ? `${repoUrl}/commit/${commit}` : null,
        branch,
        source: source(),
        available: !!result?.changes.length,
        result,
        checkedAt,
        error,
        checking: !!pending,
        autoCheck,
        canInstall: existsSync(unitFile),
        run: lastRun(),
      }
    },
  }
}

function readTail(file: string): { text: string; written: number } {
  const fd = openSync(file, 'r')
  try {
    const { size, mtimeMs } = fstatSync(fd)
    const length = Math.min(size, MAX_LOG_BYTES)
    const buffer = Buffer.alloc(length)
    const read = readSync(fd, buffer, 0, length, size - length)
    return { text: buffer.toString('utf8', 0, read), written: mtimeMs }
  } finally {
    closeSync(fd)
  }
}

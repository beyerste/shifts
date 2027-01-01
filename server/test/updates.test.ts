// Prüfung auf eine neue Version, Auswahl der Quelle und Ablauf des Updates. Fragt GitHub nie ab.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, test, type TestContext } from 'node:test'
import { loadConfig } from '../src/config.ts'
import { CHECK_MS, CheckError, classify, createUpdates, githubSlug, readCommit, RETRY_MS, type UpdatesOptions } from '../src/updates/updates.ts'

const INFRA = join(import.meta.dirname, '..', '..', 'infra')
const SHA = 'a'.repeat(40)
const API = 'https://api.github.com/repos/beyerste/shifts'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'shifts-update-'))
  mkdirSync(join(dir, '.git'))
  writeFileSync(join(dir, '.git', 'HEAD'), SHA)
})
afterEach(() => rmSync(dir, { recursive: true }))

/** Commits einer geraden Linie, Älteste zuerst wie bei GitHub */
const line = (...messages: string[]) =>
  messages.map((message, i) => ({ sha: `c${i}`, parents: [{ sha: i ? `c${i - 1}` : SHA }], commit: { message, committer: { date: '2026-12-14T10:00:00Z' } } }))

type Answer = { commits: ReturnType<typeof line>; status: string; release: string | undefined; error: Error | undefined; urls: string[] }

function setup(options: Partial<UpdatesOptions> = {}) {
  const answer: Answer = { commits: [], status: 'ahead', release: undefined, error: undefined, urls: [] }
  const updates = createUpdates({
    repo: 'git@github.com:beyerste/shifts.git',
    branch: 'main',
    autoCheck: true,
    dataDir: dir,
    root: dir,
    logFile: join(dir, 'update.log'),
    unitFile: join(dir, 'shifts-update.path'),
    fetchJson: async (url) => {
      answer.urls.push(url)
      if (answer.error) throw answer.error
      if (url.endsWith('/releases/latest')) {
        if (!answer.release) throw new CheckError('unknown_commit')
        return { tag_name: answer.release }
      }
      const page = Number(new URL(url).searchParams.get('page'))
      return { status: answer.status, total_commits: answer.commits.length, commits: answer.commits.slice((page - 1) * 100, page * 100) }
    },
    ...options,
  })
  return { updates, answer, request: join(dir, 'update-anfordern'), log: join(dir, 'update.log') }
}

describe('Hinweis auf eine neue Version', () => {
  test('Änderungen seit dem installierten Commit, nach Art getrennt', async () => {
    const { updates, answer } = setup()
    answer.commits = line(
      'Fix: geteilte Schicht lässt sich speichern (#60)\n\n* Doku: steht nur im Text',
      'Doku: Funktionsüberblick in der README (#66)',
      'Kalender pro Firma und Team (#68)',
      'Kalender: Anfangs- und Endzeit oder ganztägig',
    )
    await updates.check()
    const state = updates.state()
    assert.deepEqual(answer.urls, [`${API}/compare/${SHA}...main?per_page=100&page=1`])
    assert.equal(state.available, true)
    assert.ok(state.checkedAt)
    assert.equal(state.result!.internal, 1)
    assert.deepEqual(state.result!.changes.map(({ kind, text, url }) => [kind, text, url]), [
      ['feature', 'Kalender: Anfangs- und Endzeit oder ganztägig', 'https://github.com/beyerste/shifts/commit/c3'],
      ['feature', 'Kalender pro Firma und Team', 'https://github.com/beyerste/shifts/pull/68'],
      ['fix', 'Geteilte Schicht lässt sich speichern', 'https://github.com/beyerste/shifts/pull/60'],
    ])
  })

  test('Merge-Commit zählt als eine Änderung, seine einzelnen Commits nicht', async () => {
    const { updates, answer } = setup()
    const [work, more, merge] = line('Zwischenstand', 'Noch ein Zwischenstand', 'Merge pull request #33 from beyerste/claude/x\n\nBenachrichtigungen: Glocke')
    merge!.parents = [{ sha: SHA }, { sha: more!.sha }]
    answer.commits = [work!, more!, merge!]
    await updates.check()
    assert.deepEqual(updates.state().result!.changes.map((c) => [c.text, c.url]), [['Benachrichtigungen: Glocke', 'https://github.com/beyerste/shifts/pull/33']])
  })

  test('Titel einordnen', () => {
    const kind = (title: string) => classify(title).kind
    for (const t of ['Doku: README', 'docs: Konzept', 'CI: schneller', 'Tests: mehr', 'Intern: aufräumen', 'chore(deps): pg', 'chore(main): release 0.2.0']) assert.equal(kind(t), 'internal', t)
    for (const t of ['Fix: x', 'fix(plan)!: x', 'Revert "Kalender (#68)"', 'revert: Kalender']) assert.equal(kind(t), 'fix', t)
    for (const t of ['Testlauf für Pläne', 'Fixe Schichten', 'Plan: nur Abwesende', 'feat: x']) assert.equal(kind(t), 'feature', t)
  })

  test('Nur interne Änderungen oder gar keine: kein Hinweis', async () => {
    const { updates, answer } = setup()
    // Auch der gemergte Release-PR von release-please
    answer.commits = line('Doku: README', 'chore(main): release 0.2.0 (#80)')
    await updates.check()
    assert.equal(updates.state().available, false)
    assert.equal(updates.state().result!.internal, 2)
    answer.commits = []
    answer.status = 'identical'
    await updates.check()
    assert.deepEqual(updates.state().result, { changes: [], internal: 0, release: null, newer: false })
  })

  test('Mehr als 100 Commits werden vollständig gelesen', async () => {
    const { updates, answer } = setup()
    answer.commits = line(...Array.from({ length: 250 }, (_, i) => `Nr. ${i}`))
    await updates.check()
    assert.equal(answer.urls.length, 3)
    assert.equal(updates.state().result!.changes.length, 250)
  })

  test('Ohne Netz bleibt das letzte Ergebnis stehen', async () => {
    const { updates, answer } = setup()
    answer.commits = line('Neu')
    await updates.check()
    const { result, checkedAt } = updates.state()
    for (const error of [new CheckError('offline'), new TypeError('unerwartete Antwort')]) {
      answer.error = error
      await updates.check()
      const state = updates.state()
      assert.deepEqual([state.result, state.checkedAt, state.available], [result, checkedAt, true])
      assert.equal(state.error, error instanceof CheckError ? 'offline' : 'unreadable')
    }
    answer.error = undefined
    await updates.check()
    assert.equal(updates.state().error, null)
  })

  test('Eigene Änderungen, unbekannter Commit oder kein GitHub-Repo', async () => {
    const { updates, answer } = setup()
    answer.status = 'diverged'
    await updates.check()
    assert.equal(updates.state().error, 'diverged')
    for (const [options, code] of [[{ root: join(dir, 'fehlt') }, 'no_commit'], [{ repo: 'https://git.example.de/shifts.git' }, 'no_github']] as const) {
      const other = setup(options)
      await other.updates.check()
      assert.equal(other.updates.state().error, code)
      assert.deepEqual(other.answer.urls, [])
    }
  })

  test('Regelmäßige Prüfung: beim Start, nach 6 Stunden, nach einem Fehler nach 1 Stunde, abschaltbar', async (t: TestContext) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const settle = () => new Promise((r) => setImmediate(r))
    const { updates, answer } = setup()
    const stop = updates.start()
    await settle()
    assert.equal(answer.urls.length, 1)
    t.mock.timers.tick(CHECK_MS - 1)
    await settle()
    assert.equal(answer.urls.length, 1)
    answer.error = new CheckError('offline')
    t.mock.timers.tick(1)
    await settle()
    assert.equal(answer.urls.length, 2)
    t.mock.timers.tick(RETRY_MS)
    await settle()
    assert.equal(answer.urls.length, 3)
    stop()
    t.mock.timers.tick(CHECK_MS)
    await settle()
    assert.equal(answer.urls.length, 3)

    const env = { SHIFTS_JWT_SECRET: 't'.repeat(64) }
    assert.equal(loadConfig(env).updates.autoCheck, true)
    const off = setup({ autoCheck: loadConfig({ ...env, SHIFTS_UPDATE_CHECK: '0' }).updates.autoCheck })
    off.updates.start()
    await settle()
    assert.deepEqual(off.answer.urls, [])
  })

  test('Commit aus .git lesen, ohne git aufzurufen', () => {
    const git = join(dir, '.git')
    assert.equal(readCommit(join(dir, 'fehlt')), '')
    assert.equal(readCommit(dir), SHA)
    writeFileSync(join(git, 'HEAD'), 'ref: refs/heads/main\n')
    assert.equal(readCommit(dir), '')
    writeFileSync(join(git, 'packed-refs'), `# pack-refs with: peeled\n${'1'.repeat(40)} refs/heads/main\n`)
    assert.equal(readCommit(dir), '1'.repeat(40))
    mkdirSync(join(git, 'refs', 'heads'), { recursive: true })
    writeFileSync(join(git, 'refs', 'heads', 'main'), `${'2'.repeat(40)}\n`)
    assert.equal(readCommit(dir), '2'.repeat(40))
  })

  test('Repo aus SHIFTS_REPO', () => {
    for (const repo of ['git@github.com:beyerste/shifts.git', 'https://github.com/beyerste/shifts', 'https://github.com/beyerste/shifts.git/']) {
      assert.equal(githubSlug(repo), 'beyerste/shifts', repo)
    }
    assert.equal(githubSlug('/srv/git/shifts.git'), '')
  })
})

describe('Auswahl der Quelle', () => {
  test('Letzte Version: mit dem Release vergleichen, altes Ergebnis verwerfen', async () => {
    const { updates, answer } = setup()
    answer.commits = line('Neu')
    await updates.check()
    updates.setSource('version')
    assert.deepEqual([updates.state().result, updates.state().checkedAt], [null, null])
    assert.equal(readFileSync(join(dir, 'update-quelle'), 'utf8'), 'version\n')

    answer.release = 'v1.4.0'
    await updates.check()
    assert.equal(answer.urls.at(-1), `${API}/compare/${SHA}...v1.4.0?per_page=100&page=1`)
    assert.deepEqual([updates.state().available, updates.state().result!.release], [true, 'v1.4.0'])

    answer.status = 'behind'
    await updates.check()
    assert.deepEqual(updates.state().result, { changes: [], internal: 0, release: 'v1.4.0', newer: true })

    answer.release = undefined
    await updates.check()
    assert.deepEqual(updates.state().result, { changes: [], internal: 0, release: null, newer: false })
    assert.equal(updates.state().error, null)
  })

  test('Antwort für die alte Quelle kommt nach dem Wechsel: wird verworfen', async () => {
    let answerOld!: (value: unknown) => void
    const { updates } = setup({ fetchJson: () => new Promise((r) => (answerOld = r)) })
    const old = updates.check()
    updates.setSource('version')
    answerOld({ status: 'ahead', total_commits: 1, commits: line('Neu') })
    await old
    assert.equal(updates.state().result, null)
  })

  /** choose_target aus infra/deploy.sh in einem echten Git-Repo; die Antwort von GitHub kommt aus einem falschen curl */
  function scripts() {
    const origin = join(dir, 'origin')
    const app = join(dir, 'app')
    const bin = join(dir, 'bin')
    mkdirSync(origin)
    mkdirSync(bin)
    const git = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.org', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim()
    const commit = (message: string, cwd = origin) => (git(cwd, 'commit', '-q', '--allow-empty', '-m', message), git(cwd, 'rev-parse', 'HEAD'))
    git(origin, 'init', '-q', '-b', 'main')
    const github = (status: number, body: string) => writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncat <<'EOF'\n${body}\n${status}\nEOF\n`, { mode: 0o755 })
    const target = (source: string, fresh = false) => {
      writeFileSync(join(dir, 'update-quelle'), source)
      const script = `source "$1"; SOURCE_FILE="$2"; FRESH=${fresh}; cd "$3"; read_source; choose_target >&2; git rev-parse "$TARGET"`
      const run = spawnSync('bash', ['-c', script, 'test', join(INFRA, 'deploy.sh'), join(dir, 'update-quelle'), app], {
        encoding: 'utf8',
        env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SHIFTS_BRANCH: 'main', SHIFTS_REPO: 'https://github.com/beyerste/shifts.git' },
      })
      return { commit: run.stdout.trim(), text: run.stderr, ok: run.status === 0 }
    }
    return { origin, app, git, commit, github, target }
  }

  test('shifts-deploy folgt der Auswahl und geht nie zurück', () => {
    const { origin, app, git, commit, github, target } = scripts()
    const first = commit('eins')
    git(origin, 'clone', '-q', '.', app)
    const released = commit('zwei')
    git(origin, 'tag', '-a', 'v1.0.0', '-m', 'v1.0.0')
    const newest = commit('drei')

    github(404, '{"message": "Not Found"}')
    assert.match(target('version').text, /noch keine Version veröffentlicht/)
    assert.equal(target('version').commit, first)
    github(200, '{\n  "tag_name": "v1.0.0"\n}')
    assert.equal(target('version').commit, released)
    assert.equal(target('main').commit, newest)
    assert.equal(target('$(touch /tmp/x)').commit, newest, 'alles Unbekannte ist der Zweig')

    git(app, 'fetch', '-q')
    git(app, 'reset', '-q', '--hard', newest)
    assert.equal(target('version').commit, newest)
    assert.match(target('version').text, /schon neuer/)
    assert.equal(target('version', true).commit, released, 'Neuinstallation')

    github(200, '{"tag_name": "--upload-pack=x"}')
    assert.equal(target('version').ok, false)
    github(500, 'kaputt')
    assert.equal(target('version').ok, false)

    commit('eigene Änderung', app)
    assert.match(target('main').text, /schon neuer/)
    commit('vier')
    const diverged = target('main')
    assert.equal(diverged.ok, false)
    assert.match(diverged.text, /die es in der Quelle \(Zweig main\) nicht gibt/)
  })

  test('shifts-deploy: scheitert der Bau, bleibt der bisherige Code', () => {
    const { origin, app, git, commit } = scripts()
    mkdirSync(join(origin, 'server'))
    writeFileSync(join(origin, 'server', 'x'), '')
    git(origin, 'add', '.')
    const old = commit('eins')
    git(origin, 'clone', '-q', '.', app)
    commit('zwei')
    writeFileSync(join(dir, 'bin', 'npm'), '#!/bin/sh\nexit 7\n', { mode: 0o755 })
    const run = spawnSync('bash', ['-c', 'source "$1"; APP_DIR="$2"; SOURCE_FILE=/gibt/es/nicht; build_as_shifts', 'test', join(INFRA, 'deploy.sh'), app], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, SHIFTS_BRANCH: 'main', SHIFTS_REPO: origin },
    })
    assert.equal(run.status, 7)
    assert.match(run.stdout, /Stand: \w+ zwei/)
    assert.match(run.stderr, /zurück auf den bisherigen Stand/)
    assert.equal(git(app, 'rev-parse', 'HEAD'), old)
  })
})

describe('Jetzt aktualisieren', () => {
  test('Anfordern, mitlesen, Ergebnis; kein zweites Update, solange eines läuft', () => {
    const { updates, request, log } = setup()
    assert.equal(updates.canInstall(), false)
    writeFileSync(join(dir, 'shifts-update.path'), '')
    assert.equal(updates.canInstall(), true)
    assert.equal(updates.lastRun().status, 'none')

    assert.equal(updates.requestInstall(), true)
    assert.equal(readFileSync(request, 'utf8'), '')
    assert.equal(updates.lastRun().status, 'waiting')
    assert.equal(updates.requestInstall(), false)

    rmSync(request)
    writeFileSync(log, 'Update gestartet\n\x1b[32m✓\x1b[39m 10 %\r✓ 100 %\n')
    assert.deepEqual([updates.lastRun().status, updates.lastRun().log], ['running', 'Update gestartet\n✓ 100 %'])
    assert.equal(updates.requestInstall(), false)
    assert.equal(existsSync(request), false)

    writeFileSync(log, 'Update gestartet\n== Beendet: 0\n')
    assert.deepEqual([updates.lastRun().status, updates.lastRun().log], ['done', 'Update gestartet'])
    writeFileSync(log, 'kaputt\n== Beendet: 1\n')
    assert.deepEqual([updates.lastRun().status, updates.lastRun().log], ['failed', 'kaputt'])
    assert.equal(updates.requestInstall(), true)
  })

  test('Dienst reagiert nicht, Lauf mittendrin abgebrochen', () => {
    const { updates, request, log } = setup()
    writeFileSync(log, 'Update gestartet\n')
    utimesSync(log, 1, 1)
    assert.equal(updates.lastRun().reason, 'interrupted')
    writeFileSync(request, '')
    utimesSync(request, 1, 1)
    assert.deepEqual([updates.lastRun().status, updates.lastRun().reason], ['failed', 'no_response'])
    assert.equal(updates.requestInstall(), true)
    assert.equal(updates.lastRun().status, 'waiting')
  })

  for (const [code, status] of [[0, 'done'], [3, 'failed']] as const) {
    test(`shifts-update schreibt das Protokoll und räumt die Anforderung weg (Ende ${code})`, () => {
      const { updates, request, log } = setup()
      updates.requestInstall()
      const deploy = join(dir, 'deploy')
      writeFileSync(deploy, `#!/bin/sh\necho Ausrollen\necho Warnung >&2\nexit ${code}\n`, { mode: 0o755 })
      const run = spawnSync('bash', [join(INFRA, 'update.sh')], { env: { ...process.env, REQUEST_FILE: request, LOG_FILE: log, DEPLOY: deploy } })
      assert.equal(run.status, code)
      assert.equal(existsSync(request), false)
      assert.deepEqual([updates.lastRun().status, updates.lastRun().log], [status, 'Update gestartet\nAusrollen\nWarnung'])
    })
  }
})

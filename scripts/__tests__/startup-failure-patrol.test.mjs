/**
 * Unit tests for scripts/lib/startup-failure-patrol.mjs and the thin
 * CLI in scripts/startup-failure-patrol.mjs — the script half of the
 * runbook's spec 1 (the hourly Actions-API startup_failure patrol,
 * runbooks/incident-response-scheduled-workflow-failure.md "Prevention
 * (specs tracked, not implemented)", origin issue #3980).
 *
 * The patrol is the only viable detector for the correlated
 * `pull_request_target` `startup_failure` burst class: a
 * `workflow_run`-triggered arm can never observe a source run that
 * concluded `startup_failure` (GitHub never starts the downstream run
 * — proven in #3980), so the alert workflow cannot be extended to
 * cover the class. What a regression here would hide: the query shape
 * (status/window/pagination), the event and lookback filters, the
 * clean-window vs failed-query exit contract (a dead patrol must fail
 * the job instead of reporting a false all-clear), and the
 * markdown-escaping of the body's workflow-name and branch cells
 * (`head_branch` for `pull_request_target` is the attacker-chosen
 * source branch of any outside PR).
 *
 * Pure in-process tests: the query helpers are exercised through a
 * stubbed `gh` binary (the runCli seam convention
 * check-exec-sites-ledger-runcli.test.mjs established) and the
 * renderers through direct calls, so v8 coverage attributes to this
 * module (issue #3398 class).
 */
import { describe, it, expect, afterAll } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildRunsUrl,
  lookbackCutoff,
  filterRunsToWindow,
  stripPageMarkers,
  renderRunTsv,
  parseRunTsv,
  mdEscapeField,
  renderPatrolBody,
  hasMorePages,
  pageRunCount,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  PER_PAGE,
  DEFAULT_LOOKBACK_HOURS,
  PAGE_RUNS_PREFIX,
} from '../lib/startup-failure-patrol.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const CLI = join(REPO_ROOT, 'scripts', 'startup-failure-patrol.mjs')

const NOW = new Date('2026-12-06T12:00:00Z')

function run(args, env, stdin = '') {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    input: stdin,
  })
}

function runExit(args, env) {
  try {
    run(args, env)
    return 0
  } catch (err) {
    return err.status ?? 1
  }
}

describe('buildRunsUrl', () => {
  it('builds the status, window and per-page query', () => {
    expect(buildRunsUrl('kubestellar/console-kb', '2026-12-05T10:00:00Z'))
      .toBe('repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-05T10:00:00Z..*&per_page=100')
  })

  it('appends the page parameter only from page 2 on', () => {
    const page1 = buildRunsUrl('a/b', '2026-01-01T00:00:00Z', 1)
    const page2 = buildRunsUrl('a/b', '2026-01-01T00:00:00Z', 2)
    expect(page1).not.toContain('&page=')
    expect(page2).toContain('&page=2')
  })
})

describe('lookbackCutoff', () => {
  it('subtracts the lookback hours from now', () => {
    expect(lookbackCutoff(26, NOW)).toBe('2026-12-05T10:00:00Z')
  })

  it('keeps the default at slightly more than a day', () => {
    expect(DEFAULT_LOOKBACK_HOURS).toBe(26)
  })
})

describe('filterRunsToWindow', () => {
  const inWindow = '2026-12-06T06:00:00Z'
  const outOfWindow = '2026-12-01T00:00:00Z'
  const line = (id, created_at) => `${id}\tPR Verifier\t${created_at}\thive/adopt-x`

  it('keeps only run lines inside the window', () => {
    const tsv = [
      line(1, inWindow),
      line(4, outOfWindow),
    ].join('\n') + '\n'
    expect(filterRunsToWindow(tsv, 26, NOW)).toBe(line(1, inWindow) + '\n')
  })

  it('skips runs with a malformed created_at rather than failing', () => {
    const tsv = `1\tPR Verifier\tnot-a-date\thive/adopt-x\n${line(9, inWindow)}\n`
    expect(filterRunsToWindow(tsv, 26, NOW)).toBe(line(9, inWindow) + '\n')
  })

  it('passes pagination marker lines through untouched', () => {
    const tsv = `${PAGE_RUNS_PREFIX}100\n${line(1, inWindow)}\n`
    expect(filterRunsToWindow(tsv, 26, NOW)).toBe(tsv)
  })

  it('tolerates a non-string input as an empty window', () => {
    expect(filterRunsToWindow(null, 26, NOW)).toBe('')
    expect(filterRunsToWindow('', 26, NOW)).toBe('')
  })

  it('returns the empty string when no run is in the window', () => {
    expect(filterRunsToWindow(line(1, outOfWindow) + '\n', 26, NOW)).toBe('')
  })
})

describe('stripPageMarkers', () => {
  it('removes marker lines and blank lines, keeping run lines in order', () => {
    const tsv = `${PAGE_RUNS_PREFIX}100\n1\tA\tT\tb\n\n${PAGE_RUNS_PREFIX}40\n2\tB\tT\tc\n`
    expect(stripPageMarkers(tsv)).toBe('1\tA\tT\tb\n2\tB\tT\tc\n')
  })

  it('passes the empty string through', () => {
    expect(stripPageMarkers('')).toBe('')
  })
})

describe('RUNS_JQ projection (#4049)', () => {
  it('emits the page_runs marker from the raw page length before the event filter', () => {
    expect(RUNS_JQ).toContain('(. | length | "# page_runs " + tostring)')
  })

  it('filters to the burst class server-side and renders @tsv rows', () => {
    expect(RUNS_JQ).toContain(`select(.event == "pull_request_target")`)
    expect(RUNS_JQ).toContain('(.id | tostring), .name, .created_at, .head_branch // ""')
    expect(RUNS_JQ).toContain('@tsv')
  })

  it('projects a real-shaped page the way gh --jq renders it (schema smoke)', () => {
    // The expression gh evaluates against a page body; this exercises
    // the real jq program end-to-end when a jq binary is available, and
    // asserts the program's shape when one is not (the CI runner has
    // jq; a dev box without it must not fail the suite).
    const page = {
      workflow_runs: [
        { id: 47255330907, event: 'pull_request_target', name: 'PR Verifier', created_at: '2026-12-04T02:55:48Z', head_branch: 'hive/adopt-3936' },
        { id: 47255330910, event: 'push', name: 'push run', created_at: '2026-12-04T03:00:00Z', head_branch: 'main' },
        { id: 47255330911, event: 'pull_request_target', name: 'Greetings', created_at: '2026-12-04T02:55:46Z', head_branch: null },
      ],
    }
    const have = spawnSync('jq', ['--version'], { encoding: 'utf8' })
    if (have.status !== 0) {
      expect(RUNS_JQ).toContain('map(select')
      return
    }
    const out = spawnSync('jq', ['-r', RUNS_JQ], {
      input: JSON.stringify(page),
      encoding: 'utf8',
    })
    expect(out.status).toBe(0)
    expect(out.stdout).toBe(
      '# page_runs 3\n' +
      '47255330907\tPR Verifier\t2026-12-04T02:55:48Z\thive/adopt-3936\n' +
      '47255330911\tGreetings\t2026-12-04T02:55:46Z\t\n',
    )
  })
})

describe('renderRunTsv / parseRunTsv round-trip', () => {
  it('renders one tab-separated line per run with a trailing newline', () => {
    const tsv = renderRunTsv([
      { id: 47255330907, name: 'PR Verifier', created_at: '2026-12-04T02:55:48Z', head_branch: 'hive/adopt-3936' },
      { id: 47255330910, name: 'Greetings', created_at: '2026-12-04T02:55:46Z', head_branch: '' },
    ])
    expect(tsv).toBe(
      '47255330907\tPR Verifier\t2026-12-04T02:55:48Z\thive/adopt-3936\n' +
      '47255330910\tGreetings\t2026-12-04T02:55:46Z\t\n',
    )
  })

  it('renders the empty string for a clean window', () => {
    expect(renderRunTsv([])).toBe('')
  })

  it('parses its own output back into run objects', () => {
    const runs = parseRunTsv(renderRunTsv([
      { id: 1, name: 'A', created_at: 'T', head_branch: 'b' },
    ]))
    expect(runs).toEqual([{ id: '1', name: 'A', created_at: 'T', head_branch: 'b' }])
  })
})

describe('mdEscapeField', () => {
  it('neutralizes every markdown metacharacter a branch name can carry', () => {
    expect(mdEscapeField('ev`il|[b](https://evil.example/x)'))
      .toBe('ev&#96;il\\|&#91;b&#93;(https://evil.example/x)')
  })

  it('escapes angle brackets and ampersands as entities', () => {
    expect(mdEscapeField('<a&b>')).toBe('&lt;a&amp;b&gt;')
  })

  it('leaves ordinary branch names untouched', () => {
    expect(mdEscapeField('hive/adopt-3936')).toBe('hive/adopt-3936')
  })

  it('returns the empty string for non-string input', () => {
    expect(mdEscapeField(undefined)).toBe('')
    expect(mdEscapeField(42)).toBe('')
  })
})

describe('renderPatrolBody', () => {
  const tsv = '47255330907\tPR Verifier\t2026-12-04T02:55:48Z\thive/adopt-3936\n'

  it('renders the detail table, run table, counts and runbook link', () => {
    const body = renderPatrolBody({
      repository: 'kubestellar/console-kb',
      tsv,
      lookbackHours: 26,
      now: '2026-12-06 12:00 UTC',
    })
    expect(body).toContain('## pull_request_target startup_failure burst')
    expect(body).toContain('| **Repository** | `kubestellar/console-kb` |')
    expect(body).toContain('| **Detected** | 2026-12-06 12:00 UTC |')
    expect(body).toContain('| [47255330907](https://github.com/kubestellar/console-kb/actions/runs/47255330907) | PR Verifier | 2026-12-04T02:55:48Z | `hive/adopt-3936` |')
    expect(body).toContain('**1 run(s) across 1 branch(es).**')
    expect(body).toContain('incident-class section of the Scheduled Workflow Failure runbook')
    expect(body).not.toContain('**Patrol run**')
  })

  it('appends the patrol-run row only when a URL is given', () => {
    const body = renderPatrolBody({
      repository: 'kubestellar/console-kb',
      tsv,
      patrolRunUrl: 'https://github.com/kubestellar/console-kb/actions/runs/1',
    })
    expect(body).toContain('| **Patrol run** | https://github.com/kubestellar/console-kb/actions/runs/1 |')
  })

  it('renders a clean-window body with no run table and no counts line', () => {
    const body = renderPatrolBody({ repository: 'kubestellar/console-kb', tsv: '' })
    expect(body).toContain('found `pull_request_target` workflow runs')
    expect(body).not.toContain('| Run | Workflow | Created | Branch |')
    expect(body).not.toContain('run(s) across')
  })

  it('escapes hostile workflow names and branches in every cell they reach', () => {
    const hostile = 'ev`il|[b](https://evil.example/x)'
    const body = renderPatrolBody({
      repository: 'kubestellar/console-kb',
      tsv: `1\t${hostile}\tT\t${hostile}\n`,
    })
    expect(body).not.toContain('`ev`il')
    expect(body).toContain('ev&#96;il')
    expect(body).not.toContain('[b](https://evil.example/x)')
    expect(body).toContain('&#91;b&#93;(https://evil.example/x)')
  })

  it('counts distinct branches once per name', () => {
    const body = renderPatrolBody({
      repository: 'kubestellar/console-kb',
      tsv: '1\tPR Verifier\tT\tb1\n2\tGreetings\tT\tb1\n3\tAI Fix with Copilot\tT\tb2\n',
    })
    expect(body).toContain('**3 run(s) across 2 branch(es).**')
  })
})

describe('pagination contract', () => {
  it('continues only while a page is full of raw runs', () => {
    expect(hasMorePages(PER_PAGE)).toBe(true)
    expect(hasMorePages(PER_PAGE - 1)).toBe(false)
  })

  it('counts a mixed-event full page as full (the event filter is client-side)', () => {
    // 100 raw startup_failure runs of which 40 are pull_request_target:
    // pagination must continue, or the window silently truncates.
    expect(hasMorePages(100)).toBe(true)
  })

  it('reads the raw count from the projected page marker line', () => {
    expect(pageRunCount('# page_runs 100\n1\tA\tT\tb\n')).toBe(100)
    expect(pageRunCount('# page_runs 0\n')).toBe(0)
  })

  it('reads 0 (partial page) from a malformed or marker-less page', () => {
    // A page with no marker line reads as partial so pagination stops
    // rather than loops on a malformed projection.
    expect(pageRunCount('1\tA\tT\tb\n')).toBe(0)
    expect(pageRunCount('')).toBe(0)
    expect(pageRunCount(null)).toBe(0)
    expect(pageRunCount('# page_runs not-a-number\n')).toBe(0)
  })
})

describe('CLI list-runs (stubbed gh)', () => {
  // Stubs live in a per-suite tmpdir (created once, removed afterAll):
  // the repo tree stays clean and parallel suites cannot collide on
  // shared fixture filenames.
  const stubDir = mkdtempSync(join(tmpdir(), 'patrol-stub-'))
  afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

  // A stub gh binary: `gh api <url> --jq <expr>` arrives as argv =
  // [node, stub, statePath, 'api', url, '--jq', expr], so the URL is
  // argv[4] and the state file argv[2]. Emits the queued page as the
  // projected shape the real --jq produces (marker line + run TSV
  // lines), or fails when the queue empties (so a MAX_PAGES overrun is
  // visible).
  function stubGh() {
    return `#!/usr/bin/env node
import { readFileSync } from 'node:fs'
const statePath = process.argv[2]
const url = process.argv[4] || ''
const state = JSON.parse(readFileSync(statePath, 'utf8'))
const page = Number((url.match(/&page=(\\d+)/) || [null, 1])[1])
if (page <= state.pages.length) {
  process.stdout.write(state.pages[page - 1])
} else {
  process.stderr.write('gh api: Not Found')
  process.exit(1)
}
`
  }


  // execFileSync spawns GH as a single binary path, so a node-based stub
  // needs a wrapper shell script (the same trick the tap's tests use).
  function makeWrapper(inner) {
    const wrapperPath = join(stubDir, 'patrol-gh-wrapper.tmp.sh')
    require('node:fs').writeFileSync(
      wrapperPath,
      `#!/usr/bin/env bash\nexec ${process.execPath} ${inner} "$@"\n`,
      { mode: 0o755 },
    )
    return wrapperPath
  }

  it('aggregates pages and filters to the burst class and window', () => {
    // Two full pages then a partial third: 100 + 100 + 40 raw runs,
    // already in the projected shape the --jq flag emits (the raw count
    // on the marker line includes the non-pull_request_target runs, so
    // a mixed full page still pages on, the tap #846 lesson).
    const mkLines = (n, offset) =>
      Array.from({ length: n }, (_, i) => `${offset + i}\tPR Verifier\t2026-12-06T06:00:00Z\thive/adopt-x`).join('\n')
    const pages = [
      `# page_runs 100\n${mkLines(60, 0)}\n`,
      `# page_runs 100\n${mkLines(60, 2000)}\n`,
      `# page_runs 40\n${mkLines(40, 4000)}\n`,
    ]
    const statePath = join(stubDir, 'patrol-pages.json.tmp')
    const ghPath = join(stubDir, 'patrol-gh.tmp.mjs')
    require('node:fs').writeFileSync(statePath, JSON.stringify({ pages }))
    require('node:fs').writeFileSync(ghPath, stubGh())
    const out = run(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}' '${statePath}'`),
      LOOKBACK_HOURS: '26',
      NOW: '2026-12-06T12:00:00Z',
    })
    const lines = out.split('\n').filter((l) => l !== '')
    // sanity: the fixture is exactly three pages
    expect(pages.length).toBe(3)
    // 60 + 60 runs from the full pages, 40 from the partial one; no
    // marker lines survive into the list-runs contract.
    expect(lines.length).toBe(160)
    expect(out).not.toContain('# page_runs')
    require('node:fs').rmSync(statePath, { force: true })
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('survives a page whose projected output exceeds the 1 MiB default maxBuffer (#4049)', () => {
    // Regression pin for the live burst shape: the raw 2026-12-04/05
    // page was 1,085,760 bytes / 74 runs and killed the unprojected
    // call with spawnSync gh ENOBUFS at the default 1 MiB maxBuffer on
    // page 1, before pagination ran. The stub ignores the --jq argv (a
    // real gh runs it server-side), so this page deliberately travels
    // the full child stdout pipe at over 1 MiB and proves the CLI's
    // own maxBuffer bound holds. Most runs are out-of-window so the
    // CLI's own stdout stays small; the marker reads partial so
    // pagination stops after page 1 (the point is the buffer, not the
    // paging).
    const pad = 'x'.repeat(1024)
    const inWindow = Array.from({ length: 10 }, (_, i) =>
      `${i}\tPR Verifier\t2026-12-06T06:00:00Z\tb/${pad}`,
    )
    const outOfWindow = Array.from({ length: 1100 }, (_, i) =>
      `${10000 + i}\tPR Verifier\t2026-12-01T00:00:00Z\tb/${pad}`,
    )
    const bigPage = `# page_runs 40\n${inWindow.concat(outOfWindow).join('\n')}\n`
    expect(bigPage.length).toBeGreaterThan(1024 * 1024)
    const statePath = join(stubDir, 'patrol-bigpage.json.tmp')
    const ghPath = join(stubDir, 'patrol-gh-big.tmp.mjs')
    require('node:fs').writeFileSync(statePath, JSON.stringify({ pages: [bigPage] }))
    require('node:fs').writeFileSync(ghPath, stubGh())
    const out = run(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}' '${statePath}'`),
      LOOKBACK_HOURS: '26',
      NOW: '2026-12-06T12:00:00Z',
    })
    const lines = out.split('\n').filter((l) => l !== '')
    expect(lines.length).toBe(10)
    expect(lines[0].startsWith('0\t')).toBe(true)
    require('node:fs').rmSync(statePath, { force: true })
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('exits 1 on a failed query (no false all-clear)', () => {
    const ghPath = join(stubDir, 'patrol-gh-fail.tmp.mjs')
    require('node:fs').writeFileSync(
      ghPath,
      '#!/usr/bin/env node\nprocess.stderr.write("gh api: Not Found")\nprocess.exit(1)\n',
    )
    const code = runExit(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}'`),
    })
    expect(code).toBe(1)
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('exits 0 and prints nothing on a clean window', () => {
    const ghPath = join(stubDir, 'patrol-gh-empty.tmp.mjs')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node\nprocess.stdout.write('# page_runs 0\\n')\n`,
    )
    const out = run(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}'`),
    })
    expect(out).toBe('')
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('honors NOW for the list-runs window (no time-bomb as the clock moves)', () => {
    // The CLI tests above freeze the clock with NOW against fixture
    // created_at values; before NOW was plumbed into list-runs the
    // window used the real clock, so those tests aged out and started
    // failing once the wall clock passed the newest created_at +
    // LOOKBACK_HOURS. Two-sided pin: the same fixture page is kept at
    // one NOW and dropped at a later NOW, so the assertion holds
    // whatever the real clock says.
    const mkLines = (n, offset, createdAt) =>
      Array.from({ length: n }, (_, i) => `${offset + i}\tPR Verifier\t${createdAt}\thive/adopt-x`).join('\n')
    const pages = [`# page_runs 40\n${mkLines(40, 0, '2026-12-06T06:00:00Z')}\n`]
    const statePath = join(stubDir, 'patrol-now-pages.json.tmp')
    const ghPath = join(stubDir, 'patrol-now-gh.tmp.mjs')
    require('node:fs').writeFileSync(statePath, JSON.stringify({ pages }))
    require('node:fs').writeFileSync(ghPath, stubGh())
    const runWith = (nowIso) =>
      run(['list-runs'], {
        REPOSITORY: 'kubestellar/console-kb',
        GH: makeWrapper(`'${ghPath}' '${statePath}'`),
        LOOKBACK_HOURS: '26',
        NOW: nowIso,
      }).split('\n').filter((l) => l !== '')
    // In window: NOW 6h after the fixture created_at keeps all 40.
    expect(runWith('2026-12-06T12:00:00Z').length).toBe(40)
    // Aged out: NOW past fixture + LOOKBACK_HOURS drops every line.
    expect(runWith('2026-12-08T12:00:00Z')).toEqual([])
    require('node:fs').rmSync(statePath, { force: true })
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('exits 1 on a malformed NOW', () => {
    const ghPath = join(stubDir, 'patrol-gh-now-bad.tmp.mjs')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node\nprocess.stdout.write('# page_runs 0\\n')\n`,
    )
    const code = runExit(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}'`),
      NOW: 'not-a-date',
    })
    expect(code).toBe(1)
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('exits 1 on a malformed LOOKBACK_HOURS', () => {
    const ghPath = join(stubDir, 'patrol-gh-empty.tmp.mjs')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node\nprocess.stdout.write('# page_runs 0\\n')\n`,
    )
    const code = runExit(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}'`),
      LOOKBACK_HOURS: 'soon',
    })
    expect(code).toBe(1)
    require('node:fs').rmSync(ghPath, { force: true })
  })

  it('exits 1 when REPOSITORY is missing', () => {
    expect(runExit(['list-runs'], {})).toBe(1)
  })
})

describe('CLI patrol-body', () => {
  it('renders the run table from a piped list-runs TSV on stdin', () => {
    // The pipe is the real workflow wiring (list-runs | patrol-body);
    // this test exists because the first implementation read stdin
    // through require() in an ESM module, which throws and swallowed
    // into a silent clean-window body - the exact false all-clear
    // shape this patrol must never produce.
    const out = run(
      ['patrol-body'],
      {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: '2026-12-06 12:00 UTC',
      },
      '47255330907\tPR Verifier\t2026-12-04T02:55:48Z\thive/adopt-3936\n',
    )
    expect(out).toContain('## pull_request_target startup_failure burst')
    expect(out).toContain('| [47255330907](https://github.com/kubestellar/console-kb/actions/runs/47255330907) | PR Verifier | 2026-12-04T02:55:48Z | `hive/adopt-3936` |')
    expect(out).toContain('**1 run(s) across 1 branch(es).**')
  })

  it('renders the clean-window body when stdin is empty', () => {
    const out = run(['patrol-body'], {
      REPOSITORY: 'kubestellar/console-kb',
      NOW: '2026-12-06 12:00 UTC',
    })
    expect(out).toContain('## pull_request_target startup_failure burst')
    expect(out).not.toContain('| Run | Workflow | Created | Branch |')
  })

  it('exits 1 when REPOSITORY is missing', () => {
    expect(runExit(['patrol-body'], {})).toBe(1)
  })
})

describe('CLI mode guard', () => {
  it('exits 1 on an unknown mode', () => {
    expect(runExit(['nonsense'], { REPOSITORY: 'a/b' })).toBe(1)
  })
})

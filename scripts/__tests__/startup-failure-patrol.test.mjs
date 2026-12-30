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
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildRunsUrl,
  buildStuckQueuedUrl,
  buildStuckInprogressUrl,
  lookbackCutoff,
  filterRunsToWindow,
  stripPageMarkers,
  renderRunTsv,
  parseRunTsv,
  mdEscapeField,
  renderPatrolBody,
  renderCleanWindowBody,
  buildPatrolSummaryRecord,
  patrolStatus,
  PATROL_SUMMARY_ROWS,
  STUCK_ACTION_VOCABULARY,
  STUCK_INPROGRESS_ACTION_VOCABULARY,
  UNVALIDATED_ACTION_VOCABULARY,
  hasMorePages,
  pageRunCount,
  stuckQueuedStatus,
  stuckInprogressStatus,
  unvalidatedStatus,
  eventCallerStatus,
  buildEventCallerFailureUrl,
  EVENT_CALLER_WATCH_TABLE,
  EVENT_CALLER_WATCH_NAMES,
  buildEventCallerPageJq,
  DEFAULT_EVENT_CALLER_WINDOW_HOURS,
  EVENT_CALLER_MAX_PAGES,
  buildUnvalidatedCandidatesUrl,
  buildRunJobsCountUrl,
  buildCommitPullsUrl,
  buildPullsByHeadUrl,
  classifyUnvalidatedCandidate,
  UNVALIDATED_CANDIDATES_JQ,
  UNVALIDATED_PULL_ASSOCIATION_JQ,
  UNVALIDATED_PULLS_BY_HEAD_JQ,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  PER_PAGE,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_STUCK_THRESHOLD_HOURS,
  DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS,
  DEFAULT_UNVALIDATED_WINDOW_HOURS,
  DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS,
  unvalidatedFetchCutoff,
  filterUnvalidatedCandidatesToWindow,
  PAGE_RUNS_PREFIX,
} from '../lib/startup-failure-patrol.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const CLI = join(REPO_ROOT, 'scripts', 'startup-failure-patrol.mjs')

const NOW = new Date('2026-12-06T12:00:00Z')

function run(args, env, stdin = '') {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, POLICY_CUTOFF: '1970-01-01T00:00:00Z', ...env },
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

// Same spawn shape as the stubbed-gh describes around it (CLI subprocess
// + bash wrapper + Node stub per call), so the same 30s ceiling applies
// here rather than only to the modes added later.
describe('CLI list-runs (stubbed gh)', { timeout: 30_000 }, () => {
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
if (url.includes('/actions/policies')) {
  process.stderr.write('gh api: HTTP 403')
  process.exit(1)
}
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

  it('drops a pre-policy run through the real CLI when the policy API is forbidden', () => {
    const statePath = join(stubDir, 'patrol-policy.json.tmp')
    const ghPath = join(stubDir, 'patrol-gh-policy.tmp.mjs')
    const pre = '10\tPR Verifier\t2026-12-09T15:14:00Z\told'
    const current = '11\tPR Verifier\t2026-12-09T15:27:20Z\tcurrent'
    require('node:fs').writeFileSync(statePath, JSON.stringify({ pages: [`# page_runs 2\n${pre}\n${current}\n`] }))
    require('node:fs').writeFileSync(ghPath, stubGh())

    const out = run(['list-runs'], {
      REPOSITORY: 'kubestellar/console-kb',
      GH: makeWrapper(`'${ghPath}' '${statePath}'`),
      NOW: '2026-12-10T12:00:00Z',
      POLICY_CUTOFF: '',
    })

    expect(out).toBe(`${current}\n`)
  })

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

describe('CLI clean-window-body', () => {
  it('renders the resolution comment the close condition was waiting for', () => {
    // The tracker's close condition - "the burst clears AND a patrol
    // window reports a clean pass" - had no detector for its second
    // half: every post-list workflow step is gated on
    // run_count != '0', so the patrol went silent exactly when the
    // tracker needed its all-clear. This mode is that all-clear; pin
    // its contract so the body keeps naming the clean window, the
    // close condition, and the human-closes rule.
    const out = run(['clean-window-body'], {
      REPOSITORY: 'kubestellar/console-kb',
      NOW: '2026-12-08 07:00 UTC',
      PATROL_RUN_URL: 'https://github.com/kubestellar/console-kb/actions/runs/1',
    })
    expect(out).toContain('## Clean window: pull_request_target startup_failure burst')
    expect(out).toContain('**zero** `pull_request_target` workflow runs that concluded `startup_failure` in the last 26 hours.')
    expect(out).toContain('| **Repository** | `kubestellar/console-kb` |')
    expect(out).toContain('| **Clean window reported** | 2026-12-08 07:00 UTC |')
    expect(out).toContain('| **Patrol run** | https://github.com/kubestellar/console-kb/actions/runs/1 |')
    expect(out).toContain('This is the close condition this issue was waiting on')
    expect(out).toContain('stays open until the burst clears **and** a patrol window reports a clean pass')
    expect(out).toContain('the patrol deliberately does not close it itself, so ending an incident stays a human act')
    expect(out).toContain('If the burst recurs, the patrol files or comments on this issue again')
    expect(out).toContain('startup-failure patrol workflow')
  })

  it('omits the patrol-run row when no URL is given and honors LOOKBACK_HOURS', () => {
    const out = run(['clean-window-body'], {
      REPOSITORY: 'kubestellar/console-kb',
      LOOKBACK_HOURS: '48',
    })
    expect(out).toContain('in the last 48 hours.')
    expect(out).not.toContain('| **Patrol run** |')
  })

  it('never renders a run table or a burst counts line (it is the all-clear, not a report)', () => {
    const out = run(['clean-window-body'], { REPOSITORY: 'kubestellar/console-kb' })
    expect(out).not.toContain('| Run | Workflow | Created | Branch |')
    expect(out).not.toContain('run(s) across')
  })

  it('escapes a hostile repository value in the detail table', () => {
    const out = run(['clean-window-body'], {
      REPOSITORY: 'ev`il|[b](https://evil.example/x)/kb',
    })
    expect(out).not.toContain('`ev`il')
    expect(out).toContain('ev&#96;il')
  })

  it('exits 1 when REPOSITORY is missing', () => {
    expect(runExit(['clean-window-body'], {})).toBe(1)
  })

  it('exits 1 on a malformed LOOKBACK_HOURS rather than widening the window', () => {
    expect(runExit(['clean-window-body'], {
      REPOSITORY: 'kubestellar/console-kb',
      LOOKBACK_HOURS: 'soon',
    })).toBe(1)
  })
})

describe('CLI patrol-summary', () => {
  it('emits the one-line record and exits 0 on a clean window (pass)', () => {
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
    })
    // The three-legged record (issue #4188 then #4197) plus the
    // unvalidated legs (the docs #7929 port) and the unvalidated
    // arm's action (issue #4234): the stuck legs default
    // to the literal unknown - never clean - when the caller binds no
    // stuck env, the stuck arm's action defaults to unknown too -
    // never none, the measured did-nothing word - and the
    // unvalidated legs and the unvalidated arm's action carry the
    // same absent-measurement polarity (the console #25737/#25768
    // landed shapes, the docs #7930 shape, one window later). The
    // stuck-inprogress legs (issue #4532, the #4529 workflow half's
    // record half) carry the same absent-measurement polarity - the
    // finished-jobs residue window sits between the stuck-queued and
    // unvalidated legs, matching the workflow's step order.
    expect(out).toBe(
      '{"event":"startup-failure-patrol-summary","level":"info","status":"pass","run_count":"0","stuck_status":"unknown","stuck_run_count":"unknown","stuck_action":"unknown","stuck_inprogress_status":"unknown","stuck_inprogress_run_count":"unknown","stuck_inprogress_action":"unknown","unvalidated_status":"unknown","unvalidated_run_count":"unknown","unvalidated_action":"unknown","event_caller_status":"unknown","event_caller_run_count":"unknown","event_caller_action":"unknown","lookback_hours":26,"action":"none"}\n',
    )
  })

  it('emits the record and exits 0 on a detected burst (the incident, not a patrol failure)', () => {
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'burst',
      RUN_COUNT: '81',
      PATROL_ACTION: 'issue',
    })
    expect(out).toContain('"status":"burst"')
    expect(out).toContain('"run_count":"81"')
    expect(out).toContain('"action":"issue"')
  })

  it('emits run_count as a string so "unknown" can never parse as a clean zero', () => {
    // After a failed query the count is the literal "unknown"; the
    // record must keep it textual (and level error) so nothing
    // reading the record numerically mistakes it for 0. exit 1 is
    // this mode's contract on query_error, so assert through the
    // spawn result rather than the throwing run() helper.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'query_error',
        RUN_COUNT: 'unknown',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('"level":"error"')
    expect(result.stdout).toContain('"status":"query_error"')
    expect(result.stdout).toContain('"run_count":"unknown"')
  })

  it('exits 1 on query_error AFTER emitting the record, so the failure stays grep-able', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'query_error',
        RUN_COUNT: 'unknown',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('"status":"query_error"')
  })

  it('exits 1 on an unexpected status value after emitting the record', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'weird',
        RUN_COUNT: '5',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('"status":"weird"')
  })

  it('keeps the step-summary table off stdout and writes it only to $GITHUB_STEP_SUMMARY', () => {
    // The stdout contract is the single JSON line (a body pipe or a
    // tee'd log must never see the markdown table mixed in); the
    // table goes to the file $GITHUB_STEP_SUMMARY names, when set,
    // and nowhere when unset (local runs stay clean).
    const dir = mkdtempSync(join(tmpdir(), 'patrol-summary-'))
    const summaryPath = join(dir, 'step-summary.md')
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'burst',
      RUN_COUNT: '81',
      PATROL_ACTION: 'issue',
      GITHUB_STEP_SUMMARY: summaryPath,
    })
    expect(out.trim()).not.toContain('|')
    const summary = readFileSync(summaryPath, 'utf8')
    expect(summary).toContain('## Startup Failure Patrol')
    expect(summary).toContain('| Status | burst |')
    expect(summary).toContain('| Runs in window | 81 |')
    // the two new table rows (issue #4188): a record field without a
    // row is invisible in the summary tab
    expect(summary).toContain('| Stuck-queued status | unknown |')
    expect(summary).toContain('| Runs stuck queued | unknown |')
    expect(summary).toContain('| Lookback (h) | 26 |')
    expect(summary).toContain('| Action | issue |')
    rmSync(dir, { recursive: true, force: true })
  })

  it('defaults PATROL_ACTION to "unknown" when the workflow did not report one', () => {
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
    })
    expect(out).toContain('"action":"unknown"')
  })

  // ── the stuck legs ride the record (issue #4188, the console
  // #25737 landed shape): a bound stuck window reaches the one
  // grep-able line, an unbound one reads unknown - never clean - and
  // the exit contract keeps a dead stuck query red through this
  // if: always() step while a detection stays an incident marker. ──
  it('STUCK_STATUS and STUCK_RUN_COUNT ride the record when set', () => {
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      STUCK_STATUS: 'stuck',
      STUCK_RUN_COUNT: '3',
    })
    expect(out).toContain('"stuck_status":"stuck"')
    expect(out).toContain('"stuck_run_count":"3"')
    // a detection is an incident marker, not a patrol failure: the
    // alarm exit belongs to the stuck step that filed the tracker
  })

  it('an invalid STUCK_STATUS is rejected, not emitted', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'green',
        STUCK_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid STUCK_STATUS 'green' (expected clean|stuck|query_error)")
    // fail-fast before any emission: the record is not emitted with a
    // value nothing can interpret
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a STUCK_RUN_COUNT that disagrees with STUCK_STATUS is rejected', () => {
    // clean pairs with 0, stuck with a positive integer, query_error
    // with the literal unknown: a disagreeing pair is a broken
    // binding, not a measurement.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'clean',
        STUCK_RUN_COUNT: '7',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("STUCK_RUN_COUNT '7' does not match STUCK_STATUS 'clean'")
  })

  it('an unknown STUCK_STATUS riding a numeric STUCK_RUN_COUNT is rejected', () => {
    // The one pair the mode itself can never produce: a successful
    // stuck query prints status=clean|stuck, a dead query exits before
    // any output. unknown/3 is a broken binding, not a measurement,
    // and must fail fast like every other disagreeing pair - the CLI
    // header contract says so ("a disagreeing pair exits 1"), and a
    // record carrying an unmeasured status plus a numeric count is a
    // mixed verdict a log pipeline can misread as a stuck count.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'unknown',
        STUCK_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("STUCK_RUN_COUNT '3' does not match STUCK_STATUS 'unknown' (expected unknown)")
    // fail-fast before any emission
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a numeric STUCK_RUN_COUNT with no STUCK_STATUS bound is rejected', () => {
    // The same broken binding through the absent arm: only the
    // fallback pair unknown/unknown (or no bindings at all) reads as
    // an unmeasured window, never a half-measured one.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("STUCK_RUN_COUNT '3' does not match STUCK_STATUS 'unknown' (expected unknown)")
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('an unknown STUCK_STATUS with the unknown STUCK_RUN_COUNT still records the absent measurement', () => {
    // The workflow binding's own fallback pair (`steps.stuck.outputs.
    // status || 'unknown'` / `... || 'unknown'` when the stuck step
    // was skipped or died before publishing): the same absent
    // measurement as leaving both unbound, never an error, never
    // clean.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      STUCK_STATUS: 'unknown',
      STUCK_RUN_COUNT: 'unknown',
    })
    expect(out).toContain('"stuck_status":"unknown"')
    expect(out).toContain('"stuck_run_count":"unknown"')
  })

  it('a fractional STUCK_RUN_COUNT is rejected under a stuck status', () => {
    // queryRunCount only ever emits digit-only counts, so a bound
    // 1.5 is a broken capture; the diagnostic itself says "a
    // positive integer" and the guard must mean it.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '1.5',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("STUCK_RUN_COUNT '1.5' does not match STUCK_STATUS 'stuck' (expected a positive integer)")
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  // ── the unvalidated arm's count cross-check (the #4224 twin of the
  // stuck arm's unknown-pair and fractional arms above): the
  // merged-without-validation step publishes both legs to
  // $GITHUB_OUTPUT before its alarm branch, so the only source of a
  // mixed unknown/numeric pair or a fractional count is a broken env
  // binding - the same class the fail-fast rule exists for. The
  // unvalidated arm skipped both checks the stuck arm carries (its
  // guard ran only when the status was NOT the literal unknown, and
  // it delegated the count check to runCountStatus, which accepts
  // any positive finite number), so both pairs below emitted a
  // record and exited 0 before this suite's arms landed.
  it('an unknown UNVALIDATED_STATUS riding a numeric UNVALIDATED_RUN_COUNT is rejected', () => {
    // The one pair the mode itself can never produce: a successful
    // unvalidated query prints status=clean|detected, a dead query
    // exits before any output. unknown/3 is a broken binding, not a
    // measurement, and must fail fast like every other disagreeing
    // pair - the same silent-pass class the stuck arm's twin (above)
    // closes on its own leg.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'unknown',
        UNVALIDATED_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("UNVALIDATED_RUN_COUNT '3' does not match UNVALIDATED_STATUS 'unknown' (expected unknown)")
    // fail-fast before any emission
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a numeric UNVALIDATED_RUN_COUNT with no UNVALIDATED_STATUS bound is rejected', () => {
    // The same broken binding through the absent arm: only the
    // fallback pair unknown/unknown (or no bindings at all) reads as
    // an unmeasured window, never a half-measured one.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("UNVALIDATED_RUN_COUNT '3' does not match UNVALIDATED_STATUS 'unknown' (expected unknown)")
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('an unknown UNVALIDATED_STATUS with the unknown UNVALIDATED_RUN_COUNT still records the absent measurement', () => {
    // The workflow binding's own fallback pair (`steps.unvalidated.
    // outputs.status || 'unknown'` / `... || 'unknown'` when the
    // unvalidated step was skipped or died before publishing): the
    // same absent measurement as leaving both unbound, never an
    // error, never clean.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      UNVALIDATED_STATUS: 'unknown',
      UNVALIDATED_RUN_COUNT: 'unknown',
    })
    expect(out).toContain('"unvalidated_status":"unknown"')
    expect(out).toContain('"unvalidated_run_count":"unknown"')
  })

  it('a fractional UNVALIDATED_RUN_COUNT is rejected under a detected status', () => {
    // countZeroJobRuns only ever emits digit-only counts, so a bound
    // 1.5 is a broken capture; the diagnostic itself says "a
    // positive integer" and the unvalidated arm's guard must mean
    // it, the same digit-only shape the stuck arm's twin demands
    // (runCountStatus accepts any positive finite number, so the
    // delegation let 1.5 through as detected).
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '1.5',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("UNVALIDATED_RUN_COUNT '1.5' does not match UNVALIDATED_STATUS 'detected' (expected a positive integer)")
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('exits 1 on a stuck query_error AFTER emitting the record', () => {
    // The summary step runs if: always(), so it is the step that can
    // wash the stuck step's own red out; the exit must not let it.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'query_error',
        STUCK_RUN_COUNT: 'unknown',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('"stuck_status":"query_error"')
    expect(result.stdout).toContain('"level":"error"')
  })

  it('a detected stuck window exits 0 (the alarm exit belongs to the stuck step)', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('"stuck_status":"stuck"')
  })

  // ── the stuck arm's action leg (issue #4197, the console #25766
  // class): the burst arm's `action` names only the burst steps'
  // filings, so without `stuck_action` a run whose stuck arm filed
  // or commented on the stuck tracker records action "none" - a
  // filing reads as an idle run in the one grep-able line ──────────
  it('STUCK_ACTION rides the record when set, beside the stuck measurements', () => {
    // The filing run: a clean burst window whose stuck arm filed the
    // stuck tracker. Without the leg this record reads action
    // "none" on the run that opened a tracker (the exact shape the
    // console sibling's run 48952130560 caught).
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
      STUCK_STATUS: 'stuck',
      STUCK_RUN_COUNT: '2',
      STUCK_ACTION: 'issue',
    })
    expect(out).toContain('"stuck_action":"issue"')
    // the burst legs stay unchanged: the leg is additive, not a rename
    expect(out).toContain('"action":"none"')
    expect(out).toContain('"stuck_status":"stuck"')
  })

  it('an unbound STUCK_ACTION reads unknown, never the measured did-nothing none', () => {
    // The absent-measurement polarity the measurement legs carry,
    // applied to the action: "none" is a MEASURED clean window (the
    // stuck arm ran, found nothing, did nothing); a caller that binds
    // no STUCK_ACTION (a by-hand run, the workflow before its binding
    // half lands) must not read as that measured word.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      STUCK_STATUS: 'stuck',
      STUCK_RUN_COUNT: '2',
    })
    expect(out).toContain('"stuck_action":"unknown"')
  })

  it('an invalid STUCK_ACTION is rejected before any emission', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        STUCK_STATUS: 'stuck',
        STUCK_RUN_COUNT: '2',
        STUCK_ACTION: 'filed',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "invalid STUCK_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)",
    )
    // fail-fast before any emission: a partial record is worse than
    // none - it reads as a run that happened
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  // ── the unvalidated arm's action leg (issue #4234, the #4197
  // stuck_action class re-landed on the third window): the record's
  // `action` names only the burst steps' filings, and the unvalidated
  // step's alarm branch files its own tracker, so without
  // `unvalidated_action` a filing run records action "none" - the
  // exact silent-filing shape the stuck arm's leg closed ──────────
  it('UNVALIDATED_ACTION rides the record when set, beside the unvalidated measurements', () => {
    // The filing run: a clean burst window whose unvalidated arm
    // filed the unvalidated-merge tracker. Without the leg this
    // record reads action "none" on the run that opened a tracker.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
      UNVALIDATED_STATUS: 'detected',
      UNVALIDATED_RUN_COUNT: '12',
      UNVALIDATED_ACTION: 'issue',
    })
    expect(out).toContain('"unvalidated_action":"issue"')
    // the burst legs stay unchanged: the leg is additive, not a rename
    expect(out).toContain('"action":"none"')
    expect(out).toContain('"unvalidated_status":"detected"')
  })

  it('an unbound UNVALIDATED_ACTION reads unknown, never the measured did-nothing none', () => {
    // The absent-measurement polarity the measurement legs carry,
    // applied to the action: "none" is a MEASURED clean window (the
    // unvalidated arm ran, found zero unvalidated merges, did
    // nothing); a caller that binds no UNVALIDATED_ACTION (a by-hand
    // run, the workflow before its binding half lands) must not read
    // as that measured word.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      UNVALIDATED_STATUS: 'detected',
      UNVALIDATED_RUN_COUNT: '12',
    })
    expect(out).toContain('"unvalidated_action":"unknown"')
  })

  it('an invalid UNVALIDATED_ACTION is rejected before any emission', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        UNVALIDATED_STATUS: 'detected',
        UNVALIDATED_RUN_COUNT: '12',
        UNVALIDATED_ACTION: 'filed',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "invalid UNVALIDATED_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)",
    )
    // fail-fast before any emission: a partial record is worse than
    // none - it reads as a run that happened
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  // ── the event-caller arm's guard twins (issue #4311's legs, the
  // #4296 folded finding): the fourth window's unknown-pair and
  // action-vocabulary guards landed with zero tests while every
  // sibling leg above carried both. The pair the mode itself can
  // never print (a successful event-caller query publishes
  // status=clean|detected, a dead query exits before any output) and
  // a typo'd action word have only one source: a broken workflow env
  // binding - the same fail-fast class the stuck and unvalidated
  // twins document. These are the spawn arms that prove the
  // fail-fast is BEFORE any emission (the in-process suite's mocked
  // process.exit returns, so it cannot observe the stop itself)
  // ─────────────────────────────────────────────────────────────
  it('an unknown EVENT_CALLER_STATUS riding a numeric EVENT_CALLER_RUN_COUNT is rejected', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'unknown',
        EVENT_CALLER_RUN_COUNT: '3',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("EVENT_CALLER_RUN_COUNT '3' does not match EVENT_CALLER_STATUS 'unknown' (expected unknown)")
    // fail-fast before any emission
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('an invalid EVENT_CALLER_ACTION is rejected before any emission', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'none',
        EVENT_CALLER_STATUS: 'detected',
        EVENT_CALLER_RUN_COUNT: '12',
        EVENT_CALLER_ACTION: 'filed',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "invalid EVENT_CALLER_ACTION 'filed' (expected none|issue|comment|cancel_clean|unknown)",
    )
    // fail-fast before any emission: a partial record is worse than
    // none - it reads as a run that happened
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  // ── the run-wide action leg's guards (issue #4238, the tap #1028
  // class wired here): PATROL_ACTION is the one leg the workflow
  // already binds (the summary step's env map reads env.PATROL_ACTION),
  // and before these guards it was also the only unguarded one - a
  // typo'd binding emitted verbatim into the one grep-able line at
  // exit 0, and a status/action pair the workflow's own step gating
  // can never produce (pass with a filing word, burst with the
  // measured did-nothing none) emitted the same way ──────────────
  it('an invalid PATROL_ACTION is rejected before any emission', () => {
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'coment',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "invalid PATROL_ACTION 'coment' (expected none|issue|comment|clean_window|skipped|unknown)",
    )
    // fail-fast before any emission: a plausible-looking typo emitted
    // as the record's action word is the caller-bug class the arm
    // action guards exist for
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a pass window rejects a filing PATROL_ACTION (the burst steps never ran)', () => {
    // The burst steps are gated on run_count != '0', so a pass window
    // cannot have filed; a pass/issue record is a crossed binding, not
    // a measurement.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'pass',
        RUN_COUNT: '0',
        PATROL_ACTION: 'issue',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "PATROL_ACTION 'issue' does not match PATROL_STATUS 'pass' (expected none|clean_window|unknown)",
    )
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a burst window rejects the measured did-nothing none (the invisible-filing shape)', () => {
    // A burst window always reaches a filing arm (comment or issue -
    // one of the two burst steps must have run), so burst/none is the
    // exact silent-filing shape the arm action legs exist to close: a
    // run that opened a tracker reading as an idle run in the one
    // grep-able line.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'burst',
        RUN_COUNT: '81',
        PATROL_ACTION: 'none',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "PATROL_ACTION 'none' does not match PATROL_STATUS 'burst' (expected issue|comment|unknown)",
    )
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a burst window rejects clean_window (that word is the clean-window step\'s alone)', () => {
    // The resolution word belongs to the run_count == '0' step; on a
    // burst window it is a crossed binding.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'burst',
        RUN_COUNT: '81',
        PATROL_ACTION: 'clean_window',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "PATROL_ACTION 'clean_window' does not match PATROL_STATUS 'burst' (expected issue|comment|unknown)",
    )
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('a query_error window rejects any filing or resolution PATROL_ACTION', () => {
    // Every burst step sits behind the list step's success, so a dead
    // query reached no arm at all; the record's `unknown` (this
    // workflow writes nothing on that arm) or the documented
    // dead-query word `skipped` are the only readings.
    const result = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'query_error',
        RUN_COUNT: 'unknown',
        PATROL_ACTION: 'issue',
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "PATROL_ACTION 'issue' does not match PATROL_STATUS 'query_error' (expected unknown|skipped)",
    )
    expect(result.stdout || '').not.toContain('startup-failure-patrol-summary')
  })

  it('the coherent pairs still emit: pass/none, pass/clean_window, burst/issue, burst/comment, query_error/skipped', () => {
    // Every status/action pair the workflow's own step gating
    // produces, plus the tap-shaped dead-query word, must keep
    // emitting - the guards reject only the crossed bindings.
    const passNone = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'none',
    })
    expect(passNone).toContain('"action":"none"')
    const passClean = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
      PATROL_ACTION: 'clean_window',
    })
    expect(passClean).toContain('"action":"clean_window"')
    const burstIssue = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'burst',
      RUN_COUNT: '81',
      PATROL_ACTION: 'issue',
    })
    expect(burstIssue).toContain('"action":"issue"')
    const burstComment = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'burst',
      RUN_COUNT: '81',
      PATROL_ACTION: 'comment',
    })
    expect(burstComment).toContain('"action":"comment"')
    // the query_error pair exits 1 by the mode's own exit rule after
    // emitting, so assert through the spawn result
    const deadQuery = spawnSync(process.execPath, [CLI, 'patrol-summary'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        REPOSITORY: 'kubestellar/console-kb',
        PATROL_STATUS: 'query_error',
        RUN_COUNT: 'unknown',
        PATROL_ACTION: 'skipped',
      },
    })
    expect(deadQuery.status).toBe(1)
    expect(deadQuery.stdout).toContain('"action":"skipped"')
  })

  it('an unbound PATROL_ACTION keeps every status (the one-sided rule)', () => {
    // A caller that binds no PATROL_ACTION (a by-hand run, a sibling
    // port) is unmeasured, not wrong: the absent binding must not be
    // refused by the coherence guards - the same one-sided rule the
    // stuck and unvalidated coherence checks carry.
    const out = run(['patrol-summary'], {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'burst',
      RUN_COUNT: '81',
    })
    expect(out).toContain('"action":"unknown"')
    expect(out).toContain('"status":"burst"')
  })

  it('fails fast on each missing required env var', () => {
    const base = {
      REPOSITORY: 'kubestellar/console-kb',
      PATROL_STATUS: 'pass',
      RUN_COUNT: '0',
    }
    for (const missing of ['REPOSITORY', 'PATROL_STATUS', 'RUN_COUNT']) {
      const env = { ...base }
      delete env[missing]
      expect(runExit(['patrol-summary'], env), `missing ${missing}`).toBe(1)
    }
  })
})

describe('patrolStatus vocabulary', () => {
  it('maps zero to pass (the clean window) and a positive count to burst', () => {
    expect(patrolStatus('0')).toBe('pass')
    expect(patrolStatus(0)).toBe('pass')
    expect(patrolStatus('81')).toBe('burst')
    expect(patrolStatus(1)).toBe('burst')
  })

  it('maps the literal unknown and any non-numeric value to query_error', () => {
    expect(patrolStatus('unknown')).toBe('query_error')
    expect(patrolStatus('')).toBe('query_error')
    expect(patrolStatus('NaN')).toBe('query_error')
    expect(patrolStatus('-3')).toBe('query_error')
  })
})

describe('buildPatrolSummaryRecord', () => {
  it('builds the bounded record with run_count kept textual', () => {
    const record = buildPatrolSummaryRecord({
      status: 'burst',
      runCount: '81',
      lookbackHours: 26,
      action: 'issue',
    })
    expect(record).toEqual({
      level: 'info',
      status: 'burst',
      run_count: '81',
      stuck_status: 'unknown',
      stuck_run_count: 'unknown',
      stuck_action: 'unknown',
      stuck_inprogress_status: 'unknown',
      stuck_inprogress_run_count: 'unknown',
      stuck_inprogress_action: 'unknown',
      unvalidated_status: 'unknown',
      unvalidated_run_count: 'unknown',
      unvalidated_action: 'unknown',
      event_caller_status: 'unknown',
      event_caller_run_count: 'unknown',
      event_caller_action: 'unknown',
      lookback_hours: 26,
      action: 'issue',
    })
  })

  it('marks query_error records level error and keeps unknown textual', () => {
    const record = buildPatrolSummaryRecord({
      status: 'query_error',
      runCount: 'unknown',
      lookbackHours: 26,
      action: 'skipped',
    })
    expect(record.level).toBe('error')
    expect(record.run_count).toBe('unknown')
    expect(record.action).toBe('skipped')
    // the stuck and unvalidated legs carry the same
    // absent-measurement polarity
    expect(record.stuck_status).toBe('unknown')
    expect(record.stuck_run_count).toBe('unknown')
    expect(record.unvalidated_status).toBe('unknown')
    expect(record.unvalidated_run_count).toBe('unknown')
  })

  it('defaults lookback to the patrol default and action to unknown', () => {
    const record = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(record.lookback_hours).toBe(DEFAULT_LOOKBACK_HOURS)
    expect(record.action).toBe('unknown')
  })

  // ── the stuck-queued leg of the record (issue #4188, the console
  // #25737 landed shape: a patrol run measures TWO windows, and the
  // record must carry both or a detected stuck window reads as a
  // passing patrol in the one grep-able line) ──────────────────────
  it('carries the stuck window as part of the record, not a separate one', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'clean_window',
      stuckStatus: 'stuck',
      stuckRunCount: '3',
    })
    expect(record.stuck_status).toBe('stuck')
    expect(record.stuck_run_count).toBe('3')
    // the burst legs stay unchanged (additive, not a rename)
    expect(record.status).toBe('pass')
    expect(record.run_count).toBe('0')
  })

  it('omitted stuck legs default to unknown, never clean', () => {
    // The polarity rule every count in this record carries: an absent
    // measurement is "unknown", never a zero. A workflow edit that
    // drops the stuck env bindings must produce a record that cannot
    // be read as a clean stuck window - the same reason RUN_COUNT
    // stays the literal string "unknown" after a failed query.
    const record = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(record.stuck_status).toBe('unknown')
    expect(record.stuck_run_count).toBe('unknown')
  })

  it('a query_error stuck leg raises the record level; a detection stays info', () => {
    // The stuck step reds the job on a dead query (exit 1 under its
    // set -euo pipefail), but the record is emitted by the summary
    // step with if: always() - the record's own level line is where a
    // grep-able "error" appears for the dead stuck query, the same
    // encoding PATROL_STATUS=query_error already carries for the
    // burst leg.
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckStatus: 'query_error',
      stuckRunCount: 'unknown',
    })
    expect(record.level).toBe('error')
    // and a stuck detection is an incident marker, not a patrol
    // failure (the same level rule the burst leg carries)
    const detection = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckStatus: 'stuck',
      stuckRunCount: '3',
    })
    expect(detection.level).toBe('info')
  })

  it('PATROL_SUMMARY_ROWS renders the stuck legs beside the burst legs', () => {
    // The rows list is what the $GITHUB_STEP_SUMMARY table renders; a
    // record field without a row is invisible in the summary tab (the
    // one surface a green run leaves behind).
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('stuck_status')
    expect(keys).toContain('stuck_run_count')
    // order: the stuck legs follow the burst legs they shadow
    expect(keys.indexOf('stuck_status')).toBeGreaterThan(keys.indexOf('run_count'))
    expect(keys.indexOf('stuck_run_count')).toBeGreaterThan(keys.indexOf('run_count'))
  })

  // ── the stuck arm's action leg (issue #4197, the console #25766
  // class) ─────────────────────────────────────────────────────────
  it('carries the stuck arm action in the record, defaulting to unknown never none', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'none',
      stuckStatus: 'stuck',
      stuckRunCount: '2',
      stuckAction: 'issue',
    })
    expect(record.stuck_action).toBe('issue')
    // the burst arm's own action stays the burst word it was
    expect(record.action).toBe('none')
    // and an omitted stuck action defaults to the literal unknown -
    // never "none", the measured clean window's word
    const absent = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(absent.stuck_action).toBe('unknown')
  })

  it('a stuck action is descriptive, not a health signal: every word keeps the level rule', () => {
    // A filing run (stuck_action "issue" or "comment") is the patrol
    // DETECTING its class - the alarm exit belongs to the stuck step
    // that filed the tracker, so the record stays info-level exactly
    // like a detected burst; only the stuck measurement's own
    // query_error raises the level, and the action leg never does.
    const filing = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckStatus: 'stuck',
      stuckRunCount: '2',
      stuckAction: 'issue',
    })
    expect(filing.level).toBe('info')
    const clean = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckStatus: 'clean',
      stuckRunCount: '0',
      stuckAction: 'none',
    })
    expect(clean.level).toBe('info')
  })

  it('STUCK_ACTION_VOCABULARY is the closed five-word set the validation reads', () => {
    // The constant is the one source both the CLI validation and
    // these assertions read, so a word added to one without the other
    // fails here (the same drift guard the stuck status vocabulary
    // carries through stuckQueuedStatus).
    expect(STUCK_ACTION_VOCABULARY).toEqual(['none', 'issue', 'comment', 'cancel_clean', 'unknown'])
  })

  it('PATROL_SUMMARY_ROWS renders the stuck arm action beside the stuck measurements', () => {
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('stuck_action')
    // the action row sits with the stuck legs it names, after the
    // measurements and before the trailer rows
    expect(keys.indexOf('stuck_action')).toBeGreaterThan(keys.indexOf('stuck_run_count'))
    expect(keys.indexOf('lookback_hours')).toBeGreaterThan(keys.indexOf('stuck_action'))
  })

  // ── the unvalidated legs of the record (the port of docs' #7929:
  // a patrol run measures THREE windows, and the record must carry
  // the third or a detected unvalidated window reads as a passing
  // patrol in the one grep-able line) ─────────────────────────────
  it('carries the unvalidated window as part of the record, not a separate one', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'clean_window',
      unvalidatedStatus: 'detected',
      unvalidatedRunCount: '12',
    })
    expect(record.unvalidated_status).toBe('detected')
    expect(record.unvalidated_run_count).toBe('12')
    // the burst and stuck legs stay unchanged (additive, not a rename)
    expect(record.status).toBe('pass')
    expect(record.run_count).toBe('0')
    expect(record.stuck_status).toBe('unknown')
  })

  it('omitted unvalidated legs default to unknown, never clean', () => {
    // The polarity rule every count in this record carries: an absent
    // measurement is "unknown", never a zero. A workflow edit that
    // drops the unvalidated env bindings must produce a record that
    // cannot be read as a clean unvalidated window.
    const record = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(record.unvalidated_status).toBe('unknown')
    expect(record.unvalidated_run_count).toBe('unknown')
    // and the unvalidated arm's action (issue #4234): unbound reads
    // unknown, never the measured did-nothing "none"
    expect(record.unvalidated_action).toBe('unknown')
  })

  // ── the unvalidated arm's action leg in the record builder (issue
  // #4234, the #4197 stuck-action shape one window later) ──────────
  it('carries the unvalidated arm action in the record, defaulting to unknown never none', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'none',
      unvalidatedStatus: 'detected',
      unvalidatedRunCount: '12',
      unvalidatedAction: 'issue',
    })
    expect(record.unvalidated_action).toBe('issue')
    // the burst arm's own action stays the burst word it was
    expect(record.action).toBe('none')
    // and the stuck arm's action is untouched (additive, not a rename)
    expect(record.stuck_action).toBe('unknown')
  })

  it('an unvalidated action is descriptive, not a health signal: every word keeps the level rule', () => {
    // A filing run (unvalidated_action "issue" or "comment") is the
    // patrol DETECTING its class - the alarm exit belongs to the
    // unvalidated step that filed the tracker, so the record stays
    // info-level exactly like a detected burst; only the
    // unvalidated measurement's own query_error raises the level,
    // and the action leg never does.
    const filing = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      unvalidatedStatus: 'detected',
      unvalidatedRunCount: '12',
      unvalidatedAction: 'issue',
    })
    expect(filing.level).toBe('info')
    const clean = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      unvalidatedStatus: 'clean',
      unvalidatedRunCount: '0',
      unvalidatedAction: 'none',
    })
    expect(clean.level).toBe('info')
  })

  it('UNVALIDATED_ACTION_VOCABULARY is the closed five-word set the validation reads', () => {
    // The constant is the one source both the CLI validation and
    // these assertions read, so a word added to one without the other
    // fails here (the same drift guard the stuck action vocabulary
    // carries through STUCK_ACTION_VOCABULARY).
    expect(UNVALIDATED_ACTION_VOCABULARY).toEqual(['none', 'issue', 'comment', 'cancel_clean', 'unknown'])
  })

  it('PATROL_SUMMARY_ROWS renders the unvalidated arm action beside the unvalidated measurements', () => {
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('unvalidated_action')
    // the action row sits with the unvalidated legs it names, after
    // the measurements and before the trailer rows
    expect(keys.indexOf('unvalidated_action')).toBeGreaterThan(keys.indexOf('unvalidated_run_count'))
    expect(keys.indexOf('lookback_hours')).toBeGreaterThan(keys.indexOf('unvalidated_action'))
  })

  it('a query_error unvalidated leg raises the record level; a detection stays info', () => {
    // The unvalidated step reds the job on a dead query (exit 1 under
    // its set -euo pipefail), but the record is emitted by the
    // summary step with if: always() - the record's own level line is
    // where a grep-able "error" appears for the dead unvalidated
    // query, the same encoding the stuck and burst legs carry.
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      unvalidatedStatus: 'query_error',
      unvalidatedRunCount: 'unknown',
    })
    expect(record.level).toBe('error')
    // and an unvalidated detection is an incident marker, not a
    // patrol failure (the same level rule the burst and stuck legs
    // carry)
    const detection = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      unvalidatedStatus: 'detected',
      unvalidatedRunCount: '12',
    })
    expect(detection.level).toBe('info')
  })

  it('PATROL_SUMMARY_ROWS renders the unvalidated legs after the stuck legs', () => {
    // The rows list is what the $GITHUB_STEP_SUMMARY table renders; a
    // record field without a row is invisible in the summary tab (the
    // one surface a green run leaves behind).
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('unvalidated_status')
    expect(keys).toContain('unvalidated_run_count')
    // order: the unvalidated legs follow the stuck legs they shadow
    expect(keys.indexOf('unvalidated_status')).toBeGreaterThan(keys.indexOf('stuck_action'))
    expect(keys.indexOf('unvalidated_run_count')).toBeGreaterThan(keys.indexOf('unvalidated_status'))
    expect(keys.indexOf('lookback_hours')).toBeGreaterThan(keys.indexOf('unvalidated_run_count'))
  })

  // ── the event-caller window's legs (issue #4311, the fourth
  // window, the #4188/#4216/#4234 shape one window later) ──────────
  it('carries the event-caller legs in the record, defaulting to unknown never clean', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'none',
      eventCallerStatus: 'detected',
      eventCallerRunCount: '4',
      eventCallerAction: 'issue',
    })
    expect(record.event_caller_status).toBe('detected')
    expect(record.event_caller_run_count).toBe('4')
    expect(record.event_caller_action).toBe('issue')
    // the default record carries unknown legs, never clean ones
    const unbound = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(unbound.event_caller_status).toBe('unknown')
    expect(unbound.event_caller_run_count).toBe('unknown')
    expect(unbound.event_caller_action).toBe('unknown')
  })

  it('a query_error event-caller leg raises the record level; a detection stays info', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      eventCallerStatus: 'query_error',
      eventCallerRunCount: 'unknown',
    })
    expect(record.level).toBe('error')
    const detection = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      eventCallerStatus: 'detected',
      eventCallerRunCount: '7',
    })
    expect(detection.level).toBe('info')
  })

  it('PATROL_SUMMARY_ROWS renders the event-caller legs after the unvalidated legs', () => {
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('event_caller_status')
    expect(keys).toContain('event_caller_run_count')
    expect(keys).toContain('event_caller_action')
    // order: the event-caller legs follow the unvalidated legs, and
    // the action row sits with the measurements it names
    expect(keys.indexOf('event_caller_status')).toBeGreaterThan(keys.indexOf('unvalidated_action'))
    expect(keys.indexOf('event_caller_run_count')).toBeGreaterThan(keys.indexOf('event_caller_status'))
    expect(keys.indexOf('event_caller_action')).toBeGreaterThan(keys.indexOf('event_caller_run_count'))
    expect(keys.indexOf('lookback_hours')).toBeGreaterThan(keys.indexOf('event_caller_action'))
  })

  // ── the stuck-inprogress window's legs (issue #4532, the fifth
  // window, the finished-jobs residue class the #4529 workflow half
  // landed the step for; the #4188/#4216/#4234 shape one window
  // later) ─────────────────────────────────────────────────────────
  it('carries the stuck-inprogress legs in the record, defaulting to unknown never clean', () => {
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      lookbackHours: 26,
      action: 'none',
      stuckInprogressStatus: 'stuck',
      stuckInprogressRunCount: '2',
      stuckInprogressAction: 'issue',
    })
    expect(record.stuck_inprogress_status).toBe('stuck')
    expect(record.stuck_inprogress_run_count).toBe('2')
    expect(record.stuck_inprogress_action).toBe('issue')
    // the default record carries unknown legs, never clean ones
    const unbound = buildPatrolSummaryRecord({ status: 'pass', runCount: '0' })
    expect(unbound.stuck_inprogress_status).toBe('unknown')
    expect(unbound.stuck_inprogress_run_count).toBe('unknown')
    expect(unbound.stuck_inprogress_action).toBe('unknown')
  })

  it('a query_error stuck-inprogress leg raises the record level; a detection stays info', () => {
    // The stuck-inprogress step reds the job on a dead query, but the
    // record is emitted by the summary step with if: always() - the
    // record's own level line is where a grep-able "error" appears
    // for the dead stuck-inprogress query, the same encoding the
    // stuck, unvalidated and event-caller legs carry.
    const record = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckInprogressStatus: 'query_error',
      stuckInprogressRunCount: 'unknown',
    })
    expect(record.level).toBe('error')
    // and a stuck-inprogress detection is an incident marker, not a
    // patrol failure (the same level rule the other windows carry)
    const detection = buildPatrolSummaryRecord({
      status: 'pass',
      runCount: '0',
      stuckInprogressStatus: 'stuck',
      stuckInprogressRunCount: '3',
    })
    expect(detection.level).toBe('info')
  })

  it('STUCK_INPROGRESS_ACTION_VOCABULARY is the closed five-word set the validation reads', () => {
    // The constant is the one source both the CLI validation and
    // these assertions read, so a word added to one without the other
    // fails here (the same drift guard the other arm action
    // vocabularies carry through their constants).
    expect(STUCK_INPROGRESS_ACTION_VOCABULARY).toEqual(['none', 'issue', 'comment', 'cancel_clean', 'unknown'])
  })

  it('PATROL_SUMMARY_ROWS renders the stuck-inprogress legs between the stuck and unvalidated legs', () => {
    // The rows list is what the $GITHUB_STEP_SUMMARY table renders; a
    // record field without a row is invisible in the summary tab (the
    // one surface a green run leaves behind). The rows follow step
    // order: the stuck-inprogress step sits between the stuck-queued
    // and unvalidated steps, so its rows sit between theirs.
    const keys = PATROL_SUMMARY_ROWS.map(([key]) => key)
    expect(keys).toContain('stuck_inprogress_status')
    expect(keys).toContain('stuck_inprogress_run_count')
    expect(keys).toContain('stuck_inprogress_action')
    expect(keys.indexOf('stuck_inprogress_status')).toBeGreaterThan(keys.indexOf('stuck_action'))
    expect(keys.indexOf('stuck_inprogress_run_count')).toBeGreaterThan(keys.indexOf('stuck_inprogress_status'))
    expect(keys.indexOf('stuck_inprogress_action')).toBeGreaterThan(keys.indexOf('stuck_inprogress_run_count'))
    expect(keys.indexOf('unvalidated_status')).toBeGreaterThan(keys.indexOf('stuck_inprogress_action'))
  })
})

describe('renderCleanWindowBody (lib)', () => {
  it('renders the all-clear with the close condition and the human-closes rule', () => {
    const body = renderCleanWindowBody({
      repository: 'kubestellar/console-kb',
      lookbackHours: 26,
      now: '2026-12-08 07:00 UTC',
      patrolRunUrl: 'https://github.com/kubestellar/console-kb/actions/runs/1',
    })
    expect(body).toContain('## Clean window: pull_request_target startup_failure burst')
    expect(body).toContain('**zero** `pull_request_target` workflow runs')
    expect(body).toContain('| **Clean window reported** | 2026-12-08 07:00 UTC |')
    expect(body).toContain('| **Patrol run** | https://github.com/kubestellar/console-kb/actions/runs/1 |')
    expect(body).toContain('the tracker stays open until the burst clears **and** a patrol window reports a clean pass')
    expect(body).toContain('ending an incident stays a human act')
    expect(body).toContain('patrol files or comments on this issue again within its next 26-hour window')
  })

  it('omits the patrol-run row when unset', () => {
    const body = renderCleanWindowBody({ repository: 'kubestellar/console-kb' })
    expect(body).not.toContain('| **Patrol run** |')
  })
})

describe('CLI mode guard', () => {
  it('exits 1 on an unknown mode', () => {
    expect(runExit(['nonsense'], { REPOSITORY: 'a/b' })).toBe(1)
  })

  it('lists all four modes in the unknown-mode message', () => {
    const result = spawnSync(process.execPath, [CLI, 'nonsense'], {
      encoding: 'utf8',
      env: { ...process.env, REPOSITORY: 'a/b' },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'expected list-runs|patrol-body|clean-window-body|patrol-summary',
    )
  })
})

// ── stuck-queued-count (the run-that-never-starts class, the port of
// kubestellar-mcp's stuck-queued-count #1552; console #25722 and
// docs #7905 are the Node siblings) ────────────────────────────────
//
// A run that enters `queued` and never starts has no conclusion, no
// jobs and no events, so no existing detector can see it: the canary
// steps count the alert's and the patrol's own runs, list-runs
// queries runs that CONCLUDED `startup_failure`, and every
// notify-style alert fires on a failure conclusion. The sibling
// evidence: console 35 live instances (oldest 2026-03-05), docs 27
// (oldest 2026-05-12), mcp 1, this repository 0 today. The worst
// case is a PR-gating workflow stuck this way: a pending check no
// gate can red silently blocking the merge. These cases pin the
// mode's contract: the query shape (the repository-wide runs
// endpoint, status=queued, server-side upper-bound window,
// total_count as the count), the exit polarity (a non-zero count is
// the DETECTED state and still exits 0 - the alarm branch is the
// caller's; a failed or unparsable query exits 1 with no count line,
// so a dead query can never read as a clean window), the threshold
// guard (malformed STUCK_THRESHOLD_HOURS fails loudly), and the
// status vocabulary.
describe('stuck-queued-count (stubbed gh)', { timeout: 30_000 }, () => {
  // Stubs live in a per-suite tmpdir (created once, removed
  // afterAll): the repo tree stays clean and parallel suites cannot
  // collide on shared fixture filenames.
  const stubDir = mkdtempSync(join(tmpdir(), 'patrol-stuck-stub-'))
  afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

  // A stub gh binary: `gh api <url> --jq <expr>` arrives as argv =
  // [node, stub, statePath, 'api', url, '--jq', expr], so the URL is
  // argv[4] and the state file argv[2]. Writes its argv to
  // <dir>/gh.argv so the query shape is assertable; answers only an
  // `api` invocation (anything else exits 99 so an unexpected gh
  // subcommand fails the test rather than passing vacuously), prints
  // the configured count body, and takes the configured exit code.
  // ESM imports (the .mjs stub extension the existing stubGh uses).
  function makeFakeStuckGh(dir, output, exitCode = 0) {
    const ghPath = join(dir, 'patrol-stuck-gh.tmp.mjs')
    const argvPath = join(dir, 'gh.argv')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
const statePath = process.argv[2]
if (process.argv[3] !== 'api') {
  process.stderr.write('unexpected gh invocation')
  process.exit(99)
}
appendFileSync(statePath, process.argv.slice(3).join(' ') + '\\n')
process.stdout.write(${JSON.stringify(String(output))})
process.exit(${exitCode})
`,
    )
    const wrapperPath = join(dir, 'patrol-stuck-gh-wrapper.tmp.sh')
    require('node:fs').writeFileSync(
      wrapperPath,
      `#!/usr/bin/env bash\nexec ${process.execPath} '${ghPath}' '${argvPath}' "$@"\n`,
      { mode: 0o755 },
    )
    return wrapperPath
  }

  // The stuck-queued spawn shape: separated stdout/stderr (not the
  // throwing run() helper) so the no-count-line-on-a-dead-query
  // contract is under assertion - a caller parsing run_count must
  // break on a dead query, never read a partial or stale value as a
  // window.
  function runStuckCli(gh, env) {
    return spawnSync(process.execPath, [CLI, 'stuck-queued-count'], {
      encoding: 'utf8',
      env: { ...process.env, GH: gh, ...env },
    })
  }

  it('a stuck window prints run_count, status, and exits 0 (the alarm branch is the caller\'s)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-count-'))
    try {
      const gh = makeFakeStuckGh(dir, '27')
      const res = runStuckCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=27',
        'status=stuck',
      ])
      // the query shape: the repository-wide runs endpoint, status=
      // queued, the server-side upper-bound window, per_page=1, and
      // the total_count projection
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      expect(argv).toContain('api')
      expect(argv).toContain('repos/kubestellar/console-kb/actions/runs')
      expect(argv).toMatch(/status=queued/)
      expect(argv).toMatch(/created=\*\.\.\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/)
      expect(argv).toContain('per_page=1')
      expect(argv).toContain('--jq .total_count')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('no workflow filter: the stuck-run class spans every workflow in the repository', () => {
    // Pinning one workflow (the patrol-liveness URL's shape) would
    // read as a clean window while a zombie sat on every other
    // workflow: console's 35 live instances cover 24 distinct
    // workflows. The URL must carry the repository-wide runs path
    // with no workflow segment and no event filter.
    expect(buildStuckQueuedUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .toContain('repos/kubestellar/console-kb/actions/runs?')
    expect(buildStuckQueuedUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .not.toContain('/actions/workflows/')
    expect(buildStuckQueuedUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .not.toContain('event=')
  })

  it('a clean window (zero stuck runs) prints run_count=0, status=clean, exits 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-clean-'))
    try {
      const gh = makeFakeStuckGh(dir, '0')
      const res = runStuckCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=0',
        'status=clean',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a failed query exits 1 with NO count line on stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-dead-'))
    try {
      const gh = makeFakeStuckGh(dir, '', 1)
      const res = runStuckCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      // no count line: a caller parsing run_count must break on a
      // dead query, never read a partial or stale value as a window
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(/stuck-queued-count: gh api failed/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('an unparsable response exits 1 rather than printing as a count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-bad-'))
    try {
      // total_count is a JSON number; anything non-numeric is a
      // corrupt or stub-drifted response and fails loudly rather
      // than reading as a clean window. The diagnostic must name the
      // mode and its query context (status=queued), so an operator
      // reading the failure knows which detector died.
      const gh = makeFakeStuckGh(dir, 'not-a-number')
      const res = runStuckCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /stuck-queued-count: gh api failed for repo=kubestellar\/console-kb status=queued/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a missing gh binary exits 1 (the dead-query path a missing binary takes)', () => {
    const res = runStuckCli('/nonexistent/gh', { REPOSITORY: 'kubestellar/console-kb' })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(
      /stuck-queued-count: gh api failed for repo=kubestellar\/console-kb status=queued/,
    )
  })

  it('missing REPOSITORY exits 1', () => {
    const res = runStuckCli('gh', {})
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/missing required env var REPOSITORY/)
    // the mode-scoped diagnostic must not have been reached: the env
    // guard fires before any query, so the stuck-queued context line
    // cannot appear
    expect(res.stderr || '').not.toMatch(/status=queued/)
  })

  it('invalid STUCK_THRESHOLD_HOURS exits 1 rather than widening or narrowing the window', () => {
    const res = runStuckCli('gh', {
      REPOSITORY: 'kubestellar/console-kb',
      STUCK_THRESHOLD_HOURS: 'abc',
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/invalid STUCK_THRESHOLD_HOURS 'abc'/)
  })

  it('NOW overrides the window clock so the server-side upper bound is testable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-now-'))
    try {
      const gh = makeFakeStuckGh(dir, '3')
      const res = runStuckCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      // 6h before the pinned clock (2026-12-06T12:00:00Z): the
      // upper-bound window boundary is derived from the same env
      // clock every other mode reads, so the mode cannot drift onto
      // a different clock shape
      expect(argv).toContain('created=*..2026-12-06T06:00:00Z')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a custom STUCK_THRESHOLD_HOURS moves the window boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-custom-'))
    try {
      const gh = makeFakeStuckGh(dir, '3')
      const res = runStuckCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
        STUCK_THRESHOLD_HOURS: '48',
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      expect(argv).toContain('created=*..2026-12-04T12:00:00Z')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the unknown-mode message lists stuck-queued-count', () => {
    const res = spawnSync(process.execPath, [CLI, 'no-such-mode'], {
      encoding: 'utf8',
      env: { ...process.env },
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toContain('stuck-queued-count')
  })
})

// The finished-jobs residue observer's spawn half (the
// console-marketplace #1544/#1545 landed shape, its homebrew-tap
// sibling #1251): the mode's query is one gh api call whose
// server-side status filter is the entire point - a run stuck
// `in_progress` has no conclusion (invisible to every
// conclusion-reading arm) and keeps updating the newest-run age
// (reads as alive to every liveness leg), so only the explicit
// status=in_progress filter over the created window can see it. What
// a regression here would hide: the query shape (repository-wide
// runs endpoint, status=in_progress, server-side upper-bound window,
// total_count as the count), the exit polarity (a non-zero count is
// the DETECTED state and still exits 0 - the alarm branch is the
// caller's; a failed or unparsable query exits 1 with no count line,
// so a dead query can never read as a clean window), and the
// threshold guard (malformed STUCK_INPROGRESS_THRESHOLD_HOURS fails
// loudly).
describe('stuck-inprogress-count (stubbed gh)', { timeout: 30_000 }, () => {
  const stubDir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-stub-'))
  afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

  // The same stub-gh shape the queued twin uses: writes its argv to
  // <dir>/gh.argv so the query shape is assertable, answers only an
  // `api` invocation (anything else exits 99 so an unexpected gh
  // subcommand fails the test rather than passing vacuously), prints
  // the configured count body, and takes the configured exit code.
  function makeFakeStuckInprogressGh(dir, output, exitCode = 0) {
    const ghPath = join(dir, 'patrol-stuck-inprogress-gh.tmp.mjs')
    const argvPath = join(dir, 'gh.argv')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node
import { appendFileSync } from 'node:fs'
const statePath = process.argv[2]
if (process.argv[3] !== 'api') {
  process.stderr.write('unexpected gh invocation')
  process.exit(99)
}
appendFileSync(statePath, process.argv.slice(3).join(' ') + '\\n')
process.stdout.write(${JSON.stringify(String(output))})
process.exit(${exitCode})
`,
    )
    const wrapperPath = join(dir, 'patrol-stuck-inprogress-gh-wrapper.tmp.sh')
    require('node:fs').writeFileSync(
      wrapperPath,
      `#!/usr/bin/env bash\nexec ${process.execPath} '${ghPath}' '${argvPath}' "$@"\n`,
      { mode: 0o755 },
    )
    return wrapperPath
  }

  // The same separated-stdout/stderr spawn shape the queued twin
  // uses, so the no-count-line-on-a-dead-query contract is under
  // assertion: a caller parsing run_count must break on a dead
  // query, never read a partial or stale value as a window.
  function runStuckInprogressCli(gh, env) {
    return spawnSync(process.execPath, [CLI, 'stuck-inprogress-count'], {
      encoding: 'utf8',
      env: { ...process.env, GH: gh, ...env },
    })
  }

  it('a stuck window prints run_count, status=stuck, exits 0, and queries the server-side window', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-detected-'))
    try {
      const gh = makeFakeStuckInprogressGh(dir, '4')
      const res = runStuckInprogressCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=4',
        'status=stuck',
      ])
      // the query shape: the repository-wide runs endpoint,
      // status=in_progress, the server-side upper-bound window,
      // per_page=1, and the total_count projection
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      expect(argv).toContain('api')
      expect(argv).toContain('repos/kubestellar/console-kb/actions/runs')
      expect(argv).toMatch(/status=in_progress/)
      expect(argv).toMatch(/created=\*\.\.\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/)
      expect(argv).toContain('per_page=1')
      expect(argv).toContain('--jq .total_count')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a clean window (zero stuck runs) prints run_count=0, status=clean, exits 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-clean-'))
    try {
      const gh = makeFakeStuckInprogressGh(dir, '0')
      const res = runStuckInprogressCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=0',
        'status=clean',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a failed query exits 1 with NO count line on stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-dead-'))
    try {
      const gh = makeFakeStuckInprogressGh(dir, '', 1)
      const res = runStuckInprogressCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      // no count line: a caller parsing run_count must break on a
      // dead query, never read a partial or stale value as a window
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(/stuck-inprogress-count: gh api failed/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('an unparsable response exits 1 rather than printing as a count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-bad-'))
    try {
      // total_count is a JSON number; anything non-numeric is a
      // corrupt or stub-drifted response and fails loudly rather
      // than reading as a clean window. The diagnostic must name the
      // mode and its query context (status=in_progress), so an
      // operator reading the failure knows which detector died.
      const gh = makeFakeStuckInprogressGh(dir, 'not-a-number')
      const res = runStuckInprogressCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /stuck-inprogress-count: gh api failed for repo=kubestellar\/console-kb status=in_progress/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a missing gh binary exits 1 (the dead-query path a missing binary takes)', () => {
    const res = runStuckInprogressCli('/nonexistent/gh', { REPOSITORY: 'kubestellar/console-kb' })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(
      /stuck-inprogress-count: gh api failed for repo=kubestellar\/console-kb status=in_progress/,
    )
  })

  it('missing REPOSITORY exits 1', () => {
    const res = runStuckInprogressCli('gh', {})
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/missing required env var REPOSITORY/)
    // the mode-scoped diagnostic must not have been reached: the env
    // guard fires before any query, so the stuck-inprogress context
    // line cannot appear
    expect(res.stderr || '').not.toMatch(/status=in_progress/)
  })

  it('invalid STUCK_INPROGRESS_THRESHOLD_HOURS exits 1 rather than widening or narrowing the window', () => {
    const res = runStuckInprogressCli('gh', {
      REPOSITORY: 'kubestellar/console-kb',
      STUCK_INPROGRESS_THRESHOLD_HOURS: 'abc',
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/invalid STUCK_INPROGRESS_THRESHOLD_HOURS 'abc'/)
  })

  it('NOW overrides the window clock so the server-side upper bound is testable', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-now-'))
    try {
      const gh = makeFakeStuckInprogressGh(dir, '3')
      const res = runStuckInprogressCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      // 6h before the pinned clock (2026-12-06T12:00:00Z): the
      // upper-bound window boundary is derived from the same env
      // clock every other mode reads, so the mode cannot drift onto
      // a different clock shape
      expect(argv).toContain('created=*..2026-12-06T06:00:00Z')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a custom STUCK_INPROGRESS_THRESHOLD_HOURS moves the window boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-stuck-inprogress-custom-'))
    try {
      const gh = makeFakeStuckInprogressGh(dir, '3')
      const res = runStuckInprogressCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
        STUCK_INPROGRESS_THRESHOLD_HOURS: '48',
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      expect(argv).toContain('created=*..2026-12-04T12:00:00Z')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the unknown-mode message lists stuck-inprogress-count', () => {
    const res = spawnSync(process.execPath, [CLI, 'no-such-mode'], {
      encoding: 'utf8',
      env: { ...process.env },
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toContain('stuck-inprogress-count')
  })
})

// The event-caller observer's spawn half (issue #4311, the bounded
// walk): the mode's query goes through a page-walk of gh api calls
// whose --jq projection emits the page's raw-count marker plus one
// id line per watched-name run, so the stubbed-gh shape is the
// unvalidated candidates stage's (marker + TSV-ish lines on stdout)
// with one difference the argv pin carries - the projection is the
// name-filter expression, not the TSV column projection. What a
// regression here would hide: BOTH window bounds on the real clock
// (the open-ended form read every historical by-hand re-read as a
// clean window - the founding Aug window held 29 watched
// feedback.yml runs and the open-ended query counted 0), the
// multi-page walk (page 2 of a 150-run window is not silently
// dropped), the page-cap refusal, the projection's membership set,
// and the no-count-line-on-a-dead-query contract (a caller parsing
// run_count must break on a dead query, never read a partial or
// stale value as a window).
describe('event-caller-failure-count (stubbed gh)', { timeout: 30_000 }, () => {
  // A stub gh whose pages are fixed text: page 1 and (optionally)
  // page 2 bodies, argv appended per call. A page 2 request with no
  // page-2 body answers the page-1 body again (the walk stops on
  // the first partial page, so a full page 1 requires a page 2 to
  // exist in the stub).
  function makeFakeEventCallerGh(dir, page1, exitCode = 0, page2 = null) {
    const ghPath = join(dir, 'patrol-event-caller-gh.tmp.mjs')
    const argvPath = join(dir, 'gh.argv')
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
// argv shape: node gh.mjs <statePath> <page1Path> <page2Path> api <url> [--jq <jq>]
// - fixed wrapper args at 2/3/4, the gh args from 5 on.
const statePath = process.argv[2]
const page1 = readFileSync(process.argv[3], 'utf8')
const page2 = readFileSync(process.argv[4], 'utf8')
if (process.argv[5] !== 'api') {
  process.stderr.write('unexpected gh invocation')
  process.exit(99)
}
const ghUrl = process.argv[6] ?? ''
// One line per call: the URL and the projection joined, so the argv
// file pins both the window bounds and the name-filter expression
// the CLI actually sent.
appendFileSync(statePath, ghUrl + ' --jq ' + (process.argv[8] ?? '') + '\\n')
const isPage2 = /&page=2/.test(ghUrl)
process.stdout.write(isPage2 && page2 !== 'none' ? page2 : page1)
process.exit(${exitCode})
`,
    )
    require('node:fs').writeFileSync(
      join(dir, 'page1.txt'),
      String(page1),
    )
    require('node:fs').writeFileSync(
      join(dir, 'page2.txt'),
      page2 === null ? 'none' : String(page2),
    )
    const wrapperPath = join(dir, 'patrol-event-caller-gh-wrapper.tmp.sh')
    require('node:fs').writeFileSync(
      wrapperPath,
      `#!/usr/bin/env bash\nexec ${process.execPath} '${ghPath}' '${argvPath}' '${join(dir, 'page1.txt')}' '${join(dir, 'page2.txt')}' "$@"\n`,
      { mode: 0o755 },
    )
    return wrapperPath
  }

  function runEventCallerCli(gh, env) {
    return spawnSync(process.execPath, [CLI, 'event-caller-failure-count'], {
      encoding: 'utf8',
      env: { ...process.env, GH: gh, ...env },
    })
  }

  it('a detected window prints run_count, status=detected, and exits 0 (the alarm branch is the caller\'s)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-count-'))
    try {
      // A partial page (3 raw runs, below PER_PAGE): the walk reads
      // it, counts its 3 id lines and stops - the simplest complete
      // window. Full-page walking has its own arms below.
      const gh = makeFakeEventCallerGh(dir, '# page_runs 3\n111\n222\n333')
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=3',
        'status=detected',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a full first page walks page 2 and sums both pages\' id lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-pages-'))
    try {
      // Page 1 full on its RAW count (100) with one watched id; the
      // name-filtered count (1) must NOT stop the walk - a full
      // mixed page is the incident shape, the exact early-stop
      // truncation the raw-count marker exists to forbid.
      const gh = makeFakeEventCallerGh(
        dir,
        '# page_runs 100\n111',
        0,
        '# page_runs 40\n222\n333',
      )
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=3',
        'status=detected',
      ])
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      // exactly two gh calls, page 1 (no page param) then page 2.
      // The jq projection is multi-line, so calls are counted by
      // their URL-starting lines, never by raw line count.
      const calls = argv
        .split('\n')
        .filter((line) => line.startsWith('repos/'))
      expect(calls).toHaveLength(2)
      expect(calls[0]).toContain('per_page=100')
      expect(calls[0]).not.toContain('&page=')
      expect(calls[1]).toContain('&page=2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a partial first page stops the walk: no page 2 is fetched', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-partial-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '# page_runs 3\n111\n222')
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=2',
        'status=detected',
      ])
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      // one gh call only (the multi-line projection rides the same
      // line, so calls are counted by their URL-starting lines)
      expect(argv.split('\n').filter((line) => line.startsWith('repos/'))).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a clean window prints run_count=0, status=clean, exits 0', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-clean-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '# page_runs 0')
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=0',
        'status=clean',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a failed query exits 1 with NO count line on stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-dead-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '', 1)
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(/event-caller-failure-count: gh api failed/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('an unparsable id line exits 1 rather than printing as a count', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-bad-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '# page_runs 2\nnot-a-number')
      const res = runEventCallerCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /event-caller-failure-count: unparsable run id 'not-a-number' for repo=kubestellar\/console-kb page=1/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('missing REPOSITORY exits 1', () => {
    const res = runEventCallerCli('gh', {})
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/missing required env var REPOSITORY/)
    expect(res.stderr || '').not.toMatch(/status=startup_failure/)
  })

  it('invalid EVENT_CALLER_WINDOW_HOURS exits 1 rather than widening or narrowing the window', () => {
    const res = runEventCallerCli('gh', {
      REPOSITORY: 'kubestellar/console-kb',
      EVENT_CALLER_WINDOW_HOURS: 'abc',
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/invalid EVENT_CALLER_WINDOW_HOURS 'abc'/)
  })

  it('NOW overrides BOTH window bounds and the query carries the name-filter projection', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-now-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '# page_runs 1\n3')
      const res = runEventCallerCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      // 26h before the pinned clock (2026-12-06T12:00:00Z) to the
      // clock itself, floored to the second: the open-ended `..*`
      // form read every historical by-hand re-read as clean (the
      // founding Aug window held 29 watched runs and counted 0), so
      // BOTH bounds must ride the URL server-side
      expect(argv).toContain('created=2026-12-05T10:00:00Z..2026-12-06T12:00:00Z')
      expect(argv).not.toContain('..*')
      // the name filter rides in the --jq projection as the watch
      // table's names, not the URL: the argv file records each
      // call's URL and projection together, so both the window
      // bounds and the membership expression are pinned through
      // the real invocation.
      expect(argv).toContain('--jq')
      expect(argv).toContain('.name == "Add Help Wanted Label"')
      expect(argv).toContain('.name == "Feedback Wanted"')
      expect(argv).not.toContain('workflow_id')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a custom EVENT_CALLER_WINDOW_HOURS moves the window boundary', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-event-caller-custom-'))
    try {
      const gh = makeFakeEventCallerGh(dir, '# page_runs 1\n3')
      const res = runEventCallerCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
        EVENT_CALLER_WINDOW_HOURS: '48',
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.argv'), 'utf8')
      expect(argv).toContain('created=2026-12-04T12:00:00Z..2026-12-06T12:00:00Z')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('stuck-queued-count lib helpers', () => {
  it('buildStuckQueuedUrl targets the repository-wide runs endpoint, status=queued, upper-bound window, per_page=1', () => {
    expect(
      buildStuckQueuedUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=queued&created=*..2026-12-11T06:00:00Z&per_page=1',
    )
  })

  it('the default threshold is 6h, independent of the lookback window', () => {
    expect(DEFAULT_STUCK_THRESHOLD_HOURS).toBe(6)
    expect(DEFAULT_STUCK_THRESHOLD_HOURS).not.toBe(DEFAULT_LOOKBACK_HOURS)
    expect(DEFAULT_STUCK_THRESHOLD_HOURS).not.toBe(24)
  })

  it('stuckQueuedStatus: only a well-formed 0 reads as clean; unknown never reads as a window', () => {
    expect(stuckQueuedStatus(0)).toBe('clean')
    expect(stuckQueuedStatus('0')).toBe('clean')
    expect(stuckQueuedStatus(1)).toBe('stuck')
    expect(stuckQueuedStatus('27')).toBe('stuck')
    expect(stuckQueuedStatus('unknown')).toBe('query_error')
    expect(stuckQueuedStatus('')).toBe('query_error')
    expect(stuckQueuedStatus(undefined)).toBe('query_error')
    expect(stuckQueuedStatus('NaN')).toBe('query_error')
    expect(stuckQueuedStatus(-1)).toBe('query_error')
  })
})

// The finished-jobs residue observer's pure helpers (the
// console-marketplace #1544/#1545 landed shape, its homebrew-tap
// sibling #1251): the URL's status filter is the entire point of the
// mode (only the explicit status=in_progress sees a run with no
// conclusion and a live-looking age), and the threshold constant
// must stay independent of the queued twin's so the two windows stay
// tunable apart.
describe('stuck-inprogress-count lib helpers', () => {
  it('buildStuckInprogressUrl targets the repository-wide runs endpoint, status=in_progress, upper-bound window, per_page=1', () => {
    expect(
      buildStuckInprogressUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=in_progress&created=*..2026-12-11T06:00:00Z&per_page=1',
    )
  })

  it('no workflow filter: the finished-jobs residue class spans every workflow in the repository', () => {
    // The same reasoning the queued twin carries: pinning one
    // workflow would read as a clean window while a zombie sat on
    // every other workflow.
    expect(buildStuckInprogressUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .toContain('repos/kubestellar/console-kb/actions/runs?')
    expect(buildStuckInprogressUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .not.toContain('/actions/workflows/')
    expect(buildStuckInprogressUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'))
      .not.toContain('event=')
  })

  it('the stuck-inprogress URL differs from the queued twin by exactly the status value', () => {
    // The two windows share every parameter but the status filter:
    // a copy-paste that leaves status=queued in the inprogress
    // builder (or vice versa) is the exact regression this pin
    // catches, because both classes hold zero instances here today -
    // the wrong filter reads as a clean window on the same zero.
    const before = '2026-12-11T06:00:00Z'
    expect(buildStuckInprogressUrl('kubestellar/console-kb', before))
      .not.toBe(buildStuckQueuedUrl('kubestellar/console-kb', before))
    expect(buildStuckInprogressUrl('kubestellar/console-kb', before))
      .toBe(buildStuckQueuedUrl('kubestellar/console-kb', before).replace('status=queued', 'status=in_progress'))
  })

  it('the default stuck-inprogress threshold is 6h, a separate constant from the queued twin and the lookback window', () => {
    expect(DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS).toBe(6)
    expect(DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS)
      .not.toBe(DEFAULT_LOOKBACK_HOURS)
    // Deliberately a SEPARATE constant from
    // DEFAULT_STUCK_THRESHOLD_HOURS (both happen to be 6 today, the
    // same value for different reasons: ~0s queue latency here and
    // minutes-long jobs here): a queued run legitimately waits
    // minutes while an in_progress run legitimately runs for the
    // job's duration, so the two thresholds must stay tunable apart
    // - widening the queued threshold must never widen this one.
    // The distinct-bindings pin: each export is its own binding, so
    // a future change to either default leaves the other at 6 until
    // its own change moves it.
    expect(DEFAULT_STUCK_THRESHOLD_HOURS).toBe(6)
    expect(DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS).toBe(6)
  })

  it('stuckInprogressStatus: only a well-formed 0 reads as clean; unknown never reads as a window', () => {
    expect(stuckInprogressStatus(0)).toBe('clean')
    expect(stuckInprogressStatus('0')).toBe('clean')
    expect(stuckInprogressStatus(1)).toBe('stuck')
    expect(stuckInprogressStatus('4')).toBe('stuck')
    expect(stuckInprogressStatus('unknown')).toBe('query_error')
    expect(stuckInprogressStatus('')).toBe('query_error')
    expect(stuckInprogressStatus(undefined)).toBe('query_error')
    expect(stuckInprogressStatus('NaN')).toBe('query_error')
    expect(stuckInprogressStatus(-1)).toBe('query_error')
  })
})

// The event-triggered reusable-caller observer (issue #4311, the
// five workflows no startup-failure detector can see): their
// `issues`/`issue_comment`/`pull_request` triggers sit outside the
// alert's workflow_run watch list, RUNS_JQ's pull_request_target
// filter and SCHEDULED_WATCH_TABLE's schedule-keying, so a stale-pin
// startup failure on any of them is invisible until an agent audits
// run conclusions by hand (feedback.yml, 3.4 days in Aug 2026,
// #3068/#3069/#3071). What a regression here would hide: the URL
// shape (one repository-wide query, window server-side, no
// workflow_id per-file fan-out), the clean/detected/query_error
// polarity (a dead query must never read as a clean window), and the
// watch table itself (a deleted workflow file leaves a stale entry;
// a sixth caller lands un-enumerated - the drift suite below pins
// that direction against `.github/workflows/`).
describe('event-caller-failure-count lib helpers', () => {
  it('buildEventCallerFailureUrl with an upper bound targets the repository-wide runs endpoint, status=startup_failure, BOTH window bounds server-side, no per_page=1', () => {
    expect(
      buildEventCallerFailureUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z', 1, '2026-12-12T08:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-11T06:00:00Z..2026-12-12T08:00:00Z&per_page=100',
    )
  })

  it('buildEventCallerFailureUrl page 2 carries the page parameter; page 1 does not', () => {
    expect(
      buildEventCallerFailureUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z', 2, '2026-12-12T08:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-11T06:00:00Z..2026-12-12T08:00:00Z&per_page=100&page=2',
    )
    expect(
      buildEventCallerFailureUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z', 1, '2026-12-12T08:00:00Z'),
    ).not.toContain('&page=')
  })

  it('buildEventCallerFailureUrl without an upper bound stays open-ended (the no-clock caller form only)', () => {
    // The open-ended form is the DEFAULT only so a caller with no
    // clock (a test pinning the lower bound alone) stays valid; the
    // CLI always passes its own NOW floored to the second - the
    // open-ended page serves the repository's NEWEST matching runs,
    // so a historical by-hand re-read counted zero watched names for
    // a window that held 29 (the founding Aug window, measured live).
    expect(
      buildEventCallerFailureUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=startup_failure&created=2026-12-11T06:00:00Z..*&per_page=100',
    )
  })

  it('no workflow filter and no per_page=1: the name filter rides in the projection, not the URL', () => {
    // `?workflow_id=` would need one call per watched workflow; the
    // count reads the whole window's pages and filters by name in the
    // --jq projection, so the URL carries no workflow segment and
    // no event filter, and keeps the API's page size (the projection
    // needs the full window, unlike the exact-total count modes).
    // The per_page=1 guard is boundary-anchored: per_page=100
    // contains the substring per_page=1, and what the guard means is
    // "not the exact-total single-item query" the liveness and
    // stuck-queued counts use, not "no parameter starting with 1".
    const url = buildEventCallerFailureUrl('kubestellar/console-kb', '2026-12-11T06:00:00Z', 1, '2026-12-12T08:00:00Z')
    expect(url).not.toContain('/actions/workflows/')
    expect(url).not.toContain('event=')
    expect(url).not.toMatch(/per_page=1(&|$)/)
  })

  it('buildEventCallerPageJq emits the raw-count marker and one id line per watched-name run, keyed on names not files', () => {
    const jq = buildEventCallerPageJq(['Feedback Wanted', 'Label Helper'])
    // The pagination marker: the page's RAW run count BEFORE the
    // name filter, so a full mixed page reads as full (the
    // early-stop truncation guard)
    expect(jq).toContain('"# page_runs " + tostring')
    // The membership set: .name == tests joined by or, one filter
    // over (the projection no longer carries name client-side)
    expect(jq).toContain('.name == "Feedback Wanted" or .name == "Label Helper"')
    // The output: ids only, one per line, no TSV columns and no
    // array-length shape (the single-call count form this walk
    // replaced)
    expect(jq).toContain('(.id | tostring)')
    // No trailing array-length count shape: the single-call form
    // this walk replaced ended `| length`; the walk's output is the
    // id lines themselves (the raw-count marker's own `| length`
    // inside the marker arm is the page-size leg, not the count)
    expect(jq).not.toContain('] | length')
    expect(jq).not.toContain('@tsv')
    // Deliberately NO window_total marker: the response's
    // server-computed total is repository-wide across ALL names,
    // watched or not, and emitting it would invite reading the
    // wrong number as the mode's count
    expect(jq).not.toContain('window_total')
  })

  it('buildEventCallerPageJq renders every watch-table name, so the CLI inlines the same set the drift suite pins', () => {
    const jq = buildEventCallerPageJq(EVENT_CALLER_WATCH_NAMES)
    for (const name of EVENT_CALLER_WATCH_NAMES) {
      expect(jq).toContain(`.name == ${JSON.stringify(name)}`)
    }
  })

  it('EVENT_CALLER_MAX_PAGES is a positive walk bound, separate from the window default', () => {
    expect(EVENT_CALLER_MAX_PAGES).toBeGreaterThan(0)
    expect(EVENT_CALLER_MAX_PAGES).toBe(10)
    // Separate constant from the window: the bound pages, the window
    // bounds time; coupling them would widen one by widening the
    // other (the same separation DEFAULT_EVENT_CALLER_WINDOW_HOURS
    // keeps from the other windows).
    expect(typeof EVENT_CALLER_MAX_PAGES).toBe('number')
  })

  it('the watch table names the five event-triggered reusable callers, file column joinable on .github/workflows/', () => {
    expect(EVENT_CALLER_WATCH_TABLE).toEqual([
      { file: 'add-help-wanted.yml', name: 'Add Help Wanted Label' },
      { file: 'assignment-helper.yml', name: 'Assignment Helper' },
      { file: 'copilot-dco.yml', name: 'Copilot DCO' },
      { file: 'feedback.yml', name: 'Feedback Wanted' },
      { file: 'label-helper.yml', name: 'Label Helper' },
    ])
    expect(EVENT_CALLER_WATCH_NAMES).toEqual(
      EVENT_CALLER_WATCH_TABLE.map((e) => e.name),
    )
  })

  it('the default window is 26h, independent of the stuck threshold', () => {
    expect(DEFAULT_EVENT_CALLER_WINDOW_HOURS).toBe(26)
    expect(DEFAULT_EVENT_CALLER_WINDOW_HOURS).not.toBe(DEFAULT_STUCK_THRESHOLD_HOURS)
  })

  it('eventCallerStatus: only a well-formed 0 reads as clean; unknown never reads as a window', () => {
    expect(eventCallerStatus(0)).toBe('clean')
    expect(eventCallerStatus('0')).toBe('clean')
    expect(eventCallerStatus(1)).toBe('detected')
    expect(eventCallerStatus('29')).toBe('detected')
    expect(eventCallerStatus('unknown')).toBe('query_error')
    expect(eventCallerStatus('')).toBe('query_error')
    expect(eventCallerStatus(undefined)).toBe('query_error')
    expect(eventCallerStatus('NaN')).toBe('query_error')
    expect(eventCallerStatus(-1)).toBe('query_error')
  })
})

// The merged-without-validation observer (the port of docs' #7929:
// fork PRs merge with zero validation - tide merges while
// needs-ok-to-test is attached, Actions records it as
// failure-with-zero-jobs no detector sees; this repository's live
// instances are PR #4161/#4167, 12 zero-job red runs on 2026-12-11).
//
// The mode counts `pull_request` runs concluded `failure` whose jobs
// endpoint reports zero jobs - the signature a fork PR's never-approved
// workflows leave when tide merges the PR anyway (created at push
// time, flipped to failure at merge time, zero jobs, 404 logs). What
// a regression here would hide: the two-stage query shape (candidates
// page + per-run jobs count), the clean/detected/query_error polarity
// (a dead query at either stage must never read as a clean window),
// and the page-cap refusal (never silently truncate).
// Every it() in this describe spawns the CLI as a subprocess against a
// stub gh, and the stub itself is a Node script behind a bash wrapper, so
// one test costs 3+ process spawns (CLI + wrapper + stub) plus a route
// table read per stage: measured 0.8-1.3s per it() warm on an idle box,
// and the cold full-suite battery on 2026-12-18 timed the clean-window
// test out at the 5000ms default (180 tests otherwise green in the same
// file at a 20s timeout). The 30s ceiling is the same budget the
// burst-audit cap walks carry (#4191/#4316); the assertions' polarity,
// not the spawn cost, is what these tests pin.
describe('merged-fork-unvalidated-count (stubbed gh)', { timeout: 30_000 }, () => {
  const stubDir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-stub-'))
  afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

  // A stub gh for the mode's query stages: the candidates query
  // returns a page with the given runs (id, head_branch, head_repo,
  // head_sha, html_url, updated_at TSV lines plus the marker lines),
  // each run's jobs query returns the jobs count mapped from its id,
  // and the PR resolution stages answer from pullsBySha (the
  // commits-association stage, keyed by head sha) and pullsByHead
  // (the fork recovery, keyed by `owner:branch`). jobsById keys are
  // ids, values the printed total_count. A run's `updated_at`
  // defaults to the fixture clock NOW (inside the 26h real window)
  // so the client-side window filter keeps it unless a test pins an
  // older flip time (the issue #4536 shapes). exitCode applies to
  // the candidates query only (the dead-first-stage path). The stub
  // distinguishes the stages by the URL: an argv with a /jobs
  // segment is the jobs stage, one with /commits/<sha>/pulls or
  // /pulls?head= is a PR resolution stage.
  function makeFakeUnvalidatedGh(dir, runs, jobsById, exitCode = 0, pullsBySha = {}, pullsByHead = {}) {
    const ghPath = join(dir, 'patrol-unvalidated-gh.tmp.mjs')
    const candidatesArgvPath = join(dir, 'gh.candidates-argv')
    const jobsArgvPath = join(dir, 'gh.jobs-argv')
    const pullsArgvPath = join(dir, 'gh.pulls-argv')
    // The candidates page and the per-run jobs fixtures are written
    // as files and read by the stub (a bash printf '%s' cannot carry
    // real newlines through JSON.stringify, and the file-per-fixture
    // shape has no quoting hazards): one per-run fixture file per
    // candidate id, whose body is the printed total_count (a missing
    // file is the dead-jobs path; a non-numeric body the unparsable
    // one). The PR resolution fixtures are TSV bodies keyed by the
    // stage's own key (full sha for the association stage,
    // `owner:branch` for the by-head recovery), absent meaning the
    // empty answer that stage's endpoint documents.
    const page = [
      `# window_total ${runs.length}`,
      `# page_runs ${runs.length}`,
      ...runs.map((r) =>
        [
          r.id,
          r.head_branch || '',
          r.head_repo || 'kubestellar/console-kb',
          r.head_sha || '',
          r.html_url || '',
          r.updated_at ?? NOW.toISOString().replace(/\.\d{3}Z$/, 'Z'),
        ].join('\t'),
      ),
      '',
    ].join('\n')
    require('node:fs').writeFileSync(join(dir, 'candidates-page'), page)
    const jobsDir = join(dir, 'jobs')
    require('node:fs').mkdirSync(jobsDir, { recursive: true })
    for (const [id, count] of Object.entries(jobsById)) {
      require('node:fs').writeFileSync(join(jobsDir, id), String(count))
    }
    const pullsDir = join(dir, 'pulls')
    require('node:fs').mkdirSync(pullsDir, { recursive: true })
    const encodePullsKey = (key) => key.replaceAll('/', '%2F').replaceAll(':', '%3A')
    for (const [shaKey, rows] of Object.entries(pullsBySha)) {
      require('node:fs').writeFileSync(
        join(pullsDir, 'sha-' + encodePullsKey(shaKey)),
        rows.map((r) => [r.number, r.head_sha, r.merged_at ?? ''].join('\t')).join('\n') + '\n',
      )
    }
    for (const [headKey, rows] of Object.entries(pullsByHead)) {
      require('node:fs').writeFileSync(
        join(pullsDir, 'head-' + encodePullsKey(headKey)),
        rows.map((r) => [r.number, r.head_sha, r.merged_at ?? ''].join('\t')).join('\n') + '\n',
      )
    }
    require('node:fs').writeFileSync(
      ghPath,
      `#!/usr/bin/env node
import { appendFileSync, readFileSync, existsSync } from 'node:fs'
const candidatesArgvPath = ${JSON.stringify(candidatesArgvPath)}
const jobsArgvPath = ${JSON.stringify(jobsArgvPath)}
const pullsArgvPath = ${JSON.stringify(pullsArgvPath)}
const pagePath = ${JSON.stringify(join(dir, 'candidates-page'))}
const jobsDir = ${JSON.stringify(jobsDir)}
const pullsDir = ${JSON.stringify(pullsDir)}
const url = process.argv[3] || ''
if (process.argv[2] !== 'api') {
  process.stderr.write('unexpected gh invocation')
  process.exit(99)
}
if (url.includes('/jobs')) {
  appendFileSync(jobsArgvPath, process.argv.slice(2).join(' ') + '\\n')
  const runId = url.split('/runs/')[1]?.split('/jobs')[0] || ''
  const fixture = jobsDir + '/' + runId
  if (!existsSync(fixture)) {
    process.stderr.write('no jobs fixture for ' + runId)
    process.exit(3)
  }
  process.stdout.write(readFileSync(fixture, 'utf8'))
  process.exit(0)
}
const decode = (s) => s.replaceAll('%2F', '/').replaceAll('%3A', ':')
if (url.includes('/commits/') && url.includes('/pulls')) {
  appendFileSync(pullsArgvPath, process.argv.slice(2).join(' ') + '\\n')
  const sha = url.split('/commits/')[1]?.split('/pulls')[0] || ''
  const fixture = pullsDir + '/sha-' + decode(sha.replaceAll('/', '%2F').replaceAll(':', '%3A'))
  if (!existsSync(fixture)) {
    process.stdout.write('')
    process.exit(0)
  }
  process.stdout.write(readFileSync(fixture, 'utf8'))
  process.exit(0)
}
if (url.includes('/pulls?head=')) {
  appendFileSync(pullsArgvPath, process.argv.slice(2).join(' ') + '\\n')
  const head = decodeURIComponent(url.split('/pulls?head=')[1]?.split('&')[0] || '')
  // The fixture name is the ENCODED key makeFakeUnvalidatedGh writes
  // (encodePullsKey), so the lookup re-encodes the decoded head the
  // same way - the previous decode(encode(head)) round-trip always
  // landed on the plain form and never matched a by-head fixture
  // whose branch carries a '/', so every such recovery answered
  // empty and the fork-recovery tests exercised the unresolved path
  // instead of the resolution they name (issue #4218).
  const fixture = pullsDir + '/head-' + head.replaceAll('/', '%2F').replaceAll(':', '%3A')
  if (!existsSync(fixture)) {
    process.stdout.write('')
    process.exit(0)
  }
  process.stdout.write(readFileSync(fixture, 'utf8'))
  process.exit(0)
}
appendFileSync(candidatesArgvPath, process.argv.slice(2).join(' ') + '\\n')
process.stdout.write(readFileSync(pagePath, 'utf8'))
process.exit(${exitCode})
`,
    )
    const wrapperPath = join(dir, 'patrol-unvalidated-gh-wrapper.tmp.sh')
    require('node:fs').writeFileSync(
      wrapperPath,
      `#!/usr/bin/env bash\nexec ${process.execPath} '${ghPath}' "$@"\n`,
      { mode: 0o755 },
    )
    return wrapperPath
  }

  // The spawn shape: separated stdout/stderr so the
  // no-count-line-on-a-dead-query contract is under assertion. NOW
  // defaults to the suite's pinned clock so the stub's default
  // `updated_at` (the same clock) falls inside the real window - an
  // explicit NOW in `env` overrides it.
  function runUnvalidatedCli(gh, env) {
    return spawnSync(process.execPath, [CLI, 'merged-fork-unvalidated-count'], {
      encoding: 'utf8',
      env: { ...process.env, GH: gh, NOW: NOW.toISOString(), ...env },
    })
  }

  it('a detected window counts only zero-job runs at a final head and exits 0 (the alarm branch is the caller\'s)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-detected-'))
    try {
      // three candidates in the window: two zero-job at the merged
      // PR's final head (the class) and one ordinary failing PR run
      // with jobs (discarded by the jobs count, before any head
      // comparison)
      const gh = makeFakeUnvalidatedGh(
        dir,
        [
          { id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', html_url: 'https://example/run1' },
          { id: '48713608180', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', html_url: 'https://example/run2' },
          { id: '48370402988', head_branch: 'scanner/fix-4123-coverage-ceiling', head_repo: 'kubestellar/console-kb', head_sha: '6041192c', html_url: 'https://example/run3' },
        ],
        { '48713608112': 0, '48713608180': 0, '48370402988': 1 },
        0,
        {
          '2dea48b418e0b99e693feaa94ac9d279036a085d': [
            { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim().split('\n')).toEqual([
        'run_count=2',
        'status=detected',
      ])
      // the candidates query shape: repository-wide runs endpoint,
      // status=failure, event=pull_request, the server-side
      // lower-bound window, page-sized fetch
      const argv = readFileSync(join(dir, 'gh.candidates-argv'), 'utf8')
      expect(argv).toContain('api')
      expect(argv).toContain('repos/kubestellar/console-kb/actions/runs')
      expect(argv).toMatch(/status=failure/)
      expect(argv).toMatch(/event=pull_request/)
      expect(argv).toMatch(/created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\.\.\*/)
      expect(argv).toContain('per_page=100')
      // the second-stage query shape: one jobs call per candidate, the
      // .total_count projection (the argv file holds the last call,
      // which is one of the three candidates' jobs URLs)
      const jobsArgv = readFileSync(join(dir, 'gh.jobs-argv'), 'utf8')
      expect(jobsArgv).toMatch(
        /repos\/kubestellar\/console-kb\/actions\/runs\/\d+\/jobs\?per_page=1/,
      )
      expect(jobsArgv).toContain('--jq .total_count')
      // the PR-resolution query shape: for each zero-job candidate,
      // the commits-association URL against the run's head sha (the
      // argv file holds every resolution call the mode made)
      const pullsArgv = readFileSync(join(dir, 'gh.pulls-argv'), 'utf8')
      expect(pullsArgv).toContain(
        'repos/kubestellar/console-kb/commits/2dea48b418e0b99e693feaa94ac9d279036a085d/pulls',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // The head comparison (issue #4213, the docs #7953 false-positive
  // class): a zero-job failure run counts only at the PR's FINAL
  // head. These fixtures pin the three shapes the comparison
  // separates, each through the real CLI against the stubbed gh.
  it('a zero-job run at a SUPERSEDED head does not count (the approved-mid-flight shape)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-superseded-'))
    try {
      // PR #4212's pre-approval head 35d0d883: the PR's current head
      // is 9e8b2e0f7 (the post-approval push whose runs went green),
      // so the zero-job records at 35d0d883 are the false positive
      // docs measured 18 of on one clean window
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '49137140982', head_branch: 'scanner/fix-4210', head_repo: 'kubestellar/console-kb', head_sha: '35d0d883572cf7c619faee23307e4b05fd75d441', html_url: '' }],
        { '49137140982': 0 },
        0,
        {
          '35d0d883572cf7c619faee23307e4b05fd75d441': [
            { number: '4212', head_sha: '9e8b2e0f7e5c106cebb718ee64baa7d0721087ad', merged_at: '2026-12-13T17:13:41Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a zero-job run whose PR closed UNMERGED does not count (content never landed)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-unmerged-'))
    try {
      // docs' #7935 shape: the PR closed unmerged (merged_at empty),
      // so nothing landed, whatever head its zero-job runs sat at
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '49053300011', head_branch: 'guide/some-branch', head_repo: 'kubestellar/console-kb', head_sha: '77480ecc00000000000000000000000000000000', html_url: '' }],
        { '49053300011': 0 },
        0,
        {
          '77480ecc00000000000000000000000000000000': [
            { number: '7935', head_sha: '77480ecc00000000000000000000000000000000', merged_at: '' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a fork head that answers the association query EMPTY resolves through the pulls-by-head recovery (the docs #7954 blind spot)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-forkrecovery-'))
    try {
      // PR #4161's head 2dea48b4 sits on fork ChinesePrince07/console-kb:
      // the commits-association fixture is ABSENT (the empty array the
      // endpoint returns for fork heads - verified live on docs#7954),
      // and the by-head recovery resolves the PR from the
      // `owner:branch` ref the candidates row carries
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', html_url: '' }],
        { '48713608112': 0 },
        0,
        {},
        {
          'ChinesePrince07:fix/patrol-policy-cutoff': [
            { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=1\nstatus=detected')
      // the recovery query shape: the pulls endpoint keyed on the
      // owner-segment head ref (issue #4218 - the full-name form
      // answers empty on GitHub, so the fixture resolves ONLY
      // through the owner-only key), state=all (the PR merged, so it
      // is closed)
      const pullsArgv = readFileSync(join(dir, 'gh.pulls-argv'), 'utf8')
      expect(pullsArgv).toContain(
        'repos/kubestellar/console-kb/pulls?head=ChinesePrince07%3Afix%2Fpatrol-policy-cutoff&state=all',
      )
      // and the resolution was REAL: the fixture answered the PR row
      // (before #4218 the full-name URL missed the fixture key, the
      // recovery answered empty, and this same run_count arrived
      // through the unresolved path instead - the two paths print
      // the same lines, so only this argv assertion separated them)
      expect(pullsArgv).not.toContain('ChinesePrince07%2Fconsole-kb%3A')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a fork run at a SUPERSEDED head whose association query answers empty is EXCLUDED once the recovery resolves the PR (issue #4218: the false positive the recovery itself used to re-open)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-superseded-recovery-'))
    try {
      // The #4213 false-positive shape routed through the fork blind
      // spot: the run sits at PR #4161's PRE-approval head 1111111
      // (pushed before the owner's lgtm), the commits-association
      // fixture is ABSENT (the endpoint's empty array for fork
      // heads), and the by-head recovery - keyed on the owner
      // segment - answers the PR at its CURRENT head 2dea48b4. The
      // head comparison must read superseded_head and NOT count:
      // with the pre-#4218 full-name URL the recovery answered
      // empty, the verdict read unresolved, and the run counted as
      // an unvalidated merge it was not.
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608089', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '1111111111111111111111111111111111111111', html_url: '' }],
        { '48713608089': 0 },
        0,
        {},
        {
          'ChinesePrince07:fix/patrol-policy-cutoff': [
            { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
      const pullsArgv = readFileSync(join(dir, 'gh.pulls-argv'), 'utf8')
      expect(pullsArgv).toContain(
        'repos/kubestellar/console-kb/pulls?head=ChinesePrince07%3Afix%2Fpatrol-policy-cutoff&state=all',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a fork head the by-head recovery also cannot resolve still COUNTS (a dead lookup never reads as excluded)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-unresolved-'))
    try {
      // both PR fixtures absent: the polarity contract keeps the
      // count rather than silently excluding the run
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', html_url: '' }],
        { '48713608112': 0 },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=1\nstatus=detected')
    } finally {
      // DEBUG keep dir
    }
  })

  it('a clean window prints run_count=0, status=clean, exits 0, whether the candidates are all-with-jobs or empty', () => {
    // two clean shapes, one assertion block: an ordinary failing PR
    // (candidates exist, every one carries jobs) and a window with no
    // failing pull_request runs at all (no candidates). Both must read
    // clean - the class is zero-job failures only.
    const cases = [
      {
        label: 'candidates all carry jobs',
        dir: mkdtempSync(join(tmpdir(), 'patrol-unvalidated-clean-')),
        runs: [{ id: '48370402988', head_branch: 'scanner/fix-4123-coverage-ceiling', html_url: '' }],
        jobsById: { '48370402988': 3 },
      },
      {
        label: 'no candidates at all',
        dir: mkdtempSync(join(tmpdir(), 'patrol-unvalidated-empty-')),
        runs: [],
        jobsById: {},
      },
    ]
    try {
      for (const c of cases) {
        const gh = makeFakeUnvalidatedGh(c.dir, c.runs, c.jobsById)
        const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
        expect(res.status, c.label).toBe(0)
        expect((res.stdout || '').trim(), c.label).toBe(
          'run_count=0\nstatus=clean',
        )
      }
    } finally {
      for (const c of cases) rmSync(c.dir, { recursive: true, force: true })
    }
  })

  it('a dead candidates query exits 1 with NO count line on stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-dead-'))
    try {
      const gh = makeFakeUnvalidatedGh(dir, [], {}, 1)
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      // no count line: a caller parsing run_count must break on a dead
      // query, never read a partial or stale value as a window
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /merged-fork-unvalidated-count: gh api failed for repo=kubestellar\/console-kb status=failure event=pull_request/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a dead jobs query on one candidate exits 1 with NO count line (one corrupt row must not undercount)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-jobs-dead-'))
    try {
      // the jobs fixture omits run 48713608112: the stub exits 3 (no
      // fixture file), which the mode reads as a dead jobs query
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', html_url: '' }],
        { 'some-other-run': 0 },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /merged-fork-unvalidated-count: gh api failed for repo=kubestellar\/console-kb run=48713608112 jobs count/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('an unparsable jobs count (non-numeric) exits 1 rather than counting', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-jobs-bad-'))
    try {
      // same shape as the dead-jobs case, one fixture line apart: the
      // file exists but its body is not a count, so the mode's own
      // unparsable-output branch (not the stub's exit code) reds it
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', html_url: '' }],
        { '48713608112': 'not-a-number' },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /merged-fork-unvalidated-count: gh api failed for repo=kubestellar\/console-kb run=48713608112 jobs count: unexpected gh output/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a missing REPOSITORY env var exits 1 with the requireEnv diagnostic', () => {
    const res = runUnvalidatedCli('gh', {})
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/missing required env var REPOSITORY/)
  })

  it('invalid UNVALIDATED_WINDOW_HOURS exits 1 rather than widening or narrowing the window', () => {
    const res = runUnvalidatedCli('gh', {
      REPOSITORY: 'kubestellar/console-kb',
      UNVALIDATED_WINDOW_HOURS: 'not-a-number',
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(/invalid UNVALIDATED_WINDOW_HOURS 'not-a-number'/)
  })

  it('UNVALIDATED_WINDOW_HOURS is honored (the window rides the created= bound once it is wider than the fetch slack)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-window-'))
    try {
      const gh = makeFakeUnvalidatedGh(dir, [], {})
      const res = runUnvalidatedCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        UNVALIDATED_WINDOW_HOURS: '200',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      const argv = readFileSync(join(dir, 'gh.candidates-argv'), 'utf8')
      // 200h before the pinned clock (2026-12-06T12:00:00Z): wider
      // than the 96h fetch slack, so the fetch bound moves with the
      // window (the fetch never sits inside the real window)
      expect(argv).toContain('created=2026-11-28T04:00:00Z..*')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // Issue #4536: the fetch bound widens to 96h while the real window
  // stays 26h, and the client-side filter restores the real window on
  // the row's `updated_at`. The two shapes below pin both halves: a
  // run pushed (created) 51.5h before the clock whose flip
  // (updated_at) sits inside the window COUNTS (the exact #4479/#4483
  // blind spot - invisible before the fix), and one whose flip sits
  // outside the window does not (the wider fetch must not widen the
  // count).
  it('a run pushed outside the 26h window but flipped inside it COUNTS (issue #4536: the 51.5h push-to-merge blind spot)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-flip-inside-'))
    try {
      const gh = makeFakeUnvalidatedGh(
        dir,
        [
          // PR #4479's shape: created at push 51.5h before the clock,
          // flipped to failure (merged) 12h before it
          {
            id: '52000770224',
            head_branch: 'update-argo-Workflows-chart-mission',
            head_repo: 'epangar/console-kb',
            head_sha: 'aabbccdd00000000000000000000000000000000',
            html_url: 'https://example/run',
            updated_at: '2026-12-06T00:19:43Z',
          },
        ],
        { '52000770224': 0 },
        0,
        {},
        {
          'epangar:update-argo-Workflows-chart-mission': [
            { number: '4483', head_sha: 'aabbccdd00000000000000000000000000000000', merged_at: '2026-12-06T00:19:43Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=1\nstatus=detected')
      // and the fetch bound the query actually used is the 96h one
      const argv = readFileSync(join(dir, 'gh.candidates-argv'), 'utf8')
      expect(argv).toContain('created=2026-12-02T12:00:00Z..*')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a run whose flip time sits OUTSIDE the window does not count (the wider fetch must not widen the count)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-flip-outside-'))
    try {
      const gh = makeFakeUnvalidatedGh(
        dir,
        [
          // created inside the 96h fetch bound but flipped 60h before
          // the clock - the old server-side window would have counted
          // it only via a same-window push, and the new client-side
          // filter must exclude it on the flip time
          {
            id: '52000770225',
            head_branch: 'update-argo-Workflows-chart-mission',
            head_repo: 'epangar/console-kb',
            head_sha: 'aabbccdd00000000000000000000000000000000',
            html_url: 'https://example/run',
            updated_at: '2026-12-03T20:00:00Z',
          },
        ],
        { '52000770225': 0 },
        0,
        {},
        {
          'epangar:update-argo-Workflows-chart-mission': [
            { number: '4483', head_sha: 'aabbccdd00000000000000000000000000000000', merged_at: '2026-12-03T20:00:00Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, {
        REPOSITORY: 'kubestellar/console-kb',
        NOW: NOW.toISOString(),
      })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a missing gh binary exits 1 (the dead-query path a missing binary takes)', () => {
    const res = runUnvalidatedCli('/nonexistent/gh', {
      REPOSITORY: 'kubestellar/console-kb',
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toMatch(
      /merged-fork-unvalidated-count: gh api failed/,
    )
  })

  // Issue #4220: a dead jobs query defers to the head classification
  // before it is fatal. The three shapes below pin the deferral: an
  // excluded verdict (the run cannot count whatever its jobs endpoint
  // would say, so a dead endpoint is a warning and the patrol
  // continues), and the guard arm - a dead jobs query on a run that
  // COULD count keeps the exit-1 contract. Measured live: GitHub
  // 502'd one run record's jobs endpoint for 40+ minutes while its
  // siblings, its own run record and its PR resolution endpoints all
  // answered, and the run sat at a superseded head.
  it('a dead jobs query on a run at a SUPERSEDED head does not red the mode (issue #4220: the run cannot count, so the dead endpoint is a warning)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-deadjobs-superseded-'))
    try {
      // The exact live shape: run 49137140962's jobs endpoint answers
      // 502 forever (the stub exits 3 - no jobs fixture), and its PR
      // resolution answers PR #4212 at its current head 9e8b2e0f,
      // superseding the run's head 35d0d883. Today this exits 1 and
      // would red the first wired patrol window; after the fix it
      // reads clean with the skip visible on stderr.
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '49137140962', head_branch: 'scanner/fix-4210', head_repo: 'kubestellar/console-kb', head_sha: '35d0d883572cf7c619faee23307e4b05fd75d441', html_url: 'https://github.com/kubestellar/console-kb/actions/runs/49137140962' }],
        {},
        0,
        {
          '35d0d883572cf7c619faee23307e4b05fd75d441': [
            { number: '4212', head_sha: '9e8b2e0f7e5c106cebb718ee64baa7d0721087ad', merged_at: '2026-12-13T17:13:41Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
      // the skip is visible on stderr, naming the run and its verdict
      expect(res.stderr || '').toMatch(
        /jobs query dead for repo=kubestellar\/console-kb run=49137140962 .*verdict=superseded_head excludes the run, continuing/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a dead jobs query on a run whose PR closed UNMERGED does not red the mode (issue #4220: content never landed, the run cannot count)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-deadjobs-unmerged-'))
    try {
      // same dead-endpoint shape, closed-unmerged verdict: the PR
      // fixture answers merged_at empty, so whatever the dead jobs
      // endpoint would say, no content landed unvalidated
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '49053300011', head_branch: 'guide/some-branch', head_repo: 'kubestellar/console-kb', head_sha: '77480ecc00000000000000000000000000000000', html_url: '' }],
        {},
        0,
        {
          '77480ecc00000000000000000000000000000000': [
            { number: '7935', head_sha: '77480ecc00000000000000000000000000000000', merged_at: '' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(0)
      expect((res.stdout || '').trim()).toBe('run_count=0\nstatus=clean')
      expect(res.stderr || '').toMatch(
        /jobs query dead for repo=kubestellar\/console-kb run=49053300011 .*verdict=closed_unmerged excludes the run, continuing/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a dead jobs query on a FINAL-HEAD run still exits 1 (issue #4220: the guard arm - the run could count, so the dead query must never read as clean)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'patrol-unvalidated-deadjobs-finalhead-'))
    try {
      // the resolution answers the PR at the run's own head, so the
      // verdict is final_head_zero_jobs - a can-count verdict: the
      // dead jobs endpoint must keep the exit-1 contract, and the
      // diagnostic names the verdict so a reader sees why it was
      // fatal
      const gh = makeFakeUnvalidatedGh(
        dir,
        [{ id: '48713608112', head_branch: 'fix/patrol-policy-cutoff', head_repo: 'ChinesePrince07/console-kb', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', html_url: '' }],
        {},
        0,
        {
          '2dea48b418e0b99e693feaa94ac9d279036a085d': [
            { number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' },
          ],
        },
      )
      const res = runUnvalidatedCli(gh, { REPOSITORY: 'kubestellar/console-kb' })
      expect(res.status).toBe(1)
      expect(res.stdout || '').not.toMatch(/run_count=/)
      expect(res.stderr || '').toMatch(
        /gh api failed for repo=kubestellar\/console-kb run=48713608112 jobs count: .*\(verdict=final_head_zero_jobs, the run could count\)/,
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('the unknown-mode message lists merged-fork-unvalidated-count', () => {
    const res = spawnSync(process.execPath, [CLI, 'no-such-mode'], {
      encoding: 'utf8',
      env: { ...process.env },
    })
    expect(res.status).toBe(1)
    expect(res.stderr || '').toContain('merged-fork-unvalidated-count')
  })
})

describe('merged-fork-unvalidated-count lib helpers', () => {
  it('buildUnvalidatedCandidatesUrl targets the repository runs endpoint, status=failure, event=pull_request, server-side window, page-sized', () => {
    expect(
      buildUnvalidatedCandidatesUrl('kubestellar/console-kb', '2026-12-11T12:00:00Z'),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=failure&event=pull_request&created=2026-12-11T12:00:00Z..*&per_page=100',
    )
  })

  it('page 2+ carries the page parameter (the candidates walk is paginated, not single-page)', () => {
    expect(
      buildUnvalidatedCandidatesUrl('kubestellar/console-kb', '2026-12-11T12:00:00Z', 2),
    ).toBe(
      'repos/kubestellar/console-kb/actions/runs?status=failure&event=pull_request&created=2026-12-11T12:00:00Z..*&per_page=100&page=2',
    )
  })

  it('no conclusion-neutral form: the URL pins status=failure (the class concludes failure, unlike startup_failure or queued)', () => {
    const url = buildUnvalidatedCandidatesUrl('kubestellar/console-kb', '2026-12-11T12:00:00Z')
    expect(url).toContain('status=failure')
    expect(url).not.toContain('status=startup_failure')
    expect(url).not.toContain('status=queued')
  })

  it('buildRunJobsCountUrl targets the per-run jobs endpoint with the total_count projection\'s page shape', () => {
    expect(buildRunJobsCountUrl('kubestellar/console-kb', 48713608112)).toBe(
      'repos/kubestellar/console-kb/actions/runs/48713608112/jobs?per_page=1',
    )
  })

  it('the default window is 26h, independent of the stuck threshold', () => {
    expect(DEFAULT_UNVALIDATED_WINDOW_HOURS).toBe(26)
    expect(DEFAULT_UNVALIDATED_WINDOW_HOURS).not.toBe(DEFAULT_STUCK_THRESHOLD_HOURS)
    // the burst lookback shares the 26h value by design (one patrol
    // slot plus schedule-jitter slack): what must stay independent
    // is the STUCK threshold, a different window's bound - and the
    // unvalidated window must not drift onto the 6h stuck shape
    expect(DEFAULT_UNVALIDATED_WINDOW_HOURS).not.toBe(6)
  })

  it('unvalidatedStatus: only a well-formed 0 reads as clean; unknown never reads as a window', () => {
    expect(unvalidatedStatus(0)).toBe('clean')
    expect(unvalidatedStatus('0')).toBe('clean')
    expect(unvalidatedStatus(1)).toBe('detected')
    expect(unvalidatedStatus('7')).toBe('detected')
    expect(unvalidatedStatus('unknown')).toBe('query_error')
    expect(unvalidatedStatus('')).toBe('query_error')
    expect(unvalidatedStatus(undefined)).toBe('query_error')
    expect(unvalidatedStatus('NaN')).toBe('query_error')
    expect(unvalidatedStatus(-1)).toBe('query_error')
  })

  // The head comparison's own helpers (issue #4213, the docs #7953
  // fix shape): the URL builders and the classifier the mode's
  // per-candidate resolution flows through.
  it('the candidates projection carries head_sha and the head repo, not just the branch (the head comparison needs both)', () => {
    // head_sha: the sha the run actually ran at, compared against
    // the PR's current head; head_repository.full_name: the owner
    // segment the fork recovery's owner:branch ref needs
    expect(UNVALIDATED_CANDIDATES_JQ).toContain('.head_sha')
    expect(UNVALIDATED_CANDIDATES_JQ).toContain('.head_repository.full_name')
  })

  // The fetch-bound re-key (issue #4536): the class's runs conclude
  // `failure` at merge time while `created=` keys on push time and
  // the endpoint has no server-side `updated=` filter, so the fetch
  // widens and the real window is restored client-side on
  // `updated_at`. These pins hold both halves of that contract.
  it('the default fetch window is 96h, wider than the real window (the push-to-merge gap the fetch must cover)', () => {
    expect(DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS).toBe(96)
    // above the longest observed never-approved fork-PR gap (51.5h,
    // PR #4479) plus patrol slack, and strictly wider than the real
    // window the client-side filter restores
    expect(DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS).toBeGreaterThan(51.5)
    expect(DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS).toBeGreaterThan(DEFAULT_UNVALIDATED_WINDOW_HOURS)
  })

  it('unvalidatedFetchCutoff pushes the fetch bound back 96h from now at the default window (issue #4536)', () => {
    const now = new Date('2026-12-30T08:21:10Z')
    // 96h before the clock: the wider `created=` bound the fetch reads
    expect(unvalidatedFetchCutoff(26, now)).toBe('2026-12-26T08:21:10Z')
  })

  it('unvalidatedFetchCutoff never sits INSIDE the real window (a wide override moves the fetch bound with it)', () => {
    const now = new Date('2026-12-30T08:21:10Z')
    // a 120h window override: the fetch bound widens with it (the
    // fetch must always reach at least as far back as the window)
    expect(unvalidatedFetchCutoff(120, now)).toBe('2026-12-25T08:21:10Z')
    // and a custom fetch slack overrides the default
    expect(unvalidatedFetchCutoff(26, now, 48)).toBe('2026-12-28T08:21:10Z')
  })

  it('filterUnvalidatedCandidatesToWindow keeps only rows whose flip time falls inside the real window (issue #4536)', () => {
    const now = new Date('2026-12-30T08:21:10Z')
    const row = (id, updated_at) => ({
      id, head_branch: 'b', head_repo: 'kubestellar/console-kb', head_sha: 'a', html_url: '', updated_at,
    })
    const rows = [
      row('inside', '2026-12-30T01:00:00Z'), // flipped 7.4h ago: inside the 26h window
      row('outside-old', '2026-12-29T00:00:00Z'), // flipped 32.4h ago: outside
      row('outside-ancient', '2026-12-26T10:00:00Z'), // flipped 4 days ago: outside
    ]
    const kept = filterUnvalidatedCandidatesToWindow(rows, 26, now)
    expect(kept.map((r) => r.id)).toEqual(['inside'])
  })

  it('filterUnvalidatedCandidatesToWindow KEEPS a row whose updated_at is missing or unparsable (an unknown never excludes)', () => {
    const now = new Date('2026-12-30T08:21:10Z')
    const row = (updated_at) => ({
      id: 'x', head_branch: 'b', head_repo: 'kubestellar/console-kb', head_sha: 'a', html_url: '', updated_at,
    })
    // the wider fetch surfaced these rows; a dropped row would read
    // as a clean window, so missing/unparsable flip times count
    expect(filterUnvalidatedCandidatesToWindow([row('')], 26, now)).toHaveLength(1)
    expect(filterUnvalidatedCandidatesToWindow([row('not-a-date')], 26, now)).toHaveLength(1)
    expect(filterUnvalidatedCandidatesToWindow('not-an-array', 26, now)).toEqual([])
  })

  it('the candidates projection carries updated_at, the column the client-side window filter reads (issue #4536)', () => {
    expect(UNVALIDATED_CANDIDATES_JQ).toContain('.updated_at')
  })

  it('buildCommitPullsUrl targets the commits-association endpoint for the run head', () => {
    expect(buildCommitPullsUrl('kubestellar/console-kb', '2dea48b418e0b99e693feaa94ac9d279036a085d')).toBe(
      'repos/kubestellar/console-kb/commits/2dea48b418e0b99e693feaa94ac9d279036a085d/pulls?per_page=10',
    )
  })

  it('buildPullsByHeadUrl keys the head ref on the owner segment only, percent-encoded (the full-name form answers empty)', () => {
    // The endpoint matches `<owner>:<branch>` heads. The full
    // `<owner>/<repo>:<branch>` form answers an EMPTY array even
    // when the PR exists - verified live on PR #4161 (issue #4218):
    // with the full name every stage-2 resolution reads unresolved
    // and counts, re-opening the #4213 false positive through the
    // recovery path the commits-association blind spot forces.
    expect(
      buildPullsByHeadUrl('kubestellar/console-kb', 'ChinesePrince07/console-kb', 'fix/patrol-policy-cutoff'),
    ).toBe(
      'repos/kubestellar/console-kb/pulls?head=ChinesePrince07%3Afix%2Fpatrol-policy-cutoff&state=all&per_page=10',
    )
  })

  it('buildPullsByHeadUrl keys a same-repo head on the repository owner (head_repo defaults to the repository)', () => {
    // A same-repo candidate's `head_repo` defaults to the repository
    // itself, so the owner segment is the repository's own owner -
    // the same cut resolves both fork and same-repo heads.
    expect(
      buildPullsByHeadUrl('kubestellar/console-kb', 'kubestellar/console-kb', 'scanner/fix-4210'),
    ).toBe(
      'repos/kubestellar/console-kb/pulls?head=kubestellar%3Ascanner%2Ffix-4210&state=all&per_page=10',
    )
  })

  it('the PR projections carry the PR head sha and the merge instant, not the html_url', () => {
    // merged_at is the merged/closed-unmerged discriminator (the
    // boolean `merged` is absent from the commits-pulls and list
    // shapes - verified live on PR #4161's fork head)
    expect(UNVALIDATED_PULL_ASSOCIATION_JQ).toContain('.head.sha')
    expect(UNVALIDATED_PULL_ASSOCIATION_JQ).toContain('.merged_at')
    expect(UNVALIDATED_PULLS_BY_HEAD_JQ).toContain('.head.sha')
    expect(UNVALIDATED_PULLS_BY_HEAD_JQ).toContain('.merged_at')
  })

  it('classifyUnvalidatedCandidate: a row at the run head of a merged PR is the class (final_head_zero_jobs)', () => {
    expect(
      classifyUnvalidatedCandidate({
        headSha: '2dea48b418e0b99e693feaa94ac9d279036a085d',
        associated: [{ number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' }],
      }),
    ).toBe('final_head_zero_jobs')
  })

  it('classifyUnvalidatedCandidate: a row at a different current head is the approved-mid-flight shape (superseded_head)', () => {
    expect(
      classifyUnvalidatedCandidate({
        headSha: '35d0d883572cf7c619faee23307e4b05fd75d441',
        associated: [{ number: '4212', head_sha: '9e8b2e0f7e5c106cebb718ee64baa7d0721087ad', merged_at: '2026-12-13T17:13:41Z' }],
      }),
    ).toBe('superseded_head')
  })

  it('classifyUnvalidatedCandidate: an empty merged_at row is a closed-unmerged PR, at any head', () => {
    // the closed-unmerged check runs before the head comparison: a
    // PR that never merged cannot leave unvalidated merged content,
    // whatever head the run sat at
    expect(
      classifyUnvalidatedCandidate({
        headSha: '77480ecc00000000000000000000000000000000',
        associated: [{ number: '7935', head_sha: '77480ecc00000000000000000000000000000000', merged_at: '' }],
      }),
    ).toBe('closed_unmerged')
    expect(
      classifyUnvalidatedCandidate({
        headSha: '946cbc0a00000000000000000000000000000000',
        associated: [{ number: '7935', head_sha: '77480ecc00000000000000000000000000000000', merged_at: '' }],
      }),
    ).toBe('closed_unmerged')
  })

  it('classifyUnvalidatedCandidate: the byHead rows serve when the association stage is empty (the fork recovery)', () => {
    expect(
      classifyUnvalidatedCandidate({
        headSha: '2dea48b418e0b99e693feaa94ac9d279036a085d',
        associated: [],
        byHead: [{ number: '4161', head_sha: '2dea48b418e0b99e693feaa94ac9d279036a085d', merged_at: '2026-12-11T13:12:39Z' }],
      }),
    ).toBe('final_head_zero_jobs')
  })

  it('classifyUnvalidatedCandidate: no usable row is unresolved, never an exclusion (the polarity contract)', () => {
    expect(classifyUnvalidatedCandidate({ headSha: 'aaa' })).toBe('unresolved')
    expect(classifyUnvalidatedCandidate({ headSha: 'aaa', associated: [], byHead: [] })).toBe('unresolved')
    // a malformed row (no head sha, no merged_at basis) is not an
    // exclusion either
    expect(
      classifyUnvalidatedCandidate({ headSha: 'aaa', associated: [{ number: '1', head_sha: '' }] }),
    ).toBe('unresolved')
  })
})

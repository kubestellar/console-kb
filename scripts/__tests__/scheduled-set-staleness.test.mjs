import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync, readFileSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  SCHEDULED_WATCH_TABLE,
  EXEMPT_WORKFLOW_FILE,
  isStalenessStatus,
  renderScheduledStalenessBody,
  buildScheduledStalenessSummaryRecord,
  SCHEDULED_STALENESS_ROWS,
} from '../lib/scheduled-set-staleness.mjs'

/**
 * scheduled-set-staleness.test.mjs
 *
 * Unit pins for the never-runs liveness lib (issue #4256, the mcp
 * #1636/#1660 shape): the watch table's shape (periods and graces the
 * #1432 constants name), the status vocabulary, the body renderer
 * (one line per late entry naming the file, age and budget) and the
 * CLI modes' contracts (count output shape, zero-runs-ever skip, dead
 * query exits 1, body env contract, unknown-table-entry fail-fast).
 *
 * The CLI exercises use the stubGh seam the patrol-canary suites
 * established: GH pointed at a stub, argv captured to a file.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(__dirname, '..', 'workflow-failure-notify.mjs')

function stubGh(stdout, code, name = 'gh') {
  const dir = mkdtempSync(join(tmpdir(), `stub-${name}-`))
  const ghPath = join(dir, name)
  writeFileSync(
    ghPath,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" > "${dir}/argv"`,
      'case "$1" in',
      '  run) ;;',
      '  *) echo "unexpected gh invocation: $*" >&2; exit 99 ;;',
      'esac',
      `printf '%s' "${stdout}"`,
      `exit ${code}`,
    ].join('\n'),
  )
  chmodSync(ghPath, 0o755)
  return { gh: ghPath, argvFile: join(dir, 'argv') }
}

function runScript(mode, env) {
  const runnerDefaults = { GITHUB_SERVER_URL: '', GITHUB_RUN_ID: '' }
  return spawnSync(process.execPath, [SCRIPT, mode], {
    encoding: 'utf8',
    env: { ...process.env, ...runnerDefaults, ...env },
  })
}

const COUNT_ENV = { REPOSITORY: 'kubestellar/console-kb' }

describe('scheduled-set-staleness lib', () => {
  it('the watch table carries a period and a grace per entry', () => {
    expect(SCHEDULED_WATCH_TABLE.length).toBeGreaterThan(0)
    for (const entry of SCHEDULED_WATCH_TABLE) {
      expect(entry.file, 'every entry names a workflow file').toMatch(/^[a-z0-9-]+\.yml$/)
      expect(entry.periodHours, `${entry.file} period`).toBeGreaterThan(0)
      expect(entry.graceHours, `${entry.file} grace`).toBeGreaterThan(0)
    }
  })

  it('daily rows carry the 36h grace; sub-daily rows carry the two-periods rule', () => {
    // The #1432 constants: 36h on daily and weekly, period x 2 on
    // anything faster than daily (the console #25436 convention).
    for (const entry of SCHEDULED_WATCH_TABLE) {
      if (entry.periodHours >= 24) {
        expect(entry.graceHours, `${entry.file}: daily-or-weekly grace`).toBe(36)
      } else {
        expect(entry.graceHours, `${entry.file}: sub-daily grace`).toBe(entry.periodHours)
      }
    }
  })

  it('the exemption constant names the canary itself', () => {
    expect(EXEMPT_WORKFLOW_FILE).toBe('alert-canary.yml')
  })

  it('isStalenessStatus accepts exactly the three-valued vocabulary', () => {
    expect(isStalenessStatus('pass')).toBe(true)
    expect(isStalenessStatus('late')).toBe(true)
    expect(isStalenessStatus('query_error')).toBe(true)
    expect(isStalenessStatus('stale')).toBe(false)
    expect(isStalenessStatus('')).toBe(false)
  })

  it('the body renderer names each late workflow with its age and budget', () => {
    const body = renderScheduledStalenessBody({
      repository: 'kubestellar/console-kb',
      githubServerUrl: 'https://github.com',
      canaryRunId: '123',
      late: [
        { file: 'fuzz.yml', ageHours: '80.2h', periodHours: 24, graceHours: 36 },
      ],
    })
    expect(body).toContain('fuzz.yml')
    expect(body).toContain('80.2h old')
    expect(body).toContain('24h + 36h grace')
    expect(body).toContain('https://github.com/kubestellar/console-kb/actions/workflows/fuzz.yml')
    expect(body).toContain('https://github.com/kubestellar/console-kb/actions/runs/123')
  })

  it('the summary rows name the three record legs', () => {
    expect(SCHEDULED_STALENESS_ROWS.map(([k]) => k)).toEqual(['watched', 'late_count', 'status'])
  })

  it('buildScheduledStalenessSummaryRecord names every row key, in row order (no silent table hole)', () => {
    // The record builder is the emitter the rows described since
    // #4256 landed them with no mode producing the record (the
    // citation-rot class issue #4299 filed): every row key must have
    // a record key behind it, in the same order, so the table the
    // CLI appends in-process and the table render-ci-step-summary
    // posts from a tee'd log cannot drift apart.
    const record = buildScheduledStalenessSummaryRecord({
      status: 'pass',
      lateCount: '0',
    })
    expect(Object.keys(record).filter((k) => k !== 'level')).toEqual(
      SCHEDULED_STALENESS_ROWS.map(([k]) => k),
    )
  })

  it('buildScheduledStalenessSummaryRecord keeps the count textual and the detected state at info level', () => {
    // late is the DETECTED state (the alarm branch belongs to the
    // caller's step), so it maps to info - never a record failure;
    // late_count keeps its caller-given form through String(...) so
    // the literal "unknown" after a dead query can never parse as a
    // clean zero.
    const detected = buildScheduledStalenessSummaryRecord({
      status: 'late',
      lateCount: '3',
    })
    expect(detected.level).toBe('info')
    expect(detected.late_count).toBe('3')
    expect(typeof detected.late_count).toBe('string')

    const dead = buildScheduledStalenessSummaryRecord({
      status: 'query_error',
      lateCount: 'unknown',
    })
    expect(dead.level).toBe('error')
    expect(dead.late_count).toBe('unknown')
    expect(typeof dead.late_count).toBe('string')
  })
})

// The CLI describes spawn one workflow-failure-notify.mjs subprocess per
// it() against a stub gh (itself a /bin/sh script), so each test pays a
// double process spawn plus the notify module graph; measured up to
// ~0.7s per it() under load, and the cold full-suite battery on
// 2026-12-18 timed one of these CLI its out at the 5000ms default while
// the warm rerun passed the file in 5.2s. The 30s ceiling matches the
// sibling spawn-based suites' budget; the contracts these tests pin are
// output shape and exit polarity, not spawn speed.
describe('workflow-failure-notify.mjs scheduled-staleness CLI', { timeout: 30_000 }, () => {
  it('prints late lines and the late_count summary on a healthy set', () => {
    // A run created one hour ago: inside every period+grace budget.
    const oneHourAgo = new Date(Date.now() - 3_600_000).toISOString()
    const stub = stubGh(`${oneHourAgo}\n`, 0, 'fresh')
    const result = runScript('scheduled-staleness', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('late_count=0')
    expect(result.stdout).toMatch(/queried=\d+/)
  })

  it('counts a run older than period plus grace as late', () => {
    // 200 hours old: beyond every budget in the table (max is 168+36).
    const old = new Date(Date.now() - 200 * 3_600_000).toISOString()
    const stub = stubGh(`${old}\n`, 0, 'ancient')
    const result = runScript('scheduled-staleness', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('late ')
    expect(result.stdout).not.toContain('late_count=0')
  })

  it('scopes the query to each workflow runs endpoint with a newest-run projection', () => {
    const now = new Date().toISOString()
    const stub = stubGh(`${now}\n`, 0, 'argv-capture')
    runScript('scheduled-staleness', { ...COUNT_ENV, GH: stub.gh })
    const argv = readFileSync(stub.argvFile, 'utf8')
    expect(argv).toContain('run list --repo kubestellar/console-kb --workflow')
    expect(argv).toContain('--limit 1 --json createdAt --jq .[0].createdAt // empty')
  })

  it('skips a workflow with zero runs ever (landing-to-first-cron window)', () => {
    const stub = stubGh('\n', 0, 'runless')
    const result = runScript('scheduled-staleness', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('late_count=0')
    expect(result.stdout).toContain('queried=0')
  })

  it('exits 1 on a dead query and never prints a count (a false all-clear is the failure mode)', () => {
    const stub = stubGh('', 1, 'dead')
    const result = runScript('scheduled-staleness', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(1)
    expect(result.stdout).not.toContain('late_count=')
  })

  it('fails fast on a missing REPOSITORY', () => {
    const stub = stubGh('\n', 0, 'noenv')
    const result = runScript('scheduled-staleness', { GH: stub.gh })
    expect(result.status).toBe(1)
  })

  it('the unknown-mode message lists both new modes', () => {
    const result = runScript('nonsense', COUNT_ENV)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('scheduled-staleness')
    expect(result.stderr).toContain('scheduled-staleness-body')
  })
})

describe('workflow-failure-notify.mjs scheduled-staleness-body CLI', () => {
  const BODY_ENV = {
    REPOSITORY: 'kubestellar/console-kb',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '123',
    LATE_FILES: 'fuzz.yml stale.yml',
    LATE_AGES: '80.2h 90.0h',
  }

  it('renders one line per late entry from the env contract', () => {
    const result = runScript('scheduled-staleness-body', BODY_ENV)
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('fuzz.yml')
    expect(result.stdout).toContain('80.2h old')
    expect(result.stdout).toContain('stale.yml')
    expect(result.stdout).toContain('90.0h old')
  })

  it('fails fast on a file not in the lib-pinned table', () => {
    const result = runScript('scheduled-staleness-body', {
      ...BODY_ENV,
      LATE_FILES: 'no-such-workflow.yml',
      LATE_AGES: '1h',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('no-such-workflow.yml')
  })

  it('fails fast on each missing required env var', () => {
    for (const key of ['REPOSITORY', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const env = { ...BODY_ENV }
      delete env[key]
      const result = runScript('scheduled-staleness-body', env)
      expect(result.status, `missing ${key}`).toBe(1)
    }
  })
})

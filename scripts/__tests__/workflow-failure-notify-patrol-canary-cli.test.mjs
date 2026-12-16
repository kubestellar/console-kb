/**
 * workflow-failure-notify-patrol-canary-cli.test.mjs
 *
 * Exercises the two patrol-canary modes of
 * scripts/workflow-failure-notify.mjs the same way a patrol-liveness
 * step of alert-canary.yml would: spawn
 * `node workflow-failure-notify.mjs <mode>` with env vars set (GH
 * pointed at a stub), and assert on stdout/stderr/exit code. Mirrors
 * workflow-failure-notify-canary-cli.test.mjs's spawnSync pattern,
 * the same two-half shape that suite pinned for the alert canary's
 * own modes (issue #4135 is this pair's finding).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for the burst class's only detector):
 *   1. patrol-canary-run-count queries
 *      `gh api repos/<REPOSITORY>/actions/workflows/<PATROL_FILE>/runs
 *      ?created=<ISO>..*&per_page=1 --jq .total_count` - the patrol
 *      file, not the alert file, is the watched one, and the count is
 *      the server-computed window total, not a fetched page (a page is
 *      capped by whatever limit fetched it);
 *   2. a successful query prints exactly one `run_count=<N>` line and
 *      exits 0 - zero runs included: an empty window is the detected
 *      state, the alarm branch's job to act on, not this mode's;
 *   3. a window holding more runs than any client page (150) still
 *      counts exactly (the page-ceiling defect class);
 *   4. a failed query exits 1 with a diagnostic and never prints a
 *      count - a dead query must red the canary step, not read as a
 *      clean or stale window;
 *   5. a query whose stdout is not a bare count fails the same way
 *      (the total_count projection's output shape is load-bearing);
 *   6. missing REPOSITORY or PATROL_FILE fails fast with exit 1;
 *   7. setting ALERT_FILE instead of PATROL_FILE must NOT satisfy the
 *      mode - the step must fail loudly, not silently count the alert
 *      workflow's runs (the exact misconfiguration that would defeat
 *      #4135's purpose);
 *   8. a PATROL_FILE value that disagrees with the lib-pinned
 *      PATROL_WORKFLOW_FILE fails loudly in BOTH modes - the watched
 *      file is pinned in scripts/lib/patrol-canary.mjs, so a step
 *      configured for a renamed patrol file must not silently count
 *      (or render text about) the pinned constant's runs (the PR
 *      #4136 review's rename-divergence finding);
 *   9. a malformed WINDOW_HOURS fails fast instead of widening or
 *      narrowing the window;
 *   10. patrol-canary-body renders the lib's single-line alarm body
 *      through the CLI env contract (PATROL_FILE / GITHUB_SERVER_URL /
 *      GITHUB_RUN_ID);
 *   11. patrol-canary-body fails fast on each of its four required
 *      env vars;
 *   12. the unknown-mode message lists both new modes.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(__dirname, '..', 'workflow-failure-notify.mjs')

// A `gh` stub: writes its argv to <dir>/argv, prints <stdout> and exits
// <code>. Only an `api` invocation is accepted; anything else exits 99
// so an unexpected subcommand fails the test rather than passing
// vacuously.
function stubGh(stdout, code, name = 'gh') {
  const dir = mkdtempSync(join(tmpdir(), `stub-${name}-`))
  const ghPath = join(dir, name)
  writeFileSync(
    ghPath,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" > "${dir}/argv"`,
      'case "$1" in',
      '  api) ;;',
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
  // Explicitly neutralize the GitHub-Actions runner's default env vars
  // this CLI's canary modes read (the sibling suite's convention): CI
  // provides GITHUB_SERVER_URL and GITHUB_RUN_ID for free, so a
  // "delete env[missing]" in a missing-env test would still inherit
  // the runner's value through the ...process.env spread and the
  // assertion would pass locally while failing in CI.
  const runnerDefaults = { GITHUB_SERVER_URL: '', GITHUB_RUN_ID: '' }
  return spawnSync(process.execPath, [SCRIPT, mode], {
    encoding: 'utf8',
    env: { ...process.env, ...runnerDefaults, ...env },
  })
}

const COUNT_ENV = {
  REPOSITORY: 'kubestellar/console-kb',
  PATROL_FILE: 'startup-failure-patrol.yml',
}

describe('workflow-failure-notify.mjs patrol-canary-run-count CLI', () => {
  it('prints one run_count line and exits 0 on a successful query', () => {
    const stub = stubGh('1\n', 0, 'ok')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('run_count=1\n')
    expect(result.stdout).not.toContain('warning')
  })

  it('scopes the query to the patrol workflow\'s runs endpoint with a server-side window and a total_count projection', () => {
    const stub = stubGh('0\n', 0, 'argv-capture')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    const argv = readFileSync(stub.argvFile, 'utf-8')
    expect(argv).toContain('api')
    expect(argv).toContain(
      'repos/kubestellar/console-kb/actions/workflows/startup-failure-patrol.yml/runs',
    )
    // The #4135 finding: the patrol file, not the alert file, is the
    // watched workflow.
    expect(argv).not.toContain('scheduled-workflow-failure-issue.yml')
    // The window is stated once, server-side, as an open-ended range.
    expect(argv).toMatch(/created=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z\.\.\*/)
    // per_page=1 plus .total_count: the count is the server's own
    // window total, exact no matter how many runs the window holds.
    expect(argv).toContain('per_page=1')
    expect(argv).toContain('--jq .total_count')
  })

  it('keeps a zero-run window at exit 0: an empty window is the alarm branch\'s input, not a query failure', () => {
    const stub = stubGh('0\n', 0, 'zero')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('run_count=0\n')
  })

  it('counts a window holding more runs than any client page exactly (the page-ceiling defect class)', () => {
    // Red-first for a fetched-page count: a page is capped by
    // whatever limit fetched it, so only the server's total_count can
    // produce 150 here.
    const stub = stubGh('150\n', 0, 'over-page')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('run_count=150\n')
  })

  it('exits 1 with a diagnostic and no count line when the gh query fails', () => {
    const stub = stubGh('', 1, 'fail')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('gh api failed')
  })

  it('exits 1 when gh succeeds but its stdout is not a bare count', () => {
    const stub = stubGh('gh: warning rate limit\n', 0, 'warn')
    const result = runScript('patrol-canary-run-count', { ...COUNT_ENV, GH: stub.gh })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('unexpected gh output')
  })

  it('exits 1 on missing REPOSITORY', () => {
    const result = runScript('patrol-canary-run-count', { PATROL_FILE: 'startup-failure-patrol.yml' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var REPOSITORY')
  })

  it('exits 1 on missing PATROL_FILE', () => {
    const result = runScript('patrol-canary-run-count', { REPOSITORY: 'kubestellar/console-kb' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var PATROL_FILE')
  })

  it('exits 1 when ALERT_FILE is set instead of PATROL_FILE: no silent fallback to counting the alert workflow', () => {
    const stub = stubGh('1\n', 0, 'alert-substitute')
    const result = runScript('patrol-canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      ALERT_FILE: 'scheduled-workflow-failure-issue.yml',
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var PATROL_FILE')
  })

  it('exits 1 when PATROL_FILE disagrees with the lib-pinned watched workflow: no silent count of the pinned constant', () => {
    // The rename-divergence guard (PR #4136 review): the watched file
    // is pinned in the lib half, so a step configured for a renamed
    // patrol file must fail loudly instead of answering the pinned
    // constant's question.
    const stub = stubGh('1\n', 0, 'renamed')
    const result = runScript('patrol-canary-run-count', {
      ...COUNT_ENV,
      PATROL_FILE: 'renamed-patrol.yml',
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(
      "PATROL_FILE 'renamed-patrol.yml' does not match the watched workflow 'startup-failure-patrol.yml'",
    )
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than widening the window', () => {
    const result = runScript('patrol-canary-run-count', {
      ...COUNT_ENV,
      WINDOW_HOURS: 'not-a-number',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid WINDOW_HOURS 'not-a-number'")
  })
})

describe('workflow-failure-notify.mjs patrol-canary-body CLI', () => {
  const BODY_ENV = {
    REPOSITORY: 'kubestellar/console-kb',
    PATROL_FILE: 'startup-failure-patrol.yml',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '48246413770',
  }

  it('renders the single-line alarm body naming the watched file and the runbook', () => {
    const result = runScript('patrol-canary-body', { ...BODY_ENV, WINDOW_HOURS: '24' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('`startup-failure-patrol.yml`')
    expect(result.stdout).toContain('last 24h')
    expect(result.stdout).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/startup-failure-patrol.yml',
    )
    expect(result.stdout).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(result.stdout).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/48246413770',
    )
    // Single line: the alarm branch uses plain --body, not --body-file.
    expect(result.stdout.trim()).not.toContain('\n')
  })

  it('does not carry the alert workflow\'s failure-mode wording (the patrol has no workflow_run trigger)', () => {
    const result = runScript('patrol-canary-body', BODY_ENV)
    expect(result.status).toBe(0)
    expect(result.stdout).not.toContain('workflow_run')
  })

  it('exits 1 when PATROL_FILE disagrees with the lib-pinned watched workflow (body mode)', () => {
    // The same rename-divergence guard the count mode carries: the
    // rendered body names the lib-pinned file, so a disagreeing env
    // value must fail loudly rather than render text about a file
    // the configuration did not name.
    const result = runScript('patrol-canary-body', {
      ...BODY_ENV,
      PATROL_FILE: 'renamed-patrol.yml',
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain(
      "PATROL_FILE 'renamed-patrol.yml' does not match the watched workflow 'startup-failure-patrol.yml'",
    )
  })

  it('fails fast on each missing required env var', () => {
    for (const missing of ['REPOSITORY', 'PATROL_FILE', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const env = { ...BODY_ENV }
      delete env[missing]
      const result = runScript('patrol-canary-body', env)
      expect(result.status, `missing ${missing}`).toBe(1)
      expect(result.stderr, `missing ${missing}`).toContain(
        `missing required env var ${missing}`,
      )
    }
  })
})

describe('workflow-failure-notify.mjs unknown-mode message', () => {
  it('lists both patrol-canary modes alongside the alert\'s', () => {
    const result = runScript('no-such-mode', {})
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      'expected comment-body|issue-body|failed-jobs|canary-run-count|canary-body|alert-canary-failure-count|alert-canary-failure-body|patrol-canary-run-count|patrol-canary-body',
    )
  })
})

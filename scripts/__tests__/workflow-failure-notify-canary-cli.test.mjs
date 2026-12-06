/**
 * workflow-failure-notify-canary-cli.test.mjs
 *
 * Exercises the two canary modes of scripts/workflow-failure-notify.mjs
 * the same way a canary workflow step would: spawn
 * `node workflow-failure-notify.mjs <mode>` with env vars set (GH
 * pointed at a stub), and assert on stdout/stderr/exit code. Mirrors
 * workflow-failure-notify-cli.test.mjs's spawnSync pattern.
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for the alert workflow's own liveness):
 *   1. canary-run-count queries `gh run list --repo <REPOSITORY>
 *      --workflow scheduled-workflow-failure-issue.yml --limit 100
 *      --json createdAt --jq '. | length'` - the alert workflow, not
 *      any other workflow, is the watched one;
 *   2. a successful query prints exactly one `run_count=<N>` line and
 *      exits 0 (zero runs included: an empty window is the detected
 *      state, the alarm branch's job to act on, not this mode's);
 *   3. a failed query exits 1 with a diagnostic and never prints a
 *      count - a dead query must red the canary step, not read as a
 *      clean or stale window;
 *   4. a query whose stdout is not a bare count fails the same way
 *      (the `. | length` projection's output shape is load-bearing);
 *   5. missing REPOSITORY fails fast with exit 1;
 *   6. a malformed WINDOW_HOURS fails fast instead of widening or
 *      narrowing the window;
 *   7. canary-body renders the lib's single-line alarm body through
 *      the CLI env contract (GITHUB_SERVER_URL / GITHUB_RUN_ID);
 *   8. canary-body fails fast on each of its three required env vars;
 *   9. the unknown-mode message lists both new modes.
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
// <code>. Only a `run list` invocation is accepted; anything else exits
// 99 so an unexpected subcommand fails the test rather than passing
// vacuously.
function stubGh(stdout, code, name = 'gh') {
  const dir = mkdtempSync(join(tmpdir(), `stub-${name}-`))
  const ghPath = join(dir, name)
  writeFileSync(
    ghPath,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" > "${dir}/argv"`,
      'case "$1 $2" in',
      '  "run list") ;;',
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
  // this CLI's canary modes read: CI provides GITHUB_SERVER_URL and
  // GITHUB_RUN_ID for free, so a "delete env[missing]" in a
  // missing-env test would still inherit the runner's value through
  // the ...process.env spread and the assertion would pass locally
  // (no runner env) while failing in CI (runner env present). Empty
  // string is the CLI requireEnv's missing-value shape, matching the
  // sibling suite's { WORKFLOW_NAME: '' } convention.
  const runnerDefaults = { GITHUB_SERVER_URL: '', GITHUB_RUN_ID: '' }
  return spawnSync(process.execPath, [SCRIPT, mode], {
    encoding: 'utf8',
    env: { ...process.env, ...runnerDefaults, ...env },
  })
}

describe('workflow-failure-notify.mjs canary-run-count CLI', () => {
  it('prints one run_count line and exits 0 on a successful query', () => {
    const stub = stubGh('100\n', 0, 'ok')
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('run_count=100\n')
    expect(result.stdout).not.toContain('warning')
  })

  it('scopes the query to the alert workflow file with a 100-run limit and a count projection', () => {
    const stub = stubGh('0\n', 0, 'argv')
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    const argv = readFileSync(stub.argvFile, 'utf-8')
    expect(argv).toContain('run list')
    expect(argv).toContain('--repo kubestellar/console-kb')
    expect(argv).toContain('--workflow scheduled-workflow-failure-issue.yml')
    expect(argv).toContain('--limit 100')
    expect(argv).toContain('--json createdAt')
    expect(argv).toContain('--jq . | length')
  })

  it('keeps a zero-run window at exit 0: an empty window is the alarm branch\'s input, not a query failure', () => {
    const stub = stubGh('0\n', 0, 'zero')
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('run_count=0\n')
  })

  it('exits 1 with a diagnostic and no count line when the gh query fails', () => {
    const stub = stubGh('', 1, 'fail')
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('gh run list failed')
  })

  it('exits 1 when gh succeeds but its stdout is not a bare count', () => {
    const stub = stubGh('gh: warning rate limit\n', 0, 'warn')
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('unexpected gh output')
  })

  it('exits 1 on missing REPOSITORY', () => {
    const result = runScript('canary-run-count', { REPOSITORY: '' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var REPOSITORY')
  })

  it('exits 1 on a malformed WINDOW_HOURS rather than widening the window', () => {
    const result = runScript('canary-run-count', {
      REPOSITORY: 'kubestellar/console-kb',
      WINDOW_HOURS: 'not-a-number',
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain("invalid WINDOW_HOURS 'not-a-number'")
  })
})

describe('workflow-failure-notify.mjs canary-body CLI', () => {
  const BODY_ENV = {
    REPOSITORY: 'kubestellar/console-kb',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '47618887175',
  }

  it('renders the single-line alarm body naming the watched file and the runbook', () => {
    const result = runScript('canary-body', { ...BODY_ENV, WINDOW_HOURS: '24' })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('`scheduled-workflow-failure-issue.yml`')
    expect(result.stdout).toContain('last 24h')
    expect(result.stdout).toContain(
      'https://github.com/kubestellar/console-kb/actions/workflows/scheduled-workflow-failure-issue.yml',
    )
    expect(result.stdout).toContain('runbooks/incident-response-scheduled-workflow-failure.md')
    expect(result.stdout).toContain(
      'https://github.com/kubestellar/console-kb/actions/runs/47618887175',
    )
    // Single line: the alarm branch uses plain --body, not --body-file.
    expect(result.stdout.trim()).not.toContain('\n')
  })

  it('fails fast on each missing required env var', () => {
    for (const missing of ['REPOSITORY', 'GITHUB_SERVER_URL', 'GITHUB_RUN_ID']) {
      const env = { ...BODY_ENV }
      delete env[missing]
      const result = runScript('canary-body', env)
      expect(result.status, `missing ${missing}`).toBe(1)
      expect(result.stderr, `missing ${missing}`).toContain(
        `missing required env var ${missing}`,
      )
    }
  })
})

describe('workflow-failure-notify.mjs unknown-mode message', () => {
  it('lists both canary modes', () => {
    const result = runScript('no-such-mode', {})
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(
      "expected comment-body|issue-body|failed-jobs|canary-run-count|canary-body",
    )
  })
})

/**
 * workflow-failure-notify-select-tracker-cli.test.mjs
 *
 * Exercises the `select-tracker` mode of
 * scripts/workflow-failure-notify.mjs the same way the five
 * alerting-workflow sites will call it: spawn
 * `node workflow-failure-notify.mjs select-tracker` with env vars set
 * (GH pointed at a stub), and assert on stdout/stderr/exit code.
 * Mirrors workflow-failure-notify-canary-cli.test.mjs's spawnSync
 * pattern (issue #4156, the accepted console-marketplace#1245 class,
 * this repository's instance).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for the dedup the five sites rely on):
 *   1. the argv shape: gh issue list --repo <REPOSITORY> --state open
 *      --label workflow-failure (or the LABEL override) --json
 *      number,title --jq <the exact-title reduce>;
 *   2. the title crosses via env.SEARCH_TITLE inside the jq program
 *      (exported by the caller), never --arg and never an
 *      interpolated argv element;
 *   3. a single match prints exactly the number and exits 0;
 *   4. a no-match prints nothing and exits 0 (no-open-issue is the
 *      caller's else-branch input, not a query failure);
 *   5. a multi-match reduces to the oldest, keeps stdout to the
 *      single number, and puts the ::warning:: (naming every match)
 *      on stderr;
 *   6. a dead query exits 1 with a diagnostic and never prints a
 *      number - a broken dedup must red the calling step, not read
 *      as no-open-issue;
 *   7. an unparsable query result exits 1 the same way;
 *   8. missing REPOSITORY and missing SEARCH_TITLE each fail fast;
 *   9. the unknown-mode message lists the new mode.
 */
import { describe, it, expect } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, readFileSync, chmodSync } from 'node:fs'
import { resolve, dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(__dirname, '..', 'workflow-failure-notify.mjs')

// A `gh` stub: writes its argv to <dir>/argv, cats <dir>/out (written
// verbatim from the test, so a stdout payload containing quotes or
// parentheses survives the shell), and exits <code>. Only an
// `issue list` invocation is accepted; anything else exits 99 so an
// unexpected subcommand fails the test rather than passing vacuously.
function stubGh(stdout, code, name = 'gh') {
  const dir = mkdtempSync(join(tmpdir(), `stub-${name}-`))
  const ghPath = join(dir, name)
  writeFileSync(join(dir, 'out'), stdout)
  writeFileSync(
    ghPath,
    [
      '#!/bin/sh',
      `printf '%s\\n' "$*" > "${dir}/argv"`,
      'case "$1 $2" in',
      '  "issue list") ;;',
      '  *) echo "unexpected gh invocation: $*" >&2; exit 99 ;;',
      'esac',
      `cat "${dir}/out"`,
      `exit ${code}`,
    ].join('\n'),
  )
  chmodSync(ghPath, 0o755)
  return { gh: ghPath, argvFile: join(dir, 'argv') }
}

function runScript(mode, env) {
  return spawnSync(process.execPath, [SCRIPT, mode], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

const TITLE = 'Workflow failure: pull_request_target startup_failure burst'

describe('workflow-failure-notify.mjs select-tracker CLI', () => {
  it('prints the number and exits 0 on a single match', () => {
    const stub = stubGh('[4095]', 0, 'single')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('4095\n')
  })

  it('builds the exact argv the five inline sites collapsed from', () => {
    const stub = stubGh('[]', 0, 'argv-capture')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    const argv = readFileSync(stub.argvFile, 'utf8')
    expect(argv).toContain('issue list')
    expect(argv).toContain('--repo kubestellar/console-kb')
    expect(argv).toContain('--state open')
    expect(argv).toContain('--label workflow-failure')
    expect(argv).toContain('--json number,title')
    expect(argv).toContain('select(.title == env.SEARCH_TITLE)')
    // gh's embedded --jq rejects the external jq binary's --arg
    // (the docs#7861 porting rule), and the title must not ride an
    // argv element (the #13720 shell-injection hardening):
    expect(argv).not.toContain('--arg')
    expect(argv).not.toContain(TITLE)
  })

  it('applies the LABEL override from the environment', () => {
    const stub = stubGh('[]', 0, 'label-override')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: 'Alert canary: scheduled run overdue for fuzz.yml',
      LABEL: 'alert-canary',
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    const argv = readFileSync(stub.argvFile, 'utf8')
    expect(argv).toContain('--label alert-canary')
  })

  it('prints nothing and exits 0 on no match (no-open-issue is the caller\'s else-branch, not a failure)', () => {
    const stub = stubGh('[]', 0, 'none')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('')
  })

  it('reduces a multi-match to the oldest with stdout holding only the number and the warning on stderr', () => {
    const stub = stubGh(
      '[4095, "::warning::title dedup matched 2 open issues (4095, 4131); acting on the oldest only - a second open tracker splits the alert record"]',
      0,
      'multi',
    )
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe('4095\n')
    expect(result.stdout).not.toContain('::warning::')
    expect(result.stderr).toContain('::warning::title dedup matched 2 open issues (4095, 4131)')
  })

  it('exits 1 with a diagnostic and no number on a dead query', () => {
    const stub = stubGh('', 1, 'dead')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('gh issue list failed')
  })

  it('exits 1 on an unparsable query result', () => {
    const stub = stubGh('not json', 0, 'garbage')
    const result = runScript('select-tracker', {
      REPOSITORY: 'kubestellar/console-kb',
      SEARCH_TITLE: TITLE,
      GH: stub.gh,
    })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('unparseable')
  })

  it('fails fast on missing REPOSITORY', () => {
    const result = runScript('select-tracker', { SEARCH_TITLE: TITLE })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var REPOSITORY')
  })

  it('fails fast on missing SEARCH_TITLE', () => {
    const result = runScript('select-tracker', { REPOSITORY: 'kubestellar/console-kb' })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('missing required env var SEARCH_TITLE')
  })

  it('lists the new mode in the unknown-mode message', () => {
    const result = runScript('no-such-mode', {})
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('select-tracker')
  })
})

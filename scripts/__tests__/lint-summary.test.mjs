/**
 * lint-summary.test.mjs
 *
 * Behavior suite for the "Lint Workflows" check's CI-observability
 * record: `scripts/lib/lint-summary.mjs`'s pure helpers plus the
 * in-process `runCli()` wiring of `scripts/lint-summary.mjs`.
 *
 * The gap this record closes: `actionlint.yml` is a PR-gated check
 * (its path filter keeps it off the required list) whose green runs
 * leave nothing machine-readable behind (no
 * `*_SUMMARY:` line, no step-summary table, no scanned-file count -
 * verified live on run 49391372236, whose downloaded log carries only
 * runner docker-build noise), while every other repo-local check
 * workflow already emits one. The record is the homebrew-tap sibling's
 * landed `actionlint_summary.sh` shape ported to this repository's
 * lib-plus-thin-CLI convention.
 *
 * In-process, not spawn-only, by requirement: the per-file statement
 * floor CLI_ENTRY_FLOORS['lint-summary.mjs'] (issue #4149) ratchets on
 * v8's measured coverage, and v8 does not attribute a spawned child's
 * execution to the file under test (the #3398 class, 13th+ instance).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for a check that gates merges):
 *   1. a successful job emits the actionlint-summary record on stdout
 *      with info level and the derived file count, then returns 0;
 *   2. every concrete non-success outcome (failure, cancelled,
 *      skipped) is `fail` - a skipped check is no window at all, not
 *      a clean one - and exits 1 AFTER emitting (emit-before-exit);
 *   3. the absent-value default `unknown` stays `unknown` (never a
 *      pass) and exits 1 after emitting;
 *   4. a missing or out-of-vocabulary LINT_JOB_STATUS fails fast with
 *      exit 1 and NOTHING emitted;
 *   5. file_count is derived from the scanned directory at run time
 *      (real dir, empty dir, missing dir), never a pasted constant;
 *   6. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   7. the record's shape is exactly the bounded key set (no free
 *      text, no caller-controlled labels beyond the repository name);
 *   8. the LINT_SUMMARY_ROWS table spec and the KNOWN_EVENTS registry
 *      entry render the same key set (the two tables cannot drift).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  buildLintSummaryRecord,
  countWorkflowFiles,
  defaultWorkflowsDir,
  isJobStatusValue,
  JOB_STATUS_VOCABULARY,
  lintStatus,
  LINT_SUMMARY_ROWS,
  LINT_WORKFLOW_FILE,
} from '../lib/lint-summary.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')
const REPO_ROOT = join(SCRIPTS_DIR, '..')

describe('lintStatus - the job-outcome vocabulary mapping', () => {
  it('maps success to pass', () => {
    expect(lintStatus('success')).toBe('pass')
  })

  it('maps every concrete non-success outcome to fail (a skipped check is no window)', () => {
    expect(lintStatus('failure')).toBe('fail')
    expect(lintStatus('cancelled')).toBe('fail')
    expect(lintStatus('skipped')).toBe('fail')
  })

  it('keeps the absent-value default unknown (never a pass)', () => {
    expect(lintStatus('unknown')).toBe('unknown')
  })

  it('validates the job-outcome vocabulary', () => {
    for (const value of JOB_STATUS_VOCABULARY) {
      expect(isJobStatusValue(value)).toBe(true)
    }
    expect(isJobStatusValue('bogus')).toBe(false)
    expect(isJobStatusValue('')).toBe(false)
    expect(isJobStatusValue('SUCCESS')).toBe(false)
  })
})

describe('countWorkflowFiles - the derived input universe', () => {
  it('counts the yml/yaml files in the real workflows directory', () => {
    const real = countWorkflowFiles(join(REPO_ROOT, '.github', 'workflows'))
    const names = readdirSync(join(REPO_ROOT, '.github', 'workflows'))
    const expected = names.filter((n) => n.endsWith('.yml') || n.endsWith('.yaml')).length
    expect(real).toBe(expected)
    expect(real).toBeGreaterThan(0)
  })

  it('returns 0 for a missing directory (the count leg reports the empty universe)', () => {
    expect(countWorkflowFiles(join(tmpdir(), 'lint-summary-absent-dir-xyz'))).toBe(0)
  })

  it('counts only yml/yaml files, ignoring other extensions', () => {
    const dir = mkdtempSync(join(tmpdir(), 'lint-summary-ext-'))
    writeFileSync(join(dir, 'a.yml'), 'x')
    writeFileSync(join(dir, 'b.yaml'), 'x')
    writeFileSync(join(dir, 'c.txt'), 'x')
    writeFileSync(join(dir, 'd.json'), 'x')
    expect(countWorkflowFiles(dir)).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('derives the default workflows dir under the repo root', () => {
    expect(defaultWorkflowsDir(REPO_ROOT)).toBe(join(REPO_ROOT, '.github', 'workflows'))
  })
})

describe('buildLintSummaryRecord - the bounded record', () => {
  it('builds the pass record with the derived count', () => {
    const record = buildLintSummaryRecord({
      jobStatus: 'success',
      repository: 'kubestellar/console-kb',
      fileCount: 28,
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      job: 'actionlint',
      file_count: 28,
      repository: 'kubestellar/console-kb',
    })
  })

  it('marks every fail and unknown record at the error level', () => {
    expect(buildLintSummaryRecord({ jobStatus: 'failure' }).level).toBe('error')
    expect(buildLintSummaryRecord({ jobStatus: 'cancelled' }).level).toBe('error')
    expect(buildLintSummaryRecord({ jobStatus: 'skipped' }).level).toBe('error')
    expect(buildLintSummaryRecord({ jobStatus: 'unknown' }).level).toBe('error')
  })

  it('defaults repository and fileCount without inventing measurements', () => {
    const record = buildLintSummaryRecord({ jobStatus: 'success' })
    expect(record.repository).toBe('unknown')
    expect(record.file_count).toBe(0)
  })

  it('keeps the key set bounded (no free-text fields)', () => {
    const record = buildLintSummaryRecord({ jobStatus: 'success' })
    expect(Object.keys(record).sort()).toEqual(
      ['file_count', 'job', 'level', 'repository', 'status'].sort(),
    )
  })

  it('pins the workflow file and the table-row spec the record renders through', () => {
    // LINT_WORKFLOW_FILE is the identity of the check the record
    // describes; a rename of the workflow file must fail here, not
    // ride silently as a record describing a check that does not run.
    expect(LINT_WORKFLOW_FILE).toBe('actionlint.yml')
    expect(LINT_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'job',
      'file_count',
      'repository',
    ])
  })
})

describe('runCli() - the in-process wiring of scripts/lint-summary.mjs', () => {
  let stdout
  let stderr
  let summaryLines
  let fakeLogger

  function loadModule() {
    vi.resetModules()
    return import('../lint-summary.mjs')
  }

  beforeEach(() => {
    stdout = []
    stderr = []
    summaryLines = []
    fakeLogger = {
      summary: (event, fields) => summaryLines.push({ event, ...fields }),
    }
  })

  const BASE_ENV = {
    LINT_JOB_STATUS: 'success',
    REPOSITORY: 'kubestellar/console-kb',
    WORKFLOWS_DIR: join(REPO_ROOT, '.github', 'workflows'),
  }

  function emittedRecord() {
    expect(summaryLines.length).toBe(1)
    expect(summaryLines[0].event).toBe('actionlint-summary')
    return summaryLines[0]
  }

  it('emits the pass record on stdout and returns 0', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record).toMatchObject({
      level: 'info',
      status: 'pass',
      job: 'actionlint',
      repository: 'kubestellar/console-kb',
    })
    expect(record.file_count).toBeGreaterThan(0)
    expect(stdout.join('')).toContain('workflow file(s) linted')
  })

  it('maps failure/cancelled/skipped to fail, emitting first and exiting 1 (emit-before-exit)', async () => {
    const { runCli } = await loadModule()
    for (const outcome of ['failure', 'cancelled', 'skipped']) {
      summaryLines = []
      const code = runCli({
        env: { ...BASE_ENV, LINT_JOB_STATUS: outcome },
        stdout: () => {},
        stderr: () => {},
        logger: fakeLogger,
      })
      expect(code, `outcome ${outcome} must exit 1`).toBe(1)
      const record = emittedRecord()
      expect(record.status).toBe('fail')
      expect(record.level).toBe('error')
    }
  })

  it('keeps the absent-value unknown at status unknown (never pass) and exits 1 after emitting', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, LINT_JOB_STATUS: 'unknown' },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    const record = emittedRecord()
    expect(record.status).toBe('unknown')
    expect(record.level).toBe('error')
  })

  it('fails fast with exit 1 and nothing emitted when LINT_JOB_STATUS is missing', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { REPOSITORY: 'kubestellar/console-kb' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain('missing required env var LINT_JOB_STATUS')
  })

  it('fails fast on an out-of-vocabulary status before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, LINT_JOB_STATUS: 'green' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("'green' is not in the job-outcome vocabulary")
  })

  it('derives file_count from WORKFLOWS_DIR at run time (the tap #810 pasted-arm guard)', async () => {
    const { runCli } = await loadModule()
    const dir = mkdtempSync(join(tmpdir(), 'lint-summary-cli-'))
    writeFileSync(join(dir, 'one.yml'), 'name: One\n')
    writeFileSync(join(dir, 'two.yml'), 'name: Two\n')
    writeFileSync(join(dir, 'three.yaml'), 'name: Three\n')
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: dir },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().file_count).toBe(3)
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports 0 for a missing scanned directory without inventing a pass', async () => {
    const { runCli } = await loadModule()
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: join(tmpdir(), 'lint-summary-absent-xyz') },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().file_count).toBe(0)
    // The status leg is the job outcome, independent of the count: a
    // pass with a 0 count is a real (empty-directory) state, and a
    // fail with any count stays a fail.
    expect(emittedRecord().status).toBe('pass')
  })

  it('appends the step-summary table through the shared helper when GITHUB_STEP_SUMMARY is set', async () => {
    const { runCli } = await loadModule()
    const summaryPath = join(tmpdir(), `lint-summary-step-${process.pid}.md`)
    rmSync(summaryPath, { force: true })
    const code = runCli({
      env: { ...BASE_ENV, GITHUB_STEP_SUMMARY: summaryPath },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
      appendFile: (p, content) => appendFileSync(p, content),
    })
    expect(code).toBe(0)
    const table = readFileSync(summaryPath, 'utf-8')
    expect(table).toContain('## Lint Workflows')
    expect(table).toContain('| Workflow files linted |')
    // Every row label the shared spec declares lands in the table.
    for (const [, label] of LINT_SUMMARY_ROWS) {
      expect(table).toContain(`| ${label} |`)
    }
    rmSync(summaryPath, { force: true })
  })

  it('writes nothing to any file when GITHUB_STEP_SUMMARY is unset', async () => {
    const { runCli } = await loadModule()
    let appendCalls = 0
    const code = runCli({
      env: { ...BASE_ENV },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
      appendFile: () => {
        appendCalls += 1
      },
    })
    expect(code).toBe(0)
    expect(appendCalls).toBe(0)
  })
})

describe('the KNOWN_EVENTS registry entry renders the same rows', () => {
  it('registers actionlint-summary with the lib row spec and a pass/fail/unknown result arm', async () => {
    const { KNOWN_EVENTS } = await import('../render-ci-step-summary.mjs')
    const entry = KNOWN_EVENTS['actionlint-summary']
    expect(entry).toBeDefined()
    expect(entry.fields).toEqual(LINT_SUMMARY_ROWS)
    expect(entry.result({ status: 'pass' })).toContain('pass')
    expect(entry.result({ status: 'fail' })).toContain('fail')
    expect(entry.result({ status: 'unknown' })).toContain('unknown')
    // A query-less record class: the result arm must never upgrade an
    // absent status to a pass.
    expect(entry.result({})).not.toContain('✅')
  })
})

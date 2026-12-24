/**
 * inline-drift-summary.test.mjs
 *
 * Behavior suite for the "scripts/ workflow inline-drift gate" check's
 * CI-observability record: `scripts/lib/inline-drift-summary.mjs`'s
 * pure helpers plus the in-process `runCli()` wiring of
 * `scripts/inline-drift-summary.mjs` (issue #4432, the #4023
 * gate-summaries class's fourth instance - the `workflow-inline-drift`
 * job of `scripts-tests.yml` landed one week after #4023 closed the
 * class for its two sibling ratchet jobs, and is the last repo-local
 * gate job whose runs leave no structured record).
 *
 * The gap this record closes: the job's only output is the gate's
 * free-text `OK: no drifted inline workflow-logic copies ...` line,
 * and because the gate's exit contract is warning-only
 * (`WARNING_ONLY = True`, pinned by its own python suite), a
 * drifted-copy tree, a clean tree and a silently no-op tree all
 * conclude green - the drifted-pair count living only in
 * `::warning::` annotations the Actions UI collapses by default
 * (verified live on run 51490387124: zero `{"event":"...-summary"}`
 * matches in the downloaded job log, while the same run's three
 * sibling jobs each emit theirs).
 *
 * In-process, not spawn-only, by requirement: the per-file statement
 * floor CLI_ENTRY_FLOORS['inline-drift-summary.mjs'] (issue #4149)
 * ratchets on v8's measured coverage, and v8 does not attribute a
 * spawned child's execution to the file under test (the #3398 class).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for a check that gates merges):
 *   1. a successful job over a measured-clean window emits the
 *      inline-drift-summary record on stdout with info level, the
 *      derived workflow/run-block counts and the gate's pair count,
 *      then returns 0;
 *   2. a successful job over a measured-drifted window is `warn` -
 *      the warning-only ceiling holding the detection green, info
 *      level, exit 0 (the same polarity the gate itself carries under
 *      WARNING_ONLY; the detection is the gate working, not failing);
 *   3. every concrete non-success outcome (failure, cancelled,
 *      skipped) is `fail` - a skipped check is no window at all, not
 *      a clean one - and exits 1 AFTER emitting (emit-before-exit);
 *   4. the absent-value default `unknown` stays `unknown` (never a
 *      pass) and exits 1 after emitting;
 *   5. a missing or out-of-vocabulary GATE_JOB_STATUS fails fast with
 *      exit 1 and NOTHING emitted;
 *   6. workflow_count and run_block_count are derived from the
 *      scanned directory at run time (real dir, empty dir, missing
 *      dir, fixture walk), never pasted constants - and run_block_count
 *      counts the gate's own block-form `run:` shape, not the inline
 *      one-liner form;
 *   7. DRIFTED_PAIRS parsing: a digit string reads as the number, an
 *      empty/absent/non-numeric value reads as the literal "unknown" -
 *      never a coerced zero;
 *   8. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   9. the record's shape is exactly the bounded key set (no free
 *      text, no caller-controlled labels beyond the repository name);
 *  10. the INLINE_DRIFT_SUMMARY_ROWS table spec and the KNOWN_EVENTS
 *      registry entry render the same key set (the two tables cannot
 *      drift).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  buildInlineDriftSummaryRecord,
  countRunBlocks,
  countWorkflowFiles,
  defaultWorkflowsDir,
  INLINE_DRIFT_JOB,
  INLINE_DRIFT_SUMMARY_ROWS,
  INLINE_DRIFT_WORKFLOW_FILE,
  isJobStatusValue,
  JOB_STATUS_VOCABULARY,
  inlineDriftStatus,
  parseDriftedPairs,
} from '../lib/inline-drift-summary.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')
const REPO_ROOT = join(SCRIPTS_DIR, '..')

describe('inlineDriftStatus - the job-outcome vocabulary mapping', () => {
  it('maps a successful job over a measured-clean window to pass', () => {
    expect(inlineDriftStatus('success', 0)).toBe('pass')
  })

  it('maps a successful job over a measured-drifted window to warn (the ceiling holding, not a failure)', () => {
    expect(inlineDriftStatus('success', 1)).toBe('warn')
    expect(inlineDriftStatus('success', 47)).toBe('warn')
  })

  it('maps every concrete non-success outcome to fail (a skipped check is no window)', () => {
    expect(inlineDriftStatus('failure', 0)).toBe('fail')
    expect(inlineDriftStatus('cancelled', 0)).toBe('fail')
    expect(inlineDriftStatus('skipped', 0)).toBe('fail')
    // A drifted measurement does not soften a failed job either.
    expect(inlineDriftStatus('failure', 3)).toBe('fail')
  })

  it('keeps the absent-value default unknown (never a pass)', () => {
    expect(inlineDriftStatus('unknown', 0)).toBe('unknown')
    expect(inlineDriftStatus('success', 'unknown')).toBe('unknown')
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

describe('parseDriftedPairs - the gate pair-count env leg', () => {
  it('parses a digit string to its number', () => {
    expect(parseDriftedPairs('0')).toBe(0)
    expect(parseDriftedPairs('7')).toBe(7)
    expect(parseDriftedPairs(' 12 ')).toBe(12)
  })

  it('reads an absent, empty or non-numeric value as the literal unknown (never a coerced zero)', () => {
    // An absent measurement must not read as a measured clean window:
    // the tap #810 polarity rule every derived-count record carries.
    expect(parseDriftedPairs(undefined)).toBe('unknown')
    expect(parseDriftedPairs('')).toBe('unknown')
    expect(parseDriftedPairs('   ')).toBe('unknown')
    expect(parseDriftedPairs('zero')).toBe('unknown')
    expect(parseDriftedPairs('-1')).toBe('unknown')
    expect(parseDriftedPairs('1.5')).toBe('unknown')
  })
})

describe('countWorkflowFiles / countRunBlocks - the derived input universe', () => {
  it('derives both counts from the real workflows directory, matching the gate\'s own walk', () => {
    const dir = join(REPO_ROOT, '.github', 'workflows')
    const names = readdirSync(dir)
    const expected = names.filter(
      (n) =>
        (n.endsWith('.yml') || n.endsWith('.yaml')) && !n.endsWith('.lock.yml'),
    ).length
    expect(countWorkflowFiles(dir)).toBe(expected)
    expect(expected).toBeGreaterThan(0)
    // The run-block count matches the gate's own _iter_run_blocks walk
    // on the same tree (86 blocks / 28 workflows at the landing; the
    // derivation follows the tree, the number is not pasted): a
    // python-side cross-check script asserts the equality in the
    // wiring suite, so this suite pins only that the count is a
    // positive derived number here.
    expect(countRunBlocks(dir)).toBeGreaterThan(0)
  })

  it('counts block-form run: lines, not inline one-liners, matching the gate\'s _RUN_LINE_RE', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-blocks-'))
    writeFileSync(
      join(dir, 'a.yml'),
      ['jobs:', '  build:', '    steps:', '      - name: One', '        run: |', '          echo hi', '      - name: Two', '        run: echo inline', '      - name: Three', '        run: >', '          echo folded'].join('\n'),
    )
    // Block forms only: `run: |` and `run: >`; the `run: echo inline`
    // one-liner is not a block the gate's walker yields.
    expect(countRunBlocks(dir)).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('counts only yml/yaml files, ignoring other extensions and lock artifacts', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-ext-'))
    writeFileSync(join(dir, 'a.yml'), 'jobs:\n  b:\n    steps:\n      - name: A\n        run: |\n          x\n')
    writeFileSync(join(dir, 'b.yaml'), 'jobs:\n  b:\n    steps:\n      - name: B\n        run: |\n          x\n')
    writeFileSync(join(dir, 'c.txt'), 'run: |\n')
    writeFileSync(join(dir, 'd.json'), 'run: |\n')
    writeFileSync(join(dir, 'e.lock.yml'), 'jobs:\n  b:\n    steps:\n      - name: E\n        run: |\n          x\n')
    expect(countWorkflowFiles(dir)).toBe(2)
    expect(countRunBlocks(dir)).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns 0 for a missing directory (the count legs report the empty universe)', () => {
    const absent = join(tmpdir(), 'inline-drift-absent-dir-xyz')
    expect(countWorkflowFiles(absent)).toBe(0)
    expect(countRunBlocks(absent)).toBe(0)
  })

  it('skips a workflow file the injected reader cannot read, without inventing blocks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-unread-'))
    writeFileSync(join(dir, 'a.yml'), 'jobs:\n  b:\n    steps:\n      - name: A\n        run: |\n          x\n')
    writeFileSync(join(dir, 'bad.yml'), 'jobs:\n  b:\n    steps:\n      - name: Bad\n        run: |\n          x\n')
    let calls = 0
    const readFile = (p) => {
      calls += 1
      if (p.endsWith('bad.yml')) throw new Error('unreadable')
      return readFileSync(p, 'utf8')
    }
    expect(countRunBlocks(dir, readFile)).toBe(1)
    expect(calls).toBe(2)
    rmSync(dir, { recursive: true, force: true })
  })

  it('derives the default workflows dir under the repo root', () => {
    expect(defaultWorkflowsDir(REPO_ROOT)).toBe(join(REPO_ROOT, '.github', 'workflows'))
  })
})

describe('buildInlineDriftSummaryRecord - the bounded record', () => {
  it('builds the pass record with the derived counts', () => {
    const record = buildInlineDriftSummaryRecord({
      jobStatus: 'success',
      workflowCount: 28,
      runBlockCount: 86,
      driftedPairs: 0,
      repository: 'kubestellar/console-kb',
    })
    expect(record).toEqual({
      level: 'info',
      status: 'pass',
      job: 'workflow-inline-drift',
      workflow_count: 28,
      run_block_count: 86,
      pair_count: 0,
      warning_only: true,
      repository: 'kubestellar/console-kb',
    })
  })

  it('builds the warn record at info level (the ceiling holding a detection green)', () => {
    const record = buildInlineDriftSummaryRecord({
      jobStatus: 'success',
      workflowCount: 28,
      runBlockCount: 86,
      driftedPairs: 3,
    })
    expect(record.status).toBe('warn')
    expect(record.level).toBe('info')
    expect(record.pair_count).toBe(3)
  })

  it('marks every fail and unknown record at the error level', () => {
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'failure' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'cancelled' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'skipped' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'unknown' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'success' }).level).toBe('error')
  })

  it('defaults the absent-measurement legs without inventing values', () => {
    const record = buildInlineDriftSummaryRecord({ jobStatus: 'success' })
    expect(record.repository).toBe('unknown')
    expect(record.workflow_count).toBe(0)
    expect(record.run_block_count).toBe(0)
    expect(record.pair_count).toBe('unknown')
    expect(record.status).toBe('unknown')
  })

  it('keeps the key set bounded (no free-text fields)', () => {
    const record = buildInlineDriftSummaryRecord({ jobStatus: 'success' })
    expect(Object.keys(record).sort()).toEqual(
      [
        'job',
        'level',
        'pair_count',
        'repository',
        'run_block_count',
        'status',
        'warning_only',
        'workflow_count',
      ].sort(),
    )
  })

  it('pins the job and workflow file the record describes, and the table-row spec it renders through', () => {
    // INLINE_DRIFT_JOB is the job key scripts-tests.yml carries and
    // INLINE_DRIFT_WORKFLOW_FILE the file it lives in; a rename of
    // either must fail here, not ride silently as a record describing
    // a check that does not run.
    expect(INLINE_DRIFT_JOB).toBe('workflow-inline-drift')
    expect(INLINE_DRIFT_WORKFLOW_FILE).toBe('scripts-tests.yml')
    expect(INLINE_DRIFT_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'status',
      'job',
      'workflow_count',
      'run_block_count',
      'pair_count',
      'warning_only',
      'repository',
    ])
  })
})

describe('runCli() - the in-process wiring of scripts/inline-drift-summary.mjs', () => {
  let stdout
  let stderr
  let summaryLines
  let fakeLogger

  function loadModule() {
    vi.resetModules()
    return import('../inline-drift-summary.mjs')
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
    GATE_JOB_STATUS: 'success',
    DRIFTED_PAIRS: '0',
    REPOSITORY: 'kubestellar/console-kb',
    WORKFLOWS_DIR: join(REPO_ROOT, '.github', 'workflows'),
  }

  function emittedRecord() {
    expect(summaryLines.length).toBe(1)
    expect(summaryLines[0].event).toBe('inline-drift-summary')
    return summaryLines[0]
  }

  it('emits the pass record on stdout with the derived counts and returns 0', async () => {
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
      job: 'workflow-inline-drift',
      pair_count: 0,
      warning_only: true,
      repository: 'kubestellar/console-kb',
    })
    expect(record.workflow_count).toBeGreaterThan(0)
    expect(record.run_block_count).toBeGreaterThan(0)
    expect(stdout.join('')).toContain('run block(s) compared')
  })

  it('emits warn at info level with exit 0 when the gate measured drifted pairs (the warning-only ceiling holding)', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, DRIFTED_PAIRS: '5' },
      stdout: (l) => stdout.push(l),
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record.status).toBe('warn')
    expect(record.level).toBe('info')
    expect(record.pair_count).toBe(5)
  })

  it('maps failure/cancelled/skipped to fail, emitting first and exiting 1 (emit-before-exit)', async () => {
    const { runCli } = await loadModule()
    for (const outcome of ['failure', 'cancelled', 'skipped']) {
      summaryLines = []
      const code = runCli({
        env: { ...BASE_ENV, GATE_JOB_STATUS: outcome },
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

  it('keeps an absent DRIFTED_PAIRS at status unknown (never pass) and exits 1 after emitting', async () => {
    const { runCli } = await loadModule()
    const env = { ...BASE_ENV }
    delete env.DRIFTED_PAIRS
    const code = runCli({
      env,
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    const record = emittedRecord()
    expect(record.status).toBe('unknown')
    expect(record.level).toBe('error')
    expect(record.pair_count).toBe('unknown')
  })

  it('fails fast with exit 1 and nothing emitted when GATE_JOB_STATUS is missing', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { REPOSITORY: 'kubestellar/console-kb' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain('missing required env var GATE_JOB_STATUS')
  })

  it('fails fast on an out-of-vocabulary status before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, GATE_JOB_STATUS: 'green' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("'green' is not in the job-outcome vocabulary")
  })

  it('derives the counts from WORKFLOWS_DIR at run time (the tap #810 pasted-arm guard)', async () => {
    const { runCli } = await loadModule()
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-cli-'))
    writeFileSync(
      join(dir, 'one.yml'),
      'jobs:\n  b:\n    steps:\n      - name: One\n        run: |\n          echo one\n      - name: Two\n        run: |\n          echo two\n',
    )
    writeFileSync(join(dir, 'two.yaml'), 'jobs:\n  b:\n    steps:\n      - name: Three\n        run: |\n          echo three\n')
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: dir },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    const record = emittedRecord()
    expect(record.workflow_count).toBe(2)
    expect(record.run_block_count).toBe(3)
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports 0 for a missing scanned directory without inventing a pass beyond the pair leg', async () => {
    const { runCli } = await loadModule()
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: join(tmpdir(), 'inline-drift-absent-xyz') },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    const record = emittedRecord()
    expect(record.workflow_count).toBe(0)
    expect(record.run_block_count).toBe(0)
    // The pair leg is the gate's own measurement, independent of the
    // counts: a measured clean window over an empty derived universe
    // is still a real, reportable state.
    expect(record.status).toBe('pass')
  })

  it('appends the step-summary table through the shared helper when GITHUB_STEP_SUMMARY is set', async () => {
    const { runCli } = await loadModule()
    const summaryPath = join(tmpdir(), `inline-drift-step-${process.pid}.md`)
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
    expect(table).toContain('## Inline-Drift Gate Summary')
    // Every row label the shared spec declares lands in the table.
    for (const [, label] of INLINE_DRIFT_SUMMARY_ROWS) {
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
  it('registers inline-drift-summary with the lib row spec and a pass/warn/fail/unknown result arm', async () => {
    const { KNOWN_EVENTS } = await import('../render-ci-step-summary.mjs')
    const entry = KNOWN_EVENTS['inline-drift-summary']
    expect(entry).toBeDefined()
    expect(entry.fields).toEqual(INLINE_DRIFT_SUMMARY_ROWS)
    expect(entry.result({ status: 'pass' })).toContain('pass')
    expect(entry.result({ status: 'warn' })).toContain('warn')
    expect(entry.result({ status: 'fail' })).toContain('fail')
    expect(entry.result({ status: 'unknown' })).toContain('unknown')
    // The absent-status arm must never upgrade to a pass.
    expect(entry.result({})).not.toContain('✅')
  })
})

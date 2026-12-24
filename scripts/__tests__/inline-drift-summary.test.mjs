/**
 * inline-drift-summary.test.mjs
 *
 * Behavior suite for the `workflow-inline-drift` job's CI-observability
 * record: `scripts/lib/inline-drift-summary.mjs`'s pure helpers plus the
 * in-process `runCli()` wiring of `scripts/inline-drift-summary.mjs`.
 *
 * The gap this record closes (issue #4432): the `workflow-inline-drift`
 * job of `.github/workflows/scripts-tests.yml` - the one gate job in
 * that file whose exit contract is a one-release warning-only ratchet
 * (`WARNING_ONLY` in `scripts/check_workflow_inline_drift.py`) - leaves
 * nothing machine-readable behind, while every sibling job of the same
 * workflow (test, duplication ratchet, exec-site ledger) emits its
 * record. Verified live on run 51490387124: zero `{"event":"..."}`
 * matches in the inline-drift job's downloaded log, fourteen distinct
 * structured records on the sibling jobs' logs.
 *
 * In-process, not spawn-only, by requirement: the per-file statement
 * floor CLI_ENTRY_FLOORS['inline-drift-summary.mjs'] (issue #4149)
 * ratchets on v8's measured coverage, and v8 does not attribute a
 * spawned child's execution to the file under test (the #3398 class,
 * 13th+ instance).
 *
 * The contract under test (each guard exists because its failure mode
 * is a false all-clear for a check that gates merges):
 *   1. a green job with zero measured pairs emits the
 *      inline-drift-summary record at info level with the derived
 *      workflow/run-block counts, then returns 0;
 *   2. a green job WITH measured pairs reads `warn` (the gate
 *      DETECTING its class under the warning-only ceiling), never
 *      `pass`, and still returns 0 (the ceiling already holds the job
 *      green; the record names the detected state);
 *   3. every concrete non-success outcome (failure, cancelled,
 *      skipped) is `fail` - a skipped check is no window at all - and
 *      exits 1 AFTER emitting (emit-before-exit);
 *   4. the absent-value default `unknown` stays `unknown` (never a
 *      pass) and exits 1 after emitting;
 *   5. a missing or out-of-vocabulary GATE_JOB_STATUS, or a
 *      non-numeric DRIFTED_PAIRS, fails fast with exit 1 and NOTHING
 *      emitted;
 *   6. an absent DRIFTED_PAIRS reads the literal "unknown" on the
 *      record, never a coerced zero (the absent-measurement rule);
 *   7. the counts are derived from the scanned directory at run time
 *      (real dir, empty dir, missing dir, lock-file exclusion) and
 *      MIRROR the gate's own run-line regex exactly (the
 *      citation-rot guard: the record's universe is the gate's
 *      universe, quirk included), never a pasted constant;
 *   8. the $GITHUB_STEP_SUMMARY table is appended when that variable
 *      is set, using the shared appendStepSummaryTable helper;
 *   9. the record's shape is exactly the bounded key set;
 *   10. the INLINE_DRIFT_SUMMARY_ROWS table spec and the KNOWN_EVENTS
 *       registry entry render the same key set (the two tables cannot
 *       drift).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import {
  buildInlineDriftSummaryRecord,
  countWorkflowsAndRunBlocks,
  defaultWorkflowsDir,
  INLINE_DRIFT_SUMMARY_ROWS,
  INLINE_DRIFT_WORKFLOW_FILE,
  INLINE_DRIFT_GATE_SCRIPT,
  inlineDriftLevel,
  inlineDriftStatus,
  isJobStatusValue,
  isScannedWorkflow,
  JOB_STATUS_VOCABULARY,
} from '../lib/inline-drift-summary.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')
const REPO_ROOT = join(SCRIPTS_DIR, '..')

describe('inlineDriftStatus - the job-outcome and pair-count mapping', () => {
  it('maps a green job with zero pairs to pass', () => {
    expect(inlineDriftStatus('success', 0)).toBe('pass')
  })

  it('maps a green job with measured pairs to warn, never pass (the detected state)', () => {
    // The warning-only ceiling holds the JOB green; the record must
    // not inherit that greenness as a clean window - the gate
    // measured its class, and a reader of the record sees that.
    expect(inlineDriftStatus('success', 3)).toBe('warn')
  })

  it('treats an unmeasured pair count under a green job as pass only when the count is absent, not zero-coerced', () => {
    // null is the absent measurement: the builder renders it as the
    // literal "unknown" string, and the status keys on the job
    // outcome alone. A green job with an absent count is the by-hand
    // form (no gate output to read); the wired step always publishes
    // the count.
    expect(inlineDriftStatus('success', null)).toBe('pass')
  })

  it('maps every concrete non-success outcome to fail (a skipped check is no window)', () => {
    expect(inlineDriftStatus('failure', 0)).toBe('fail')
    expect(inlineDriftStatus('cancelled', 0)).toBe('fail')
    expect(inlineDriftStatus('skipped', 0)).toBe('fail')
    // even with pairs measured: a failed job's measurement is not
    // trusted as a clean or detected window, it is a gate failure
    expect(inlineDriftStatus('failure', 2)).toBe('fail')
  })

  it('keeps the absent-value default unknown (never a pass)', () => {
    expect(inlineDriftStatus('unknown', 0)).toBe('unknown')
    expect(inlineDriftStatus('unknown', 5)).toBe('unknown')
  })

  it('levels pass and warn at info, fail and unknown at error', () => {
    expect(inlineDriftLevel('pass')).toBe('info')
    expect(inlineDriftLevel('warn')).toBe('info')
    expect(inlineDriftLevel('fail')).toBe('error')
    expect(inlineDriftLevel('unknown')).toBe('error')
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

describe('countWorkflowsAndRunBlocks - the derived input universe', { timeout: 30000 }, () => {
  it('counts the real tree: the same run-block total the gate walker yields', () => {
    const real = countWorkflowsAndRunBlocks(join(REPO_ROOT, '.github', 'workflows'))
    // The universe the gate itself scans (verified 2026-12-24 on
    // master 9b2ea16: 28 files, 86 run blocks). The assertions pin
    // the DERIVATION, not the number: a renamed or added workflow
    // moves these legs and the record follows, which is the point.
    const names = readdirSync(join(REPO_ROOT, '.github', 'workflows'))
    const expected = names.filter(isScannedWorkflow).length
    expect(real.workflow_count).toBe(expected)
    expect(real.workflow_count).toBeGreaterThan(0)
    expect(real.run_block_count).toBeGreaterThan(0)
  })

  it('mirrors the gate python walker exactly on the real tree (the citation-rot guard)', () => {
    // The record's run_block_count must equal the run-block count the
    // gate's OWN walker yields over the same directory - quirk
    // included: the gate's `_RUN_LINE_RE` (`^\s*run:\s*[|>]?\s*$`)
    // matches fuzz.yml's `defaults: run:` key as an empty-bodied run
    // block, so a `run: |`-only Node walker under-counts by one and
    // the record names a universe the gate did not walk. This pin
    // extracts the gate's regex source at run time and re-derives the
    // count with it, so a future change to either side alone fails
    // here.
    const gateSource = readFileSync(join(REPO_ROOT, INLINE_DRIFT_GATE_SCRIPT), 'utf8')
    const match = gateSource.match(/_RUN_LINE_RE\s*=\s*re\.compile\(\s*r"([^"\n]+)"\s*\)/)
    expect(match, 'the gate must still define _RUN_LINE_RE as re.compile(r"...")').toBeTruthy()
    // Python's r"^\s*run:\s*[|>]?\s*$" maps to the same JS regex;
    // the captured group is the raw pattern between the double
    // quotes (re.compile's r-prefix means no Python-side unescaping
    // happened to it).
    const pySource = match[1]
    const jsRegex = new RegExp(pySource)
    const dir = join(REPO_ROOT, '.github', 'workflows')
    let gateStyleBlocks = 0
    for (const name of readdirSync(dir).filter(isScannedWorkflow)) {
      for (const line of readFileSync(join(dir, name), 'utf8').split('\n')) {
        if (jsRegex.test(line)) gateStyleBlocks += 1
      }
    }
    expect(gateStyleBlocks).toBeGreaterThan(0)
    expect(countWorkflowsAndRunBlocks(dir).run_block_count).toBe(gateStyleBlocks)
  })

  it('excludes compiled lock files the gate also skips', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-lock-'))
    writeFileSync(join(dir, 'a.yml'), 'name: A\njobs:\n  b:\n    steps:\n      - name: s\n        run: |\n          echo hi\n')
    writeFileSync(join(dir, 'b.lock.yml'), 'name: B\n')
    writeFileSync(join(dir, 'c.yaml'), 'name: C\n')
    const counts = countWorkflowsAndRunBlocks(dir)
    expect(counts.workflow_count).toBe(2) // a.yml + c.yaml, not b.lock.yml
    expect(counts.run_block_count).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  })

  it('counts the gate regex shapes: run: |, bare run:, folded run: >; not same-line scalars', () => {
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-shape-'))
    writeFileSync(
      join(dir, 'w.yml'),
      [
        'name: W',
        'on: [push]',
        'env:',
        '  run: not-a-block',
        'defaults:',
        '  run:',
        '    shell: bash',
        'jobs:',
        '  build:',
        '    steps:',
        '      - name: one',
        '        run: |',
        '          echo block',
        '      - name: two',
        '        run: echo scalar',
        '      - name: three',
        '        run: >',
        '          echo folded',
        '      - name: four',
        '        run:',
        '          echo bare',
      ].join('\n'),
    )
    const counts = countWorkflowsAndRunBlocks(dir)
    expect(counts.workflow_count).toBe(1)
    // run: | (one), run: > (three), bare run: (four), and the
    // defaults-level run: key (the gate's own quirk on fuzz.yml) - a
    // same-line `run: echo scalar` and a deeper `run: not-a-block`
    // under env: are not block headers. Four matches, mirroring the
    // gate's count on this fixture.
    expect(counts.run_block_count).toBe(4)
    rmSync(dir, { recursive: true, force: true })
  })

  it('returns 0/0 for a missing directory (the counts report the empty universe)', () => {
    expect(
      countWorkflowsAndRunBlocks(join(tmpdir(), 'inline-drift-absent-dir-xyz')),
    ).toEqual({ workflow_count: 0, run_block_count: 0 })
  })

  it('derives the default workflows dir under the repo root', () => {
    expect(defaultWorkflowsDir(REPO_ROOT)).toBe(join(REPO_ROOT, '.github', 'workflows'))
  })
})

describe('buildInlineDriftSummaryRecord - the bounded record', () => {
  it('builds the pass record with the derived counts', () => {
    const record = buildInlineDriftSummaryRecord({
      jobStatus: 'success',
      pairCount: 0,
      workflowCount: 28,
      runBlockCount: 86,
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

  it('builds the warn record for a green job with measured pairs (the ceiling-suppressed detection)', () => {
    const record = buildInlineDriftSummaryRecord({
      jobStatus: 'success',
      pairCount: 3,
      workflowCount: 28,
      runBlockCount: 86,
    })
    expect(record.status).toBe('warn')
    expect(record.level).toBe('info')
    expect(record.pair_count).toBe(3)
  })

  it('renders an absent pair count as the literal unknown, never a coerced zero', () => {
    const record = buildInlineDriftSummaryRecord({ jobStatus: 'success' })
    expect(record.pair_count).toBe('unknown')
    // and the status keys on the job outcome alone (pass), because
    // the measurement is absent, not zero
    expect(record.status).toBe('pass')
  })

  it('marks every fail and unknown record at the error level', () => {
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'failure' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'cancelled' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'skipped' }).level).toBe('error')
    expect(buildInlineDriftSummaryRecord({ jobStatus: 'unknown' }).level).toBe('error')
  })

  it('defaults repository and the counts without inventing measurements', () => {
    const record = buildInlineDriftSummaryRecord({ jobStatus: 'success' })
    expect(record.repository).toBe('unknown')
    expect(record.workflow_count).toBe(0)
    expect(record.run_block_count).toBe(0)
    expect(record.warning_only).toBe(true)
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

  it('pins the workflow file, the gate script and the table-row spec the record renders through', () => {
    // The workflow file is the identity of the job the record
    // describes; a rename must fail here, not ride silently as a
    // record describing a job that does not run.
    expect(INLINE_DRIFT_WORKFLOW_FILE).toBe('scripts-tests.yml')
    expect(INLINE_DRIFT_GATE_SCRIPT).toBe('scripts/check_workflow_inline_drift.py')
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

describe('runCli() - the in-process wiring of scripts/inline-drift-summary.mjs', { timeout: 30000 }, () => {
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

  it('emits the pass record on stdout with derived counts and returns 0', async () => {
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
      repository: 'kubestellar/console-kb',
      pair_count: 0,
      warning_only: true,
    })
    expect(record.workflow_count).toBeGreaterThan(0)
    expect(record.run_block_count).toBeGreaterThan(0)
    expect(stdout.join('')).toContain('run block(s) compared')
  })

  it('emits warn (never pass) for a green job with measured pairs and still returns 0', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, DRIFTED_PAIRS: '3' },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    // The ceiling already holds the job green; the wrapper must not
    // redden it for the gate detecting its class.
    expect(code).toBe(0)
    const record = emittedRecord()
    expect(record.status).toBe('warn')
    expect(record.level).toBe('info')
    expect(record.pair_count).toBe(3)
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

  it('keeps the absent-value unknown at status unknown (never pass) and exits 1 after emitting', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, GATE_JOB_STATUS: 'unknown' },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    const record = emittedRecord()
    expect(record.status).toBe('unknown')
    expect(record.level).toBe('error')
  })

  it('reads an absent DRIFTED_PAIRS as the literal unknown (never a coerced zero)', async () => {
    const { runCli } = await loadModule()
    const env = { ...BASE_ENV }
    delete env.DRIFTED_PAIRS
    const code = runCli({
      env,
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(code).toBe(0)
    expect(emittedRecord().pair_count).toBe('unknown')
  })

  it('treats an empty-string DRIFTED_PAIRS as absent (the unbound || default)', async () => {
    // The workflow step's shape publishes `|| ''` when the gate wrote
    // no output; an empty string is the absent measurement, not 0.
    const { runCli } = await loadModule()
    runCli({
      env: { ...BASE_ENV, DRIFTED_PAIRS: '' },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().pair_count).toBe('unknown')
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

  it('fails fast on a non-numeric DRIFTED_PAIRS before any emission', async () => {
    const { runCli } = await loadModule()
    const code = runCli({
      env: { ...BASE_ENV, DRIFTED_PAIRS: 'three' },
      stdout: (l) => stdout.push(l),
      stderr: (l) => stderr.push(l),
      logger: fakeLogger,
    })
    expect(code).toBe(1)
    expect(summaryLines.length).toBe(0)
    expect(stderr.join('')).toContain("'three' is not a non-negative integer count")
  })

  it('derives the counts from WORKFLOWS_DIR at run time (the tap #810 pasted-arm guard)', async () => {
    const { runCli } = await loadModule()
    const dir = mkdtempSync(join(tmpdir(), 'inline-drift-cli-'))
    writeFileSync(
      join(dir, 'one.yml'),
      'name: One\njobs:\n  b:\n    steps:\n      - name: s\n        run: |\n          echo hi\n',
    )
    writeFileSync(join(dir, 'two.yml'), 'name: Two\n')
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: dir },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    const record = emittedRecord()
    expect(record.workflow_count).toBe(2)
    expect(record.run_block_count).toBe(1)
    rmSync(dir, { recursive: true, force: true })
  })

  it('reports 0/0 for a missing scanned directory without inventing a pass', async () => {
    const { runCli } = await loadModule()
    runCli({
      env: { ...BASE_ENV, WORKFLOWS_DIR: join(tmpdir(), 'inline-drift-absent-xyz') },
      stdout: () => {},
      stderr: () => {},
      logger: fakeLogger,
    })
    expect(emittedRecord().workflow_count).toBe(0)
    // The status leg is the job outcome, independent of the counts: a
    // pass with a 0 count is a real (empty-directory) state, and a
    // fail with any count stays a fail.
    expect(emittedRecord().status).toBe('pass')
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
    expect(table).toContain('## Inline-drift gate')
    expect(table).toContain('| Workflows scanned |')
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

describe('parsePairCount - the env-string seam', { timeout: 30000 }, () => {
  it('parses digit strings, rejects everything else, and reads absence as null', async () => {
    const { parsePairCount } = await import('../inline-drift-summary.mjs')
    expect(parsePairCount('0')).toBe(0)
    expect(parsePairCount('3')).toBe(3)
    expect(parsePairCount(' 12 ')).toBe(12)
    expect(parsePairCount('')).toBe(null)
    expect(parsePairCount(undefined)).toBe(null)
    expect(Number.isNaN(parsePairCount('three'))).toBe(true)
    expect(Number.isNaN(parsePairCount('-1'))).toBe(true)
    expect(Number.isNaN(parsePairCount('1.5'))).toBe(true)
  })
})

describe('the KNOWN_EVENTS registry entry renders the same rows', { timeout: 30000 }, () => {
  it('registers inline-drift-summary with the lib row spec and a pass/warn/fail/unknown result arm', async () => {
    const { KNOWN_EVENTS } = await import('../render-ci-step-summary.mjs')
    const entry = KNOWN_EVENTS['inline-drift-summary']
    expect(entry).toBeDefined()
    expect(entry.fields).toEqual(INLINE_DRIFT_SUMMARY_ROWS)
    expect(entry.result({ status: 'pass' })).toContain('pass')
    expect(entry.result({ status: 'warn' })).toContain('warn')
    expect(entry.result({ status: 'fail' })).toContain('fail')
    expect(entry.result({ status: 'unknown' })).toContain('unknown')
    // An absent status must never upgrade to a pass.
    expect(entry.result({})).not.toContain('✅')
  })
})

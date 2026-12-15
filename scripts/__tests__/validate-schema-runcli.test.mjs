/**
 * validate-schema-runcli.test.mjs
 *
 * In-process wiring coverage for runCli() (the main() seam) in
 * scripts/validate-schema.mjs.
 *
 * Follows the runCli convention issue #3398 established and its landed
 * precedents (fuzz-mission-scanner #3399, fuzz-json-fixtures #3400,
 * render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, mission-freshness-audit /
 * check-exec-sites-ledger via #4029, generate-cncf-missions via #4040,
 * generate-cncf-install-missions via #4058, generate-platform-missions
 * via #4083, and ci-test-summary's own main via #4226). v8 does not
 * attribute a spawned child process's execution back to the parent
 * module, so the whole main() wiring read as uncovered (61.40%
 * statements, the lowest enumerated CLI_ENTRY_FLOORS entry) even though
 * __tests__/validate-schema-main.test.mjs exercises the CLI shape
 * end-to-end via execFileSync (issue #4244).
 *
 * These tests drive runCli() with an injected clock, recording
 * stdout/stderr and logger, an in-memory existsImpl, and (for the
 * --all arms) an injected discoverMissionFiles walker against a real
 * tmp directory tree, then assert the contracts the workflow consumes:
 *   - the argv --all vs changed-files trigger split
 *   - the ALL_MODE_DIRS discovery loop, including a missing dir being
 *     skipped rather than crashing (the existsSync filter arm)
 *   - the zero-files early exit and its info-level summary record
 *   - the error-level summary record and exit 1 when a file is invalid
 *   - the info-level record and exit 0 on the all-valid path
 *   - each changed file arriving as its own argv entry (the #3478
 *     whitespace-in-path contract, pinned here in-process too)
 *   - durationMs measured through the injected clock
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../validate-schema.mjs'

const VALID_MISSION = JSON.stringify({
  version: 'kc-mission-v1',
  name: 'm',
  mission: { title: 'T', steps: [] },
})

function makeSinks() {
  const out = []
  const err = []
  const summaries = []
  return {
    out,
    err,
    summaries,
    stdout: (...a) => out.push(a.join(' ')),
    stderr: (...a) => err.push(a.join(' ')),
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
      summary: (event, payload) => summaries.push({ event, payload }),
    },
  }
}

// A clock the tests advance by hand so durationMs is asserted, not just
// typed. The default (single instant) still exercises the subtraction.
function makeClock(values = [1000, 1500]) {
  let i = 0
  return () => values[Math.min(i++, values.length - 1)]
}

describe('validate-schema.mjs runCli (in-process)', () => {
  let workdir

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'validate-schema-runcli-'))
  })

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true })
  })

  it('changed-files mode: exits 0, prints the all-valid line, and emits an info-level summary with the run totals', () => {
    const file = join(workdir, 'ok.json')
    writeFileSync(file, VALID_MISSION)
    const sinks = makeSinks()

    const code = runCli({
      argv: [file],
      clock: makeClock(),
      ...sinks,
    })

    expect(code).toBe(0)
    expect(sinks.out.some(l => l.includes('All files passed schema validation'))).toBe(true)
    expect(sinks.summaries).toHaveLength(1)
    expect(sinks.summaries[0].event).toBe('schema-validation-summary')
    expect(sinks.summaries[0].payload).toMatchObject({
      level: 'info',
      trigger: 'changed-files',
      total: 1,
      validCount: 1,
      invalidCount: 0,
    })
    expect(sinks.summaries[0].payload.durationMs).toBe(500)
  })

  it('changed-files mode: exits 1, prints the failure line on stderr, and emits an error-level summary when a file is invalid', () => {
    const file = join(workdir, 'bad.json')
    writeFileSync(file, JSON.stringify({ name: 'nope' }))
    const sinks = makeSinks()

    const code = runCli({
      argv: [file],
      clock: makeClock(),
      ...sinks,
    })

    expect(code).toBe(1)
    expect(sinks.err.some(l => l.includes('Schema validation failed'))).toBe(true)
    expect(sinks.summaries[0].event).toBe('schema-validation-summary')
    expect(sinks.summaries[0].payload).toMatchObject({
      level: 'error',
      trigger: 'changed-files',
      total: 1,
      validCount: 0,
      invalidCount: 1,
    })
  })

  it('changed-files mode: treats each argv entry as one file path, including a path containing a space (#3478)', () => {
    const withSpace = join(workdir, 'with space.json')
    writeFileSync(withSpace, VALID_MISSION)
    const plain = join(workdir, 'plain.json')
    writeFileSync(plain, VALID_MISSION)
    const sinks = makeSinks()

    const code = runCli({
      argv: [withSpace, plain],
      clock: makeClock(),
      ...sinks,
    })

    expect(code).toBe(0)
    expect(sinks.summaries[0].payload).toMatchObject({
      trigger: 'changed-files',
      total: 2,
      validCount: 2,
    })
  })

  it('changed-files mode with no file args: exits 0, prints "No files to validate.", and emits the zero-total info summary', () => {
    const sinks = makeSinks()

    const code = runCli({
      argv: [],
      clock: makeClock(),
      ...sinks,
    })

    expect(code).toBe(0)
    expect(sinks.out.some(l => l.includes('No files to validate.'))).toBe(true)
    expect(sinks.summaries).toHaveLength(1)
    expect(sinks.summaries[0].event).toBe('schema-validation-summary')
    expect(sinks.summaries[0].payload).toMatchObject({
      level: 'info',
      trigger: 'changed-files',
      total: 0,
      validCount: 0,
      invalidCount: 0,
    })
  })

  it('--all: discovers mission files through the injected walker over the existing ALL_MODE_DIRS, and skips a dir the existsImpl reports missing', () => {
    // A real fixes/ tree with one valid mission; runbooks/ is left absent
    // so the existsImpl filter arm drops it instead of the walker
    // crashing on a missing root (the push/schedule sweep runs from the
    // repo root where both exist, but the filter exists precisely so a
    // partial checkout or a renamed dir cannot fail the whole sweep).
    const fixes = join(workdir, 'fixes')
    mkdirSync(fixes)
    writeFileSync(join(fixes, 'one.json'), VALID_MISSION)

    const walked = []
    const sinks = makeSinks()

    const code = runCli({
      argv: ['--all'],
      cwd: workdir,
      clock: makeClock(),
      ...sinks,
      discoverFiles: dir => {
        walked.push(dir)
        return [join(dir, 'one.json')]
      },
    })

    expect(code).toBe(0)
    // The walker saw only the dir that exists; the absent runbooks/ dir
    // was filtered out before reaching it.
    expect(walked).toEqual([join(workdir, 'fixes')])
    expect(sinks.out.some(l => l.includes('Discovered 1 mission files'))).toBe(true)
    expect(sinks.summaries[0].payload).toMatchObject({
      trigger: 'all',
      total: 1,
      validCount: 1,
      invalidCount: 0,
    })
  })

  it('--all over an empty tree: exits 0 through the zero-files early exit with trigger=all', () => {
    const sinks = makeSinks()

    const code = runCli({
      argv: ['--all'],
      cwd: workdir,
      clock: makeClock(),
      ...sinks,
      discoverFiles: () => [],
    })

    expect(code).toBe(0)
    expect(sinks.out.some(l => l.includes('No files to validate.'))).toBe(true)
    expect(sinks.summaries[0].payload).toMatchObject({
      level: 'info',
      trigger: 'all',
      total: 0,
    })
  })

  it('--all with an invalid discovered mission: exits 1 and the summary carries trigger=all at error level', () => {
    const fixes = join(workdir, 'fixes')
    mkdirSync(fixes)
    const bad = join(fixes, 'bad.json')
    writeFileSync(bad, JSON.stringify({ version: 'kc-mission-v1' }))
    const sinks = makeSinks()

    const code = runCli({
      argv: ['--all'],
      cwd: workdir,
      clock: makeClock(),
      ...sinks,
      discoverFiles: () => [bad],
    })

    expect(code).toBe(1)
    expect(sinks.summaries[0].payload).toMatchObject({
      level: 'error',
      trigger: 'all',
      total: 1,
      validCount: 0,
      invalidCount: 1,
    })
  })

  it('a blank argv entry is dropped, not treated as a file path (files = argv.filter(Boolean))', () => {
    const file = join(workdir, 'ok.json')
    writeFileSync(file, VALID_MISSION)
    const sinks = makeSinks()

    const code = runCli({
      argv: ['', file, ''],
      clock: makeClock(),
      ...sinks,
    })

    expect(code).toBe(0)
    expect(sinks.summaries[0].payload).toMatchObject({
      trigger: 'changed-files',
      total: 1,
      validCount: 1,
    })
  })
})

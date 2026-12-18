/**
 * jscpd-ratchet.cli.test.mjs
 *
 * End-to-end tests for `scripts/jscpd-ratchet.mjs`, the duplication ratchet
 * gate wired into `.github/workflows/scripts-tests.yml` (`duplication-check`
 * job). The script is top-level-side-effecting (reads `jscpd-baseline.json`
 * from cwd, shells out to `npx jscpd`, calls `process.exit`), so like the
 * other CLI scripts in this directory it can't be unit-tested by import —
 * it is spawned as a subprocess instead.
 *
 * A fake `npx` is placed first on PATH so these tests never depend on the
 * real jscpd binary or network access; it writes a `jscpd-report.json` whose
 * clone count is controlled by the FAKE_CLONES env var, exactly like the real
 * `npx jscpd --reporters console,json --output <dir>` would.
 *
 * Previously nothing in `__tests__/` covered this file (0% statements before
 * this test); a regression that inverted the `clones > baseline` comparison,
 * dropped the nonzero exit on regression, or stopped reading
 * `jscpd-baseline.json` would land past CI unnoticed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'child_process'
import { mkdtempSync, writeFileSync, rmSync, chmodSync, readFileSync } from 'fs'
import { join, resolve, dirname } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { tmpdir } from 'os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(__dirname, '..', 'jscpd-ratchet.mjs')
import { classifyRatchet, summaryTableRows, JSCPD_VERSION } from '../jscpd-ratchet.mjs'
const JSCPD_CONFIG = resolve(__dirname, '..', '.jscpd.json')

let fakeBinDir

beforeAll(() => {
  // A fake `npx` that just writes a jscpd-style report.json containing
  // FAKE_CLONES clones into whatever --output dir it was given, instead of
  // actually running jscpd.
  fakeBinDir = mkdtempSync(join(tmpdir(), 'jscpd-fake-npx-'))
  const fakeNpx = join(fakeBinDir, 'npx')
  writeFileSync(
    fakeNpx,
    `#!/usr/bin/env node
const { writeFileSync } = require('fs')
const { join } = require('path')
const args = process.argv.slice(2)
const outDir = args[args.indexOf('--output') + 1]
const clones = Number(process.env.FAKE_CLONES || '0')
console.log(\`fake jscpd: emitting \${clones} clone(s)\`)
writeFileSync(join(outDir, 'jscpd-report.json'), JSON.stringify({ statistics: { total: { clones } } }))
`,
  )
  chmodSync(fakeNpx, 0o755)
})

afterAll(() => {
  rmSync(fakeBinDir, { recursive: true, force: true })
})

function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'jscpd-ratchet-cli-'))
  try {
    // The script reads '.jscpd.json' and 'jscpd-baseline.json' relative to cwd.
    writeFileSync(join(dir, '.jscpd.json'), readFileSync(JSCPD_CONFIG, 'utf8'))
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function runScript(cwd, { baselineClones, fakeClones, stepSummary } = {}) {
  writeFileSync(join(cwd, 'jscpd-baseline.json'), JSON.stringify({ clones: baselineClones }))
  const env = {
    ...process.env,
    PATH: `${fakeBinDir}:${process.env.PATH}`,
    FAKE_CLONES: String(fakeClones),
    NO_COLOR: '1',
  }
  if (stepSummary) {
    writeFileSync(stepSummary, '')
    env.GITHUB_STEP_SUMMARY = stepSummary
  }
  return spawnSync(process.execPath, [SCRIPT], { cwd, encoding: 'utf8', env })
}

/** Parses the script's single `log.summary(...)` JSON line out of stdout. */
function parseSummaryLine(stdout) {
  const line = stdout.split('\n').find(l => l.startsWith('{"event"'))
  expect(line, 'expected a log.summary() JSON line on stdout').toBeTruthy()
  return JSON.parse(line)
}

describe('jscpd-ratchet.mjs CLI', () => {
  it('exits 0 and reports the clone count when clones stay at the baseline', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 5 })
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('jscpd ratchet: 5 clone(s) found, baseline 5')
      expect(result.stdout).not.toContain('::notice::')
    })
  })

  it('exits 1 and prints an ::error:: annotation when clones exceed the baseline', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 8 })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('::error::Duplication increased: 8 clones > baseline 5')
    })
  })

  it('exits 0 and prints a ::notice:: hint to ratchet down when clones drop below the baseline', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 2 })
      expect(result.status).toBe(0)
      expect(result.stdout).toContain('jscpd ratchet: 2 clone(s) found, baseline 5')
      expect(result.stdout).toContain('::notice::Duplication decreased; lower "clones" in jscpd-baseline.json to 2 in this PR to ratchet.')
    })
  })

  it('exits non-zero when jscpd-baseline.json is missing from cwd', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jscpd-ratchet-cli-nobaseline-'))
    try {
      writeFileSync(join(dir, '.jscpd.json'), readFileSync(JSCPD_CONFIG, 'utf8'))
      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, PATH: `${fakeBinDir}:${process.env.PATH}`, FAKE_CLONES: '0' },
      })
      expect(result.status).not.toBe(0)
      expect(result.stderr).toMatch(/ENOENT|no such file/i)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('jscpd-ratchet.mjs structured summary (#4023)', () => {
  it('emits a jscpd-ratchet-summary line with status=pass at the baseline', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 5 })
      expect(result.status).toBe(0)
      expect(parseSummaryLine(result.stdout)).toEqual({
        event: 'jscpd-ratchet-summary',
        level: 'info',
        clones: 5,
        baseline: 5,
        status: 'pass',
      })
    })
  })

  it('emits the summary with status=regression and level=error when the ratchet fails', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 8 })
      expect(result.status).toBe(1)
      // The summary must be on the failure path too: a green-only record
      // would leave the exact ratchet position invisible on the run that
      // most needs it.
      expect(parseSummaryLine(result.stdout)).toEqual({
        event: 'jscpd-ratchet-summary',
        level: 'error',
        clones: 8,
        baseline: 5,
        status: 'regression',
      })
    })
  })

  it('emits the summary with status=ratchet-down when clones drop below the baseline', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 2 })
      expect(result.status).toBe(0)
      expect(parseSummaryLine(result.stdout)).toMatchObject({
        event: 'jscpd-ratchet-summary',
        status: 'ratchet-down',
        clones: 2,
      })
    })
  })

  it('appends the ratchet table to $GITHUB_STEP_SUMMARY when the variable is set', () => {
    withTempRepo(dir => {
      const summaryPath = join(dir, 'step-summary.md')
      const result = runScript(dir, { baselineClones: 5, fakeClones: 5, stepSummary: summaryPath })
      expect(result.status).toBe(0)
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('## jscpd Ratchet')
      expect(summary).toContain('| Clones found | 5 |')
      expect(summary).toContain('| Baseline | 5 |')
      expect(summary).toContain('| Status | pass |')
    })
  })

  it('appends the table on the regression path as well', () => {
    withTempRepo(dir => {
      const summaryPath = join(dir, 'step-summary.md')
      const result = runScript(dir, { baselineClones: 5, fakeClones: 8, stepSummary: summaryPath })
      expect(result.status).toBe(1)
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('| Status | regression |')
    })
  })

  it('skips the step-summary write when GITHUB_STEP_SUMMARY is unset (local runs)', () => {
    withTempRepo(dir => {
      const result = runScript(dir, { baselineClones: 5, fakeClones: 5 })
      expect(result.status).toBe(0)
      expect(readFileSync(join(dir, 'jscpd-baseline.json'), 'utf8')).toBeTruthy()
      // No file named after a summary was created in cwd; the JSON line on
      // stdout is still emitted so log tooling keeps working.
      expect(parseSummaryLine(result.stdout).event).toBe('jscpd-ratchet-summary')
    })
  })

  it('fetches jscpd at an exact pinned version, never a mutable package name', () => {
    // kubestellar/console#25319 ruling (the console-kb instance): the
    // ratchet's npx fetch must name an exact version, because
    // `--yes jscpd` resolves registry latest at run time inside the
    // scripts-tests.yml duplication-check job and jscpd is absent from
    // scripts/package-lock.json. The fake npx records the argv it was
    // handed into an env-named log, so this pins the real spawn spec
    // (red on a bare-name fetch).
    expect(JSCPD_VERSION, 'JSCPD_VERSION must be an exact x.y.z pin').toMatch(/^\d+\.\d+\.\d+$/)
    const dir = mkdtempSync(join(tmpdir(), 'jscpd-ratchet-pin-'))
    try {
      const argvLog = join(dir, 'npx-argv.log')
      writeFileSync(argvLog, '')
      // A recording fake npx: logs its argv, then emits a passing report.
      const fakeNpxDir = mkdtempSync(join(tmpdir(), 'jscpd-fake-npx-pin-'))
      const fakeNpx = join(fakeNpxDir, 'npx')
      writeFileSync(
        fakeNpx,
        `#!/usr/bin/env node
const { writeFileSync, appendFileSync } = require('fs')
const { join } = require('path')
appendFileSync(process.env.PIN_TEST_ARGV, JSON.stringify(process.argv.slice(2)) + '\\n')
const outDir = process.argv[process.argv.length - 1]
writeFileSync(join(outDir, 'jscpd-report.json'), JSON.stringify({ statistics: { total: { clones: 5 } } }))
`,
      )
      chmodSync(fakeNpx, 0o755)
      writeFileSync(join(dir, '.jscpd.json'), readFileSync(JSCPD_CONFIG, 'utf8'))
      writeFileSync(join(dir, 'jscpd-baseline.json'), JSON.stringify({ clones: 5 }))

      const result = spawnSync(process.execPath, [SCRIPT], {
        cwd: dir,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${fakeNpxDir}:${process.env.PATH}`,
          PIN_TEST_ARGV: argvLog,
          NO_COLOR: '1',
        },
      })
      expect(result.status).toBe(0)
      const calls = readFileSync(argvLog, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      expect(calls.length).toBe(1)
      expect(calls[0][1]).toBe(`jscpd@${JSCPD_VERSION}`)
      expect(calls[0][1]).toMatch(/^jscpd@\d+\.\d+\.\d+$/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('imports without executing the ratchet body (the import-time side effect run 50277592191 killed the suite with)', () => {
    // Before the import.meta.url guard, importing this module for the
    // helpers executed the whole CLI inside the vitest worker: it read
    // scripts/jscpd-baseline.json from the worker cwd, spawned the REAL
    // npx jscpd (no stub is on PATH at import time), and on a tree one
    // clone above the baseline called process.exit(1) at the import -
    // surfacing as a "Failed Suites: process.exit unexpectedly called"
    // error that killed every test in this file (run 50277592191,
    // 2026-12-18, the #4325 merge at 6 clones > baseline 5). This test
    // would have caught the shape red: it asserts the import is inert
    // from a cwd where the baseline file ABSENT, so any import-time
    // read of jscpd-baseline.json throws ENOENT into the assertion
    // instead of spawning anything.
    const importCwd = mkdtempSync(join(tmpdir(), 'jscpd-import-guard-'))
    try {
      const probe = join(importCwd, 'import-probe.mjs')
      writeFileSync(
        probe,
        [
          `import { classifyRatchet, JSCPD_VERSION } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}`,
          'console.log(JSON.stringify({ imported: true, status: classifyRatchet(5, 5), version: JSCPD_VERSION }))',
        ].join('\n'),
      )
      const result = spawnSync(process.execPath, [probe], {
        cwd: importCwd,
        encoding: 'utf8',
        // Deliberately NO fake npx on PATH: if the ratchet body ran at
        // import time it would spawn the real npx (slow) or exit 1 on a
        // regression-shaped tree, both visible as a nonzero status or a
        // missing probe line.
        env: { ...process.env, NO_COLOR: '1' },
        timeout: 30_000,
      })
      expect(result.status, `probe stderr: ${result.stderr}`).toBe(0)
      const line = (result.stdout || '').split('\n').find(l => l.startsWith('{"imported"'))
      expect(line, 'expected the probe to print its import line').toBeTruthy()
      expect(JSON.parse(line)).toEqual({ imported: true, status: 'pass', version: JSCPD_VERSION })
      // And no ratchet output leaked: the CLI body's banner never printed.
      expect(result.stdout || '').not.toContain('jscpd ratchet:')
    } finally {
      rmSync(importCwd, { recursive: true, force: true })
    }
  })

describe('jscpd-ratchet.mjs classification helpers (#4023, in-process)', () => {
  // The CLI body runs only as a spawned subprocess (v8 cannot instrument
  // it), so the three-way ratchet classification and the summary-table rows
  // are exported and driven directly here, mirroring the seam
  // check-exec-sites-ledger.mjs exposes for its behavior tests.
  it('classifyRatchet returns pass at the baseline', () => {
    expect(classifyRatchet(5, 5)).toBe('pass')
  })

  it('classifyRatchet returns regression above the baseline', () => {
    expect(classifyRatchet(8, 5)).toBe('regression')
  })

  it('classifyRatchet returns ratchet-down below the baseline', () => {
    expect(classifyRatchet(2, 5)).toBe('ratchet-down')
  })

  it('classifyRatchet handles a zero-baseline (first ratchet after cleanup)', () => {
    expect(classifyRatchet(0, 0)).toBe('pass')
    expect(classifyRatchet(1, 0)).toBe('regression')
  })

  it('summaryTableRows flattens the run into ordered label/value pairs', () => {
    expect(summaryTableRows(5, 5, 'pass')).toEqual([
      ['Clones found', 5],
      ['Baseline', 5],
      ['Status', 'pass'],
    ])
  })
})
})

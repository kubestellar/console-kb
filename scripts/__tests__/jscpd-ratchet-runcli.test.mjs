/**
 * In-process runCli tests for scripts/jscpd-ratchet.mjs, the duplication
 * ratchet gate wired into .github/workflows/scripts-tests.yml
 * (`duplication-check` job) and `npm run duplication-check`.
 *
 * Issue #4149's per-file floor pattern: v8 coverage does not attribute a
 * spawned subprocess's execution to the file under test, so the wiring
 * that turns a clone count into an exit code - the exact code the
 * duplication-check job runs - was previously measured only through the
 * spawn suite (which v8 cannot see) plus, before the import-time body was
 * guarded (#4327), as an accidental side effect of the worker importing
 * the module. The guard removed that accidental coverage (measured
 * statements fell 85.18 -> 32.14), so the runCli seam drives the wiring
 * in-process the same way check-exec-sites-ledger.mjs (#3388 rollout)
 * and mission-content-validation.mjs (#3406) already do.
 *
 * What a regression here would hide: the regression exit inverting to 0
 * (the gate stops failing on new duplication), the ::error::/::notice::
 * annotations changing shape, the structured summary record (#4023)
 * going missing on any path, or the step-summary table writing when
 * GITHUB_STEP_SUMMARY is unset.
 */
import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { runCli, JSCPD_VERSION } from '../jscpd-ratchet.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const JSCPD_CONFIG = resolve(__dirname, '..', '.jscpd.json')

/** A captured std pair plus the arrays it writes into. */
function makeStd() {
  const out = []
  const err = []
  return {
    stdout: (line) => out.push(String(line)),
    stderr: (line) => err.push(String(line)),
    out,
    err,
  }
}

/** A captured logger whose summary() records land in an array. */
function makeLogger() {
  const summaries = []
  return {
    logger: { summary: (event, payload) => summaries.push({ event, payload }) },
    summaries,
  }
}

/**
 * A fake spawn standing in for `npx --yes jscpd@<pin> ...`: records its
 * argv, writes a jscpd-style report.json with FAKE_CLONES clones into
 * the --output directory the real npx would fill, and returns
 * { status: 0 }. The report shape mirrors the real one
 * ({ statistics: { total: { clones } } }), exactly what the spawn
 * suite's fake npx emits.
 */
function makeSpawn(clones, calls) {
  return (bin, argv) => {
    calls.push({ bin, argv })
    const outDir = argv[argv.indexOf('--output') + 1]
    writeFileSync(
      join(outDir, 'jscpd-report.json'),
      JSON.stringify({ statistics: { total: { clones } } }),
    )
    return { status: 0 }
  }
}

function withTempRepo(baselineClones, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'jscpd-ratchet-runcli-'))
  try {
    writeFileSync(join(dir, '.jscpd.json'), readFileSync(JSCPD_CONFIG, 'utf8'))
    writeFileSync(join(dir, 'jscpd-baseline.json'), JSON.stringify({ clones: baselineClones }))
    fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('jscpd-ratchet.mjs runCli (in-process)', () => {
  it('returns 0 at the baseline, emits the #4023 record at info, and writes no step summary without GITHUB_STEP_SUMMARY', () => {
    withTempRepo(5, (dir) => {
      const { stdout, stderr, out, err } = makeStd()
      const { logger, summaries } = makeLogger()
      const stepWrites = []
      const code = runCli({
        cwd: dir,
        env: {},
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(5, []),
        appendFile: (path, data) => stepWrites.push({ path, data }),
      })
      expect(code).toBe(0)
      expect(out.some(l => l.includes('jscpd ratchet: 5 clone(s) found, baseline 5'))).toBe(true)
      expect(err).toEqual([])
      expect(summaries).toHaveLength(1)
      expect(summaries[0]).toMatchObject({
        event: 'jscpd-ratchet-summary',
        payload: { level: 'info', clones: 5, baseline: 5, status: 'pass' },
      })
      // No GITHUB_STEP_SUMMARY in env: appendStepSummaryTable must be a
      // no-op, so the injected appendFile never fires.
      expect(stepWrites).toEqual([])
    })
  })

  it('returns 1 on a regression, prints ::error:: to stderr, and keeps the summary record at error level', () => {
    withTempRepo(5, (dir) => {
      const { stdout, stderr, out, err } = makeStd()
      const { logger, summaries } = makeLogger()
      const code = runCli({
        cwd: dir,
        env: {},
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(6, []),
      })
      expect(code).toBe(1)
      expect(err.some(l => l.includes('::error::Duplication increased: 6 clones > baseline 5'))).toBe(true)
      // The record is emitted on the failure path too (#4023): a
      // green-only record would leave the exact ratchet position
      // invisible on the run that most needs it.
      expect(summaries).toHaveLength(1)
      expect(summaries[0]).toMatchObject({
        event: 'jscpd-ratchet-summary',
        payload: { level: 'error', clones: 6, baseline: 5, status: 'regression' },
      })
    })
  })

  it('returns 0 on a ratchet-down with the ::notice:: hint, and the record carries status=ratchet-down', () => {
    withTempRepo(5, (dir) => {
      const { stdout, stderr, out, err } = makeStd()
      const { logger, summaries } = makeLogger()
      const code = runCli({
        cwd: dir,
        env: {},
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(2, []),
      })
      expect(code).toBe(0)
      expect(out.some(l => l.includes('::notice::Duplication decreased; lower "clones" in jscpd-baseline.json to 2 in this PR to ratchet.'))).toBe(true)
      expect(summaries[0]).toMatchObject({
        payload: { level: 'info', clones: 2, baseline: 5, status: 'ratchet-down' },
      })
    })
  })

  it('appends the ratchet table to $GITHUB_STEP_SUMMARY when the env carries it, on pass and regression alike', () => {
    withTempRepo(5, (dir) => {
      const summaryPath = join(dir, 'step-summary.md')
      writeFileSync(summaryPath, '')
      const { stdout, stderr } = makeStd()
      const { logger } = makeLogger()
      const code = runCli({
        cwd: dir,
        env: { GITHUB_STEP_SUMMARY: summaryPath },
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(5, []),
      })
      expect(code).toBe(0)
      const written = readFileSync(summaryPath, 'utf8')
      expect(written).toContain('jscpd Ratchet')
      expect(written).toContain('| Clones found | 5 |')

      // The failure path writes the table too, not only the record.
      const summaryPath2 = join(dir, 'step-summary-2.md')
      writeFileSync(summaryPath2, '')
      const code2 = runCli({
        cwd: dir,
        env: { GITHUB_STEP_SUMMARY: summaryPath2 },
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(8, []),
      })
      expect(code2).toBe(1)
      expect(readFileSync(summaryPath2, 'utf8')).toContain('| Status | regression |')
    })
  })

  it('fetches jscpd at the exact pinned version with the repo config path, never a bare package name', () => {
    // The console#25319 ruling, pinned in-process: the argv the spawn
    // receives must name jscpd@<exact x.y.z> and the .jscpd.json the
    // job's cwd carries. The spawn suite holds the same contract through
    // a real subprocess; this keeps it measured without one.
    withTempRepo(5, (dir) => {
      const calls = []
      const { stdout, stderr } = makeStd()
      const { logger } = makeLogger()
      runCli({
        cwd: dir,
        env: {},
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(5, calls),
        mkdtemp: mkdtempSync,
      })
      expect(calls).toHaveLength(1)
      expect(calls[0].bin).toBe('npx')
      expect(calls[0].argv[1]).toBe(`jscpd@${JSCPD_VERSION}`)
      expect(calls[0].argv[1]).toMatch(/^jscpd@\d+\.\d+\.\d+$/)
      expect(calls[0].argv).toContain(join(dir, '.jscpd.json'))
    })
  })

  it('propagates a spawn error (dead npx) as a thrown error, cleaning the tempdir', () => {
    // The run.error arm: a missing npx binary must surface as the same
    // thrown error the spawned CLI crashed on, never as a silent pass -
    // and the finally block must still remove the output dir.
    withTempRepo(5, (dir) => {
      const { stdout, stderr } = makeStd()
      const { logger } = makeLogger()
      const dirs = []
      const mkdtemp = (pathPrefix) => {
        const d = mkdtempSync(pathPrefix)
        dirs.push(d)
        return d
      }
      let removed = null
      const rm = (path, opts) => {
        removed = path
        rmSync(path, opts)
      }
      expect(() =>
        runCli({
          cwd: dir,
          env: {},
          stdout,
          stderr,
          logger,
          spawn: () => ({ status: null, error: new Error('spawn npx ENOENT') }),
          mkdtemp,
          rm,
        }),
      ).toThrow('spawn npx ENOENT')
      expect(removed).toBe(dirs[0])
    })
  })

  it('reads jscpd-baseline.json from the injected cwd, not the process cwd', () => {
    // The seam contract that keeps the in-process suite hermetic: the
    // baseline and config resolve against cwd, so driving runCli from a
    // tmpdir never touches the repository's own scripts/jscpd-baseline.json.
    withTempRepo(7, (dir) => {
      const { stdout, stderr, out } = makeStd()
      const { logger } = makeLogger()
      const code = runCli({
        cwd: dir,
        env: {},
        stdout,
        stderr,
        logger,
        spawn: makeSpawn(7, []),
        mkdtemp: mkdtempSync,
      })
      expect(code).toBe(0)
      expect(out.some(l => l.includes('baseline 7'))).toBe(true)
    })
  })
})

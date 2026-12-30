/**
 * ci-test-summary-main.test.mjs
 *
 * The in-process main() suite for scripts/ci-test-summary.mjs — the
 * wrapper every `npm test` (and therefore every Scripts Tests / fuzz
 * CI job) runs. Its post-vitest half is the enforcement arm of two
 * ratchets: the #4149 per-file CLI_ENTRY_FLOORS gate (a below-floor
 * or un-enumerated CLI entry point folds per_file_* record fields and
 * exits 1) and the #4138 ENFORCE_STALE_THRESHOLDS passthrough
 * (enforcedExitCode).
 *
 * Before this file, main() was executed by no test at all — not
 * in-process (every existing suite imports only the pure helpers) and
 * not by spawn: the cli-entry-coverage-floor.test.mjs header records
 * why an in-run suite cannot read its own run's json-summary and
 * deliberately pins the gate's parts instead of its wiring. That
 * reasoning is correct for the *real* coverage files but leaves the
 * wiring unpinned: a renamed per_file_* record field, an inverted
 * breach boolean, or a dropped process.exit(1) would ship green,
 * silently disarming the gate that exists to catch exactly that class
 * of regression (issue #4224). The gate that closes the spawn-only
 * class was itself in the class it guards.
 *
 * The seam this suite uses — the same one every file the wrapper
 * reads already exposes — is injectable paths: main() reads
 *   - the vitest JSON report from a tmpdir path derived at import
 *     time (REPORT_PATH), and
 *   - the coverage totals / per-file statements from
 *     COVERAGE_SUMMARY_PATH ('coverage/coverage-summary.json'),
 *     resolved against the process cwd.
 * Spawning is neutralized with vi.mock('node:child_process'):
 * runVitest()'s spawnSync returns a stubbed status without running
 * vitest inside vitest, and its argv is asserted so the
 * reportPath wiring (the tmpdir UUID path vitest is told to write)
 * stays connected to the file main() later reads. The suites then
 * write controlled report and coverage-summary fixtures into a
 * scratch cwd, chdir there, spy process.stdout/stderr/exit, import
 * the module fresh (vi.resetModules, the
 * workflow-failure-notify-canary-summary-main idiom), and invoke
 * main() directly — so v8 attributes every executed line to the file
 * under test, exactly what CLI_ENTRY_FLOORS ratchets on.
 *
 * main() is invoked with the argv guard satisfied through the
 * dynamic import's file URL, not by faking process.argv: the module
 * guard `import.meta.url === file://${process.argv[1]}` compares
 * against vitest's own argv, so the import never triggers main()
 * implicitly and the suite calls it once per case, deterministically.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = join(__dirname, '..')

// runVitest()'s spawnSync, replaced through a mock factory that
// spreads the REAL node:child_process (importOriginal) and swaps only
// spawnSync, so no case can ever launch a real vitest child
// (vitest-in-vitest recursion) while every other export the module
// graph needs — including vite's transitive use inside the real
// vitest.config.mjs that readCoverageThresholds imports — stays real.
// A bare vi.mock factory that returns only spawnSync breaks that
// config import and silently nulls the thresholds.
const spawnSyncSpy = vi.fn()

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal()),
  spawnSync: (...args) => spawnSyncSpy(...args),
}))

// A green vitest JSON-reporter report (numTotalTests shape from
// vitest's own output; buildSummary reads exactly these fields).
function greenReport(totalTests = 3) {
  return {
    numTotalTests: totalTests,
    numPassedTests: totalTests,
    numFailedTests: 0,
    numPendingTests: 0,
    numTodoTests: 0,
    startTime: Date.now(),
  }
}

// The json-summary shape v8's coverage reporter writes: a `total`
// block with per-metric { pct } and one entry per measured file,
// keyed by absolute path (readMeasuredStatements strips everything
// up to and including the last 'scripts/' segment, so the keys match
// CLI_ENTRY_FLOORS).
function coverageSummary({ totals, files, unenumerated } = {}) {
  return {
    __unenumerated: unenumerated,
    total: totals ?? {
      lines: { pct: 94.84 },
      statements: { pct: 94.07 },
      functions: { pct: 92.47 },
      branches: { pct: 89.13 },
    },
    ...Object.fromEntries(
      Object.entries(files ?? {}).map(([name, pct]) => [
        join(SCRIPTS_DIR, name),
        { statements: { pct } },
      ])
    ),
  }
}

// A measured map that clears every CLI_ENTRY_FLOORS entry: each
// top-level script measured at 100 except the ones a case wants to
// breach. Derived from the real floor table so the fixture cannot
// drift out of sync with it (a new floored script with no entry here
// would read as an absent measurement, i.e. a below-floor breach,
// and fail the clean cases — the enumeration test in
// cli-entry-coverage-floor.test.mjs holds the table to the tree, so
// this mirrors it instead of hardcoding names).
import { CLI_ENTRY_FLOORS } from '../lib/ci-test-summary.mjs'

function cleanPerFile(overrides = {}) {
  const files = {}
  for (const name of Object.keys(CLI_ENTRY_FLOORS)) {
    files[name] = 100
  }
  return { ...files, ...overrides }
}

async function loadModule() {
  vi.resetModules()
  return await import('../ci-test-summary.mjs')
}

// Extracts the scripts-test-summary JSON record line off the spied
// process.stdout.write calls (lib/logger.mjs summary() writes one
// JSON line per call).
function summaryRecord(writeSpy) {
  const line = writeSpy.mock.calls
    .map(([chunk]) => String(chunk))
    .join('')
    .split('\n')
    .find((l) => l.includes('"event":"scripts-test-summary"'))
  return line ? JSON.parse(line) : undefined
}

// Invokes main(), swallowing only the exit sentinel the spy throws;
// any other rejection fails the test.
async function runMain(main) {
  try {
    await main()
  } catch (e) {
    if (!String(e?.message).startsWith('__exit__:')) throw e
  }
}

describe('ci-test-summary.mjs main() — the #4149/#4138 enforcement wiring', () => {
  let dir
  let prevCwd
  let prevEnv
  let writeSpy
  let stderrSpy
  let exitSpy
  let exitCalls

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ci-test-summary-main-'))
    prevCwd = process.cwd()
    prevEnv = { ...process.env }
    // main() resolves COVERAGE_SUMMARY_PATH relative to the cwd and
    // readCoverageThresholds imports ./vitest.config.mjs relative to
    // the module (not the cwd), so the real config's thresholds are
    // read even inside the scratch cwd — assert against them rather
    // than copying numbers.
    process.chdir(dir)
    delete process.env.GITHUB_STEP_SUMMARY
    spawnSyncSpy.mockReset().mockReturnValue({ status: 0 })
    writeSpy = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    // A real process.exit never returns; the throw keeps main() from
    // running past the first exit call (the startup-failure-patrol
    // suite's pattern), so call-order assertions observe production
    // control flow.
    exitCalls = []
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      exitCalls.push(code)
      throw new Error(`__exit__:${code}`)
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    process.chdir(prevCwd)
    process.env = prevEnv
    rmSync(dir, { recursive: true, force: true })
  })

  // Stages a controlled environment: the vitest report the mocked
  // spawn will "have written" (landed at the tmpdir path buildVitest
  // handed it — extracted from the spawn argv so the two stay
  // connected exactly as in production) and the coverage-summary the
  // wrapper reads after vitest exits. Returns the report path.
  async function stage({ report, coverage, treeFiles, spawn } = {}) {
    const { main } = await loadModule()
    // The spawn happens inside main(), so stage() must hand the report
    // to the mock before the caller invokes main. buildVitestArgs
    // embeds the per-import REPORT_PATH (a randomUUID tmpdir file), so
    // read it back out of the spawn argv the same run used. A caller
    // may pass a full spawn override (the crash case: status 1, no
    // report written).
    let reportPath
    spawnSyncSpy.mockImplementation(
      spawn ??
        ((_cmd, args) => {
          const jsonArg = args.find((a) => String(a).startsWith('--outputFile.json='))
          reportPath = String(jsonArg).slice('--outputFile.json='.length)
          if (report !== undefined) writeFileSync(reportPath, JSON.stringify(report))
          return { status: 0 }
        }),
    )
    if (coverage !== undefined) {
      mkdirSync(join(dir, 'coverage'), { recursive: true })
      const { __unenumerated, ...fixture } = coverage
      writeFileSync(
        join(dir, 'coverage', 'coverage-summary.json'),
        JSON.stringify(fixture),
      )
    }
    // listCliEntryPoints() reads the process cwd (dir='.'), so stage a
    // controlled scripts/ tree: one empty .mjs stub per floor-table
    // name (the enumerated set) plus every extra the coverage fixture
    // measures (a new CLI script is both measured and present in the
    // tree — the un-enumerated arm fires on the tree side). The real
    // tree's contents never matter here, only which top-level .mjs
    // names the enumeration sees.
    const stubNames = new Set([
      ...Object.keys(CLI_ENTRY_FLOORS),
      ...(treeFiles ?? []),
    ])
    for (const name of stubNames) {
      writeFileSync(join(dir, name), '')
    }
    return { main }
  }

  it('runs vitest via spawnSync with the JSON reporter and --coverage wiring, then exits vitest\'s own code on a clean run', async () => {
    const { main } = await stage({ report: greenReport(), coverage: coverageSummary({ files: cleanPerFile() }) })
    await runMain(main)

    expect(spawnSyncSpy).toHaveBeenCalledTimes(1)
    const [cmd, args, options] = spawnSyncSpy.mock.calls[0]
    expect(cmd).toBe(process.execPath)
    // The vitest.mjs runner and the JSON reporter contract the record
    // reads: without these the wrapper's readReport() gets nothing.
    expect(args.join(' ')).toContain('vitest.mjs')
    expect(args.join(' ')).toContain('--reporter=json')
    // stdio inherit + env passthrough (the CI log stream).
    expect(options.stdio).toBe('inherit')
    expect(options.env).toBe(process.env)

    const record = summaryRecord(writeSpy)
    expect(record).toMatchObject({
      event: 'scripts-test-summary',
      level: 'info',
      status: 'pass',
      total_tests: 3,
      failed_tests: 0,
      exit_code: 0,
      failure_kind: 'pass',
    })
    expect(record.per_file_below_count).toBeUndefined()
    expect(exitSpy).toHaveBeenCalledTimes(1)
    expect(exitSpy).toHaveBeenCalledWith(0)
  })

  it('passes vitest\'s failing exit code through unchanged (no summary-code masking)', async () => {
    const { main } = await stage({
      report: greenReport(),
      coverage: coverageSummary({ files: cleanPerFile() }),
      spawn: (_cmd, args) => {
        const jsonArg = args.find((a) => String(a).startsWith('--outputFile.json='))
        writeFileSync(String(jsonArg).slice('--outputFile.json='.length), JSON.stringify(greenReport()))
        return { status: 7 }
      },
    })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    // exit 7 with zero failed tests reads as the coverage-gate shape: status fail,
    // failure_kind crash (no failed tests, readable report) — and the code passes through
    expect(record).toMatchObject({ status: 'fail', exit_code: 7 })
    expect(exitSpy).toHaveBeenCalledWith(7)
  })

  it('folds a below-floor CLI entry point into the per_file_* record fields and exits 1 (the #4149 gate)', async () => {
    // The #4148 shape: one floored script measured below its floor.
    // Every other entry measures 100 so the breach list is exactly
    // the one file.
    const files = cleanPerFile({ 'workflow-failure-notify.mjs': 66.66 })
    const { main } = await stage({ report: greenReport(), coverage: coverageSummary({ files }) })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    // The record's level lever keys on summary.status (still 'pass':
    // vitest itself was green), so the breach surfaces through the
    // per_file_* fields and the exit code — pinned as-is; whether the
    // level should read error on a gate breach is a separate
    // observability question, not this suite's to decide.
    expect(record.level).toBe('info')
    expect(record.per_file_below_count).toBe(1)
    expect(record.per_file_unenumerated_count).toBe(0)
    expect(record.per_file_breaches).toBe('workflow-failure-notify.mjs')
    // The gate exits BEFORE the stale-threshold passthrough: a
    // below-floor file fails the step even with vitest itself green.
    expect(exitSpy).toHaveBeenCalledTimes(1)
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('names an un-enumerated CLI entry point as a breach and exits 1 (a new spawn-only script cannot land silent)', async () => {
    // A measured file the floor table does not enumerate: the second
    // arm of the #4149 detector, through main()'s own wiring.
    const files = { ...cleanPerFile(), 'brand-new-cli.mjs': 100 }
    const { main } = await stage({
      report: greenReport(),
      coverage: coverageSummary({ files }),
      treeFiles: ['brand-new-cli.mjs'],
    })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record.per_file_below_count).toBe(0)
    expect(record.per_file_unenumerated_count).toBe(1)
    expect(record.per_file_breaches).toBe('brand-new-cli.mjs')
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('folds both breach arms together, sorted, capped by PER_FILE_BREACH_LIST_CAP into one joined string', async () => {
    const files = { ...cleanPerFile({ 'scan-pr.mjs': 1, 'build-index.mjs': 2 }), 'extra-a.mjs': 100 }
    const { main } = await stage({
      report: greenReport(),
      coverage: coverageSummary({ files }),
      treeFiles: ['extra-a.mjs'],
    })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record.per_file_below_count).toBe(2)
    expect(record.per_file_unenumerated_count).toBe(1)
    // below.concat(unenumerated), sorted within each arm by the
    // detector, joined by commas.
    expect(record.per_file_breaches).toBe('build-index.mjs,scan-pr.mjs,extra-a.mjs')
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('skips the per-file gate when the collector did not run (local npm test without coverage)', async () => {
    // No coverage/coverage-summary.json staged: readMeasuredStatements
    // returns null and the gate must treat absence as not-a-breach,
    // exiting vitest's own code.
    const { main } = await stage({ report: greenReport() })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record.per_file_below_count).toBeUndefined()
    expect(record.per_file_unenumerated_count).toBeUndefined()
    expect(exitSpy).toHaveBeenCalledWith(0)
  })

  it('carries the aggregate coverage percentages into the record and renders the thresholds in the step summary', async () => {
    // lib/logger.mjs's sanitizeFields keeps only primitives, so the
    // thresholds object itself never reaches the JSON record line —
    // the step-summary markdown table is where the floors render
    // ('(floor N%)'), which is what a PR author reads on a breach.
    const summaryPath = join(dir, 'step-summary.md')
    writeFileSync(summaryPath, '')
    process.env.GITHUB_STEP_SUMMARY = summaryPath

    const { main } = await stage({
      report: greenReport(),
      coverage: coverageSummary({
        // The 2026-12-30 measured baseline (issue #4539's re-baseline
        // numbers): a green run that clears every floor, so the
        // record's coverage fields render without a below-floor or
        // stale marker.
        totals: { lines: { pct: 97.9 }, statements: { pct: 97.01 }, functions: { pct: 95.75 }, branches: { pct: 92.05 } },
        files: cleanPerFile(),
      }),
    })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record.coverage_lines).toBe(97.9)
    expect(record.coverage_statements).toBe(97.01)
    expect(record.coverage_functions).toBe(95.75)
    expect(record.coverage_branches).toBe(92.05)

    // readCoverageThresholds imports the real vitest.config.mjs (the
    // same file vitest loads), so the rendered floors can never
    // disagree with the enforced gate.
    const config = await import(
      new URL('file://' + join(SCRIPTS_DIR, 'vitest.config.mjs')).href
    )
    const markdown = readFileSync(summaryPath, 'utf-8')
    for (const [metric, floor] of Object.entries(config.default.test.coverage.thresholds)) {
      expect(markdown).toContain(`| Coverage ${metric} |`)
      expect(markdown).toContain(`(floor ${floor}%)`)
    }
    expect(exitSpy).toHaveBeenCalledWith(0)
  })

  it('appends the rendered step-summary markdown to $GITHUB_STEP_SUMMARY when set', async () => {
    const summaryPath = join(dir, 'step-summary.md')
    writeFileSync(summaryPath, '# existing\n')
    process.env.GITHUB_STEP_SUMMARY = summaryPath

    const { main } = await stage({ report: greenReport(), coverage: coverageSummary({ files: cleanPerFile() }) })
    await runMain(main)

    const content = readFileSync(summaryPath, 'utf-8')
    expect(content.startsWith('# existing\n')).toBe(true)
    expect(content).toContain('### scripts/ Test Summary')
    expect(content).toContain('| Status | pass |')
  })

  it('emits the error-level record when vitest itself fails tests (failure_kind=tests)', async () => {
    const failing = {
      ...greenReport(4),
      numPassedTests: 2,
      numFailedTests: 2,
    }
    const { main } = await stage({
      report: failing,
      spawn: (_cmd, args) => {
        const jsonArg = args.find((a) => String(a).startsWith('--outputFile.json='))
        writeFileSync(String(jsonArg).slice('--outputFile.json='.length), JSON.stringify(failing))
        return { status: 1 }
      },
    })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record).toMatchObject({
      level: 'error',
      status: 'fail',
      failure_kind: 'tests',
      failed_tests: 2,
      exit_code: 1,
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })

  it('labels a vitest crash (no report written) failure_kind=crash and still exits non-zero', async () => {
    // spawnSync status 1 and the mock writes no report: readReport
    // reads a missing file, the record carries the all-zero fallback,
    // and the crash is distinguishable from a test failure.
    const { main } = await stage({ spawn: () => ({ status: 1 }) })

    await runMain(main)

    const record = summaryRecord(writeSpy)
    expect(record).toMatchObject({
      level: 'error',
      status: 'fail',
      failure_kind: 'crash',
      total_tests: 0,
      exit_code: 1,
    })
    expect(exitSpy).toHaveBeenCalledWith(1)
  })
})

/**
 * Pure helpers for turning a vitest JSON-reporter report into a bounded
 * CI-observability summary.
 *
 * Extracted from `ci-test-summary.mjs` (the CLI entry point that actually
 * spawns vitest) so the summary-building and step-summary-formatting logic
 * can be unit tested directly, without re-running vitest inside vitest.
 * All fields here are bounded counts/durations sourced from vitest's own
 * JSON reporter output (`numTotalTests`, `numPassedTests`, etc.) — never
 * from unbounded user input.
 *
 * The optional `coverage` argument carries the four aggregate percentages
 * from vitest's json-summary reporter (`coverage/coverage-summary.json`,
 * written whenever the coverage collector ran) plus the thresholds from
 * `vitest.config.mjs`, so a run that failed ONLY the global coverage gate
 * — every test passing, the aggregate ratio below a floor — is
 * distinguishable in the record from a run with real test failures or a
 * crashed runner. That ambiguity was the actionable half of the 2026-12-05
 * cause-B incident (four silent push failures at branches 83.97% vs an 84%
 * floor, all 2,467 tests green; runbook "cause B" section): the record said
 * `status: fail, failed_tests: 0, exit_code: 1` with nothing naming the
 * gate, so triage meant opening the raw log.
 */

/**
 * The four metrics vitest.config.mjs sets global thresholds for, in the
 * fixed order the record and step-summary table render them.
 */
export const COVERAGE_METRICS = ['lines', 'statements', 'functions', 'branches'];

/**
 * Picks the aggregate percentage for each thresholded metric out of a
 * json-summary `total` block. Returns a flat `{lines: 85.17, ...}` object
 * of bounded numbers; absent metrics are omitted (the caller treats an
 * empty object as "no coverage data").
 * @param {object|null} totals - the `total` block of
 *   `coverage/coverage-summary.json`, or null/undefined.
 * @returns {Record<string, number>}
 */
export function pickCoverageTotals(totals) {
  const picked = {};
  for (const metric of COVERAGE_METRICS) {
    const pct = totals?.[metric]?.pct;
    if (typeof pct === 'number' && Number.isFinite(pct)) {
      picked[metric] = pct;
    }
  }
  return picked;
}

/**
 * Classifies a coverage block against thresholds: which metrics are below
 * their floor. Bounded strings from a fixed vocabulary ('lines',
 * 'statements', ...) — never free-form log text.
 * @param {Record<string, number>} totals - output of pickCoverageTotals().
 * @param {Record<string, number>} thresholds - `{lines: 85, ...}` floors.
 * @returns {string[]} the metric names below their threshold, in
 *   COVERAGE_METRICS order; empty when every metric passes (or when no
 *   coverage data or thresholds exist — absence is not a failure).
 */
export function belowThresholdMetrics(totals, thresholds) {
  return COVERAGE_METRICS.filter(
    (metric) =>
      typeof thresholds?.[metric] === 'number' &&
      typeof totals?.[metric] === 'number' &&
      totals[metric] < thresholds[metric],
  );
}

/**
 * How far a metric's measured total may sit above its configured
 * threshold before the ratchet is called stale (issue #4123). The floor
 * side has no tolerance by design - a single point below is a real
 * regression - but the ceiling side measures *slack*, not regression:
 * the thresholds exist to catch a regression of a few points, so a
 * slack wider than this tolerance means the gate can no longer catch
 * the regression class it was pinned for.
 */
export const STALE_THRESHOLD_TOLERANCE = 2;

/**
 * Names the metrics whose measured total exceeds their configured
 * threshold by more than STALE_THRESHOLD_TOLERANCE points: the
 * ratchet-has-drifted-upward half of issue #4123. The floor test
 * (belowThresholdMetrics) keeps the ratchet from moving DOWN; this
 * keeps its slack from growing unbounded, which is how the gate went
 * stale twice (thresholds 85/84/86/85 against a measured
 * 93.33/88.79/91.15/94.1 on 2026-12-09 - #3359, #3935, #4123).
 *
 * Enforcement is a ratchet per the #4123 owner ruling: warning-only
 * for one release, then enforced. The warning lands as the
 * `coverage_stale` record field plus a step-summary marker; flipping
 * `ENFORCE_STALE_THRESHOLDS` to true makes enforcedExitCode() fail the
 * run on the same list without touching the detection (issue #4138
 * wired that arm - the flip alone used to change nothing).
 *
 * @param {Record<string, number>} totals - output of pickCoverageTotals().
 * @param {Record<string, number>} thresholds - `{lines: 85, ...}` floors.
 * @param {number} [tolerance=STALE_THRESHOLD_TOLERANCE]
 * @returns {string[]} the metric names whose slack exceeds the
 *   tolerance, in COVERAGE_METRICS order; empty when every metric is
 *   within tolerance (or when no coverage data or thresholds exist).
 */
export function staleThresholdMetrics(
  totals,
  thresholds,
  tolerance = STALE_THRESHOLD_TOLERANCE,
) {
  return COVERAGE_METRICS.filter(
    (metric) =>
      typeof thresholds?.[metric] === 'number' &&
      typeof totals?.[metric] === 'number' &&
      totals[metric] - thresholds[metric] > tolerance,
  );
}

/**
 * Issue #4123's owner ruling: the ceiling check lands warning-only for
 * one release, then enforces. While false, staleThresholdMetrics()
 * output is recorded (coverage_stale) but cannot fail the run; when a
 * maintainer flips this to true, enforcedExitCode() below turns the
 * same list into a non-zero exit (issue #4138: the flip used to be a
 * documented no-op - nothing read this constant to fail anything, so
 * the enforcement arm the runbook describes did not exist).
 */
export const ENFORCE_STALE_THRESHOLDS = false;

/**
 * The enforcement arm of the #4123 ceiling ratchet (issue #4138).
 * `main()` in scripts/ci-test-summary.mjs ends with
 * `process.exit(enforcedExitCode(exitCode, summary))` so that, once
 * ENFORCE_STALE_THRESHOLDS is true, a stale threshold list fails the
 * run the way the doc blocks and the runbook always said it would.
 * Unlike coverage_below (whose failure vitest's own threshold check
 * supplies and this record only classifies), the ceiling has no
 * vitest-native counterpart - the arm lives here, as a pure decision.
 *
 * @param {number} vitestExitCode - the wrapped vitest run's exit code.
 * @param {{coverage_stale?: string[], coverage_stale_enforced?: boolean}} summary
 *   - the run record buildSummary() returned (the stale list rides in
 *     coverage_stale; read via the summary so the record and the exit
 *     can never disagree about what the run observed).
 * @param {boolean} [enforce=ENFORCE_STALE_THRESHOLDS] - injectable seam
 *   for the tests (mirrors staleThresholdMetrics' tolerance default),
 *   so both switch states are pinnable without editing the constant.
 * @returns {number} the process exit code: 1 when a stale list is being
 *   enforced, else vitest's own code (tests failing, the coverage floor,
 *   or a clean run all pass through unchanged).
 */
export function enforcedExitCode(vitestExitCode, summary, enforce = ENFORCE_STALE_THRESHOLDS) {
  if (enforce && Array.isArray(summary?.coverage_stale) && summary.coverage_stale.length > 0) {
    return 1;
  }
  return vitestExitCode;
}

/**
 * Builds the bounded summary record for one test run.
 * @param {object|null} report - parsed vitest JSON reporter output, or
 *   null if the report file could not be read (e.g. vitest crashed before
 *   writing it).
 * @param {number} exitCode - vitest's process exit code.
 * @param {{totals?: Record<string, number>, thresholds?: Record<string, number>}} [coverage]
 *   aggregate coverage percentages (from `coverage-summary.json`'s `total`
 *   block, via pickCoverageTotals) and the config's thresholds. Optional:
 *   local runs without the collector produce no coverage block, and the
 *   record then carries no coverage fields, exactly as before.
 * @returns {{status: 'pass'|'fail', total_tests: number, passed_tests: number,
 *   failed_tests: number, skipped_tests: number, duration_ms: number,
 *   exit_code: number, failure_kind: 'pass'|'tests'|'coverage'|'crash',
 *   coverage_lines?: number, coverage_statements?: number,
 *   coverage_functions?: number, coverage_branches?: number,
 *   coverage_below?: string[], coverage_thresholds?: Record<string, number>}}
 */
export function buildSummary(report, exitCode, coverage) {
  const total = report?.numTotalTests ?? 0;
  const passed = report?.numPassedTests ?? 0;
  const failed = report?.numFailedTests ?? 0;
  const skipped = (report?.numPendingTests ?? 0) + (report?.numTodoTests ?? 0);
  const durationMs = report?.startTime ? Date.now() - report.startTime : 0;
  const status = exitCode === 0 && failed === 0 ? 'pass' : 'fail';

  // Failure-kind discrimination (only meaningful when status is 'fail'):
  //   'tests'    — at least one test failed (numFailedTests > 0)
  //   'coverage' — zero failed tests AND a readable report (the run
  //                completed), so a non-zero exit is the coverage gate
  //                doing its job; coverage_below names which metrics
  //   'crash'    — zero failed tests AND no readable report (vitest died
  //                before writing the JSON reporter output)
  // A 'coverage' classification requires the below-threshold list to be
  // non-empty when coverage data exists; if the gate somehow failed with
  // every metric above its floor, the record says 'crash' rather than
  // mislabeling it, and triage falls back to the raw log.
  let failureKind = 'pass';
  if (status === 'fail') {
    if (failed > 0) {
      failureKind = 'tests';
    } else if (report) {
      failureKind = 'crash';
    } else {
      failureKind = 'crash';
    }
  }

  const summary = {
    status,
    total_tests: total,
    passed_tests: passed,
    failed_tests: failed,
    skipped_tests: skipped,
    duration_ms: Math.max(0, Math.round(durationMs)),
    exit_code: exitCode,
    failure_kind: failureKind,
  };

  if (coverage) {
    const below = belowThresholdMetrics(coverage.totals, coverage.thresholds);
    // The only path where a completed run with zero failed tests exits
    // non-zero is the coverage gate; confirm with the data before
    // labeling, so the label is measured, not assumed.
    if (
      failureKind === 'crash' &&
      exitCode !== 0 &&
      failed === 0 &&
      report &&
      below.length > 0
    ) {
      summary.failure_kind = 'coverage';
    }
    for (const metric of COVERAGE_METRICS) {
      if (typeof coverage.totals?.[metric] === 'number') {
        summary[`coverage_${metric}`] = coverage.totals[metric];
      }
    }
    if (below.length > 0) {
      summary.coverage_below = below;
    }
    if (coverage.thresholds) {
      summary.coverage_thresholds = coverage.thresholds;
    }
    // Issue #4123's ceiling half: the slack between the measured
    // baseline and the configured thresholds, so a gate that can no
    // longer catch a mid-sized regression (the twice-stale 85/84/86/85
    // vs 93/89/91/94 shape) is named in the record instead of waiting
    // for a fresh issue to re-measure it. Warning-only while
    // ENFORCE_STALE_THRESHOLDS is false (the owner's one-release
    // ratchet ruling); the record field and step-summary marker land
    // now so the signal exists before enforcement.
    const stale = staleThresholdMetrics(coverage.totals, coverage.thresholds);
    if (stale.length > 0) {
      summary.coverage_stale = stale;
      summary.coverage_stale_enforced = ENFORCE_STALE_THRESHOLDS;
    }
  }

  return summary;
}

/**
 * Renders a summary record as a `$GITHUB_STEP_SUMMARY`-ready markdown
 * fragment (a bounded, fixed-shape table — no unbounded per-test rows).
 * @param {ReturnType<typeof buildSummary>} summary
 * @returns {string}
 */
export function buildStepSummaryMarkdown(summary) {
  const rows = [
    `| Status | ${summary.status}${summary.failure_kind && summary.failure_kind !== 'pass' ? ` (${summary.failure_kind})` : ''} |`,
    `| Total tests | ${summary.total_tests} |`,
    `| Passed | ${summary.passed_tests} |`,
    `| Failed | ${summary.failed_tests} |`,
    `| Skipped/todo | ${summary.skipped_tests} |`,
    `| Duration (ms) | ${summary.duration_ms} |`,
  ];
  for (const metric of COVERAGE_METRICS) {
    const pct = summary[`coverage_${metric}`];
    if (typeof pct !== 'number') continue;
    const threshold = summary.coverage_thresholds?.[metric];
    const below =
      Array.isArray(summary.coverage_below) && summary.coverage_below.includes(metric);
    const stale =
      Array.isArray(summary.coverage_stale) && summary.coverage_stale.includes(metric);
    rows.push(
      `| Coverage ${metric} | ${pct}%${typeof threshold === 'number' ? ` (floor ${threshold}%)` : ''}${below ? ' — below floor' : ''}${stale ? ` — ratchet stale (measured >${STALE_THRESHOLD_TOLERANCE} points above floor; bump the threshold, issue #4123${summary.coverage_stale_enforced ? '' : '; warning-only until enforcement lands'})` : ''} |`,
    );
  }
  return [
    '### scripts/ Test Summary',
    '',
    '| Field | Value |',
    '|---|---|',
    ...rows,
    '',
  ].join('\n');
}

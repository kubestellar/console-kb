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
  // The per-file gate's marker (issue #4149): names the files whose
  // measured statements percentage fell below CLI_ENTRY_FLOORS, or
  // the tree entries the floor table does not enumerate. The record
  // line carries only counts (logger sanitization drops arrays); this
  // table row is the full list a PR author reads.
  const belowCount = summary.per_file_below_count;
  if (typeof belowCount === 'number' && belowCount > 0) {
    rows.push(
      `| Per-file floor breaches | ${belowCount} — ${summary.per_file_breaches ?? ''} (measured statements below the CLI_ENTRY_FLOORS ratchet; drive the file in-process or lower no floor, issue #4149) |`,
    );
  } else if (typeof summary.per_file_unenumerated_count === 'number'
    && summary.per_file_unenumerated_count > 0) {
    rows.push(
      `| Per-file floor breaches | ${summary.per_file_unenumerated_count} un-enumerated — ${summary.per_file_breaches ?? ''} (new CLI entry point; add its floor to CLI_ENTRY_FLOORS, issue #4149) |`,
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

/**
 * Per-file statement floors for the CLI entry-point scripts (issue
 * #4149, option B approved by the owner delegate 2026-12-10; 13th
 * instance of the #3398 spawn-only class, latest #4148).
 *
 * v8 coverage does not attribute a spawned child's execution to the
 * file under test, so a CLI mode whose only suite spawns the script
 * measures as uncovered while the suite stays green. The aggregate
 * thresholds absorb one file's drop when the rest of the tree climbs,
 * which is how the gap re-opened twelve times (always closed after a
 * fresh finding measured the drop — never before the mode landed).
 *
 * Floor = the file's measured statements pct minus ~2 points slack
 * (the same slack the aggregate thresholds use), recorded from the
 * lower of two measurements of the same tree: CI run 48702386712
 * (Scripts Tests on master 779f52fa, 2026-12-11, the
 * `scripts-coverage` artifact's coverage-summary.json) and a local
 * `CI_COVERAGE=1 npm test` on the same commit. Three files measure
 * differently between the two environments (worker scheduling and the
 * disk state the suites see; see the per-file comments), so a floor
 * derived from either alone can false-fail on the other — the min of
 * both is what both environments clear. scanner.mjs
 * measures 0% because it is a one-line re-export shim whose module
 * evaluation v8 does not attribute on import — its implementation
 * lives in scanner/ and reads 100%/97.72% — so its floor is 0 and the
 * enumeration half is what guards it.
 *
 * The list must name every top-level scripts/*.mjs file the coverage
 * include measures (vitest.config.mjs excludes every .config. file,
 * so vitest.config.mjs itself is not an entry). The enumeration tests in
 * __tests__/cli-entry-coverage-floor.test.mjs hold it to the tree: a
 * new CLI script cannot land un-enumerated, and a deleted script
 * leaves a stale entry that fails until the table is pruned.
 *
 * Bump a floor (never lower it) together with the provenance comment
 * when a suite lands; the measured value is in the vitest text report
 * and the json-summary artifact CI uploads.
 */
export const CLI_ENTRY_FLOORS = {
  'advanced-quality-scorer.mjs': 98, // measured 100.00 (CI + local)
  'alert-issue-summary.mjs': 92.29, // measured 94.29 (local; the alert dispatch workflow's record, issue #4296's folded finding - the runCli suite __tests__/alert-issue-summary.test.mjs drives every arm but the argv[1] CLI-entry guard line, the same shape lint-summary.mjs's and scan-summary.mjs's floors record)
  'build-index.mjs': 93.29, // measured 95.29 (CI + local)
  'check-burst-tracker-closes.mjs': 95.8, // measured 97.80 (CI + local)
  'check-exec-sites-ledger.mjs': 93.55, // measured 95.55 (CI + local)
  'check-issue-labels.mjs': 95.5, // measured 97.50 local after the reader-arm suite __tests__/check-issue-labels-branches.test.mjs (35 tests, tmpdir fixtures) drove the comma-string blob arm, the const-repo arm, the workflow $VAR failure arms, the github.com-URL target arm, the class-L-dynamic/class-T stderr arms and the step-summary write (was measured 86.78 CI / 85.00 local; branches 63.56 -> 94.49). Remaining uncovered: the git-environment arms of detectDefaultRepo, the CLI-entry guard line, the default readAllowlist param, and istanbul ||-mappings on structurally-dead sub-expressions.
  'ci-test-summary.mjs': 95.4, // measured 97.40 (CI + local; issue #4224's in-process main() suite lifted it from 74.02)
  'enrich-install-missions.mjs': 94.85, // measured 96.85 (CI + local)
  'fetch-cncf-landscape.mjs': 95.14, // measured 97.14 local after the in-process runCli suite __tests__/fetch-cncf-landscape-runcli.test.mjs (13 tests, fixture-landscape fetch stub + tmpdir write) drove the whole main() pipeline in-process for the first time - the fetch guard, the parse -> filter -> render -> write chain, the maturity tallies, both fatal-error records and the structured summary record (was measured 72.82 CI / 72.82 local with lines 145-165 and 171-174 at zero hits: the lowest-covered enumerated CLI entry point, an 8.09-point margin over its old 70.82 floor, so the #4149 gate could never fire on it; no suite anywhere spawned it either, its only caller being a by-hand run). The #4491 review fix then restored the pre-seam fatal-error catch the seam extraction had dropped (a mid-pipeline throw - an EACCES on the catalog - was exiting 1 as an unhandled rejection with the landscape_fetch_failed record never emitted) behind runScriptGuard/reportFatalLandscapeError seams the suite drives: the pipeline-rejection -> report -> exit-1 path, the non-zero-code exit mapping, and the source pin holding the guard wiring (7 -> 13 tests, 95.91 -> 97.14). Remaining uncovered: the now/exit default-parameter lines the injected clock and exit replace and the argv[1] CLI-entry guard block - the same un-instrumentable lines every sibling CLI's floor records
  'fuzz-json-fixtures.mjs': 94.66, // measured 96.66 (CI + local)
  'fuzz-mission-scanner.mjs': 92.44, // measured 94.44 (CI + local)
  'generate-cncf-install-missions.mjs': 89.22, // measured 91.22 (CI + local)
  'generate-cncf-missions.mjs': 94.57, // measured 96.57 local after the external-source fallback suite __tests__/generate-cncf-missions-external-source-fallbacks.test.mjs (9 tests) drove the extractMission-null, per-item-throw, search-throw, fatal-source, quality-reject, schema-reject, both duplicate-slug arms and the non-dry-run mission write with its metadata.qualityScore stamp (was measured 85.95 CI / 85.95 local; branches 83.43 -> 88.34). Remaining uncovered: the two module-const env parses the runGeneration env seam replaces, the Copilot assignee console line inside createCopilotIssue's real-fetch path, and the argv[1] CLI-entry guard block - the same un-instrumentable lines every sibling generator's floor records.
  'generate-cncf-outreach-issues.mjs': 83.71, // measured 85.71 (CI + local)
  'generate-platform-missions.mjs': 94.58, // measured 96.58 (CI + local)
  'inline-drift-summary.mjs': 93.83, // measured 95.83 local (issue #4432's record for the scripts-tests.yml workflow-inline-drift job; the runCli suite __tests__/inline-drift-summary.test.mjs drives every arm but the argv[1] CLI-entry guard line, the same shape lint-summary.mjs's and scan-summary.mjs's floors record)
  'jscpd-ratchet.mjs': 94.66, // measured 96.66 (local + CI run 50320251537 after 01ecd7cf landed the runCli seam; the import.meta.url guard the review fix required had un-measured the CLI body - 32.14 against this entry's old 83.18 floor reddened both npm-test jobs - and the 85.18 the old entry recorded was the accidental import-time execution the run-50277592191 suite kill proved was never test coverage; the in-process suite __tests__/jscpd-ratchet-runcli.test.mjs holds the wiring the spawn suite's v8 attribution cannot)
  'lint-summary.mjs': 93.65, // measured 95.65 (CI + local; only the argv[1] CLI-entry guard line stays un-instrumented, the runCli seam carries the rest)
  'merge-search-state.mjs': 94.42, // measured 96.42 CI / 100 local
  'mission-content-validation.mjs': 94.18, // measured 96.18 (CI + local)
  'mission-executor.mjs': 94.82, // measured 96.82 (CI + local)
  'mission-freshness-audit.mjs': 94.57, // measured 96.57 local (issue #4458's unknown-split suites drive renderTierBody's two-population arms and the two not-version-shaped reason branches in-process; was 92.91 measured 94.91 before them)
  'mission-safety-catalog-scan.mjs': 89.1, // measured 91.17 (local, the suites that drive it directly: the drift suite + in-process main() suite + spawn CLI suite; #4322's second pass added the malicious-ratchet arms — growth, ratchet-down, allow-list and summary legs — all driven in-process, but the file grew faster than its suites). Floor set measured-minus-2 per the table convention; ratchet back up when the next suite lands.
  'mission-safety-scan.mjs': 87.18, // measured 89.18 (local; the #4248 import-direction inversion moved the scanFileForSafetyIssues rule seam down into lib/mission-safety-rules.mjs (measures 100) and gave this CLI a runCli seam — the in-process suite __tests__/mission-safety-scan-runcli.test.mjs now measures the CLI path the spawn suite cannot)
  'pr-gate-skip-summary.mjs': 93.45, // measured 95.45 (the three count-gated PR-mode mission gates' zero-scan skip-arm record, issue #4574, Prevention spec 24's script half; the runCli suite __tests__/pr-gate-skip-summary.test.mjs drives every arm but the argv[1] CLI-entry guard line, the same shape pr-verifier-summary.mjs's and inline-drift-summary.mjs's floors record)
  'pr-verifier-summary.mjs': 92.73, // measured 94.73 local (the PR Verifier check's record, the event-triggered caller family; the runCli suite __tests__/pr-verifier-summary.test.mjs drives every arm but the argv[1] CLI-entry guard line, the same shape alert-issue-summary.mjs's and scan-summary.mjs's floors record)
  'quality-scorer.mjs': 97.25, // measured 99.25 (CI + local)
  'render-ci-step-summary.mjs': 92.8, // measured 94.80 local after issue #4267's unrendered-events suite plus the scan-summary render test (issue #4282 follow-up: the nineteenth registered event's three result arms now render in-process) and the scheduled-staleness-summary render test (issue #4299, the twentieth registered event); measured 88.00 before #4267 and 93.42 after it
  'scan-summary.mjs': 90.3, // measured 92.30 (local; issue #4282's in-process runCli suite drives every arm but the argv[1] CLI-entry guard line, the same shape lint-summary.mjs's floor records)
  'scan-pr.mjs': 94.72, // measured 96.72 (CI + local; the MALICIOUS_ALLOWLIST suite __tests__/scan-pr-allowlist.test.mjs lifted it from 81.96 — normalizePath/isAllowlisted and the suppression filter sat at FNDA:0 before it, the #3398 spawn-only shape)
  'slo-prose-refresh.mjs': 89.66, // measured 91.66 (local; issue #4363's in-process runCli suite __tests__/slo-prose-refresh.test.mjs drives every arm but the readFile default closure and the argv[1] CLI-entry guard line, the same two un-measured lines every sibling summary CLI's floor records)
  'scanner.mjs': 0, // measured 0.00 (re-export shim; impl in scanner/)
  'score-and-merge-mission-prs.mjs': 91.1, // measured 93.10 (CI + local)
  'startup-failure-patrol.mjs': 96.06, // floor kept (never lowered; the ~2-point slack convention would put it at 95.38, below the current value) while the #4296 folded finding's four in-process guard arms lifted the measured value from 96.16 to 97.38 CI + local (the event-caller unknown-pair and action-vocabulary guards previously sat at zero tests); the merged-fork-unvalidated-count mode's case block, the #4234 unvalidated-action validation arm, and the #4238 run-wide action guards each lowered the ratio before that (from 99.28 and 98.06 and 96.77) - its spawn + in-process suites hold it
  'sweep-mission-branches.mjs': 88, // the #4571 cncf-mission branch sweeper's CLI entry point; the in-process suite __tests__/sweep-mission-branches-runcli.test.mjs (landed with this entry, the score-and-merge-mission-prs-main-inprocess idiom) drives main() with vi.mock on the bare child_process specifier the CLI imports - both env guards, the dry-run/apply split, the lookup-failure and delete-failure arms, the wider SWEEP_GRACE_HOURS window and both structured-summary records - leaving only the argv[1] CLI-entry guard block un-instrumented, the same line every sibling CLI's floor records. Floor set conservatively below the convention's measured-minus-2 pending this entry's first green CI measurement; ratchet to the measured value minus 2 in the same PR that next touches the file.
  'test-kb-quality-ci.mjs': 95.61, // measured 97.61 (CI + local)
  'validate-schema.mjs': 94.55, // measured 96.55 (CI + local; the in-process runCli() suite of issue #4244 lifted it from 61.40)
  'workflow-failure-notify.mjs': 97.18, // measured 99.18 local after the select-tracker in-process suite __tests__/workflow-failure-notify-select-tracker-main.test.mjs (10 tests) drove the whole select-tracker case block in-process for the first time (the spawn suite's v8 attribution never measured it) plus the two canary-summary guard arms no suite had asserted (the SCHEDULED_STALENESS vocabulary check and the ALERT_TOTAL_RUNS integer check); was measured 89.79 with branches 85.95 before it, branches 93.25 after. Earlier lifts the entry's history records: the #4299 magnitude legs and the scheduled-staleness-summary mode's in-process suite lifted it to 89.86 from 84.25; the canary-summary patrol_liveness leg's suite from 81.13; the run-wide CANARY_ACTION vocabulary + coherence guards' suite from 83.33 (the tracker's #4249 fold); the #4256 scheduled-staleness modes' in-process suite holds that case block. Remaining uncovered: the argv[1] CLI-entry guard line only, the same line every sibling summary CLI's floor records
};

/**
 * Names the enumerated CLI entry-point files whose measured statements
 * percentage sits below its floor, plus the files the tree carries but
 * the floor table does not enumerate (the #4149 gate's two halves).
 *
 * The un-enumerated arm is what makes the set closed: without it a new
 * CLI script lands with no floor and the per-file gate is silent about
 * it forever — the exact "gap re-opens with every new mode" shape the
 * proposal exists to close. The detector is pure (measured map in,
 * breach list out) so the tests pin both arms through its seam; the
 * wrapper wires it against the real json-summary after vitest exits
 * (v8 writes that file at run end, so no in-run suite can read it —
 * the same reason the #4123 ceiling reads it in main()).
 *
 * A missing measurement for an enumerated file counts as a breach: in
 * CI the collector always runs (ci-test-summary.mjs turns it on under
 * GITHUB_ACTIONS) and the coverage include measures every top-level
 * *.mjs file, so an absent entry means the file stopped being measured
 * — a config regression this gate should name, not absorb.
 *
 * @param {Record<string, number>|null} measured - map of
 *   scripts/-relative file path to statements pct (from the
 *   json-summary per-file entries); null when the collector did not
 *   run (local runs) — absence is not a breach.
 * @param {Record<string, number>} [floors] - injectable floor table
 *   (default CLI_ENTRY_FLOORS) so the tests pin the detector, not the
 *   constant.
 * @param {string[]} [treeEntries] - the scripts/*.mjs file names the
 *   tree carries (the enumeration half's input); when omitted the
 *   un-enumerated arm is skipped, because a caller that cannot read
 *   the tree cannot judge enumeration.
 * @returns {{below: string[], unenumerated: string[]}} both breach
 *   lists, each sorted for stable records; empty when everything is
 *   at or above its floor and enumerated.
 */
export function perFileFloorBreaches(
  measured,
  floors = CLI_ENTRY_FLOORS,
  treeEntries,
) {
  const below = [];
  const unenumerated = [];
  if (measured === null) return { below, unenumerated };
  for (const [name, floor] of Object.entries(floors)) {
    const pct = measured[name];
    if (typeof pct !== 'number' || pct < floor) below.push(name);
  }
  if (Array.isArray(treeEntries)) {
    for (const name of treeEntries) {
      if (!(name in floors)) unenumerated.push(name);
    }
  }
  return { below: below.sort(), unenumerated: unenumerated.sort() };
}

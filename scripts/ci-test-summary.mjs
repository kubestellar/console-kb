#!/usr/bin/env node
/**
 * Runs `vitest run` and, in addition to normal console output, writes a
 * bounded, machine-readable summary of the run to `$GITHUB_STEP_SUMMARY`
 * (when present) plus a single `scripts-test-summary` event line via
 * `lib/logger.mjs`'s `summary()` helper on stdout.
 *
 * This exists so that `scripts-tests.yml` and `fuzz.yml`'s `npm test` step
 * (both of which just run `vitest run` today via this package's "test"
 * script) gain a structured, leveled CI-observability record without
 * editing any file under `.github/workflows/` — this repo's GitHub App
 * installation lacks the `workflows` permission needed to do that (see
 * issue #3319). Because `GITHUB_STEP_SUMMARY` is an environment variable
 * GitHub Actions sets for every step in a job, a script invoked by an
 * unchanged `run: npm test` step can still write to it directly.
 *
 * No exporter, metrics backend, or external data flow: stdout/step-summary
 * only, and every field is a bounded count/duration from vitest's own JSON
 * reporter output (see `lib/ci-test-summary.mjs`).
 *
 * When the coverage collector ran (coverageEnabled), the record also
 * carries the four aggregate percentages from the json-summary reporter
 * and the thresholds from `vitest.config.mjs`, and a run that failed only
 * the coverage gate is labeled `failure_kind: "coverage"` with the
 * below-floor metrics named in `coverage_below` — the cause-B triage
 * signal from runbooks/incident-response-scheduled-workflow-failure.md
 * (2026-12-05: four silent push failures at branches 83.97% vs the 84%
 * floor, all tests green, previously distinguishable only by opening the
 * raw log).
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, appendFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createLogger } from './lib/logger.mjs';
import {
  buildSummary,
  buildStepSummaryMarkdown,
  enforcedExitCode,
  pickCoverageTotals,
} from './lib/ci-test-summary.mjs';

const log = createLogger('ci-test-summary');
const REPORT_PATH = join(tmpdir(), `vitest-report-${randomUUID()}.json`);

// coverageEnabled decides whether the wrapped vitest run should also
// emit v8 coverage. We turn it on automatically under GitHub Actions
// so the CI job actually enforces vitest.config.mjs's coverage
// thresholds (61/61/65/66) and produces lcov + json-summary artifacts
// that a follow-up workflow edit can upload — without slowing down
// day-to-day local `npm test` runs. #3287 tracks the workflow-side
// artifact upload half; the config + wiring halves land here.
//
// Override via CI_COVERAGE=1 (force on) or CI_COVERAGE=0 (force off)
// so a maintainer can bisect a suspected coverage-collector-only
// failure without needing a local env inspection.
export function coverageEnabled(env = process.env) {
  const override = env.CI_COVERAGE;
  if (override === '1' || override === 'true') return true;
  if (override === '0' || override === 'false') return false;
  return env.GITHUB_ACTIONS === 'true';
}

// Exported for unit testing (see __tests__/ci-test-summary-helpers.test.mjs).
// Kept as a pure function of env so the --coverage decision is testable
// without spawning a child process. Mirrors the seam pattern used by
// runValidation() in scripts/validate-schema.mjs.
export function buildVitestArgs(reportPath = REPORT_PATH, env = process.env) {
  const args = [
    join('node_modules', 'vitest', 'vitest.mjs'),
    'run',
    '--reporter=default',
    '--reporter=json',
    `--outputFile.json=${reportPath}`,
  ];
  if (coverageEnabled(env)) {
    // vitest.config.mjs already configures the v8 provider, reporters
    // (text + lcov + json-summary), include/exclude, and thresholds.
    // A bare --coverage flips the collector on with that config.
    args.push('--coverage');
  }
  return args;
}

function runVitest() {
  const result = spawnSync(
    process.execPath,
    buildVitestArgs(),
    { stdio: 'inherit', env: process.env },
  );
  return result.status ?? 1;
}

// Exported for unit testing. Reads and best-effort deletes the report
// file; returns null when the file is missing or contains invalid JSON.
export function readReport(reportPath = REPORT_PATH) {
  try {
    return JSON.parse(readFileSync(reportPath, 'utf-8'));
  } catch {
    return null;
  } finally {
    try {
      unlinkSync(reportPath);
    } catch {
      // best-effort cleanup; missing file is fine
    }
  }
}

// Exported for unit testing. No-op when GITHUB_STEP_SUMMARY is unset,
// otherwise appends the rendered markdown block to that file.
export function writeStepSummary(summary, env = process.env) {
  const summaryPath = env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;
  appendFileSync(summaryPath, buildStepSummaryMarkdown(summary));
}

// The coverage collector's json-summary output path, relative to scripts/
// (the working directory both npm-test invocations use). Written by vitest
// whenever --coverage ran; absent otherwise.
const COVERAGE_SUMMARY_PATH = join('coverage', 'coverage-summary.json');

/**
 * Reads the aggregate coverage percentages from the json-summary report.
 * Exported for unit testing. Returns null when the file is missing (the
 * collector did not run) or unreadable/malformed — absence is a normal
 * state (local runs), not an error, and the record simply carries no
 * coverage fields, exactly as before this existed.
 * @returns {Record<string, number>|null}
 */
export function readCoverageTotals(
  summaryPath = COVERAGE_SUMMARY_PATH,
  readFile = readFileSync,
) {
  try {
    const parsed = JSON.parse(readFile(summaryPath, 'utf-8'));
    return pickCoverageTotals(parsed?.total);
  } catch {
    return null;
  }
}

/**
 * Reads the global coverage thresholds out of `vitest.config.mjs` by
 * importing the config module (the same file vitest itself loads, so the
 * record can never disagree with the gate that actually failed — a
 * hand-copied duplicate could). Returns null when the import fails or the
 * shape is unexpected, in which case the record omits thresholds and the
 * below-floor list rather than guessing.
 * @param {string} [configPath] - overridable for unit testing.
 * @returns {Record<string, number>|null}
 */
export async function readCoverageThresholds(
  configPath = new URL('./vitest.config.mjs', import.meta.url).href,
) {
  try {
    const mod = await import(configPath);
    const thresholds = mod?.default?.test?.coverage?.thresholds;
    if (!thresholds || typeof thresholds !== 'object') return null;
    return pickThresholdNumbers(thresholds);
  } catch {
    return null;
  }
}

// Keeps only finite-number threshold entries (the config's values are
// plain numbers; anything else is a config change this record should
// surface as "no thresholds" rather than crash on).
function pickThresholdNumbers(thresholds) {
  const picked = {};
  for (const [metric, value] of Object.entries(thresholds)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      picked[metric] = value;
    }
  }
  return picked;
}

async function main() {
  const exitCode = runVitest();
  const report = readReport();

  // Coverage data only exists when the collector ran (coverageEnabled);
  // readCoverageTotals returns null otherwise, and buildSummary then
  // emits exactly the pre-coverage record shape.
  const coverageTotals = readCoverageTotals();
  const coverage =
    coverageTotals === null ? undefined : {
      totals: coverageTotals,
      thresholds: await readCoverageThresholds(),
    };
  const summary = buildSummary(report, exitCode, coverage);

  writeStepSummary(summary);
  log.summary('scripts-test-summary', {
    level: summary.status === 'pass' ? 'info' : 'error',
    ...summary,
  });

  // The #4123 ceiling ratchet's enforcement arm (#4138): vitest's own
  // exit code passes through unchanged while the ratchet is
  // warning-only; once ENFORCE_STALE_THRESHOLDS flips to true, a stale
  // threshold list fails the run here (the summary record and the
  // step-summary marker above already name which metrics and the bump
  // to make). Read through the summary so the record and the exit can
  // never disagree about what the run observed.
  process.exit(enforcedExitCode(exitCode, summary));
}

// When invoked as a script (node ci-test-summary.mjs), run main().
// Skip main() on import so unit tests can exercise coverageEnabled
// without kicking off vitest.
if (import.meta.url === `file://${process.argv[1]}`) {
  await main();
}

import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

import config from '../vitest.config.mjs';
import {
  buildSummary,
  buildStepSummaryMarkdown,
  staleThresholdMetrics,
  enforcedExitCode,
  STALE_THRESHOLD_TOLERANCE,
  ENFORCE_STALE_THRESHOLDS,
  COVERAGE_METRICS,
} from '../lib/ci-test-summary.mjs';
import { readCoverageTotals } from '../ci-test-summary.mjs';

/**
 * The ceiling half of the coverage ratchet (issue #4123).
 *
 * The floor half (coverage-thresholds-floor.test.mjs) keeps
 * `vitest.config.mjs`'s thresholds from moving DOWN; nothing kept their
 * slack from growing unbounded, so the gate went stale twice on the
 * same mechanical reason: thresholds pinned by hand to an old baseline,
 * coverage climbing as tests landed, and the drift noticed only when a
 * fresh issue re-measured it (#3359: 40 vs 61/65/66; #3935: 83/82/85/83
 * vs ~86; #4123: 85/84/86/85 vs 93.33/88.79/91.15/94.1, a 4-to-8-point
 * slack in which a mid-sized suite deletion could land green).
 *
 * staleThresholdMetrics() names any metric whose measured total exceeds
 * its threshold by more than STALE_THRESHOLD_TOLERANCE points, and
 * buildSummary() carries the list in the run record as `coverage_stale`.
 * Per the #4123 owner ruling the check lands as a ratchet:
 * warning-only for one release (ENFORCE_STALE_THRESHOLDS === false, the
 * record and step-summary marker exist but cannot fail a run), then
 * enforced by flipping that one constant. The enforcement arm itself is
 * enforcedExitCode() (issue #4138): the flip used to be a documented
 * no-op - the constant had no consumer outside the record field and
 * main() exited vitest's own code unconditionally - so these tests pin
 * the arm's behavior directly, injected through its seam, rather than
 * trusting the flip to work.
 */

const scratchDirs = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'coverage-ceiling-'));
  scratchDirs.push(dir);
  return dir;
}
afterEach(() => {
  while (scratchDirs.length) {
    const dir = scratchDirs.pop();
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // best-effort
    }
  }
});

// The exact #4123 finding: measured baseline vs the stale thresholds.
const MEASURED_2026_12_09 = {
  statements: 93.33,
  branches: 88.79,
  functions: 91.15,
  lines: 94.1,
};

// The 2026-12-22 re-baseline the staleness ratchet itself named (the
// `coverage_stale` warning fired on every green Scripts Tests run from
// the 2026-12-09 re-baseline until this bump; measured on origin/master
// 5910e79, run 51113793119). The baseline the live config's thresholds
// track: the within-tolerance and clean-ratchet tests below compare the
// same pair CI compares on every run, so they move with every future
// re-baseline the way the re-baseline contract does.
const MEASURED_2026_12_22 = {
  statements: 95.46,
  branches: 90.82,
  functions: 95.01,
  lines: 96.34,
};

// The 2026-12-30 re-baseline, the third #4123 ratchet action (issue
// #4539): the staleness warning fired on every green Scripts Tests
// run since the 2026-12-22 re-baseline - 48 test commits landed under
// scripts/__tests__/ in between, and the baseline climbed with them.
// Measured on origin/master 4cc3fd53, Scripts Tests run 52789045175
// (job 163397189358, record line from the job log).
const MEASURED_2026_12_30 = {
  statements: 97.01,
  branches: 92.05,
  functions: 95.75,
  lines: 97.9,
};
const STALE_THRESHOLDS = { lines: 85, statements: 85, functions: 86, branches: 84 };

// The re-baselined thresholds this PR pins (config comment: measured
// minus ~2 points, rounded down so the tolerance test below holds).
const REBASELINED = config.test.coverage.thresholds;

const GREEN_REPORT = {
  numTotalTests: 10,
  numPassedTests: 10,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  startTime: Date.now(),
};

describe('staleThresholdMetrics — the ceiling detector', () => {
  it('names every metric whose slack exceeds the tolerance (the #4123 finding)', () => {
    // 93.33-85=8.33, 88.79-84=4.79, 91.15-86=5.15, 94.1-85=9.1 — all
    // four exceed the 2-point tolerance, which is why the gate could
    // not catch a mid-sized regression.
    expect(staleThresholdMetrics(MEASURED_2026_12_09, STALE_THRESHOLDS)).toEqual([
      'lines',
      'statements',
      'functions',
      'branches',
    ]);
  });

  it('returns empty when every metric is within the tolerance', () => {
    const within = { lines: 86, statements: 86, functions: 87, branches: 85 };
    expect(staleThresholdMetrics(within, STALE_THRESHOLDS)).toEqual([]);
  });

  it('treats a slack of exactly the tolerance as not stale', () => {
    // 87 - 85 = 2, not > 2: the tolerance is the allowed slack, and a
    // boundary value must not fire (the same boundary discipline
    // belowThresholdMetrics follows with `<`).
    expect(staleThresholdMetrics({ lines: 87 }, { lines: 85 })).toEqual([]);
    expect(staleThresholdMetrics({ lines: 87.01 }, { lines: 85 })).toEqual(['lines']);
  });

  it('treats missing thresholds or missing data as not stale (absence is not drift)', () => {
    expect(staleThresholdMetrics(MEASURED_2026_12_09, undefined)).toEqual([]);
    expect(staleThresholdMetrics({}, STALE_THRESHOLDS)).toEqual([]);
    expect(staleThresholdMetrics(undefined, undefined)).toEqual([]);
  });

  it('honors an injectable tolerance (the seam the enforcement flip reuses)', () => {
    // slack 3 (88 - 85): stale only when the tolerance is tighter than 3
    expect(staleThresholdMetrics({ lines: 88 }, { lines: 85 }, 2)).toEqual(['lines']);
    expect(staleThresholdMetrics({ lines: 88 }, { lines: 85 }, 3)).toEqual([]);
    expect(staleThresholdMetrics({ lines: 88 }, { lines: 85 }, 10)).toEqual([]);
  });

  it('names metrics in COVERAGE_METRICS order regardless of object key order', () => {
    const stale = staleThresholdMetrics(
      { branches: 95, lines: 95, functions: 95, statements: 95 },
      { lines: 85, statements: 85, functions: 86, branches: 84 },
    );
    expect(stale).toEqual(COVERAGE_METRICS);
  });
});

describe('buildSummary — the coverage_stale record field', () => {
  it('carries the stale list on a green run (the warning-only ratchet state)', () => {
    const summary = buildSummary(GREEN_REPORT, 0, {
      totals: MEASURED_2026_12_09,
      thresholds: STALE_THRESHOLDS,
    });
    expect(summary.status).toBe('pass');
    expect(summary.failure_kind).toBe('pass');
    expect(summary.coverage_stale).toEqual([
      'lines',
      'statements',
      'functions',
      'branches',
    ]);
    // The owner ruling: warning-only for one release. The flag records
    // which state the run observed, so a maintainer reading old records
    // can tell a pre-enforcement warning from a post-enforcement one.
    expect(summary.coverage_stale_enforced).toBe(ENFORCE_STALE_THRESHOLDS);
  });

  it('carries coverage_stale alongside coverage_below when both apply', () => {
    // One metric below floor, another far above: both facts are real
    // and both belong in the record.
    const mixed = { lines: 84, statements: 93.33, functions: 91.15, branches: 88.79 };
    const summary = buildSummary(GREEN_REPORT, 1, {
      totals: mixed,
      thresholds: STALE_THRESHOLDS,
    });
    expect(summary.coverage_below).toEqual(['lines']);
    expect(summary.coverage_stale).toEqual(['statements', 'functions', 'branches']);
  });

  it('omits coverage_stale entirely when no metric is stale', () => {
    const summary = buildSummary(GREEN_REPORT, 0, {
      totals: MEASURED_2026_12_22,
      thresholds: REBASELINED,
    });
    expect(summary.coverage_stale).toBeUndefined();
    expect(summary.coverage_stale_enforced).toBeUndefined();
  });

  it('omits coverage_stale when coverage data is absent (local runs)', () => {
    const summary = buildSummary(GREEN_REPORT, 0);
    expect(summary.coverage_stale).toBeUndefined();
  });
});

describe('buildStepSummaryMarkdown — the stale marker a maintainer reads', () => {
  it('renders the ratchet-stale marker with the bump instruction', () => {
    const summary = buildSummary(GREEN_REPORT, 0, {
      totals: MEASURED_2026_12_09,
      thresholds: STALE_THRESHOLDS,
    });
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).toContain(
      '| Coverage branches | 88.79% (floor 84%) — ratchet stale (measured >2 points above floor; bump the threshold, issue #4123',
    );
    expect(markdown).toContain('warning-only until enforcement lands');
  });

  it('renders no stale marker when the ratchet is within tolerance', () => {
    const summary = buildSummary(GREEN_REPORT, 0, {
      totals: MEASURED_2026_12_22,
      thresholds: REBASELINED,
    });
    expect(buildStepSummaryMarkdown(summary)).not.toContain('ratchet stale');
  });
});

describe('enforcedExitCode — the enforcement arm the flip activates (issue #4138)', () => {
  // The #4138 finding: ENFORCE_STALE_THRESHOLDS had no consumer outside
  // the record field, and main() exited vitest's own code unconditionally,
  // so the ruling's "then enforce" step was a documented no-op. The arm
  // is enforcedExitCode(); these tests pin both switch states through the
  // injectable seam so the flip's effect is verified, not assumed.
  const staleSummary = buildSummary(GREEN_REPORT, 0, {
    totals: MEASURED_2026_12_09,
    thresholds: STALE_THRESHOLDS,
  });
  const cleanSummary = buildSummary(GREEN_REPORT, 0, {
    totals: MEASURED_2026_12_22,
    thresholds: REBASELINED,
  });

  it('a stale list under enforcement fails the run (exit 1) even when vitest passed', () => {
    expect(enforcedExitCode(0, staleSummary, true)).toBe(1);
  });

  it('a stale list under enforcement fails the run even when vitest already failed', () => {
    // Exit 1 either way, but for the record's own reason: the arm must
    // not mask a vitest failure with a different non-zero code.
    expect(enforcedExitCode(1, staleSummary, true)).toBe(1);
  });

  it('the warning-only state (the current constant) passes vitest\'s exit code through', () => {
    expect(enforcedExitCode(0, staleSummary, false)).toBe(0);
    expect(enforcedExitCode(1, staleSummary, false)).toBe(1);
  });

  it('a clean ratchet passes vitest\'s exit code through under both states', () => {
    expect(enforcedExitCode(0, cleanSummary, true)).toBe(0);
    expect(enforcedExitCode(1, cleanSummary, true)).toBe(1);
  });

  it('the default argument is ENFORCE_STALE_THRESHOLDS (warning-only today)', () => {
    // The default-parameter seam mirrors staleThresholdMetrics'
    // tolerance: the constant is the default, so the shipped state is
    // what an un-injected call observes.
    expect(enforcedExitCode(0, staleSummary)).toBe(ENFORCE_STALE_THRESHOLDS ? 1 : 0);
  });

  it('a summary without coverage data passes through (local runs, collector off)', () => {
    // buildSummary omits coverage_stale entirely when no coverage data
    // exists; absence is not drift (the same rule the detector follows).
    const noCoverage = buildSummary(GREEN_REPORT, 0);
    expect(enforcedExitCode(0, noCoverage, true)).toBe(0);
  });
});

describe('the 2026-12-22 re-baseline (issue #4123, second ratchet action)', () => {
  it('pins the config thresholds to the measured baseline minus the tolerance', () => {
    // The re-baseline contract: every threshold sits at or above the
    // floor test's pins AND within STALE_THRESHOLD_TOLERANCE of the
    // measured baseline, so the very next CI run cannot report the
    // re-baselined config as stale. If a future maintainer bumps the
    // thresholds, this test moves with them (it reads the config, the
    // same discipline readCoverageThresholds follows).
    expect(REBASELINED.lines).toBeGreaterThanOrEqual(95);
    expect(REBASELINED.statements).toBeGreaterThanOrEqual(94);
    expect(REBASELINED.functions).toBeGreaterThanOrEqual(94);
    expect(REBASELINED.branches).toBeGreaterThanOrEqual(89);
    for (const metric of COVERAGE_METRICS) {
      const slack = MEASURED_2026_12_22[metric] - REBASELINED[metric];
      expect(slack).toBeLessThanOrEqual(STALE_THRESHOLD_TOLERANCE);
      expect(slack).toBeGreaterThanOrEqual(0);
    }
  });

  it('the measured 2026-12-22 baseline does not read as stale against the re-baselined config', () => {
    expect(staleThresholdMetrics(MEASURED_2026_12_22, REBASELINED)).toEqual([]);
  });
});

describe('the 2026-12-30 re-baseline (issue #4539, third #4123 ratchet action)', () => {
  it('pins the config thresholds to the measured baseline minus the tolerance', () => {
    // Same re-baseline contract as 2026-12-22: every threshold sits at
    // or above the floor test's pins AND within
    // STALE_THRESHOLD_TOLERANCE of the measured baseline, so the very
    // next CI run cannot report the re-baselined config as stale. The
    // detector fires when measured - threshold EXCEEDS the tolerance
    // (strict >), so the 2026-12-30 floors sit at 1.9/1.01/1.75/1.05
    // under the measured 97.9/97.01/95.75/92.05 - all inside.
    expect(REBASELINED.lines).toBeGreaterThanOrEqual(96);
    expect(REBASELINED.statements).toBeGreaterThanOrEqual(96);
    expect(REBASELINED.functions).toBeGreaterThanOrEqual(94);
    expect(REBASELINED.branches).toBeGreaterThanOrEqual(91);
    for (const metric of COVERAGE_METRICS) {
      const slack = MEASURED_2026_12_30[metric] - REBASELINED[metric];
      expect(slack).toBeLessThanOrEqual(STALE_THRESHOLD_TOLERANCE);
      expect(slack).toBeGreaterThanOrEqual(0);
    }
  });

  it('the measured 2026-12-30 baseline does not read as stale against the re-baselined config', () => {
    // The point of the re-baseline: the green-run record stops
    // carrying coverage_stale. This is the exact pair CI compares on
    // every run (scripts-test-summary reads the same config).
    expect(staleThresholdMetrics(MEASURED_2026_12_30, REBASELINED)).toEqual([]);
  });
});

describe('readCoverageTotals feeds the ceiling check (the existing reader, unchanged)', () => {
  it('reads the same json-summary shape the detector consumes', () => {
    const dir = scratch();
    const path = join(dir, 'coverage-summary.json');
    writeFileSync(
      path,
      JSON.stringify({
        total: {
          lines: { pct: 94.1 },
          statements: { pct: 93.33 },
          functions: { pct: 91.15 },
          branches: { pct: 88.79 },
        },
      }),
    );
    const totals = readCoverageTotals(path);
    expect(staleThresholdMetrics(totals, STALE_THRESHOLDS)).toEqual(COVERAGE_METRICS);
  });
});

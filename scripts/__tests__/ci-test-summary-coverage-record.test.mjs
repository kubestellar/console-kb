import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  buildSummary,
  buildStepSummaryMarkdown,
  pickCoverageTotals,
  belowThresholdMetrics,
  COVERAGE_METRICS,
} from '../lib/ci-test-summary.mjs';
import {
  readCoverageTotals,
  readCoverageThresholds,
} from '../ci-test-summary.mjs';

/**
 * Coverage of the coverage-record half of `scripts-test-summary` — the
 * cause-B signal from runbooks/incident-response-scheduled-workflow-failure.md.
 *
 * On 2026-12-05 four push runs of `Fuzzing`/`Scripts Tests` failed with
 * every test passing (2,467 green + 1 expected fail) at branches 83.97%
 * vs the 84% floor, and the record emitted
 * `status: fail, failed_tests: 0, exit_code: 1` with nothing naming the
 * gate. These tests pin the fix: the record must name the failure kind,
 * the aggregate percentages, the thresholds, and the below-floor metrics.
 */

// The thresholds of the 2026-12-05 cause-B incident (the config's floors
// at the time). Kept as the historical fixture so the cause-B shape below
// reproduces exactly what the record saw that day; the config's CURRENT
// floors are read dynamically in the readCoverageThresholds describe
// block at the bottom (issue #4123 re-baselined them to 93/92/90/87).
const THRESHOLDS = { lines: 85, statements: 85, functions: 86, branches: 84 };

// The exact shape of the 2026-12-05 04:22Z failing run's inputs (job
// 145542841468 log): all tests pass, vitest exits 1 at the gate.
const CAUSE_B_REPORT = {
  numTotalTests: 2468,
  numPassedTests: 2468,
  numFailedTests: 0,
  numPendingTests: 0,
  numTodoTests: 0,
  startTime: Date.now(),
};
const CAUSE_B_TOTALS = {
  lines: 85.17,
  statements: 85.17,
  functions: 86.27,
  branches: 83.97,
};

const scratchDirs = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-test-summary-coverage-'));
  scratchDirs.push(dir);
  return dir;
}

import { afterEach } from 'vitest';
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

describe('pickCoverageTotals', () => {
  it('picks the four thresholded metrics out of a json-summary total block', () => {
    const totals = {
      lines: { pct: 86.72 },
      statements: { pct: 86.71 },
      functions: { pct: 87.89 },
      branches: { pct: 85.39 },
      branchesTrue: { pct: 100 },
    };
    expect(pickCoverageTotals(totals)).toEqual({
      lines: 86.72,
      statements: 86.71,
      functions: 87.89,
      branches: 85.39,
    });
  });

  it('omits absent or non-finite metrics rather than inventing zeros', () => {
    expect(pickCoverageTotals({ lines: { pct: 90 } })).toEqual({ lines: 90 });
    expect(pickCoverageTotals({ lines: { pct: 'n/a' } })).toEqual({});
    expect(pickCoverageTotals(null)).toEqual({});
    expect(pickCoverageTotals(undefined)).toEqual({});
  });
});

describe('belowThresholdMetrics', () => {
  it('names exactly the below-floor metrics in COVERAGE_METRICS order', () => {
    expect(belowThresholdMetrics(CAUSE_B_TOTALS, THRESHOLDS)).toEqual(['branches']);
  });

  it('returns empty when every metric passes', () => {
    const allPass = { lines: 90, statements: 90, functions: 90, branches: 90 };
    expect(belowThresholdMetrics(allPass, THRESHOLDS)).toEqual([]);
  });

  it('treats missing thresholds or missing data as no failure', () => {
    expect(belowThresholdMetrics(CAUSE_B_TOTALS, undefined)).toEqual([]);
    expect(belowThresholdMetrics({}, THRESHOLDS)).toEqual([]);
    expect(belowThresholdMetrics(undefined, undefined)).toEqual([]);
  });
});

describe('buildSummary failure-kind discrimination', () => {
  it('labels the cause-B shape failure_kind=coverage with the below-floor metrics', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 1, {
      totals: CAUSE_B_TOTALS,
      thresholds: THRESHOLDS,
    });
    expect(summary.status).toBe('fail');
    expect(summary.failed_tests).toBe(0);
    expect(summary.failure_kind).toBe('coverage');
    expect(summary.coverage_below).toEqual(['branches']);
    expect(summary.coverage_branches).toBe(83.97);
    expect(summary.coverage_thresholds).toEqual(THRESHOLDS);
  });

  it('keeps failure_kind=tests when tests actually failed', () => {
    const report = {
      numTotalTests: 5,
      numPassedTests: 4,
      numFailedTests: 1,
      numPendingTests: 0,
      numTodoTests: 0,
      startTime: Date.now(),
    };
    const summary = buildSummary(report, 1, {
      totals: CAUSE_B_TOTALS,
      thresholds: THRESHOLDS,
    });
    expect(summary.failure_kind).toBe('tests');
    // coverage_below still reports the ratio facts even on a test-fail run
    expect(summary.coverage_below).toEqual(['branches']);
  });

  it('labels a no-report non-zero exit failure_kind=crash (vitest died before writing the report)', () => {
    const summary = buildSummary(null, 1, {
      totals: CAUSE_B_TOTALS,
      thresholds: THRESHOLDS,
    });
    expect(summary.failure_kind).toBe('crash');
    expect(summary.coverage_below).toEqual(['branches']);
  });

  it('does not assume coverage when the gate failed but every metric passes its floor', () => {
    // A non-zero exit, all tests green, a readable report, and no
    // below-floor metric: something else failed. The record must say
    // crash, not coverage, so triage opens the log instead of trusting
    // a wrong label.
    const allPass = { lines: 90, statements: 90, functions: 90, branches: 90 };
    const summary = buildSummary(CAUSE_B_REPORT, 1, {
      totals: allPass,
      thresholds: THRESHOLDS,
    });
    expect(summary.failure_kind).toBe('crash');
    expect(summary.coverage_below).toBeUndefined();
  });

  it('emits failure_kind=pass on a green run and carries the coverage percentages', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 0, {
      totals: { lines: 86, statements: 86, functions: 87, branches: 85 },
      thresholds: THRESHOLDS,
    });
    expect(summary.status).toBe('pass');
    expect(summary.failure_kind).toBe('pass');
    expect(summary.coverage_below).toBeUndefined();
    expect(summary.coverage_branches).toBe(85);
  });

  it('omits every coverage field when no coverage argument is given (local runs)', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 0);
    expect(summary.failure_kind).toBe('pass');
    expect(Object.keys(summary).filter((k) => k.startsWith('coverage_'))).toEqual([]);
  });

  it('omits coverage_below and thresholds when thresholds could not be read', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 1, { totals: CAUSE_B_TOTALS });
    expect(summary.failure_kind).toBe('crash');
    expect(summary.coverage_below).toBeUndefined();
    expect(summary.coverage_thresholds).toBeUndefined();
    // the percentages themselves still land: they are measured facts
    expect(summary.coverage_branches).toBe(83.97);
  });
});

describe('buildStepSummaryMarkdown coverage rows', () => {
  it('renders the failing metric with its floor and a below-floor marker', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 1, {
      totals: CAUSE_B_TOTALS,
      thresholds: THRESHOLDS,
    });
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).toContain('| Status | fail (coverage) |');
    expect(markdown).toContain('| Coverage branches | 83.97% (floor 84%) — below floor |');
    expect(markdown).toContain('| Coverage lines | 85.17% (floor 85%) |');
  });

  it('renders Status without a kind suffix on a pass', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 0, {
      totals: CAUSE_B_TOTALS,
      thresholds: THRESHOLDS,
    });
    expect(buildStepSummaryMarkdown(summary)).toContain('| Status | pass |');
  });

  it('renders no coverage rows when the record has no coverage fields', () => {
    const summary = buildSummary(CAUSE_B_REPORT, 0);
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).not.toMatch(/Coverage (lines|statements|functions|branches)/);
  });
});

describe('readCoverageTotals (file reader)', () => {
  it('reads the aggregate percentages from a json-summary file', () => {
    const dir = scratch();
    const path = join(dir, 'coverage-summary.json');
    writeFileSync(
      path,
      JSON.stringify({ total: { lines: { pct: 85.17 }, branches: { pct: 83.97 } } }),
    );
    expect(readCoverageTotals(path)).toEqual({ lines: 85.17, branches: 83.97 });
  });

  it('returns null on a missing file (collector did not run)', () => {
    expect(readCoverageTotals(join(scratch(), 'absent.json'))).toBeNull();
  });

  it('returns null on malformed JSON', () => {
    const dir = scratch();
    const path = join(dir, 'coverage-summary.json');
    writeFileSync(path, 'not-json{{');
    expect(readCoverageTotals(path)).toBeNull();
  });

  it('accepts an injectable readFile (keeps the seam unit-testable)', () => {
    const fake = (p) => '{"total":{"lines":{"pct":90}}}';
    expect(readCoverageTotals('ignored-path', fake)).toEqual({ lines: 90 });
  });
});

describe('readCoverageThresholds (config reader)', () => {
  it('reads the thresholds from the real vitest.config.mjs', async () => {
    const thresholds = await readCoverageThresholds();
    // The four floors the config sets today (re-baselined 2026-12-30 by
    // issue #4123's staleness ratchet, third firing, to the measured
    // baseline minus the stale-tolerance slack). If a maintainer
    // re-baselines the config, this test updates with it — that is the
    // point of reading the config instead of copying the numbers.
    expect(thresholds).toEqual({ lines: 96, statements: 96, functions: 94, branches: 91 });
  });

  it('returns null when the config module cannot be imported', async () => {
    expect(await readCoverageThresholds('file:///nonexistent/vitest.config.mjs')).toBeNull();
  });
});

describe('partial coverage data arms', () => {
  it('renders coverage rows without a floor column when thresholds were unreadable', () => {
    // line-181 negative arm: percentages present, thresholds null
    const summary = buildSummary(CAUSE_B_REPORT, 1, { totals: CAUSE_B_TOTALS });
    const markdown = buildStepSummaryMarkdown(summary);
    expect(markdown).toContain('| Coverage branches | 83.97% |');
    expect(markdown).not.toContain('floor');
  });

  it('omits a coverage_* field for a metric the totals block does not carry', () => {
    // line-144 negative arm: partial totals object (a metric absent)
    const summary = buildSummary(CAUSE_B_REPORT, 0, {
      totals: { lines: 90 },
      thresholds: THRESHOLDS,
    });
    expect(summary.coverage_lines).toBe(90);
    expect(summary.coverage_branches).toBeUndefined();
    expect(summary.coverage_below).toBeUndefined();
  });
});
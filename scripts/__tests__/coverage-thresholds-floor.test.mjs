import { describe, it, expect } from 'vitest';
import config from '../vitest.config.mjs';

/**
 * Guards the coverage ratchet documented in `vitest.config.mjs`: the
 * thresholds are supposed to track a few points below the last measured
 * baseline and move up in follow-up PRs, never down. Without this test,
 * `thresholds` could be silently lowered (e.g. to paper over a real
 * regression) with nothing failing locally or in CI.
 *
 * Floor values below match the 2026-12-22 re-baseline (issue #4123's
 * staleness ratchet: measured 95.46/90.82/95.01/96.34 on origin/master
 * 5910e79, Scripts Tests run 51113793119, thresholds pinned ~2 points
 * under); bump them together with the "Current measured baseline"
 * comment the next time coverage climbs again.
 * The companion ceiling half (a threshold may not fall more than
 * STALE_THRESHOLD_TOLERANCE behind the measured baseline either) lives
 * in coverage-thresholds-ceiling.test.mjs, so the ratchet is pinned
 * from both sides.
 */
describe('vitest.config.mjs coverage thresholds — ratchet floor', () => {
  const { thresholds } = config.test.coverage;

  it('statements/lines/functions/branches are at or above the 2026-12-22 floor', () => {
    expect(thresholds.statements).toBeGreaterThanOrEqual(94);
    expect(thresholds.lines).toBeGreaterThanOrEqual(95);
    expect(thresholds.functions).toBeGreaterThanOrEqual(94);
    expect(thresholds.branches).toBeGreaterThanOrEqual(89);
  });
});

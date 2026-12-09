import { describe, it, expect } from 'vitest';
import config from '../vitest.config.mjs';

/**
 * Guards the coverage ratchet documented in `vitest.config.mjs`: the
 * thresholds are supposed to track a few points below the last measured
 * baseline and move up in follow-up PRs, never down. Without this test,
 * `thresholds` could be silently lowered (e.g. to paper over a real
 * regression) with nothing failing locally or in CI.
 *
 * Floor values below match the 2026-12-09 re-baseline (issue #4123:
 * measured 93.33/88.79/91.15/94.1 on origin/master 9f8ec05, thresholds
 * pinned ~2 points under); bump them together with the "Current
 * measured baseline" comment the next time coverage climbs again.
 * The companion ceiling half (a threshold may not fall more than
 * STALE_THRESHOLD_TOLERANCE behind the measured baseline either) lives
 * in coverage-thresholds-ceiling.test.mjs, so the ratchet is pinned
 * from both sides.
 */
describe('vitest.config.mjs coverage thresholds — ratchet floor', () => {
  const { thresholds } = config.test.coverage;

  it('statements/lines/functions/branches are at or above the 2026-12-09 floor', () => {
    expect(thresholds.statements).toBeGreaterThanOrEqual(92);
    expect(thresholds.lines).toBeGreaterThanOrEqual(93);
    expect(thresholds.functions).toBeGreaterThanOrEqual(90);
    expect(thresholds.branches).toBeGreaterThanOrEqual(87);
  });
});

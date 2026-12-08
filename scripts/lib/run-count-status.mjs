/**
 * Shared verdict rule for CI-detector scripts that classify a measured
 * run count into a status vocabulary.
 *
 * Two detectors in this repository now answer the same question - "the
 * query succeeded and what did it find?" - with the same three-valued
 * shape: the alert-liveness canary (`lib/alert-canary.mjs`'s
 * `canaryStatus`: pass / stale / query_error) and the startup-failure
 * patrol (`lib/startup-failure-patrol.mjs`'s `patrolStatus`: pass /
 * burst / query_error). The `query_error` arm is identical in both and
 * is the load-bearing half: a dead or malformed query must never read
 * as a healthy zero, because a false all-clear is the failure mode
 * both detectors exist to prevent. Which value a positive count and a
 * zero map to differs per caller (for the canary a positive count is
 * healthy `pass` and a zero is the detected `stale`; for the patrol a
 * positive count is the detected `burst` and a zero is the clean
 * `pass`), so both stay parameters.
 */

/**
 * Classifies a measured run count into the caller's status vocabulary.
 *
 * The rules, shared by both detectors:
 *   - the literal string "unknown" (the caller's failed-query marker)
 *     is always `query_error`;
 *   - an empty, missing or non-numeric count is a broken query
 *     result, not a zero: only a well-formed 0 may read as the
 *     caller's zero-state, so a malformed value can never pass
 *     through as healthy;
 *   - a negative or non-finite count is the same broken shape;
 *   - a positive count is the caller's positive-state, a well-formed
 *     0 the caller's zero-state.
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @param {string} positiveStatus - the value a positive count maps to
 *        (the canary's `pass`, the patrol's `burst`)
 * @param {string} zeroStatus - the value a well-formed zero maps to
 *        (the canary's detected `stale`, the patrol's clean `pass`)
 * @returns {string} `positiveStatus`, `zeroStatus` or `'query_error'`
 */
export function runCountStatus(runCount, positiveStatus, zeroStatus) {
  if (runCount === 'unknown') return 'query_error'
  const n = Number(runCount)
  if (runCount === '' || runCount === undefined || runCount === null) return 'query_error'
  if (!Number.isFinite(n) || n < 0) return 'query_error'
  return n > 0 ? positiveStatus : zeroStatus
}

/**
 * burst-tracker-close-audit.mjs (lib half)
 *
 * Pure classification, query-shaping and rendering helpers for the
 * burst-tracker close audit: the post-hoc observer of the
 * burst-tracking issue's close condition, documented in
 * runbooks/incident-response-scheduled-workflow-failure.md's "Closing
 * the loop" paragraph. The thin CLI lives in
 * scripts/check-burst-tracker-closes.mjs; this module holds the logic
 * both the CLI and the tests drive, mirroring the lib-module convention
 * `workflow-failure-notify.mjs`/`lib/workflow-failure-notify.mjs` and
 * `startup-failure-patrol.mjs`/`lib/startup-failure-patrol.mjs`
 * established.
 *
 * Why an audit at all: the tracker's close condition - "the burst
 * clears AND a patrol window reports a clean pass" - is written policy
 * (CONTRIBUTING.md's Refs-not-Closes rule, the runbook's
 * tracker-state contract, `workflow-half-tracker-drift.test.mjs`'s
 * pins), and it was violated six times in this repository in under 36
 * hours while the burst was verifiably live (issue #4106): four sweep
 * closes on Dec 7 (#4065 class), PR #4096's relay-rewritten `Fixes`
 * keyword at 2026-12-08T14:07:18Z, and PR #4104's keywordless close at
 * 20:21:38Z, which rode the `connected` event the association sweep
 * created over the PR's own `Refs` citation. The written rule cannot
 * observe a close that arrives through no keyword at all; this module
 * re-derives the contract from the tracker's own timeline instead -
 * whatever closed it, a close with no clean-window all-clear on the
 * timeline is a violation. The working reference implementation is
 * `kubestellar/homebrew-tap`'s
 * `scripts/check_burst_tracker_closes.py`, ported to this repository's
 * Node layout.
 *
 * The patrol never closes the tracker itself (ending an incident stays
 * a human act), so the all-clear comment its `clean-window-body` mode
 * renders is the only evidence the close condition accepts; pinning
 * the comment's heading (not a looser phrase) means only the patrol's
 * own resolution comment counts - prose describing the close
 * condition, including the reopen comments the collateral closes
 * produced, cannot satisfy it.
 *
 * No exporter, metrics backend, or off-box data flow: the callers
 * print stdout only. The query helper builds paths and argv; the
 * caller decides how to fetch them (the CLI uses `gh api`, overridable
 * for tests).
 */

/**
 * The stable title the patrol files under: the dedup key the patrol
 * workflow's "Check for existing open issue" step and the alert
 * workflow's check step both search for.
 */
export const BURST_TRACKER_TITLE = 'Workflow failure: pull_request_target startup_failure burst'

/**
 * The heading the tested `clean-window-body` mode renders as the first
 * line of the all-clear comment (`renderCleanWindowBody` in
 * `lib/startup-failure-patrol.mjs`). Only a comment whose body starts
 * with this heading counts as the all-clear, so prose cannot satisfy
 * the contract (the tap's #897 lesson, pinned here the same way).
 */
export const CLEAN_WINDOW_HEADING = '## Clean window: pull_request_target startup_failure burst'

/**
 * Closed-issue listing pagination. The `repos/{repo}/issues?state=closed`
 * endpoint returns closed issues AND closed PRs, newest-created first,
 * up to `per_page` items per page. A page-1-only read goes blind as
 * merges push trackers past page 1 (the tap's #913 instance of the
 * #4049 truncation class, which this repository's patrol hit on the
 * raw runs page), so the listing is walked to its end.
 */
export const LISTING_PAGE_SIZE = 100

/**
 * Page cap for the closed-issue listing walk: a listing still full at
 * the cap fails loudly instead of auditing a truncated read, the same
 * truncation-polarity rule the patrol's list-runs mode carries (a
 * truncated read must never read as a complete, clean audit).
 */
export const LISTING_PAGE_CAP = 50

/**
 * Per-tracker comment read page size. The comment volume on a burst
 * tracker is patrol- and lane-driven (measured 2026-12-08 on the tap's
 * three then-closed trackers at 11/2/5 comments; this repository's
 * #4095 carried 6 comments through two closes and two reopens), far
 * below 100 per page. A tracker whose comment timeline exceeds one
 * page would be mis-audited (comments past page 1 unseen), so the
 * audit fails loudly on a full comment page rather than guessing.
 */
export const COMMENTS_PAGE_SIZE = 100

/**
 * Classifies one tracker close against the runbook's close contract.
 *
 * The all-clear is not time-ordered against the close: the runbook's
 * contract is that a maintainer closes *with that comment as the
 * evidence*, and an all-clear that exists on the timeline is the
 * evidence regardless of which second each event landed in (the tap's
 * ruling, kept identical here so the two audits cannot disagree on a
 * shared timeline). An open issue is always compliant - nothing to
 * judge yet.
 *
 * @param {Array<{body: string, created_at?: string}>} comments - the
 *        issue's comment timeline (the shape the GitHub API returns;
 *        tests supply fixtures)
 * @param {string|null} closedAt - the close timestamp, or null for an
 *        open issue
 * @param {string} [state] - the issue state ('open' or 'closed')
 * @returns {{compliant: boolean, reason: string}}
 */
export function classifyClose(comments, closedAt, state = 'closed') {
  if (state !== 'closed') {
    return { compliant: true, reason: 'open: no close to judge' }
  }
  const hasAllClear = (comments || []).some(comment =>
    typeof comment.body === 'string' && comment.body.replace(/^\s+/, '').startsWith(CLEAN_WINDOW_HEADING),
  )
  if (hasAllClear) {
    return {
      compliant: true,
      reason: 'clean-window all-clear present on the timeline',
    }
  }
  return {
    compliant: false,
    reason:
      `closed at ${closedAt || 'unknown time'} with no clean-window all-clear comment on its ` +
      `timeline (the patrol's clean-window-body mode is the only evidence the Closing the Loop section accepts)`,
  }
}

/**
 * The server-side `gh api --jq` projection for one closed-issue
 * listing page (the #4049 shape, applied to the audit's own read).
 *
 * Why project at all: the raw page for this repository's listing is
 * over 1 MiB for 100 items (33 keys each, measured 2026-12-08 at
 * 1,012,668 bytes), past `execFileSync`'s 1 MiB default `maxBuffer`,
 * which killed the audit's first live run with `spawnSync gh ENOBUFS`
 * on page 1 - the same failure that killed the patrol's list-runs on
 * the 2026-12-04/05 burst day (issue #4049) and the tap's audit before
 * its #913 pagination fix. Projecting to the four fields the audit
 * consumes keeps each page in kilobytes regardless of listing size.
 */
export const LISTING_JQ = 'map({number, title, closed_at, state})'

/**
 * The server-side `gh api --jq` projection for one tracker's comment
 * timeline: the two fields `classifyClose` reads. Same #4049 rationale
 * (a patrol-day comment page carries full user objects in every
 * comment otherwise).
 */
export const COMMENTS_JQ = 'map({body, created_at})'

/**
 * `maxBuffer` for the `gh api` child calls, in bytes (the patrol's
 * MAX_BUFFER_BYTES value, kept identical). The projections keep real
 * pages in kilobytes, so this bound only matters for the degenerate
 * case and must stay well under the runner's memory budget.
 */
export const MAX_BUFFER_BYTES = 16 * 1024 * 1024

/**
 * Builds the `gh api` path for one page of the closed-issue listing.
 *
 * REST rather than `gh issue list`: the same read-only query the
 * patrol's own dedup path can fall back to, and it returns the title
 * verbatim for the exact-match filter (a search-based listing would
 * fuzzy-match and leak near-titled issues into the audit).
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {number} [page] - 1-based page number
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildIssuesPath(repository, page = 1) {
  return `repos/${repository}/issues?state=closed&per_page=${LISTING_PAGE_SIZE}&page=${page}`
}

/**
 * Builds the `gh api` path for one tracker's comment timeline.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {number|string} issueNumber
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildCommentsPath(repository, issueNumber) {
  return `repos/${repository}/issues/${issueNumber}/comments?per_page=${COMMENTS_PAGE_SIZE}`
}

/**
 * Whether the closed-issue listing walk should continue after a page.
 *
 * A short page (fewer items than the page size) means the listing is
 * exhausted; a full page means another page may exist. The caller
 * enforces the page cap separately so a pathological listing fails
 * loudly rather than looping.
 *
 * @param {number} pageCount - items in the page just read
 * @returns {boolean} true when another page should be fetched
 */
export function hasMoreListingPages(pageCount) {
  return pageCount >= LISTING_PAGE_SIZE
}

/**
 * The maximum page number the listing walk may request before the
 * audit must fail as truncated.
 *
 * @param {number} page - the page just read (1-based)
 * @returns {boolean} true when the walk hit its cap on a full page
 */
export function listingHitPageCap(page) {
  return page >= LISTING_PAGE_CAP
}

/**
 * Whether a tracker's comment-timeline read may have truncated: a
 * page that comes back full (exactly COMMENTS_PAGE_SIZE items) can
 * hold more comments past page 1, and the all-clear the classifier
 * keys on can be one of them. The audit refuses to judge a possibly
 * truncated timeline instead of guessing - the same truncation
 * polarity rule the listing walk carries (#4118: the doc block on
 * COMMENTS_PAGE_SIZE stated this guard; the code now holds it).
 *
 * @param {number} commentCount - items in the comment page just read
 * @returns {boolean} true when the timeline may be truncated
 */
export function commentsHitPageFull(commentCount) {
  return commentCount >= COMMENTS_PAGE_SIZE
}

/**
 * Selects the burst trackers from one closed-issue listing page.
 *
 * The listing carries every closed issue AND closed PR; the exact
 * title is the key (the same dedup key the patrol searches for).
 * Returns the tracker-shaped entries in page order.
 *
 * @param {Array<object>} issues - one listing page's items
 * @returns {Array<{number: number, closed_at: string|null, title: string, state: string}>}
 */
export function selectBurstTrackers(issues) {
  if (!Array.isArray(issues)) return []
  return issues
    .filter(issue => issue && typeof issue === 'object')
    .filter(issue => issue.title === BURST_TRACKER_TITLE)
    .map(issue => ({
      number: issue.number,
      closed_at: issue.closed_at ?? null,
      title: issue.title,
      state: issue.state ?? 'closed',
    }))
}

/**
 * Builds the structured outcome record for the audit run: one bounded
 * object for the `log.summary()` JSON line and the step-summary table
 * (#4023 convention: a clean run leaves a record too, so "the audit
 * ran and found N trackers" is distinguishable from "the audit never
 * ran").
 *
 * Historical violations are recorded facts, not gate regressions (the
 * tap's ruling, kept here): `status` is `pass` when the query
 * succeeded and every closed tracker is compliant, `violations` when
 * the query succeeded and at least one close broke the contract, and
 * `query_error` only when the query itself failed - a dead query must
 * never read as a clean audit.
 *
 * @param {object} options
 * @param {'pass'|'violations'|'query_error'} options.status
 * @param {number} options.trackers - closed trackers audited
 * @param {number} options.violations - non-compliant closes among them
 * @returns {Record<string, string|number>}
 */
export function buildAuditSummaryRecord({ status, trackers, violations }) {
  return {
    level: status === 'query_error' ? 'error' : status === 'violations' ? 'warn' : 'info',
    status,
    trackers: Number(trackers) || 0,
    violations: Number(violations) || 0,
  }
}

/**
 * The (record key, table label) pairs the audit's step-summary table
 * and the `burst-tracker-close-audit-summary` KNOWN_EVENTS entry
 * render, in table order. Lives beside the record builder (the
 * `lib/generation-run-summary.mjs` / `PATROL_SUMMARY_ROWS`
 * convention) so the in-process table the CLI appends and the
 * registry-driven table `render-ci-step-summary.mjs` posts from a
 * tee'd log cannot drift apart.
 */
export const AUDIT_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['trackers', 'Closed trackers audited'],
  ['violations', 'Contract violations'],
]

/**
 * The classification of a measured audit outcome into the status
 * vocabulary, shared with the CLI's exit wiring.
 *
 * @param {number} violationCount - non-compliant closes found
 * @returns {'pass'|'violations'} - historical violations are the
 *         detected state, not an audit failure; only the caller's
 *         query state can produce `query_error`
 */
export function auditStatus(violationCount) {
  return violationCount > 0 ? 'violations' : 'pass'
}

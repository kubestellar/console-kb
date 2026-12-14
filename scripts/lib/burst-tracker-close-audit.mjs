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
 * renders is the evidence a BOT close must offer; pinning
 * the comment's heading (not a looser phrase) means only the patrol's
 * own resolution comment counts - prose describing the close
 * condition, including the reopen comments the collateral closes
 * produced, cannot satisfy it. A `User` close is its own evidence
 * (#4158, the human-close arm the 2026-12-10 successor owner-close
 * record demanded): the close event's actor arrives with the
 * close-event history the reopened-tracker walk already fetches, and
 * a human close with its ruling on the timeline is compliant without
 * an all-clear - the same trust the all-clear grants the patrol's
 * comment, and the shape the console-marketplace sibling's audit
 * carries as its #1262 arm. Bot closes, and closes with no readable
 * actor, keep the all-clear requirement unchanged.
 *
 * The audit judges every close a tracker's history carries, not only
 * the finally-closed state: a collateral-closed tracker that a lane
 * reopens (the established remediation for the class) returns to
 * `state=open` and vanishes from a closed-only issue listing, taking
 * its past closes with it (#4131: all five recorded closes on #4095
 * ended in a reopen, so a closed-only audit reported zero verdicts
 * over a live incident). The CLI therefore walks an `open` listing
 * beside the closed one and reads each tracker's close-event history
 * (`repos/{repo}/issues/{n}/events`), and the classifier returns one
 * verdict per close event.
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
 * Issue-listing pagination. The `repos/{repo}/issues?state=...`
 * endpoint returns issues AND PRs in that state, newest-created
 * first, up to `per_page` items per page. A page-1-only read goes
 * blind as merges push trackers past page 1 (the tap's #913 instance
 * of the #4049 truncation class, which this repository's patrol hit
 * on the raw runs page), so each state's listing is walked to its
 * end. The open-state walk is short in practice (an open listing
 * holds the live tracker plus ordinary open issues), but it carries
 * the same walk contract so its polarity cannot differ by state.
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
 * Per-tracker close-event history page size. The events endpoint
 * (`repos/{repo}/issues/{n}/events`) carries every label churn,
 * cross-reference and timeline event, not only closes; #4095 held
 * 112 events (28 labeled, 22 unlabeled, 20 commented, 15
 * cross-referenced, 5 closed, 5 reopened, ...) on day two of the
 * burst, so the history is paged with the same loud-cap polarity
 * the listing walk carries rather than assumed short.
 */
export const EVENTS_PAGE_SIZE = 100

/**
 * Page cap for the close-event history walk: an events history
 * still full at the cap fails loudly instead of auditing a
 * possibly-truncated close-event read (a missed close event is a
 * missed verdict - the same truncation-polarity rule the listing
 * walk's cap carries, and the reason the history cannot be a
 * single-page read like the comments).
 */
export const EVENTS_PAGE_CAP = 20

/**
 * The committed settled-violation census for the close audit (the
 * console-marketplace #1365 port, that repository's #1334 badge-ratchet
 * shape applied to this audit's own record): the count of close-event
 * violations the recorded collateral-close war left behind that can
 * never be remediated - the all-clear the close contract demands can
 * only be posted on an OPEN tracker (the patrol's clean-window step
 * searches open issues only), so a finally-closed bot close without
 * one is a violation forever. At the constant's landing the census
 * held exactly six, every one on #4095 (closed 2026-12-08T14:07:19Z,
 * 20:21:38Z, 22:38:39Z, 23:48:13Z, 2026-12-09T00:06:43Z and
 * 17:03:22Z, all bot closes from the ten-close war the runbook's
 * "The close event is audited, not just trusted" section records).
 * The audit reports the breach leg beside this census leg, so a NEW
 * uncontracted close - the event the mode exists to catch - is
 * distinguishable from the settled war debt in the one structured
 * line every patrol run leaves. A census below the constant (a
 * reopened-then-human-closed tracker re-auditing OK, or a recount
 * after GitHub prunes a closed issue) is the recorded state getting
 * better: lower this constant in the same change (the badge
 * ratchet's ratchet-down note).
 */
export const AUDIT_BASELINE_VIOLATIONS_DEFAULT = 6

/**
 * Parses the audit's settled-violation baseline from the environment
 * override, falling back to the committed census constant.
 *
 * A malformed value is refused (thrown), never coerced: a broken
 * comparison must not read as an at-baseline pass (the malformed-
 * POLICY_CUTOFF / malformed-BADGE_RATCHET_BASELINE refusal shape).
 *
 * @param {object} [env] - the environment to read the
 *        `AUDIT_BASELINE_VIOLATIONS` override from
 * @returns {number} the baseline, a non-negative integer
 * @throws {Error} when the override is present and not a non-negative
 *         integer
 */
export function resolveAuditBaseline(env = {}) {
  const raw = env.AUDIT_BASELINE_VIOLATIONS
  if (raw === undefined || raw === '') {
    return AUDIT_BASELINE_VIOLATIONS_DEFAULT
  }
  if (!/^\d+$/.test(String(raw))) {
    throw new Error(
      `AUDIT_BASELINE_VIOLATIONS must be a non-negative integer (got ${JSON.stringify(String(raw))})`,
    )
  }
  return Number(raw)
}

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
 * The human-close arm (#4158): a close whose actor is a `User` is
 * compliant with no all-clear, because the patrol deliberately never
 * closes the tracker itself - "ending an incident stays a human act"
 * - so a human close IS the contract's evidence, the same trust the
 * all-clear grants the patrol's comment (the runbook's post-close
 * verification paragraph; the console-marketplace sibling's #1262
 * arm). Without the arm, the successor's owner close (2026-12-10,
 * a `User` close with its detector-replay ruling on the timeline)
 * reports as a standing false VIOLATION on every patrol run. Every
 * other actor type - `Bot`, unknown, or missing (the finally-closed
 * fallback, whose listing read carries no actor) - keeps the
 * all-clear requirement unchanged: every collateral close in this
 * repository's class was a bot close, and that is the class the
 * audit exists to catch. A close with BOTH the all-clear and a User
 * actor is judged on the all-clear (the more specific evidence), so
 * the verdict line never double-counts.
 *
 * @param {Array<{body: string, created_at?: string}>} comments - the
 *        issue's comment timeline (the shape the GitHub API returns;
 *        tests supply fixtures)
 * @param {string|null} closedAt - the close timestamp, or null for an
 *        open issue
 * @param {string} [state] - the issue state ('open' or 'closed')
 * @param {string} [actorType] - the close event's actor type
 *        ('User', 'Bot', 'unknown', or undefined when the read
 *        carries no actor; the finally-closed fallback path)
 * @returns {{compliant: boolean, reason: string}}
 */
export function classifyClose(comments, closedAt, state = 'closed', actorType) {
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
  if (actorType === 'User') {
    return {
      compliant: true,
      reason:
        `closed by a human at ${closedAt || 'unknown time'} with the ruling on the timeline ` +
        `(the patrol never closes the tracker itself, so a human close is its own evidence; ` +
        `the all-clear requirement applies to bot closes)`,
    }
  }
  return {
    compliant: false,
    reason:
      `closed at ${closedAt || 'unknown time'} by ${actorType || 'an unknown closer'} with no clean-window all-clear comment on its ` +
      `timeline (the patrol's clean-window-body mode is the only evidence a bot close can offer; a human close needs none)`,
  }
}

/**
 * Classifies every close a tracker's history carries against the
 * runbook's close contract: one verdict per close event.
 *
 * Why per close event: the finally-closed path above judges one
 * close per tracker (the listing's `closed_at`), which is correct
 * only for a tracker that was never reopened. A collateral-closed
 * tracker that a lane reopens - the established remediation for the
 * class - carries its violations in its PAST closes, and reads as
 * `open` on every other surface (#4095: five recorded closes, five
 * reopens, zero finally closed; #4131). Each close event is judged
 * by the same rule `classifyClose` applies: the all-clear is
 * present-or-absent on the timeline, not time-ordered against each
 * close, and the close event's own actor carries the human-close arm
 * (#4158: a `User` close is its own evidence) - the tap's ruling,
 * kept identical so the two audits cannot disagree on a shared
 * timeline.
 *
 * The fallback: a finally-closed tracker whose event history returns
 * no close events (the events endpoint can lag or page oddly) is
 * still judged once, on the listing's `closed_at`, so the
 * finally-closed path's existing verdicts cannot silently disappear.
 * The fallback carries no actor (the listing read has none), so it
 * keeps the all-clear-only judgment.
 *
 * @param {Array<{body: string}>} comments - the tracker's comment
 *        timeline (the all-clear evidence, shared by every close)
 * @param {Array<{event: string, created_at: string|null, actor?: {type: string}|null}>} closeEvents -
 *        the tracker's event history; only `closed` events are judged
 *        (selectCloseEvents is applied internally, so a mixed history
 *        and its filtered output both work)
 * @param {string} state - the tracker's current state ('open' or
 *        'closed')
 * @param {string|null} closedAt - the listing's close timestamp (the
 *        finally-closed fallback when closeEvents is empty)
 * @returns {Array<{closedAt: string|null, compliant: boolean, reason: string}>}
 *         one verdict per close, in event order
 */
export function classifyTrackerCloses(comments, closeEvents, state, closedAt) {
  const events = selectCloseEvents(closeEvents)
  if (events.length === 0) {
    if (state !== 'closed') return []
    // The fallback carries no actor (the listing read has none), so
    // it keeps the all-clear-only judgment (#4158).
    const verdict = classifyClose(comments, closedAt)
    return [{ closedAt: closedAt ?? null, ...verdict }]
  }
  return events.map(closeEvent => {
    // Each close is judged by its OWN actor (#4158): a history mixing
    // a bot close and a human close returns one violation and one OK.
    const verdict = classifyClose(
      comments,
      closeEvent.created_at,
      'closed',
      closeEvent.actor?.type,
    )
    const reopened = state !== 'closed'
    return {
      closedAt: closeEvent.created_at,
      ...verdict,
      ...(reopened ? { reason: `${verdict.reason}; the tracker was reopened (state: open)` } : {}),
    }
  })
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
 * The server-side `gh api --jq` projection for one page of a
 * tracker's close-event history: the fields the close-event
 * selection reads. Same #4049 rationale (an events page carries full
 * actor objects in every event otherwise; #4095's day-two history
 * was 112 events).
 *
 * The `actor` field is the human-close discriminator (#4158): the
 * close event's actor type, `User` or `Bot`, collapses server-side
 * so the page stays in kilobytes (only the type discriminates; the
 * login is deliberately not projected). A missing actor projects as
 * null - the pre-#4158 history shape - and reads as unknown
 * downstream, keeping the all-clear-only judgment (a close that
 * cannot be shown to be a human close is judged on the all-clear
 * alone, the same conservative read a malformed created_at gets).
 */
export const EVENTS_JQ = 'map({event, created_at, actor: (if .actor == null then null else {type: .actor.type} end)})'

/**
 * `maxBuffer` for the `gh api` child calls, in bytes (the patrol's
 * MAX_BUFFER_BYTES value, kept identical). The projections keep real
 * pages in kilobytes, so this bound only matters for the degenerate
 * case and must stay well under the runner's memory budget.
 */
export const MAX_BUFFER_BYTES = 16 * 1024 * 1024

/**
 * Builds the `gh api` path for one page of the issue listing.
 *
 * REST rather than `gh issue list`: the same read-only query the
 * patrol's own dedup path can fall back to, and it returns the title
 * verbatim for the exact-match filter (a search-based listing would
 * fuzzy-match and leak near-titled issues into the audit).
 *
 * The state is a parameter because a collateral-closed tracker that a
 * lane reopens returns to `state=open` and vanishes from the
 * closed-only listing - and the reopen is the established remediation
 * for the class this audit exists to observe (#4095: five recorded
 * collateral closes, every one followed by a reopen, zero finally
 * closed). The default stays `closed` so the finally-closed read and
 * its existing pins are unchanged; the CLI walks a second `open`
 * listing beside it (#4131).
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {number} [page] - 1-based page number
 * @param {string} [state] - 'closed' (finally-closed trackers) or
 *        'open' (reopened trackers whose past closes still need
 *        judging); anything else is refused
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildIssuesPath(repository, page = 1, state = 'closed') {
  if (state !== 'closed' && state !== 'open') {
    throw new Error(`buildIssuesPath: state must be 'closed' or 'open' (got ${JSON.stringify(state)})`)
  }
  return `repos/${repository}/issues?state=${state}&per_page=${LISTING_PAGE_SIZE}&page=${page}`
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
 * Builds the `gh api` path for one page of a tracker's close-event
 * history.
 *
 * The events endpoint is the only read that carries a tracker's PAST
 * closes: `repos/{repo}/issues/{n}` and the issue listing expose only
 * the current state, so a collateral-closed-then-reopened tracker
 * reads as `open` everywhere else (#4131). The history is walked to
 * its end with the same loud-cap polarity the listing walk carries
 * (see EVENTS_PAGE_CAP).
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {number|string} issueNumber
 * @param {number} [page] - 1-based page number
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildEventsPath(repository, issueNumber, page = 1) {
  return `repos/${repository}/issues/${issueNumber}/events?per_page=${EVENTS_PAGE_SIZE}&page=${page}`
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
 * Whether the close-event history walk should continue after a page.
 * A short page means the history is exhausted; a full page means
 * another page may exist. The caller enforces the events page cap
 * separately, the same split the listing walk uses.
 *
 * @param {number} eventCount - items in the page just read
 * @returns {boolean} true when another page should be fetched
 */
export function hasMoreEventsPages(eventCount) {
  return eventCount >= EVENTS_PAGE_SIZE
}

/**
 * The maximum page number the close-event history walk may request
 * before the audit must fail as truncated (a missed close event is a
 * missed verdict, so a possibly-truncated history is never judged).
 *
 * @param {number} page - the page just read (1-based)
 * @returns {boolean} true when the walk hit its cap on a full page
 */
export function eventsHitPageCap(page) {
  return page >= EVENTS_PAGE_CAP
}

/**
 * Selects the close events from a tracker's event history.
 *
 * The history carries every event kind (labeled, cross-referenced,
 * commented, ...); only `closed` events are verdicts. `reopened`
 * events are deliberately NOT returned: the reopen is the
 * remediation, not the violation, and the per-close classifier reads
 * each close's own compliance from the comment timeline, exactly as
 * the finally-closed path does.
 *
 * The close event's `actor` (the EVENTS_JQ projection's collapsed
 * `{type}` object, or null) is kept beside `event`/`created_at` so
 * the classifier can judge by closer (#4158): the burst can end with
 * the tracker closed by a human's root-cause fix or replay ruling -
 * the patrol deliberately never closes the tracker itself, so a
 * `User` close is its own evidence - and a close that arrives with
 * no readable actor keeps the all-clear-only judgment (unknown, not
 * human, reads conservatively).
 *
 * @param {Array<{event: string, created_at?: string, actor?: {type: string}|null}>} events - one
 *        history page's items (the shape EVENTS_JQ projects)
 * @returns {Array<{event: string, created_at: string|null, actor: {type: string}|null}>}
 */
export function selectCloseEvents(events) {
  if (!Array.isArray(events)) return []
  return events
    .filter(event => event && typeof event === 'object')
    .filter(event => event.event === 'closed')
    .map(event => ({
      event: 'closed',
      created_at: event.created_at ?? null,
      actor: event.actor && typeof event.actor === 'object' ? { type: event.actor.type } : null,
    }))
}

/**
 * Selects the burst trackers from one issue-listing page.
 *
 * The listing carries every issue AND PR in the walked state; the
 * exact title is the key (the same dedup key the patrol searches
 * for). Returns the tracker-shaped entries in page order.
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
 * The baseline/breach legs (the console-marketplace #1365 port): the
 * settled war debt is carried by the committed census (see
 * AUDIT_BASELINE_VIOLATIONS_DEFAULT) and the breach is the excess
 * over it, so a NEW uncontracted close - the one event the mode
 * exists to catch - reads `breach > 0` at the error level while the
 * settled census keeps the warn shape nothing reading the record
 * today depends on. `query_error` stays the error level with
 * unknown-shaped counts (the caller emits that record before the
 * baseline is known).
 *
 * @param {object} options
 * @param {'pass'|'violations'|'query_error'} options.status
 * @param {number} options.trackers - trackers audited (finally
 *        closed and reopened alike)
 * @param {number} options.violations - non-compliant closes among
 *        them
 * @param {number} [options.closes] - close events judged (distinct
 *        from trackers: a reopened tracker can carry several); the
 *        finally-closed fallback counts one per finally-closed
 *        tracker
 * @param {number} [options.baseline] - the settled-violation census
 *        the breach is measured against (omitted on query_error,
 *        where the counts are unknown-shaped)
 * @returns {Record<string, string|number>}
 */
export function buildAuditSummaryRecord({ status, trackers, violations, closes, baseline }) {
  const violationCount = Number(violations) || 0
  const baselineCount = Number(baseline)
  const breach = Number.isFinite(baselineCount)
    ? Math.max(0, violationCount - baselineCount)
    : 0
  return {
    level:
      status === 'query_error'
        ? 'error'
        : breach > 0
          ? 'error'
          : status === 'violations'
            ? 'warn'
            : 'info',
    status,
    trackers: Number(trackers) || 0,
    closes: Number(closes) || 0,
    violations: violationCount,
    ...(Number.isFinite(baselineCount) ? { baseline: baselineCount, breach } : {}),
  }
}

/**
 * The (record key, table label) pairs the audit's step-summary table
 * and the `burst-tracker-close-audit-summary` KNOWN_EVENTS entry
 * render, in table order. Lives beside the record builder (the
 * `lib/generation-run-summary.mjs` / `PATROL_SUMMARY_ROWS`
 * convention) so the in-process table the CLI appends and the
 * registry-driven table `render-ci-step-summary.mjs` posts from a
 * tee'd log cannot drift apart. The baseline/breach rows follow the
 * violations row they shadow (the #4197 convention: a record field
 * without a row is invisible in the one surface a green run leaves
 * behind).
 */
export const AUDIT_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['trackers', 'Trackers audited'],
  ['closes', 'Close events judged'],
  ['violations', 'Contract violations'],
  ['baseline', 'Settled-violation baseline'],
  ['breach', 'New violations (breach)'],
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

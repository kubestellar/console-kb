#!/usr/bin/env node
/**
 * check-burst-tracker-closes.mjs
 *
 * CLI entry point for the burst-tracker close audit: the post-hoc
 * observer of the burst-tracking issue's close condition
 * (runbooks/incident-response-scheduled-workflow-failure.md's "Closing
 * the loop" paragraph). The pure half lives in
 * scripts/lib/burst-tracker-close-audit.mjs; this file holds the
 * process plumbing, mirroring scripts/startup-failure-patrol.mjs's
 * shape for the patrol workflow. Ported from
 * kubestellar/homebrew-tap's scripts/check_burst_tracker_closes.py
 * (issue #4106; the tap's #897/#913 lineage) to this repository's
 * Node layout.
 *
 * Modes:
 *   node scripts/check-burst-tracker-closes.mjs --audit <owner/name>
 *     Live mode: walks the repository's closed AND open issue
 *     listings to their ends (paged, with a loud page cap so a
 *     truncated read can never read as a clean audit - the #4049/#913
 *     truncation polarity rule), reads each burst tracker's comment
 *     timeline and close-event history, and prints one verdict line
 *     per close event:
 *     `burst-tracker close audit: #<n> closed <at>: OK|VIOLATION - <reason>`.
 *     The open listing matters because a collateral-closed tracker
 *     that a lane reopens (the established remediation for the class)
 *     carries its past closes as violations the closed-only walk
 *     cannot see (#4131: all five recorded closes on #4095 ended in
 *     a reopen, so a closed-only audit reported zero verdicts over a
 *     live incident). Prints `no ... tracker issues found` when no
 *     tracker matches either listing. Historical violations are
 *     reported and exit 0 (recorded facts, not gate regressions -
 *     the tap's ruling, kept identical); only a failed query exits 1,
 *     so a dead query can never read as a clean audit. The record's
 *     breach leg (the console-marketplace #1365 port, that
 *     repository's #1334 badge-ratchet shape) separates the settled
 *     war debt (the committed AUDIT_BASELINE_VIOLATIONS census of
 *     close-event violations whose all-clear can never arrive) from
 *     a NEW uncontracted close - the one event the mode exists to
 *     catch - so a fresh breach reads error-level with breach > 0
 *     while the settled census stays warn-level with breach 0.
 *     Emits the `burst-tracker-close-audit-summary` structured
 *     record plus the $GITHUB_STEP_SUMMARY table on every path.
 *   node scripts/check-burst-tracker-closes.mjs --selftest
 *     Prints the pure classification verdicts for a built-in fixture
 *     timeline (no network), so the contract is checkable in one
 *     command from anywhere.
 *
 * Required env vars:
 *   REPOSITORY      - e.g. "kubestellar/console-kb" (only when no
 *                     --audit argument names the repository)
 * Optional:
 *   GH              - override the gh binary (used by tests)
 *   AUDIT_BASELINE_VIOLATIONS - override the committed
 *                     settled-violation census for a by-hand
 *                     re-audit; a malformed value is refused
 *                     (exit 1), never read as an at-baseline pass
 *
 * Exit status: 0 on a successful audit (clean or with historical
 * violations), 1 on a failed query (a dead query must never read as a
 * clean audit) or a malformed AUDIT_BASELINE_VIOLATIONS, 2 on a
 * usage error (no mode given).
 *
 * Stdout-only structured output: no exporter, metrics backend, or
 * off-box data flow is added. The query uses `gh api` with the same
 * read-only REST shape the patrol's dedup path uses.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'
import {
  BURST_TRACKER_TITLE,
  classifyClose,
  classifyTrackerCloses,
  buildIssuesPath,
  buildCommentsPath,
  buildEventsPath,
  hasMoreListingPages,
  listingHitPageCap,
  commentsHitPageFull,
  hasMoreEventsPages,
  eventsHitPageCap,
  selectCloseEvents,
  selectBurstTrackers,
  buildAuditSummaryRecord,
  auditStatus,
  resolveAuditBaseline,
  AUDIT_SUMMARY_ROWS,
  LISTING_PAGE_CAP,
  LISTING_PAGE_SIZE,
  COMMENTS_PAGE_SIZE,
  EVENTS_PAGE_SIZE,
  EVENTS_PAGE_CAP,
  LISTING_JQ,
  COMMENTS_JQ,
  EVENTS_JQ,
  MAX_BUFFER_BYTES,
} from './lib/burst-tracker-close-audit.mjs'

const log = createLogger('check-burst-tracker-closes')

/**
 * Runs one read-only `gh api` query and parses its JSON output.
 *
 * Raises on a non-zero exit so the audit can fail loudly on a dead
 * query instead of reporting an empty (clean) result - the same
 * polarity rule the patrol's list-runs mode carries. `ghBin` and the
 * child's stdio are injectable seams for tests (the exec-sites ledger
 * convention: env-bounded repository, const-argv query paths).
 *
 * The query is projected server-side (`--jq`, the #4049 fix applied to
 * the audit's own read): the raw closed-issue listing page in this
 * repository is over 1 MiB for 100 items, past `execFileSync`'s 1 MiB
 * default `maxBuffer`, which killed the audit's first live run with
 * `spawnSync gh ENOBUFS` on page 1. The projection keeps each page in
 * kilobytes; `maxBuffer` covers the degenerate projected case.
 *
 * @param {string} ghBin - the gh binary to run
 * @param {string} path - the `gh api` path (no leading slash)
 * @param {string} jq - the server-side projection for this query
 * @returns {Array<object>} the parsed JSON array
 */
function ghApi(ghBin, path, jq) {
  const out = execFileSync(ghBin, ['api', path, '--jq', jq], {
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER_BYTES,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const text = out.trim()
  if (text === '') return []
  const parsed = JSON.parse(text)
  return Array.isArray(parsed) ? parsed : [parsed]
}

/**
 * Walks one state's issue listing to its end and returns every burst
 * tracker found in it, in listing order.
 *
 * The walk pages until a short page (the listing is exhausted) and
 * fails loudly at the page cap on a full page, so a pathological
 * listing cannot loop forever or audit a truncated read.
 *
 * @param {string} ghBin
 * @param {string} repository
 * @param {'closed'|'open'} state - the listing state to walk
 * @returns {Array<{number: number, closed_at: string|null, title: string, state: string}>}
 */
function listTrackersInState(ghBin, repository, state) {
  const trackers = []
  for (let page = 1; page <= LISTING_PAGE_CAP; page += 1) {
    const batch = ghApi(ghBin, buildIssuesPath(repository, page, state), LISTING_JQ)
    trackers.push(...selectBurstTrackers(batch))
    if (!hasMoreListingPages(batch.length)) break
    if (listingHitPageCap(page)) {
      throw new Error(
        `${state} issue listing for ${repository} still full at page ${page} ` +
        `(> ${(LISTING_PAGE_CAP - 1) * LISTING_PAGE_SIZE} items); refusing to audit a truncated read`,
      )
    }
  }
  return trackers
}

/**
 * Walks both listing states and returns every burst tracker, deduped
 * by number with the closed listing first.
 *
 * Why both states (#4131): a collateral-closed tracker that a lane
 * reopens - the established remediation for the class - returns to
 * `state=open` and carries its past closes as violations the
 * closed-only walk cannot see. All five recorded closes on this
 * repository's #4095 ended in a reopen, so a closed-only audit
 * reported zero verdicts over a live incident. The open walk is
 * normally short (the live tracker plus ordinary open issues), but
 * it carries the same walk contract so its polarity cannot differ
 * by state; dedup keeps a tracker that appears in both walks (a
 * close landing between the two reads) audited once.
 *
 * @param {string} ghBin
 * @param {string} repository
 * @returns {Array<{number: number, closed_at: string|null, title: string, state: string}>}
 */
function listTrackers(ghBin, repository) {
  const closed = listTrackersInState(ghBin, repository, 'closed')
  const open = listTrackersInState(ghBin, repository, 'open')
  const seen = new Set(closed.map(tracker => tracker.number))
  return [...closed, ...open.filter(tracker => !seen.has(tracker.number))]
}

/**
 * Reads one tracker's close-event history to its end.
 *
 * The events endpoint is the only read that carries a tracker's PAST
 * closes (the issue object and the listing expose only the current
 * state), so the reopened-tracker audit keys on it. The walk pages
 * until a short page and fails loudly at the events page cap on a
 * full page - a missed close event is a missed verdict, so a
 * possibly-truncated history is never judged (the same polarity the
 * listing walk and the #4118 comment guard carry).
 *
 * @param {string} ghBin
 * @param {string} repository
 * @param {number|string} issueNumber
 * @returns {Array<{event: string, created_at: string|null, actor: {type: string}|null}>} the
 *         tracker's close events (each carrying its actor, the
 *         #4158 human-close discriminator), in history order
 */
function listCloseEvents(ghBin, repository, issueNumber) {
  const closeEvents = []
  for (let page = 1; page <= EVENTS_PAGE_CAP; page += 1) {
    const batch = ghApi(ghBin, buildEventsPath(repository, issueNumber, page), EVENTS_JQ)
    closeEvents.push(...selectCloseEvents(batch))
    if (!hasMoreEventsPages(batch.length)) break
    if (eventsHitPageCap(page)) {
      throw new Error(
        `close-event history for #${issueNumber} still full at page ${page} ` +
        `(> ${(EVENTS_PAGE_CAP - 1) * EVENTS_PAGE_SIZE} events); refusing to audit a possibly truncated read`,
      )
    }
  }
  return closeEvents
}

/**
 * Audits one repository's burst trackers: every close each tracker's
 * history carries, finally closed or reopened. Network reads only;
 * nothing is written.
 *
 * @param {string} ghBin
 * @param {string} repository
 * @returns {{trackers: number, verdicts: Array<{number: number, closed_at: string|null, compliant: boolean, reason: string}>}}
 *         the tracker count audited (for the summary record) and one
 *         verdict per close event (or per finally-closed tracker when
 *         no close events are readable), in tracker then event order
 */
function auditRepository(ghBin, repository) {
  const trackers = listTrackers(ghBin, repository)
  const verdicts = []
  for (const tracker of trackers) {
    const comments = ghApi(ghBin, buildCommentsPath(repository, tracker.number), COMMENTS_JQ)
    // The full-page guard the lib's COMMENTS_PAGE_SIZE contract states
    // (#4118): a page that came back full may be page 1 of a longer
    // timeline, and the all-clear the classification keys on can sit
    // past it. A possibly-truncated timeline is never judged - the
    // same polarity rule the listing walk's cap carries, applied to
    // the one read that walks no further.
    if (commentsHitPageFull(comments.length)) {
      throw new Error(
        `comment timeline for #${tracker.number} possibly truncated: ` +
        `the page returned exactly ${COMMENTS_PAGE_SIZE} comments, so the ` +
        `timeline may hold more past page 1 and the all-clear can be among ` +
        `them; walk the timeline by hand (or raise COMMENTS_PAGE_SIZE) ` +
        `before judging this close`,
      )
    }
    const closeEvents = listCloseEvents(ghBin, repository, tracker.number)
    const trackerVerdicts = classifyTrackerCloses(
      comments.map(c => ({ body: c.body ?? '', created_at: c.created_at })),
      closeEvents,
      tracker.state,
      tracker.closed_at,
    )
    for (const verdict of trackerVerdicts) {
      verdicts.push({ number: tracker.number, closed_at: verdict.closedAt, ...verdict })
    }
  }
  return { trackers: trackers.length, verdicts }
}

/**
 * CLI entry, exported for in-process testing (the runCli convention of
 * the sibling gate scripts: v8 does not attribute subprocess coverage
 * back to the parent, so the exit-code wiring CI depends on is driven
 * through this seam instead of a spawn).
 *
 * Returns a POSIX exit code instead of calling process.exit.
 */
export function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = process.stdout,
  stderr = process.stderr,
  appendFile = appendFileSync,
  logger = log,
  ghBin: ghBinOverride,
  audit = auditRepository,
} = {}) {
  const ghBin = ghBinOverride || env.GH || 'gh'
  const mode = argv[0]
  if (mode === '--selftest') {
    // Three fixtures, one per judgeable shape: a finally-closed
    // tracker's close (no all-clear: violation), a reopened
    // tracker's two past closes (the #4131 shape the audit's own
    // listing filter used to hide), and the human-close arm's
    // #4158 shape (a User close with its ruling on the timeline,
    // no all-clear anywhere).
    const closedFixture = [
      { body: 'classification comment', created_at: '2026-12-08T09:46:51Z' },
      { body: 'claim comment', created_at: '2026-12-08T11:03:37Z' },
    ]
    const verdict = classifyClose(closedFixture, '2026-12-08T11:23:15Z')
    stdout.write(
      `burst-tracker close audit selftest: compliant=${verdict.compliant} (${verdict.reason})\n`,
    )
    const reopenedFixture = [
      { body: '## pull_request_target startup_failure burst\n\n(run table)', created_at: '2026-12-08T08:22:27Z' },
      { body: 'Reopened: the close condition is unmet.', created_at: '2026-12-08T19:20:55Z' },
    ]
    const reopenedVerdicts = classifyTrackerCloses(
      reopenedFixture,
      [
        { event: 'closed', created_at: '2026-12-08T14:07:19Z' },
        { event: 'closed', created_at: '2026-12-08T20:21:38Z' },
      ],
      'open',
      null,
    )
    stdout.write(
      `burst-tracker close audit selftest: reopened tracker closes=${reopenedVerdicts.length} ` +
      `violations=${reopenedVerdicts.filter(v => !v.compliant).length} ` +
      `(${reopenedVerdicts[0]?.reason ?? 'no verdict'})\n`,
    )
    const humanCloseFixture = [
      { body: '## pull_request_target startup_failure burst\n\n(the successor\'s opening run table)', created_at: '2026-12-10T08:27:10Z' },
      { body: 'The event gate is open; the filing is detector replay.', created_at: '2026-12-10T14:34:54Z' },
    ]
    const humanCloseVerdicts = classifyTrackerCloses(
      humanCloseFixture,
      [{ event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } }],
      'closed',
      '2026-12-10T14:34:56Z',
    )
    const humanCloseVerdict = humanCloseVerdicts[0]
    stdout.write(
      `burst-tracker close audit selftest: human-close compliant=${humanCloseVerdict?.compliant} ` +
      `(${humanCloseVerdict?.reason ?? 'no verdict'})\n`,
    )
    return 0
  }
  if (mode !== '--audit') {
    stderr.write(
      `check-burst-tracker-closes.mjs: expected --audit <owner/name> or --selftest (got ${JSON.stringify(mode ?? '')})\n`,
    )
    return 2
  }
  const repository = argv[1] || env.REPOSITORY
  if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    stderr.write(
      `check-burst-tracker-closes.mjs: --audit needs an owner/name repository (got ${JSON.stringify(repository ?? '')})\n`,
    )
    return 2
  }

  /**
   * Emits the refusal record (level error, status query_error, counts
   * unknown-shaped, the table's query_error rows) and returns exit 1.
   *
   * Shared by both refusal paths so their records cannot drift apart:
   * a dead query and a malformed baseline are the same refusal shape
   * - a broken audit must never read as a clean or at-baseline one -
   * and the record is emitted before the exit so the failure stays
   * grep-able on every refusal path (#4023).
   */
  const refuse = message => {
    logger.summary('burst-tracker-close-audit-summary', {
      level: 'error',
      status: 'query_error',
      trackers: 0,
      closes: 0,
      violations: 0,
    })
    appendStepSummaryTable(
      'Burst Tracker Close Audit',
      AUDIT_SUMMARY_ROWS.map(([key, label]) => [
        label,
        key === 'status' ? 'query_error' : 'unknown',
      ]),
      { env, appendFile },
    )
    stderr.write(`burst-tracker close audit: ${message}\n`)
    return 1
  }

  let verdicts
  let trackersAudited
  try {
    const auditResult = audit(ghBin, repository)
    verdicts = auditResult.verdicts
    trackersAudited = auditResult.trackers
  } catch (err) {
    // A dead query must fail the audit, never read as a clean one.
    return refuse(`query failed: ${err.message}`)
  }

  if (verdicts.length === 0) {
    stdout.write(`burst-tracker close audit: no ${BURST_TRACKER_TITLE} issues found\n`)
  }
  let violations = 0
  for (const verdict of verdicts) {
    const marker = verdict.compliant ? 'OK' : 'VIOLATION'
    if (!verdict.compliant) violations += 1
    stdout.write(
      `burst-tracker close audit: #${verdict.number} closed ${verdict.closed_at}: ${marker} - ${verdict.reason}\n`,
    )
  }

  // The settled-violation baseline (the console-marketplace #1365
  // port): resolved AFTER the verdict loop so the verdict lines above
  // print even when the baseline is malformed - the recorded facts
  // stay complete - but before the summary record, because a broken
  // comparison must not read as an at-baseline pass (exit 1, the
  // malformed-POLICY_CUTOFF refusal shape). A fresh breach (breach >
  // 0) carries the error level; the settled census keeps the warn
  // shape (the record builder holds the split).
  let auditBaseline
  try {
    auditBaseline = resolveAuditBaseline(env)
  } catch (err) {
    return refuse(err.message)
  }

  // Structured record + step-summary table on every path (#4023): a
  // clean run leaves "0 trackers" in the summary, so "the audit ran"
  // is distinguishable from "the audit never ran". The event name
  // stays a literal so the registry-drift scanner
  // (__tests__/render-ci-step-summary-registry-drift.test.mjs) keeps
  // finding this emission site.
  const record = buildAuditSummaryRecord({
    status: auditStatus(violations),
    trackers: trackersAudited,
    closes: verdicts.length,
    violations,
    baseline: auditBaseline,
  })
  logger.summary('burst-tracker-close-audit-summary', {
    level: record.level,
    status: record.status,
    trackers: record.trackers,
    closes: record.closes,
    violations: record.violations,
    ...(record.baseline !== undefined ? { baseline: record.baseline, breach: record.breach } : {}),
  })
  appendStepSummaryTable(
    'Burst Tracker Close Audit',
    AUDIT_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
    { env, appendFile },
  )
  return 0
}

// Run runCli() only when invoked as a script; skip on import so the
// behavior tests can exercise the wiring without spawning a process.
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runCli())
}

/**
 * burst-tracker-close-audit.test.mjs
 *
 * Unit tests for scripts/lib/burst-tracker-close-audit.mjs and the
 * runCli wiring of scripts/check-burst-tracker-closes.mjs - the
 * post-hoc observer of the burst-tracking issue's close condition
 * (issue #4106, ported from kubestellar/homebrew-tap's
 * scripts/check_burst_tracker_closes.py, the tap's #897/#913 lineage).
 *
 * Red-first verified against this repository's own 2026-12-08
 * instances: with the classification logic removed, every compliance
 * assertion below fails. The fixtures mirror the real timelines of
 * #4095 (comment bodies paraphrased; the timestamps, close times and
 * the heading shape are the contract being tested):
 *
 *   - the keyword-closed shape (PR #4096's relay-rewritten `Fixes`
 *     closed #4095 at 14:07:18Z; comments present, no all-clear);
 *   - the connection-closed shape (PR #4104's keywordless close at
 *     20:21:38Z rode the association sweep's `connected` event; the
 *     head cited the tracker with `Refs` only);
 *   - the compliant shape (the patrol's clean-window-body all-clear,
 *     then a maintainer closes with that comment as the evidence);
 *   - the reopen-comment shape (prose describing the close condition -
 *     what every collateral close produced - which must NOT count).
 *
 * The runCli tests drive the wiring in-process with an injectable
 * `audit` seam and a captured stdout (the runCli convention of the
 * sibling gate scripts, issue #3398 class: v8 does not attribute
 * subprocess coverage back to the parent).
 */
import { describe, it, expect } from 'vitest'
import {
  BURST_TRACKER_TITLE,
  CLEAN_WINDOW_HEADING,
  LISTING_PAGE_SIZE,
  LISTING_PAGE_CAP,
  COMMENTS_PAGE_SIZE,
  EVENTS_PAGE_SIZE,
  EVENTS_PAGE_CAP,
  EVENTS_JQ,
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
  AUDIT_BASELINE_VIOLATIONS_DEFAULT,
  AUDIT_SUMMARY_ROWS,
} from '../lib/burst-tracker-close-audit.mjs'
import { runCli } from '../check-burst-tracker-closes.mjs'
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The all-clear comment the patrol's clean-window-body mode renders
// (heading + the first detail rows; classifyClose pins only the heading).
const ALL_CLEAR_BODY =
  '## Clean window: pull_request_target startup_failure burst\n\n' +
  'The scheduled Actions-API patrol found **zero** `pull_request_target` ' +
  'workflow runs that concluded `startup_failure` in the last 26 hours.\n'

// The #4095 shape through both collateral closes: patrol table,
// triage, reopen rationale, stage notes - no all-clear anywhere.
const NO_ALL_CLEAR_TIMELINE = [
  { body: '## pull_request_target startup_failure burst\n\n(the patrol\'s opening run table)', created_at: '2026-12-08T08:22:27Z' },
  { body: 'Burst signature verified; sibling-correlated; no repo-local cause exists to fix.', created_at: '2026-12-08T10:14:13Z' },
  { body: 'Reopened: the close at 14:07:18Z was a closing-keyword artifact, and this tracker\'s close condition is unmet.', created_at: '2026-12-08T19:20:55Z' },
  { body: 'Stage note on the stage/040-covered-by-pr label: if the PR\'s merge closes this tracker, reopen it.', created_at: '2026-12-08T20:12:59Z' },
]

// The compliant shape: the patrol posted its all-clear, then a
// maintainer closed the issue with that comment as the evidence.
const ALL_CLEAR_TIMELINE = [
  { body: 'classification comment', created_at: '2026-12-08T08:30:00Z' },
  { body: ALL_CLEAR_BODY, created_at: '2026-12-09T08:24:00Z' },
]

// The #4095 reopen cycle's close events (five closes, five reopens,
// zero finally closed - the shape a closed-only listing cannot see;
// #4131). Two of the five suffice to pin the per-close verdict.
const REOPENED_TRACKER_CLOSE_EVENTS = [
  { event: 'closed', created_at: '2026-12-08T14:07:19Z' },
  { event: 'reopened', created_at: '2026-12-08T19:20:55Z' },
  { event: 'closed', created_at: '2026-12-08T20:21:38Z' },
  { event: 'reopened', created_at: '2026-12-08T21:28:39Z' },
]

// The #4143 successor's close, with the actor the events endpoint
// carries: the org owner's hand close (a `User` close with the
// detector-replay ruling on the timeline, 2026-12-10T14:34:56Z) -
// the first human close of a burst tracker this repository has
// recorded, and the shape the human-close arm (#4158) judges.
const OWNER_CLOSE_EVENTS = [
  { event: 'labeled', created_at: '2026-12-10T08:27:07Z' },
  { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { login: 'clubanderson', type: 'User' } },
]

// The same history as EVENTS_JQ projects it (actor collapsed to its
// type): the projection's output shape is what selectCloseEvents
// actually receives.
const OWNER_CLOSE_EVENTS_PROJECTED = [
  { event: 'labeled', created_at: '2026-12-10T08:27:07Z' },
  { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } },
]

describe('constants', () => {
  it('pins the tracker title to the patrol\'s dedup key', () => {
    expect(BURST_TRACKER_TITLE).toBe('Workflow failure: pull_request_target startup_failure burst')
  })

  it('pins the all-clear heading to the clean-window-body mode\'s first line', () => {
    // The heading is the only evidence the contract accepts, so it
    // must stay byte-identical to renderCleanWindowBody's first line
    // (lib/startup-failure-patrol.mjs); a drifted heading here would
    // make every compliant close read as a violation.
    expect(CLEAN_WINDOW_HEADING).toBe('## Clean window: pull_request_target startup_failure burst')
  })

  it('keeps the listing page size and the walk cap at the tap-mirrored values', () => {
    expect(LISTING_PAGE_SIZE).toBe(100)
    // The cap is a page count (50 pages = 5,000 closed items), not an
    // item count; it must stay well above the listing volume (the tap
    // crossed 900 closed items in December 2026) while bounding the walk.
    expect(LISTING_PAGE_CAP).toBe(50)
    expect(COMMENTS_PAGE_SIZE).toBe(100)
  })

  it('pins EVENTS_JQ to the actor-carrying projection (#4158)', () => {
    // The events projection must carry the close event's actor type
    // beside event/created_at: it is the human-close discriminator,
    // and the projection is the only place the raw events page's full
    // actor object gets collapsed. The login is deliberately NOT
    // projected - only the type discriminates - keeping the page in
    // kilobytes (the #4049 rationale this projection exists for).
    expect(EVENTS_JQ).toBe('map({event, created_at, actor: (if .actor == null then null else {type: .actor.type} end)})')
  })
})

describe('classifyClose', () => {
  it('a keyword-closed tracker with no all-clear is a violation', () => {
    // PR #4096's relay-rewritten Fixes keyword closed #4095 at
    // 14:07:18Z with the burst verifiably live. Whatever closed it,
    // the missing all-clear is the violation.
    const verdict = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-08T14:07:18Z')
    expect(verdict.compliant).toBe(false)
    expect(verdict.reason).toContain('no clean-window all-clear')
    expect(verdict.reason).toContain('2026-12-08T14:07:18Z')
  })

  it('a keywordless connection-closed tracker is the same violation', () => {
    // PR #4104's close at 20:21:38Z arrived through the association
    // sweep's connected event, with no closing keyword anywhere. The
    // audit must catch it the same way: it classifies the close, not
    // the mechanism.
    const verdict = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-08T20:21:38Z')
    expect(verdict.compliant).toBe(false)
    expect(verdict.reason).toContain('20:21:38Z')
  })

  it('a close with the patrol\'s all-clear on the timeline is compliant', () => {
    const verdict = classifyClose(ALL_CLEAR_TIMELINE, '2026-12-09T09:00:00Z')
    expect(verdict.compliant).toBe(true)
    expect(verdict.reason).toContain('all-clear present')
  })

  it('the all-clear counts regardless of which second it landed in', () => {
    // The runbook's contract is "close WITH that comment as the
    // evidence"; the all-clear is judged present, not time-ordered
    // against the close (the tap's ruling, kept identical so the two
    // audits cannot disagree on a shared timeline).
    const verdict = classifyClose(ALL_CLEAR_TIMELINE, '2026-12-09T08:00:00Z')
    expect(verdict.compliant).toBe(true)
  })

  it('an open tracker is not judged', () => {
    const verdict = classifyClose(NO_ALL_CLEAR_TIMELINE, null, 'open')
    expect(verdict.compliant).toBe(true)
    expect(verdict.reason).toContain('open')
  })

  it('prose describing the close condition does not count as the all-clear', () => {
    // Every reopen comment on #4095 described the close condition in
    // prose; only the patrol's rendered clean-window-body heading
    // counts, so prose cannot satisfy the contract.
    const proseTimeline = [
      {
        body:
          'Reopened: the close condition is unmet. What closes it: the burst clears AND a patrol window reports a clean pass.',
        created_at: '2026-12-08T19:20:55Z',
      },
    ]
    const verdict = classifyClose(proseTimeline, '2026-12-08T19:21:00Z')
    expect(verdict.compliant).toBe(false)
  })

  it('an all-clear heading after leading whitespace still counts', () => {
    // A comment body with a leading blank line or spaces still
    // carries the rendered heading; the trim tolerates re-paste
    // artifacts without letting other prefixes through.
    const verdict = classifyClose(
      [{ body: '\n  ' + ALL_CLEAR_BODY, created_at: '2026-12-09T08:24:00Z' }],
      '2026-12-09T09:00:00Z',
    )
    expect(verdict.compliant).toBe(true)
  })

  it('a heading embedded mid-comment does not count', () => {
    // The heading must start the comment (after whitespace); a
    // quoted or embedded mention is not the patrol's comment.
    const verdict = classifyClose(
      [{ body: 'context before\n' + ALL_CLEAR_BODY, created_at: '2026-12-09T08:24:00Z' }],
      '2026-12-09T09:00:00Z',
    )
    expect(verdict.compliant).toBe(false)
  })

  it('an empty timeline closed is a violation with an honest unknown-time read', () => {
    const verdict = classifyClose([], null)
    expect(verdict.compliant).toBe(false)
    expect(verdict.reason).toContain('unknown time')
  })

  it('tolerates a null comments array without crashing', () => {
    const verdict = classifyClose(null, '2026-12-08T20:21:38Z')
    expect(verdict.compliant).toBe(false)
  })

  it('a User close is compliant with no all-clear: a human close is its own evidence (#4158)', () => {
    // The successor's owner close (2026-12-10T14:34:56Z, actor type
    // User) carried the detector-replay ruling on its timeline. The
    // patrol deliberately never closes the tracker itself, so a human
    // close IS the contract's evidence - the same trust the all-clear
    // grants the patrol's comment (the runbook's post-close
    // verification paragraph; the console-marketplace sibling's #1262
    // arm). Without this arm the audit reports the one close this
    // repository most trusts as a standing false VIOLATION.
    const verdict = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-10T14:34:56Z', 'closed', 'User')
    expect(verdict.compliant).toBe(true)
    expect(verdict.reason).toContain('closed by a human')
    expect(verdict.reason).toContain('the all-clear requirement applies to bot closes')
  })

  it('a Bot close keeps the all-clear requirement unchanged (#4158)', () => {
    // Every collateral close in this repository's class was a bot
    // close (six of six on #4095), and that is the class the audit
    // exists to catch: the human-close arm must not widen to it.
    const verdict = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-08T14:07:19Z', 'closed', 'Bot')
    expect(verdict.compliant).toBe(false)
    expect(verdict.reason).toContain('no clean-window all-clear')
  })

  it('an unknown or missing actor type keeps the all-clear requirement (conservative read)', () => {
    // A close event with no readable actor (the pre-#4158 projection
    // shape, or an events read that omits it) cannot be shown to be a
    // human close, so it is judged on the all-clear alone - the same
    // conservative read a malformed created_at gets.
    const unknownActor = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-08T14:07:19Z', 'closed', 'unknown')
    expect(unknownActor.compliant).toBe(false)
    const noActor = classifyClose(NO_ALL_CLEAR_TIMELINE, '2026-12-08T14:07:19Z', 'closed', undefined)
    expect(noActor.compliant).toBe(false)
  })

  it('a User close with the all-clear on the timeline stays compliant on the all-clear reason', () => {
    // Both evidence classes can hold at once (a human closes after
    // the patrol's all-clear arrived): either is compliant, and the
    // reason names the all-clear (the more specific evidence) rather
    // than double-counting.
    const verdict = classifyClose(ALL_CLEAR_TIMELINE, '2026-12-09T09:00:00Z', 'closed', 'User')
    expect(verdict.compliant).toBe(true)
    expect(verdict.reason).toContain('all-clear present')
  })
})

describe('classifyTrackerCloses', () => {
  it('returns one verdict per close event on a reopened tracker (#4131)', () => {
    // The pristine audit hid this shape entirely: the tracker reads
    // open, the closed-only listing never selects it, and its five
    // recorded collateral closes produce zero verdicts. The per-close
    // classifier judges every close the history carries.
    const verdicts = classifyTrackerCloses(
      NO_ALL_CLEAR_TIMELINE,
      REOPENED_TRACKER_CLOSE_EVENTS,
      'open',
      null,
    )
    expect(verdicts).toHaveLength(2)
    expect(verdicts[0].closedAt).toBe('2026-12-08T14:07:19Z')
    expect(verdicts[1].closedAt).toBe('2026-12-08T20:21:38Z')
    expect(verdicts.every(v => !v.compliant)).toBe(true)
  })

  it('notes the reopen in each violation reason on an open tracker', () => {
    const verdicts = classifyTrackerCloses(
      NO_ALL_CLEAR_TIMELINE,
      REOPENED_TRACKER_CLOSE_EVENTS,
      'open',
      null,
    )
    expect(verdicts[0].reason).toContain('the tracker was reopened (state: open)')
  })

  it('an open tracker with no close events is not judged', () => {
    const verdicts = classifyTrackerCloses(NO_ALL_CLEAR_TIMELINE, [], 'open', null)
    expect(verdicts).toEqual([])
  })

  it('a compliant reopen cycle (all-clear then close then reopen) is OK', () => {
    // The all-clear is present-or-absent on the timeline, not
    // time-ordered against each close (the tap's ruling): a tracker
    // whose patrol all-clear landed before its close-and-reopen cycle
    // judges OK on every close after it.
    const verdicts = classifyTrackerCloses(
      ALL_CLEAR_TIMELINE,
      REOPENED_TRACKER_CLOSE_EVENTS,
      'open',
      null,
    )
    expect(verdicts).toHaveLength(2)
    expect(verdicts.every(v => v.compliant)).toBe(true)
  })

  it('a finally-closed tracker with no readable close events falls back to the listing closed_at', () => {
    // The events endpoint can lag or page oddly; the finally-closed
    // verdict must not silently disappear when it returns nothing.
    const verdicts = classifyTrackerCloses(NO_ALL_CLEAR_TIMELINE, [], 'closed', '2026-12-08T20:21:38Z')
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].closedAt).toBe('2026-12-08T20:21:38Z')
    expect(verdicts[0].compliant).toBe(false)
  })

  it('a finally-closed tracker with readable close events judges each close', () => {
    const verdicts = classifyTrackerCloses(
      NO_ALL_CLEAR_TIMELINE,
      REOPENED_TRACKER_CLOSE_EVENTS,
      'closed',
      '2026-12-08T23:48:13Z',
    )
    expect(verdicts).toHaveLength(2)
    expect(verdicts[0].reason).not.toContain('reopened (state: open)')
  })

  it('tolerates a null closeEvents array without crashing', () => {
    const verdicts = classifyTrackerCloses(NO_ALL_CLEAR_TIMELINE, null, 'open', null)
    expect(verdicts).toEqual([])
  })

  it('judges each close by its own actor: a history mixing a Bot and a User close returns one violation and one OK (#4158)', () => {
    // The #4143 shape beside the #4095 shape: the same audit walk
    // reads both trackers, and the per-close verdict must key on the
    // close event's own actor, not on the tracker's other closes.
    const mixedHistory = [
      { event: 'closed', created_at: '2026-12-08T14:07:19Z', actor: { type: 'Bot' } },
      { event: 'reopened', created_at: '2026-12-08T19:20:55Z' },
      { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } },
    ]
    const verdicts = classifyTrackerCloses(NO_ALL_CLEAR_TIMELINE, mixedHistory, 'closed', '2026-12-10T14:34:56Z')
    expect(verdicts).toHaveLength(2)
    expect(verdicts[0].compliant).toBe(false)
    expect(verdicts[1].compliant).toBe(true)
    expect(verdicts[1].reason).toContain('closed by a human')
  })

  it('the finally-closed fallback keeps the all-clear-only judgment (no actor in the listing read)', () => {
    // The listing projection carries no closer, so a finally-closed
    // tracker with no readable close events cannot be judged by
    // actor; it stays on the all-clear alone rather than guessing
    // (the same conservative read an unknown actor type gets).
    const verdicts = classifyTrackerCloses(NO_ALL_CLEAR_TIMELINE, [], 'closed', '2026-12-10T14:34:56Z')
    expect(verdicts).toHaveLength(1)
    expect(verdicts[0].compliant).toBe(false)
    expect(verdicts[0].reason).toContain('no clean-window all-clear')
  })
})

describe('query shaping', () => {
  it('builds the closed-issue listing path with state, page size and page', () => {
    expect(buildIssuesPath('kubestellar/console-kb', 1)).toBe(
      'repos/kubestellar/console-kb/issues?state=closed&per_page=100&page=1',
    )
    expect(buildIssuesPath('a/b', 3)).toContain('page=3')
  })

  it('builds the open-issue listing path for the reopened-tracker walk (#4131)', () => {
    expect(buildIssuesPath('kubestellar/console-kb', 1, 'open')).toBe(
      'repos/kubestellar/console-kb/issues?state=open&per_page=100&page=1',
    )
  })

  it('refuses an unknown listing state', () => {
    expect(() => buildIssuesPath('a/b', 1, 'all')).toThrow("state must be 'closed' or 'open'")
  })

  it('builds the per-tracker comments path', () => {
    expect(buildCommentsPath('kubestellar/console-kb', 4095)).toBe(
      'repos/kubestellar/console-kb/issues/4095/comments?per_page=100',
    )
  })

  it('builds the per-tracker close-event history path with page', () => {
    expect(buildEventsPath('kubestellar/console-kb', 4095)).toBe(
      'repos/kubestellar/console-kb/issues/4095/events?per_page=100&page=1',
    )
    expect(buildEventsPath('a/b', 867, 2)).toContain('page=2')
  })

  it('pages only while a listing page is full', () => {
    expect(hasMoreListingPages(100)).toBe(true)
    expect(hasMoreListingPages(99)).toBe(false)
    expect(hasMoreListingPages(0)).toBe(false)
  })

  it('flags the page cap exactly at the cap', () => {
    expect(listingHitPageCap(LISTING_PAGE_CAP)).toBe(true)
    expect(listingHitPageCap(LISTING_PAGE_CAP - 1)).toBe(false)
  })

  it('flags a full comment page as possibly truncated (#4118)', () => {
    // The per-tracker comment read is one page; a full page means the
    // timeline may continue past it, and the all-clear can be among
    // the unseen comments. The guard fires at exactly the page size
    // and not one below it (the boundary is a complete read).
    expect(commentsHitPageFull(COMMENTS_PAGE_SIZE)).toBe(true)
    expect(commentsHitPageFull(COMMENTS_PAGE_SIZE + 5)).toBe(true)
    expect(commentsHitPageFull(COMMENTS_PAGE_SIZE - 1)).toBe(false)
    expect(commentsHitPageFull(0)).toBe(false)
  })

  it('pages only while an events page is full, and flags the events cap', () => {
    // A missed close event is a missed verdict: the events history
    // walk carries the listing walk's polarity (page while full, fail
    // loudly at the cap) rather than the comment read's single-page
    // refusal.
    expect(hasMoreEventsPages(EVENTS_PAGE_SIZE)).toBe(true)
    expect(hasMoreEventsPages(EVENTS_PAGE_SIZE - 1)).toBe(false)
    expect(eventsHitPageCap(EVENTS_PAGE_CAP)).toBe(true)
    expect(eventsHitPageCap(EVENTS_PAGE_CAP - 1)).toBe(false)
  })
})

describe('selectCloseEvents', () => {
  it('keeps only closed events from the mixed history', () => {
    // #4095's day-two history held 28 labeled, 22 unlabeled, 20
    // commented, 15 cross-referenced, 5 closed and 5 reopened among
    // 112 events; only the closes are verdicts.
    const history = [
      { event: 'labeled', created_at: '2026-12-08T08:22:28Z' },
      { event: 'commented', created_at: '2026-12-08T09:46:51Z' },
      { event: 'closed', created_at: '2026-12-08T14:07:19Z' },
      { event: 'reopened', created_at: '2026-12-08T19:20:55Z' },
      { event: 'cross-referenced', created_at: '2026-12-08T19:38:22Z' },
      { event: 'closed', created_at: '2026-12-08T20:21:38Z' },
    ]
    const closes = selectCloseEvents(history)
    expect(closes).toEqual([
      { event: 'closed', created_at: '2026-12-08T14:07:19Z', actor: null },
      { event: 'closed', created_at: '2026-12-08T20:21:38Z', actor: null },
    ])
  })

  it('returns [] for a non-array history', () => {
    expect(selectCloseEvents(null)).toEqual([])
    expect(selectCloseEvents(undefined)).toEqual([])
  })

  it('tolerates a close event with a missing created_at', () => {
    const closes = selectCloseEvents([{ event: 'closed' }])
    expect(closes).toEqual([{ event: 'closed', created_at: null, actor: null }])
  })

  it('keeps the close event\'s actor beside event and created_at (#4158)', () => {
    // The human-close discriminator: the events endpoint carries each
    // close event's actor, and EVENTS_JQ projects its type. The
    // #4143 owner close (clubanderson, User) must survive the
    // selection so classifyClose can judge by closer.
    const closes = selectCloseEvents(OWNER_CLOSE_EVENTS)
    expect(closes).toEqual([
      { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } },
    ])
  })

  it('tolerates a close event with no actor (the pre-#4158 projection shape)', () => {
    // Old-shaped histories and non-close events carry no actor; the
    // selection must not crash on them, and the missing actor reads
    // as unknown downstream (the all-clear-only judgment).
    const closes = selectCloseEvents([{ event: 'closed', created_at: '2026-12-08T14:07:19Z' }])
    expect(closes).toEqual([{ event: 'closed', created_at: '2026-12-08T14:07:19Z', actor: null }])
  })
})

describe('selectBurstTrackers', () => {
  it('keeps only exact-title closed issues from the mixed listing', () => {
    // The listing carries every closed issue AND closed PR; the exact
    // title is the key (the patrol's own dedup key).
    const page = [
      { number: 4104, title: 'docs(runbooks): record the first patrol and canary runs', state: 'closed', closed_at: '2026-12-08T20:21:36Z' },
      { number: 4095, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' },
      { number: 4094, title: 'Workflow failure: Startup Failure Patrol', state: 'closed', closed_at: '2026-12-07T03:00:00Z' },
      { number: 4090, title: 'Workflow failure: pull_request_target startup_failure burst (Dec 7)', state: 'closed', closed_at: '2026-12-07T11:23:15Z' },
    ]
    const trackers = selectBurstTrackers(page)
    expect(trackers).toHaveLength(1)
    expect(trackers[0].number).toBe(4095)
    expect(trackers[0].closed_at).toBe('2026-12-08T20:21:38Z')
  })

  it('returns [] for a non-array page', () => {
    expect(selectBurstTrackers(null)).toEqual([])
    expect(selectBurstTrackers(undefined)).toEqual([])
  })
})

describe('summary record', () => {
  it('classifies violations as the detected state, not an audit failure', () => {
    expect(auditStatus(0)).toBe('pass')
    expect(auditStatus(3)).toBe('violations')
  })

  it('builds the bounded record with the warn level on violations', () => {
    expect(buildAuditSummaryRecord({ status: 'violations', trackers: 2, violations: 1, closes: 5, baseline: 1 })).toEqual({
      level: 'warn',
      status: 'violations',
      trackers: 2,
      closes: 5,
      violations: 1,
      baseline: 1,
      breach: 0,
    })
  })

  it('keeps query_error at the error level', () => {
    expect(buildAuditSummaryRecord({ status: 'query_error', trackers: 0, violations: 0 }).level).toBe('error')
  })

  it('carries the table rows in record-key order', () => {
    expect(AUDIT_SUMMARY_ROWS).toEqual([
      ['status', 'Status'],
      ['trackers', 'Trackers audited'],
      ['closes', 'Close events judged'],
      ['violations', 'Contract violations'],
      ['baseline', 'Settled-violation baseline'],
      ['breach', 'New violations (breach)'],
    ])
  })
})

describe('baseline and breach legs (issue #4229, the mp #1365 port)', () => {
  // The live census every patrol run since the per-close read landed
  // has reported: trackers 2 (#4143 owner-closed OK, #4095 reopened
  // then finally closed), 7 closes judged, 6 violations - all six on
  // #4095, all immutable (the all-clear can only land on an OPEN
  // tracker). The committed baseline carries exactly that census.
  it('commits the settled census: six violations, the #4095 war debt', () => {
    expect(AUDIT_BASELINE_VIOLATIONS_DEFAULT).toBe(6)
    expect(resolveAuditBaseline({})).toBe(6)
    expect(resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: '' })).toBe(6)
  })

  it('reads the steady state: the live census at its baseline, breach 0, warn level', () => {
    expect(
      buildAuditSummaryRecord({ status: 'violations', trackers: 2, violations: 6, closes: 7, baseline: 6 }),
    ).toEqual({
      level: 'warn',
      status: 'violations',
      trackers: 2,
      closes: 7,
      violations: 6,
      baseline: 6,
      breach: 0,
    })
  })

  it('reads a fresh breach: a seventh bot close beyond the settled six carries the error level', () => {
    // The one event the mode exists to catch. Pre-#4229 this read
    // level warn, status violations - byte-identical to the steady
    // state except the bare count, indistinguishable without a
    // hand-diffed run-over-run comparison.
    const record = buildAuditSummaryRecord({
      status: 'violations',
      trackers: 2,
      violations: 7,
      closes: 8,
      baseline: 6,
    })
    expect(record.level).toBe('error')
    expect(record.breach).toBe(1)
    expect(record.violations).toBe(7)
  })

  it('reads a census below the baseline as breach 0, the ratchet-down signal', () => {
    const record = buildAuditSummaryRecord({
      status: 'violations',
      trackers: 2,
      violations: 4,
      closes: 7,
      baseline: 6,
    })
    expect(record.level).toBe('warn')
    expect(record.breach).toBe(0)
    expect(record.baseline).toBe(6)
  })

  it('keeps a clean audit at the info/pass shape with the legs present', () => {
    expect(
      buildAuditSummaryRecord({ status: 'pass', trackers: 0, violations: 0, closes: 0, baseline: 6 }),
    ).toEqual({
      level: 'info',
      status: 'pass',
      trackers: 0,
      closes: 0,
      violations: 0,
      baseline: 6,
      breach: 0,
    })
  })

  it('resolves the env override, including the strict zero baseline', () => {
    expect(resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: '0' })).toBe(0)
    expect(resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: '12' })).toBe(12)
    // The strict zero read: every violation is a breach.
    const record = buildAuditSummaryRecord({
      status: 'violations',
      trackers: 2,
      violations: 6,
      closes: 7,
      baseline: 0,
    })
    expect(record.level).toBe('error')
    expect(record.breach).toBe(6)
  })

  it('refuses a malformed baseline instead of reading it as an at-baseline pass', () => {
    expect(() => resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: 'xyz' })).toThrow(
      /AUDIT_BASELINE_VIOLATIONS must be a non-negative integer/,
    )
    expect(() => resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: '-1' })).toThrow(
      /AUDIT_BASELINE_VIOLATIONS must be a non-negative integer/,
    )
    expect(() => resolveAuditBaseline({ AUDIT_BASELINE_VIOLATIONS: '2.5' })).toThrow(
      /AUDIT_BASELINE_VIOLATIONS must be a non-negative integer/,
    )
  })
})

describe('runCli wiring', () => {
  /** Captures writes into a string. */
  function capture() {
    const chunks = []
    return {
      stdout: { write: s => chunks.push(s) },
      stderr: { write: s => chunks.push(s) },
      text: () => chunks.join(''),
    }
  }

  /** A summary-capturing logger stub. */
  function loggerStub() {
    const lines = []
    return {
      lines,
      summary: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
    }
  }

  const COMPLIANT_AUDIT = () => ({
    trackers: 2,
    verdicts: [
      { number: 4090, closed_at: '2026-12-07T11:23:15Z', compliant: false, reason: 'closed at 2026-12-07T11:23:15Z with no clean-window all-clear comment on its timeline' },
      { number: 4091, closed_at: '2026-12-09T09:00:00Z', compliant: true, reason: 'clean-window all-clear present on the timeline' },
    ],
  })

  it('prints one verdict line per closed tracker and exits 0 with historical violations', () => {
    // The tap's ruling, kept identical: historical violations are
    // recorded facts, not gate regressions; only a failed query exits 1.
    const out = capture()
    const code = runCli({ argv: ['--audit', 'kubestellar/console-kb'], env: {}, stdout: out.stdout, stderr: out.stderr, audit: COMPLIANT_AUDIT })
    expect(code).toBe(0)
    expect(out.text()).toContain('#4090 closed 2026-12-07T11:23:15Z: VIOLATION')
    expect(out.text()).toContain('#4091 closed 2026-12-09T09:00:00Z: OK')
  })

  it('emits the structured summary record with the violations status', () => {
    const out = capture()
    const logger = loggerStub()
    runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: {},
      stdout: out.stdout,
      stderr: out.stderr,
      logger,
      audit: COMPLIANT_AUDIT,
    })
    expect(logger.lines[0]).toBe(
      '{"event":"burst-tracker-close-audit-summary","level":"warn","status":"violations","trackers":2,"closes":2,"violations":1,"baseline":6,"breach":0}',
    )
  })

  it('emits the breach legs from the env override: a fresh breach reads the error level (issue #4229)', () => {
    // Red-first against the pristine CLI: no baseline resolution, no
    // breach legs, and a census over the baseline reads level warn -
    // the indistinguishable-from-steady-state shape the port fixes.
    // The COMPLIANT_AUDIT census carries one violation; a baseline of
    // zero makes that one violation a fresh breach (the strict read
    // a by-hand re-audit uses to force the breach arithmetic).
    const out = capture()
    const logger = loggerStub()
    const code = runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: { AUDIT_BASELINE_VIOLATIONS: '0' },
      stdout: out.stdout,
      stderr: out.stderr,
      logger,
      audit: COMPLIANT_AUDIT,
    })
    expect(code).toBe(0)
    expect(logger.lines[0]).toBe(
      '{"event":"burst-tracker-close-audit-summary","level":"error","status":"violations","trackers":2,"closes":2,"violations":1,"baseline":0,"breach":1}',
    )
    // The verdict lines stay complete on the breach path.
    expect(out.text()).toContain('#4090 closed 2026-12-07T11:23:15Z: VIOLATION')
    expect(out.text()).toContain('#4091 closed 2026-12-09T09:00:00Z: OK')
  })

  it('exits 1 on a malformed baseline, after printing the verdict lines, with the refusal record emitted', () => {
    // A broken comparison must not read as an at-baseline pass: the
    // record reads query_error-shaped (the malformed-refusal shape),
    // the verdict lines above it stay complete, and the exit carries
    // the refusal.
    const out = capture()
    const logger = loggerStub()
    const code = runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: { AUDIT_BASELINE_VIOLATIONS: 'not-a-number' },
      stdout: out.stdout,
      stderr: out.stderr,
      logger,
      audit: COMPLIANT_AUDIT,
    })
    expect(code).toBe(1)
    expect(out.text()).toContain('#4090 closed 2026-12-07T11:23:15Z: VIOLATION')
    expect(out.text()).toContain('#4091 closed 2026-12-09T09:00:00Z: OK')
    expect(logger.lines[0]).toContain('"status":"query_error"')
    expect(logger.lines[0]).toContain('"level":"error"')
    expect(out.text()).toContain('AUDIT_BASELINE_VIOLATIONS must be a non-negative integer')
  })

  it('writes the step-summary table only when GITHUB_STEP_SUMMARY is set', () => {
    const out = capture()
    const appended = []
    runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: { GITHUB_STEP_SUMMARY: '/tmp/summary.md' },
      stdout: out.stdout,
      stderr: out.stderr,
      logger: loggerStub(),
      appendFile: (p, c) => appended.push([p, c]),
      audit: () => ({ trackers: 0, verdicts: [] }),
    })
    expect(appended).toHaveLength(1)
    expect(appended[0][1]).toContain('## Burst Tracker Close Audit')
    expect(appended[0][1]).toContain('| Status | pass |')
    expect(appended[0][1]).toContain('| Trackers audited | 0 |')
    // The baseline/breach rows ride the same table (the #4197
    // convention: a record field without a row is invisible in the
    // one surface a green run leaves behind).
    expect(appended[0][1]).toContain('| Settled-violation baseline | 6 |')
    expect(appended[0][1]).toContain('| New violations (breach) | 0 |')

    const out2 = capture()
    const appended2 = []
    runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: {},
      stdout: out2.stdout,
      stderr: out2.stderr,
      logger: loggerStub(),
      appendFile: (p, c) => appended2.push([p, c]),
      audit: () => ({ trackers: 0, verdicts: [] }),
    })
    expect(appended2).toHaveLength(0)
    expect(out2.text()).toContain('no ')
    expect(out2.text()).toContain(BURST_TRACKER_TITLE)
  })

  it('exits 1 and records query_error when the audit query fails', () => {
    // A dead query must never read as a clean audit: the record is
    // emitted first (level error, status query_error), then the exit
    // carries it.
    const out = capture()
    const logger = loggerStub()
    const code = runCli({
      argv: ['--audit', 'kubestellar/console-kb'],
      env: {},
      stdout: out.stdout,
      stderr: out.stderr,
      logger,
      audit: () => {
        throw new Error('gh api repos/kubestellar/console-kb/issues failed (exit 1): not found')
      },
    })
    expect(code).toBe(1)
    expect(logger.lines[0]).toContain('"status":"query_error"')
    expect(logger.lines[0]).toContain('"level":"error"')
    expect(out.text()).toContain('query failed')
  })

  it('exits 2 on a missing mode or a malformed repository', () => {
    const out = capture()
    expect(runCli({ argv: [], env: {}, stdout: out.stdout, stderr: out.stderr })).toBe(2)
    expect(runCli({ argv: ['--audit'], env: {}, stdout: out.stdout, stderr: out.stderr })).toBe(2)
    expect(runCli({ argv: ['--audit', 'not-a-repo'], env: {}, stdout: out.stdout, stderr: out.stderr })).toBe(2)
    expect(out.text()).toContain('expected --audit')
  })

  it('selftest prints both fixture verdicts and exits 0', () => {
    const out = capture()
    const code = runCli({ argv: ['--selftest'], env: {}, stdout: out.stdout, stderr: out.stderr })
    expect(code).toBe(0)
    expect(out.text()).toContain('compliant=false')
    // The reopened-tracker fixture: two closes, two violations, the
    // #4131 shape the closed-only walk hid.
    expect(out.text()).toContain('reopened tracker closes=2 violations=2')
    // The human-close fixture: the #4143 owner-close shape, OK on
    // the User-close arm (#4158).
    expect(out.text()).toContain('human-close compliant=true')
    expect(out.text()).toContain('closed by a human')
  })
})

describe('helper layer in-process (ghBin stub through runCli)', () => {
  // The #3398 class fix for this script: the helper layer under the
  // runCli seam (ghApi, listClosedTrackers, auditRepository) was
  // measured only through the spawn-level CLI suite, so v8 did not
  // attribute it. Driving runCli with a ghBin pointing at a stub
  // script executes the helpers in-process - the real audit default,
  // not the injected `audit` stub the wiring tests above use.

  /** Captures writes into a string. */
  function capture() {
    const chunks = []
    return {
      stdout: { write: s => chunks.push(s) },
      stderr: { write: s => chunks.push(s) },
      text: () => chunks.join(''),
    }
  }

  /**
   * Writes a shell gh stub serving one scripted `gh api` call per
   * invocation, keyed by path substring - the same heredoc shape the
   * spawn suite's writeGhStub (burst-tracker-close-audit-cli.test.mjs)
   * has always used.
   *
   * Why shell and not the Node script this used to write: the
   * cap-walk tests drive LISTING_PAGE_CAP + 1 (51) and
   * EVENTS_PAGE_CAP + 1 (21) sequential stub invocations, and each
   * Node stub start paid a full node startup plus a parse of the
   * ~480KB route table the stub embeds as a JSON literal. Measured on
   * this host (2026-12-24, load 30-50): 51 Node-stub spawns cost
   * 20.5-107.9s across 60 runs - past the tests' 30s timeouts on most
   * runs, the third timeout bump in the class's history (#4191,
   * #4316, then the 97af8e92/751f092e 30s raises) - while the same
   * 51 routes served by this shell heredoc shape cost 1.1-1.3s
   * (shell startup is ~2ms and `cat` never parses the table; the
   * kernel reads the heredoc straight off the script file). The
   * walk's polarity, not its per-spawn cost, is what the tests pin,
   * so the cheap stub keeps the coverage and drops the flake class
   * instead of chasing it with a fourth timeout raise.
   *
   * A `null` payload keeps the dead-query semantics the Node stub
   * carried: the route matches, the stub exits 1.
   */
  function writeGhStub(dir, routes) {
    const ghPath = join(dir, 'gh')
    const script = [
      '#!/bin/sh',
      ...routes.map(([needle, payload]) =>
        payload === null
          ? `case "$*" in *"${needle}"*) echo "gh api: Not Found" >&2; exit 1;; esac`
          : `case "$*" in *"${needle}"*) cat <<'JSON'\n${JSON.stringify(payload)}\nJSON\nexit 0;; esac`
      ),
      'echo "gh api: no scripted route matched: $*" >&2',
      'exit 1',
    ].join('\n')
    writeFileSync(ghPath, script)
    chmodSync(ghPath, 0o755)
    return ghPath
  }

  /** A full listing page of plain closed non-tracker issues. */
  function fillerPage(size, first) {
    return Array.from({ length: size }, (_, i) => ({
      number: first + i,
      title: `closed item #${first + i}`,
      state: 'closed',
      closed_at: '2026-12-08T00:00:00Z',
    }))
  }

  it('walks the paged listing and returns one verdict per tracker through the real audit', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-ip-'))
    try {
      const page1 = fillerPage(98, 4000)
      page1.push(
        { number: 4095, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' },
        { number: 4090, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-09T09:00:00Z' },
      )
      const page2 = fillerPage(1, 3999)
      const gh = writeGhStub(dir, [
        // Needles carry '&' so 'page=1' cannot match inside 'per_page=100'.
        ['state=closed&per_page=100&page=1', page1],
        ['state=closed&per_page=100&page=2', page2],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', NO_ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4090/comments', ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4095/events', []],
        ['issues/4090/events', []],
      ])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(0)
      expect(out.text()).toContain('#4095 closed 2026-12-08T20:21:38Z: VIOLATION')
      expect(out.text()).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judges a reopened tracker found in the open listing: one VIOLATION per past close (#4131)', () => {
    // Red-first verified against the pristine audit: the closed-only
    // listing never selects an open tracker, so #4095's five recorded
    // collateral closes produced zero verdicts while the wired patrol
    // step reported `trackers: 0` pass over a live incident. The
    // two-state walk plus the close-event history read returns one
    // verdict per close.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-reopened-'))
    try {
      const openPage = [
        { number: 4001, title: 'some ordinary open issue', state: 'open', closed_at: null },
        { number: 4095, title: BURST_TRACKER_TITLE, state: 'open', closed_at: null },
      ]
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', []],
        ['state=open&per_page=100&page=1', openPage],
        ['issues/4095/comments', NO_ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4095/events', REOPENED_TRACKER_CLOSE_EVENTS],
      ])
      const out = capture()
      const lines = []
      const logger = { summary: (event, fields) => lines.push(JSON.stringify({ event, ...fields })) }
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        logger,
        ghBin: gh,
      })
      expect(code).toBe(0)
      expect(out.text()).toContain('#4095 closed 2026-12-08T14:07:19Z: VIOLATION')
      expect(out.text()).toContain('#4095 closed 2026-12-08T20:21:38Z: VIOLATION')
      expect(out.text()).toContain('the tracker was reopened (state: open)')
      // The record distinguishes trackers from closes: 1 tracker, 2
      // closes judged, 2 violations - below the committed baseline
      // of six, so the breach reads 0 (the ratchet-down signal, not
      // a fresh breach).
      expect(lines[0]).toBe(
        '{"event":"burst-tracker-close-audit-summary","level":"warn","status":"violations","trackers":1,"closes":2,"violations":2,"baseline":6,"breach":0}',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports the owner-closed successor as OK through the real audit walk (#4158)', () => {
    // Red-first against the pristine audit: the #4143 shape (a
    // finally-closed tracker whose only close event carries
    // actor.type User) reports VIOLATION, because classifyClose has
    // no human-close arm and selectCloseEvents drops the actor. With
    // the arm, the same walk reads the close event's actor and
    // returns OK - the fix's live shape, verified by hand against
    // kubestellar/console-kb (the seventh standing violation was
    // exactly this fixture's timeline).
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-human-'))
    try {
      const tracker = [
        { number: 4143, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-10T14:34:56Z' },
      ]
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4143/comments', NO_ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4143/events', OWNER_CLOSE_EVENTS_PROJECTED],
      ])
      const out = capture()
      const lines = []
      const logger = { summary: (event, fields) => lines.push(JSON.stringify({ event, ...fields })) }
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        logger,
        ghBin: gh,
      })
      expect(code).toBe(0)
      expect(out.text()).toContain('#4143 closed 2026-12-10T14:34:56Z: OK')
      expect(out.text()).toContain('closed by a human')
      expect(out.text()).not.toContain('#4143 closed 2026-12-10T14:34:56Z: VIOLATION')
      // One tracker, one close judged, zero violations: the standing
      // false violation is gone from the record too (and the breach
      // legs stay present at the zero-violation pass).
      expect(lines[0]).toBe(
        '{"event":"burst-tracker-close-audit-summary","level":"info","status":"pass","trackers":1,"closes":1,"violations":0,"baseline":6,"breach":0}',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judges the same tracker once when both listings select it (dedup by number)', () => {
    // A close landing between the two listing reads can put the same
    // tracker number in both walks; the audit must not double-judge.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-dedup-'))
    try {
      const tracker = { number: 4095, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' }
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', [tracker]],
        ['state=open&per_page=100&page=1', [{ ...tracker, state: 'open', closed_at: null }]],
        ['issues/4095/comments', NO_ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4095/events', REOPENED_TRACKER_CLOSE_EVENTS],
      ])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(0)
      // Two verdict lines total (two closes), not four.
      const verdictLines = out.text().split('\n').filter(l => l.includes(': VIOLATION') || l.includes(': OK'))
      expect(verdictLines).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // The events-cap twin spawns EVENTS_PAGE_CAP + 1 = 21 stub `gh`
  // processes through the same shell heredoc stub (see writeGhStub):
  // ~0.5s total (the 751f092e 30s timeout stays as headroom; the walk's
  // polarity, not its speed, is what this pins).
  it('refuses to judge a close-event history still full at the events cap', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-events-cap-'))
    try {
      // Every events page comes back full, so the history walk hits
      // its cap and must refuse rather than judge a truncated read -
      // a missed close event is a missed verdict.
      const tracker = { number: 4095, title: BURST_TRACKER_TITLE, state: 'open', closed_at: null }
      const fullEventsPage = () =>
        Array.from({ length: EVENTS_PAGE_SIZE }, (_, i) => ({
          event: 'labeled',
          created_at: '2026-12-08T10:00:00Z',
        }))
      const routes = [
        ['state=closed&per_page=100&page=1', []],
        ['state=open&per_page=100&page=1', [tracker]],
        ['issues/4095/comments', NO_ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ...Array.from({ length: EVENTS_PAGE_CAP + 1 }, (_, i) => [
          `issues/4095/events?per_page=${EVENTS_PAGE_SIZE}&page=${i + 1}`,
          fullEventsPage(),
        ]),
      ]
      const gh = writeGhStub(dir, routes)
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(1)
      expect(out.text()).toContain('close-event history for #4095 still full at page')
      expect(out.text()).toContain('refusing to audit a possibly truncated read')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stops the walk at a short page (no further gh api call is made)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-short-'))
    try {
      // A short page ends the walk. The stub scripts no page-2 route:
      // if the walk did ask for page 2, the stub would exit 1 and the
      // run would surface as query_error exit 1, not the clean exit 0
      // with the verdict line the assertions below require.
      const page1 = [
        { number: 4090, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-09T09:00:00Z' },
      ]
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', page1],
        ['state=open&per_page=100&page=1', []],
        ['issues/4090/comments', ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4090/events', []],
      ])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(0)
      expect(out.text()).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // The cap-walk test spawns LISTING_PAGE_CAP + 1 stub `gh` processes.
  // The stub is the shell heredoc shape (see writeGhStub), so 51 spawns
  // cost ~1.2s (measured 2026-12-24, load 30-50: 1.1-1.3s, vs 20.5-107.9s
  // for the Node-stub shape this suite used before, which is why the
  // test first carried the 97af8e92 30s timeout - kept now as headroom,
  // the walk's polarity, not its speed, is what this pins).
  it('refuses to audit a listing still full at the page cap (truncation polarity)', { timeout: 30_000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-cap-'))
    try {
      // Every listing page comes back full, so the walk reaches the
      // cap and must refuse rather than audit a truncated read.
      const fullPage = () => fillerPage(LISTING_PAGE_SIZE, 5000)
      const routes = Array.from({ length: LISTING_PAGE_CAP + 1 }, (_, i) => [`state=closed&per_page=100&page=${i + 1}`, fullPage()])
      const gh = writeGhStub(dir, routes)
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(1)
      expect(out.text()).toContain('still full at page')
      expect(out.text()).toContain('refusing to audit a truncated read')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to judge a possibly-truncated comment timeline (#4118 guard)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-tl-'))
    try {
      const page1 = [
        { number: 4090, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-09T09:00:00Z' },
      ]
      // Exactly COMMENTS_PAGE_SIZE comments: the page may be page 1 of
      // a longer timeline, so the all-clear can sit past it. The
      // verdict must be refused loudly, never guessed.
      const comments = Array.from({ length: COMMENTS_PAGE_SIZE }, (_, i) => ({
        body: `patrol comment #${i}`,
        created_at: '2026-12-08T10:00:00Z',
      }))
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', page1],
        ['state=open&per_page=100&page=1', []],
        ['issues/4090/comments', comments],
      ])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(1)
      expect(out.text()).toContain('possibly truncated')
      expect(out.text()).toContain('#4090')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 with query_error when the listing query dies (a dead query is never a clean audit)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-dead-'))
    try {
      const gh = writeGhStub(dir, [['state=closed&per_page=100&page=1', null]])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(1)
      expect(out.text()).toContain('query failed')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('parses a single-object gh response into a one-element array (ghApi array-shape tolerance)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-obj-'))
    try {
      // gh api --jq over a single match returns a JSON object, not an
      // array; ghApi wraps it so the listing walk stays array-shaped.
      const page1 = { number: 4090, title: BURST_TRACKER_TITLE, state: 'closed', closed_at: '2026-12-09T09:00:00Z' }
      const gh = writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', page1],
        ['state=open&per_page=100&page=1', []],
        ['issues/4090/comments', ALL_CLEAR_TIMELINE.map(c => ({ body: c.body, created_at: c.created_at }))],
        ['issues/4090/events', []],
      ])
      const out = capture()
      const code = runCli({
        argv: ['--audit', 'kubestellar/console-kb'],
        env: {},
        stdout: out.stdout,
        stderr: out.stderr,
        ghBin: gh,
      })
      expect(code).toBe(0)
      expect(out.text()).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

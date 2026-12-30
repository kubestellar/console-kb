#!/usr/bin/env node
/**
 * CLI entry point for the Actions-API `startup_failure` patrol the
 * runbook's spec 1 proposes (runbooks/incident-response-scheduled-
 * workflow-failure.md, "Prevention (specs tracked, not implemented)",
 * from #3980). The pure half lives in
 * scripts/lib/startup-failure-patrol.mjs; this file holds the process
 * plumbing, mirroring scripts/workflow-failure-notify.mjs's shape for
 * the alert workflow.
 *
 * Modes:
 *   node scripts/startup-failure-patrol.mjs list-runs
 *     Queries the Actions API for runs concluded `startup_failure`,
 *     filters to the burst class (event `pull_request_target`, applied
 *     server-side by the --jq projection) and the last LOOKBACK_HOURS
 *     hours (default 26) at or after the enabling Actions policy's
 *     activation, and prints one TSV line per run:
 *     <run-id>\t<workflow-name>\t<created-at>\t<branch>.
 *     Prints nothing (exit 0) when the window is clean. Exits 1 on a
 *     failed query so a dead patrol never reports a false all-clear.
 *   node scripts/startup-failure-patrol.mjs patrol-body
 *     Renders the markdown body for the burst issue/comment from the
 *     TSV on stdin (the output of list-runs).
 *   node scripts/startup-failure-patrol.mjs clean-window-body
 *     Renders the resolution-comment body a clean window (run_count 0)
 *     posts on the still-open burst-tracking issue: the tracker's
 *     close condition ("the burst clears and a patrol window reports
 *     a clean pass") has no detector for its second half while every
 *     post-list workflow step is gated on run_count != '0'. Does NOT
 *     close the issue - ending an incident stays a human act.
 *   node scripts/startup-failure-patrol.mjs patrol-summary
 *     Emits the single-line structured outcome record
 *     `startup-failure-patrol-summary` (level, status, run_count,
 *     stuck_status, stuck_run_count, stuck_action,
 *     stuck_inprogress_status, stuck_inprogress_run_count,
 *     stuck_inprogress_action, unvalidated_status,
 *     unvalidated_run_count, unvalidated_action, event_caller_status,
 *     event_caller_run_count, event_caller_action, lookback_hours,
 *     action) via lib/logger.mjs's summary() helper - level being
 *     the derived error/info severity the logger computes from the
 *     five windows' query_error states - plus the
 *     $GITHUB_STEP_SUMMARY table when that variable is set.
 *     Meant for the workflow's final `if: always()` step so the
 *     record appears on every exit path: the patrol is the only
 *     detector for its class, so its own outcome record is the one
 *     place a silently skipped or failing patrol would otherwise
 *     leave nothing grep-able behind. One patrol-summary record
 *     measures five detector windows - the burst window (the
 *     list step's PATROL_STATUS/RUN_COUNT pair), the stuck-queued
 *     window (the stuck legs, issue #4188/#4197), the
 *     stuck-inprogress window (the stuck-inprogress legs, issue
 *     #4532), the merged-without-validation window (the unvalidated
 *     legs, the docs #7929 port) and the event-caller window (the
 *     event-caller legs, issue #4311) - each carrying its status,
 *     run count and arm action beside the run-wide action leg.
 *   node scripts/startup-failure-patrol.mjs stuck-queued-count
 *     The stuck-run observer (the run-that-never-starts class, the
 *     port of kubestellar-mcp's stuck-queued-count #1552; console
 *     #25722 and docs #7905 are the Node siblings): counts the
 *     repository's workflow runs that are STILL `queued` older than
 *     a threshold. No existing detector can see this class - the
 *     canary steps count the alert's and the patrol's own runs,
 *     list-runs queries runs that CONCLUDED `startup_failure`, and
 *     every notify-style alert fires on a failure conclusion - a run
 *     that never starts has no conclusion, no jobs and no events, so
 *     it sits invisible in the Actions tab forever while a
 *     PR-gating workflow stuck this way would block its merge with a
 *     pending check no gate can red. The sibling evidence: console
 *     35 live instances (oldest 2026-03-05), docs 27 (oldest
 *     2026-05-12), mcp 1; this repository 0 today, which is when the
 *     detector should land. Queries
 *     `repos/<repo>/actions/runs?status=queued&created=*..<before>`
 *     (the server-side window excludes legitimately-queued young
 *     runs: this repository's queue latency is ~0s, so
 *     STUCK_THRESHOLD_HOURS defaults to 6, far above any legitimate
 *     delay) and prints `run_count=<N>` where N is the API's
 *     server-computed total_count (per_page=1, the same exact-total
 *     mechanism the canary count modes use), plus the status
 *     vocabulary line. A non-zero count is the DETECTED state and
 *     still exits 0: the alarm branch (filing the stuck-run issue)
 *     belongs to the caller. A failed or unparsable query exits 1
 *     with no count line, so a dead query can never read as a clean
 *     window.
 *   node scripts/startup-failure-patrol.mjs stuck-inprogress-count
 *     The finished-jobs residue observer (the sibling class of the
 *     stuck-queued window above - the console-marketplace #1544/#1545
 *     landed shape, its homebrew-tap sibling #1251): counts the
 *     repository's workflow runs that are STILL `in_progress` older
 *     than a threshold. A run stuck this way has jobs that ran and
 *     completed while the run-level record never closed, so it is
 *     invisible from both sides every existing detector reads: no
 *     conclusion (every conclusion-reading arm - the alert's
 *     workflow_run arms, list-runs, the unvalidated and event-caller
 *     windows - sees nothing) and a live-looking age (every
 *     newest-run liveness read treats the stuck run's updates as
 *     activity, so a workflow whose every run sticks reads as
 *     alive). The worst case is a PR-gating workflow stuck this way:
 *     the check sits in progress forever with green jobs behind it,
 *     silently blocking the merge. The class is org-proven, not
 *     hypothetical: console's Label Helper run 30165202220 sat
 *     `in_progress`, `conclusion=null` for five months while its one
 *     and only job completed success seven seconds in (console
 *     #26612 - found only because an agent replayed the runs query
 *     WITH the status filter; console's own patrol queried without
 *     it and only ever inspected the newest 30 runs). This
 *     repository holds zero today, which is when the detector should
 *     land. Queries
 *     `repos/<repo>/actions/runs?status=in_progress&created=*..<before>`
 *     (the server-side window excludes legitimately-executing young
 *     runs: STUCK_INPROGRESS_THRESHOLD_HOURS defaults to 6, far above
 *     any legitimate job duration here) and prints `run_count=<N>`
 *     where N is the API's server-computed total_count (per_page=1,
 *     the same exact-total mechanism the queued twin uses), plus the
 *     status vocabulary line. A non-zero count is the DETECTED state
 *     and still exits 0: the alarm branch (filing the stuck-run
 *     issue) belongs to the caller. A failed or unparsable query
 *     exits 1 with no count line, so a dead query can never read as a
 *     clean window.
 *   node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count
 *     The merged-without-validation observer (the port of docs'
 *     #7929, with the #4213 head comparison): counts the
 *     repository's `pull_request` runs that concluded `failure` with
 *     ZERO jobs AT THE PR'S FINAL HEAD - the record a fork PR leaves
 *     when prow's tide merges it while its GitHub Actions workflows
 *     were never approved (the runs never start; GitHub flips them
 *     to `failure` at merge time with total_count: 0 from the jobs
 *     endpoint and 404 logs). No existing detector can see this
 *     class: list-runs queries `startup_failure` (these are
 *     `failure`), stuck-queued-count queries runs still `queued`
 *     (these concluded), and a `workflow_run`-triggered arm can never
 *     observe a run that never started. The live instances (this
 *     repository's PR #4161/#4167: 6 zero-job red runs each, merged
 *     2026-12-11 while carrying `needs-ok-to-test`; docs #7909/#7917
 *     and the marketplace/tap siblings carry more). Queries
 *     `repos/<repo>/actions/runs?status=failure&event=pull_request&created=<since>..*`
 *     page-wise, then one `repos/<repo>/actions/runs/<id>/jobs`
 *     total_count per candidate, then - for each zero-job run - the
 *     PR resolution that compares the run's head to the PR's current
 *     head (`commits/<sha>/pulls` first, the `pulls?head=<owner>:<branch>`
 *     fork recovery when that answers empty, the docs #7953/#7954
 *     blind spot), and prints `run_count=<N>` plus
 *     `status=clean|detected|query_error`. A zero-job run at a
 *     SUPERSEDED head (a fork PR approved mid-flight: pre-approval
 *     pushes leave the same zero-job records while the merged
 *     content ran green at its final head) and a run whose PR closed
 *     unmerged (content never landed) do NOT count; a dead PR
 *     resolution COUNTS (never reads as excluded). A non-zero count
 *     is the DETECTED state and still exits 0: the alarm branch
 *     (filing the unvalidated-merge issue) belongs to the caller. A
 *     failed or unparsable query - any stage - exits 1 with no count
 *     line, so a dead query can never read as a clean window.
 *   node scripts/startup-failure-patrol.mjs event-caller-failure-count
 *     The event-triggered reusable-caller observer (issue #4311):
 *     counts this repository's startup_failure runs, inside the
 *     window, whose workflow name is one of the five event-triggered
 *     reusable-caller workflows no other startup-failure detector
 *     can see (add-help-wanted, assignment-helper, copilot-dco,
 *     feedback, label-helper - they fire on `issues`,
 *     `issue_comment` and `pull_request` events, so the alert's
 *     workflow_run watch list never arms for them, the patrol's
 *     burst projection filters to pull_request_target, and the
 *     staleness table keys on `schedule:`-bearing files only; a
 *     `workflow_run` arm can never observe a startup_failure source
 *     run at all). One repository-wide runs query over the window,
 *     the name filter riding in the --jq projection (the same split
 *     the burst class uses; `?workflow_id=` would need one call per
 *     watched workflow), and prints `run_count=<N>` plus
 *     `status=clean|detected|query_error`. A non-zero count is the
 *     DETECTED state and still exits 0: the alarm branch (filing the
 *     event-caller issue) belongs to the caller. A failed or
 *     unparsable query exits 1 with no count line, so a dead query
 *     can never read as a clean window.
 *
 * Required env vars (mirroring the alert workflow's context):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 *   PATROL_STATUS   - patrol-summary only: "pass" (query succeeded,
 *                     zero runs - a clean window), "burst" (query
 *                     succeeded, one or more runs - the patrol
 *                     detected its class; the record marks the
 *                     incident, not a patrol failure), or
 *                     "query_error" (the list step's query failed)
 *   RUN_COUNT       - patrol-summary only: the list step's run_count
 *                     output, or the literal "unknown" after a failed
 *                     query so the record can never be read as a
 *                     clean zero
 * Optional:
 *   LOOKBACK_HOURS  - lookback window (default 26)
 *   POLICY_CUTOFF   - list-runs fallback cutoff when no qualifying
 *                     policy is readable, as an ISO-8601 instant
 *   NOW             - override the clock for the window and the
 *                     timestamp line (used by tests)
 *   PATROL_RUN_URL  - link to the patrol run, appended to the body
 *   PATROL_ACTION   - patrol-summary only: what the workflow did
 *                     about the window ("none", "issue", "comment",
 *                     "clean_window", "skipped"); defaults to
 *                     "unknown". Validated against
 *                     PATROL_ACTION_VOCABULARY (a fail-fast
 *                     vocabulary check, the same contract the arm
 *                     action legs carry, issue #4238) and held
 *                     coherent with PATROL_STATUS: a "pass" window
 *                     requires "none"/"clean_window"/"unknown" (the
 *                     burst steps are gated on run_count != '0' and
 *                     never ran), a "burst" window requires a filing
 *                     action ("issue"/"comment") - never "none", the
 *                     invisible-filing shape - or the absent
 *                     "unknown", and a "query_error" window (every
 *                     burst step gated behind the list step's
 *                     success) requires the absent "unknown" or the
 *                     documented dead-query word "skipped". An
 *                     unknown action keeps every status, the
 *                     one-sided rule the sibling coherence guards
 *                     carry
 *   STUCK_STATUS    - patrol-summary only: the "Check for stuck
 *                     queued runs" step's stuck-window verdict
 *                     ("clean", "stuck", or "query_error"). Optional:
 *                     unset means no stuck measurement was bound in
 *                     this run's wiring, and the record carries
 *                     "unknown" - never "clean" - for both stuck
 *                     legs (issue #4188). A set value is validated
 *                     against the stuckQueuedStatus vocabulary; a
 *                     typo exits 1 instead of emitting a record
 *                     nothing can interpret.
 *   STUCK_RUN_COUNT - patrol-summary only: the stuck window's
 *                     run_count output, or the literal "unknown"
 *                     after a failed query or for an unmeasured
 *                     window. Must agree with STUCK_STATUS (0 pairs
 *                     with clean, a digit-only positive integer with
 *                     stuck - a fractional or negative value is a
 *                     broken capture, not a measurement, since
 *                     queryRunCount emits digit-only counts - and
 *                     "unknown" with query_error and with the
 *                     unbound/unmeasured "unknown" status); a
 *                     disagreeing pair exits 1, including an
 *                     unknown status riding a numeric count - a
 *                     pair the stuck step itself can never produce,
 *                     since a successful query prints clean|stuck
 *                     and a dead query exits before any output.
 *   STUCK_ACTION    - patrol-summary only: what the stuck arm's
 *                     alarm branch did about the window the stuck
 *                     legs measured ("none" a MEASURED clean window,
 *                     "issue"/"comment" the alarm branch's filing,
 *                     "cancel_clean" reserved for a self-heal sweep,
 *                     "unknown" no stuck action bound - never
 *                     "none" - in this run's wiring; issue #4197).
 *                     A set value outside the vocabulary exits 1
 *                     before any emission, the same fail-fast
 *                     contract STUCK_STATUS carries.
 *   STUCK_INPROGRESS_STATUS - patrol-summary only: the
 *                     "Check for stuck in-progress runs" step's
 *                     finished-jobs-residue window verdict ("clean",
 *                     "stuck", or "query_error"; issue #4532, the
 *                     fifth window). Optional - an unbound or empty
 *                     value reads as the literal "unknown", never
 *                     "clean", so an absent measurement cannot read
 *                     as a measured clean window. A bound value
 *                     outside the vocabulary exits 1 before any
 *                     emission; the unknown status pairs only with
 *                     the unknown count (a half-bound leg set is a
 *                     broken binding, the same contract STUCK_STATUS
 *                     carries).
 *   STUCK_INPROGRESS_RUN_COUNT - patrol-summary only: the
 *                     stuck-inprogress window's run_count output,
 *                     cross-checked against STUCK_INPROGRESS_STATUS
 *                     (clean pairs with 0, stuck with a digit-only
 *                     positive integer - a fractional or negative
 *                     value is a broken capture, not a measurement,
 *                     since queryRunCount emits digit-only counts -
 *                     and query_error with the literal "unknown");
 *                     a disagreeing pair exits 1, including an
 *                     unknown status riding a numeric count - a
 *                     pair the stuck-inprogress step itself can
 *                     never produce, since a successful query
 *                     prints clean|stuck and a dead query exits
 *                     before any output (the same contract
 *                     STUCK_RUN_COUNT carries). Defaults to
 *                     "unknown"
 *   STUCK_INPROGRESS_ACTION - patrol-summary only: what the
 *                     stuck-inprogress arm's alarm branch did about
 *                     the window the stuck-inprogress legs measured
 *                     ("none" a MEASURED clean window, "issue"/
 *                     "comment" the alarm branch's filing,
 *                     "cancel_clean" reserved for a cancel sweep,
 *                     "unknown" no stuck-inprogress action bound -
 *                     never "none" - in this run's wiring; issue
 *                     #4532, the #4197 STUCK_ACTION shape applied to
 *                     the fifth window). A set value outside the
 *                     vocabulary exits 1 before any emission, the
 *                     same fail-fast contract STUCK_ACTION carries.
 *   STUCK_THRESHOLD_HOURS - stuck-queued-count only: how old a run
 *                     still in `queued` must be before it counts as
 *                     stuck (default 6; this repository's queue
 *                     latency is ~0s, so 6h is far above any
 *                     legitimate delay while still catching a
 *                     same-day zombie). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract LOOKBACK_HOURS
 *                     carries)
 *   STUCK_INPROGRESS_THRESHOLD_HOURS - stuck-inprogress-count only:
 *                     how old a run still in `in_progress` must be
 *                     before it counts as stuck (default 6; the
 *                     finished-jobs residue class, deliberately
 *                     independent of STUCK_THRESHOLD_HOURS - a queued
 *                     run legitimately waits minutes while an
 *                     in_progress run legitimately runs for the
 *                     job's duration, and the two thresholds must be
 *                     tunable apart). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract every threshold env
 *                     carries)
 *   UNVALIDATED_STATUS - patrol-summary only: the merged-without-
 *                     validation window's verdict from the patrol's
 *                     "Check for merged-without-validation runs"
 *                     step (the docs #7929 port): "clean" /
 *                     "detected" / "query_error". Optional - an
 *                     unbound or empty value reads as the literal
 *                     "unknown", never "clean", so an absent
 *                     measurement cannot read as a measured clean
 *                     window. A bound value outside the vocabulary
 *                     exits 1 before any emission; the unknown
 *                     status pairs only with the unknown count (a
 *                     half-bound leg set is a broken binding, the
 *                     same contract STUCK_STATUS carries).
 *   UNVALIDATED_RUN_COUNT - patrol-summary only: the unvalidated
 *                     window's run_count output, cross-checked
 *                     against UNVALIDATED_STATUS (clean pairs with
 *                     0, detected with a digit-only positive
 *                     integer - a fractional or negative value is a
 *                     broken capture, not a measurement, since
 *                     countZeroJobRuns emits digit-only counts - and
 *                     query_error with the literal "unknown"); a
 *                     disagreeing pair exits 1, including an unknown
 *                     status riding a numeric count - a pair the
 *                     unvalidated step itself can never produce,
 *                     since a successful query prints clean|detected
 *                     and a dead query exits before any output (the
 *                     same contract STUCK_RUN_COUNT carries).
 *                     Defaults to "unknown"
 *   UNVALIDATED_ACTION - patrol-summary only: what the unvalidated
 *                     arm's alarm branch did about the window the
 *                     unvalidated legs measured ("none" a MEASURED
 *                     clean window, "issue"/"comment" the alarm
 *                     branch's filing, "cancel_clean" reserved for a
 *                     re-run sweep that validated every detected
 *                     merge, "unknown" no unvalidated action bound -
 *                     never "none" - in this run's wiring; issue
 *                     #4234, the #4197 STUCK_ACTION shape applied to
 *                     the third window). A set value outside the
 *                     vocabulary exits 1 before any emission, the
 *                     same fail-fast contract STUCK_ACTION carries.
 *                     The workflow half - the summary step's
 *                     UNVALIDATED_ACTION binding - is specced for a
 *                     workflows-capable lane; until it lands every
 *                     record carries the honest "unknown".
 *   EVENT_CALLER_STATUS - patrol-summary only: the event-caller
 *                     window's verdict from the patrol's "Check for
 *                     event-caller startup failures" step (issue
 *                     #4311): "clean" / "detected" / "query_error".
 *                     Optional - an unbound or empty value reads as
 *                     the literal "unknown", never "clean", so an
 *                     absent measurement cannot read as a measured
 *                     clean window. A bound value outside the
 *                     vocabulary exits 1 before any emission; the
 *                     unknown status pairs only with the unknown
 *                     count (a half-bound leg set is a broken
 *                     binding, the same contract STUCK_STATUS
 *                     carries).
 *   EVENT_CALLER_RUN_COUNT - patrol-summary only: the event-caller
 *                     window's run_count output, cross-checked
 *                     against EVENT_CALLER_STATUS (clean pairs with
 *                     0, detected with a digit-only positive
 *                     integer, query_error with the literal
 *                     "unknown"); a disagreeing pair exits 1,
 *                     including an unknown status riding a numeric
 *                     count - a pair the event-caller step itself
 *                     can never produce, since a successful query
 *                     prints clean|detected and a dead query exits
 *                     before any output (the same contract
 *                     STUCK_RUN_COUNT carries). Defaults to
 *                     "unknown"
 *   EVENT_CALLER_ACTION - patrol-summary only: what the
 *                     event-caller arm's alarm branch did about the
 *                     window the event-caller legs measured ("none"
 *                     a MEASURED clean window, "issue"/"comment"
 *                     the alarm branch's filing, "cancel_clean"
 *                     reserved - the class has no sweep, but the
 *                     word stays in the vocabulary so the shared
 *                     arm-leg shape is identical, "unknown" no
 *                     event-caller action bound - never "none" - in
 *                     this run's wiring; issue #4311, the #4197
 *                     STUCK_ACTION shape applied to the fourth
 *                     window). A set value outside the vocabulary
 *                     exits 1 before any emission, the same
 *                     fail-fast contract STUCK_ACTION carries.
 *   UNVALIDATED_WINDOW_HOURS - merged-fork-unvalidated-count only:
 *                     the lookback window over the PR-run history
 *                     (default 26, one daily patrol slot plus
 *                     schedule-jitter slack, the same value the
 *                     burst window uses). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract every window env
 *                     carries)
 *   EVENT_CALLER_WINDOW_HOURS - event-caller-failure-count only:
 *                     the lookback window over the watched
 *                     workflows' startup_failure runs (default 26,
 *                     the same one-daily-slot-plus-slack shape every
 *                     lookback uses). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract every window env
 *                     carries)
 *   GH              - override the gh binary (used by tests)
 *
 * Exit status: list-runs 0 on a successful query (an empty window is a
 * clean window, not a failure) and 1 on a failed query; patrol-body
 * and clean-window-body 0 on success, 1 on a missing env var;
 * patrol-summary 0 when PATROL_STATUS is "pass" or "burst" and 1 on
 * "query_error" or any other value, so a step wired with
 * `if: always()` still surfaces the query failure through the job
 * conclusion - the stuck legs carry the same rule into that exit: a
 * bound STUCK_STATUS of "query_error" returns 1 (the summary step
 * runs if: always() and must not wash the stuck step's own red out)
 * while "stuck" is the detected state and returns 0 (the alarm exit
 * belongs to the stuck step that filed the tracker). A STUCK pair
 * that disagrees (either direction, including the unknown/numeric
 * mix) exits 1 before any emission; the unvalidated legs carry the
 * identical rule (a bound UNVALIDATED_STATUS of "query_error"
 * returns 1 after emitting, "detected" stays info-level and returns
 * 0, and a disagreeing pair exits 1 before any emission);
 * stuck-queued-count 0 on a successful query whether the
 * count is zero or non-zero (a non-zero count is the detected state,
 * the alarm branch is the caller's) and 1 on a failed or unparsable
 * query or a malformed STUCK_THRESHOLD_HOURS, so a dead query can
 * never read as a clean window; stuck-inprogress-count 0 on a
 * successful query whether the count is zero or non-zero (a non-zero
 * count is the detected state, the alarm branch is the caller's) and
 * 1 on a failed or unparsable query or a malformed
 * STUCK_INPROGRESS_THRESHOLD_HOURS, so a dead query can never read
 * as a clean window; merged-fork-unvalidated-count 0 on a
 * successful query whether the count is zero or non-zero (a non-zero
 * count is the detected state, the alarm branch is the caller's) and
 * 1 on a failed or unparsable query at either stage, a capped
 * candidate walk, or a malformed UNVALIDATED_WINDOW_HOURS, so a dead
 * query can never read as a clean window; event-caller-failure-count
 * 0 on a successful query whether the count is zero or non-zero (a
 * non-zero count is the detected state, the alarm branch is the
 * caller's) and 1 on a failed or unparsable query or a malformed
 * EVENT_CALLER_WINDOW_HOURS, so a dead query can never read as a
 * clean window. The unvalidated legs'
 * cross-check carries the stuck legs' identical rule: only the
 * fallback pair unknown/unknown reads as the absent measurement, a
 * numeric count under the unknown status exits 1 before any
 * emission, and a detected status requires a digit-only positive
 * integer count. The run-wide action leg carries the same fail-fast
 * rule as the arm action legs (issue #4238): an out-of-vocabulary
 * PATROL_ACTION or a status/action pair the workflow's own step
 * gating can never produce (pass with a filing word, burst with the
 * measured did-nothing none, query_error with any action word)
 * exits 1 before any emission.
 *
 * Stdout-only structured output: no exporter, metrics backend, or
 * off-box data flow is added. The query uses `gh api` with the
 * workflow's own token, projected server-side by a --jq expression so
 * the child's stdout stays in kilobytes (#4049: the raw 2026-12-04/05
 * burst page was 1,085,760 bytes and exceeded execFileSync's 1 MiB
 * default maxBuffer on page 1, before pagination ran).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, appendFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'
import {
  buildRunsUrl,
  buildStuckQueuedUrl,
  buildStuckInprogressUrl,
  buildUnvalidatedCandidatesUrl,
  buildRunJobsCountUrl,
  lookbackCutoff,
  unvalidatedFetchCutoff,
  filterUnvalidatedCandidatesToWindow,
  filterRunsToWindow,
  resolvePolicyCutoffMs,
  stripPageMarkers,
  renderPatrolBody,
  renderCleanWindowBody,
  buildPatrolSummaryRecord,
  PATROL_SUMMARY_ROWS,
  STUCK_ACTION_VOCABULARY,
  STUCK_INPROGRESS_ACTION_VOCABULARY,
  UNVALIDATED_ACTION_VOCABULARY,
  EVENT_CALLER_ACTION_VOCABULARY,
  PATROL_ACTION_VOCABULARY,
  hasMorePages,
  pageRunCount,
  stuckQueuedStatus,
  stuckInprogressStatus,
  unvalidatedStatus,
  eventCallerStatus,
  buildEventCallerFailureUrl,
  buildEventCallerPageJq,
  EVENT_CALLER_WATCH_TABLE,
  EVENT_CALLER_WATCH_NAMES,
  UNVALIDATED_CANDIDATES_JQ,
  UNVALIDATED_PULL_ASSOCIATION_JQ,
  UNVALIDATED_PULLS_BY_HEAD_JQ,
  buildCommitPullsUrl,
  buildPullsByHeadUrl,
  classifyUnvalidatedCandidate,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_POLICY_CUTOFF_ISO,
  DEFAULT_STUCK_THRESHOLD_HOURS,
  DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS,
  DEFAULT_UNVALIDATED_WINDOW_HOURS,
  DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS,
  DEFAULT_EVENT_CALLER_WINDOW_HOURS,
  EVENT_CALLER_MAX_PAGES,
  MAX_PAGES,
  PER_PAGE,
  PATROL_EVENT,
} from './lib/startup-failure-patrol.mjs'

const log = createLogger('startup-failure-patrol')

function requireEnv(name, env) {
  const value = env[name]
  if (!value) {
    process.stderr.write(`startup-failure-patrol.mjs: missing required env var ${name}\n`)
    process.exit(1)
  }
  return value
}

function lookbackHours(env) {
  const raw = env.LOOKBACK_HOURS
  if (raw === undefined || raw === '') return DEFAULT_LOOKBACK_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    // A malformed window must fail the patrol, not widen it: a NaN or
    // negative cutoff read as "everything" or "nothing" would either
    // page to MAX_PAGES pointlessly or report a false all-clear.
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid LOOKBACK_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The stuck-run threshold for `stuck-queued-count`, from
 * STUCK_THRESHOLD_HOURS. Malformed input fails loudly rather than
 * silently widening or narrowing the window — the same contract
 * lookbackHours carries: a NaN threshold read as "everything" would
 * count legitimately-queued young runs as stuck; read as "nothing",
 * it would never fire on any zombie.
 * @param {object} env
 * @returns {number}
 */
function stuckThresholdHours(env) {
  const raw = env.STUCK_THRESHOLD_HOURS
  if (raw === undefined || raw === '') return DEFAULT_STUCK_THRESHOLD_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid STUCK_THRESHOLD_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The stuck-run threshold for `stuck-inprogress-count`, from
 * STUCK_INPROGRESS_THRESHOLD_HOURS. Malformed input fails loudly
 * rather than silently widening or narrowing the window - the same
 * contract stuckThresholdHours carries for the queued window: a NaN
 * threshold read as "everything" would count legitimately-executing
 * young runs as stuck; read as "nothing", it would never fire on any
 * zombie.
 * @param {object} env
 * @returns {number}
 */
function stuckInprogressThresholdHours(env) {
  const raw = env.STUCK_INPROGRESS_THRESHOLD_HOURS
  if (raw === undefined || raw === '') return DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid STUCK_INPROGRESS_THRESHOLD_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The unvalidated-merge window for merged-fork-unvalidated-count, from
 * UNVALIDATED_WINDOW_HOURS. Malformed input fails loudly rather than
 * silently widening or narrowing the window - the same contract
 * lookbackHours and stuckThresholdHours carry: a NaN window read as
 * "everything" would page the whole run history; read as "nothing", it
 * would false-alarm on nothing at all.
 * @param {object} env
 * @returns {number}
 */
function unvalidatedWindowHours(env) {
  const raw = env.UNVALIDATED_WINDOW_HOURS
  if (raw === undefined || raw === '') return DEFAULT_UNVALIDATED_WINDOW_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid UNVALIDATED_WINDOW_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The lookback window for `event-caller-failure-count`, from
 * EVENT_CALLER_WINDOW_HOURS. Malformed input fails loudly rather than
 * silently widening or narrowing the window — the same contract
 * unvalidatedWindowHours carries: a NaN window read as "everything"
 * would count burst-class runs the mode does not own, read as
 * "nothing", it would never fire on a stale-pin window.
 * @param {object} env
 * @returns {number}
 */
function eventCallerWindowHours(env) {
  const raw = env.EVENT_CALLER_WINDOW_HOURS
  if (raw === undefined || raw === '') return DEFAULT_EVENT_CALLER_WINDOW_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid EVENT_CALLER_WINDOW_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The count query behind `stuck-queued-count`: runs
 * `gh api <url> --jq .total_count` and returns the server-computed
 * integer. The count is the Actions API's own server-computed
 * `total_count` for the window (`per_page=1` keeps one run body on
 * the wire while the total stays exact no matter how many runs the
 * window holds — the same exact-total mechanism the canary count
 * modes use); the `--jq` projection keeps stdout to the single
 * integer.
 *
 * A dead query must fail the mode, never read as a clean window: this
 * helper exits 1 with a mode-scoped diagnostic and no count line is
 * printed by the caller (a false all-clear AND a false alarm are both
 * failures of the one detector the class has). An unparsable response
 * takes the same path — `total_count` is a JSON number, so anything
 * non-numeric is a corrupt or stub-drifted result, not a zero.
 *
 * Reuses fetchActions (the one ledgered exec site) so the argv stays
 * behind the same named validators: the URL is env-bounded
 * (REPOSITORY plus the lib half's builder) and the projection is a
 * constant.
 *
 * @param {object} args
 * @param {string} args.ghBin - the gh binary (env.GH override or 'gh')
 * @param {string} args.url - the gh api path+query
 * @param {string} args.mode - the mode name, for the diagnostic
 * @param {string} args.context - the query's identifying context, for
 *   the diagnostic
 * @returns {string} the count as a string of digits
 */
function queryRunCount({ ghBin, url, mode, context }) {
  let count
  try {
    count = fetchActions(ghBin, url, MAX_BUFFER_BYTES, '.total_count').trim()
    if (!/^\d+$/.test(count)) {
      throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(count)})`)
    }
  } catch (err) {
    process.stderr.write(
      `startup-failure-patrol.mjs: ${mode}: gh api failed for ${context}: ${err.message}\n`,
    )
    process.exit(1)
  }
  return count
}

/**
 * Fetches the window's candidate runs for the
 * `merged-fork-unvalidated-count` mode (the port of docs' #7929):
 * `pull_request` runs concluded `failure`, projected server-side to
 * `id\thead_branch\thead_repo\thead_sha\thtml_url\tupdated_at` TSV
 * lines (plus the page/window marker lines, stripped here). The
 * head columns are the #4213 classifier's inputs: the class is
 * defined on the runs at the PR's head, so each candidate row must
 * carry the sha it ran at and the head repository the fork recovery
 * needs.
 *
 * The fetch bound (issue #4536) is WIDER than the mode's real
 * window - `fetchSinceIso`, now minus
 * DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS - because the class's
 * `failure` conclusion only arrives at merge time while `created=`
 * keys on push time and the endpoint has no server-side `updated=`
 * filter. The real window is restored client-side on each row's
 * `updated_at` (the flip instant, merge time to the second for the
 * zero-job class) by filterUnvalidatedCandidatesToWindow, so the
 * mode's semantics stay "merged within the window". A row with a
 * missing or unparsable `updated_at` is kept by that filter (an
 * unknown never excludes), so the fetch widening cannot silently
 * drop a candidate the wider fetch surfaced.
 *
 * Paginates under MAX_PAGES; a capped walk is fatal, never
 * silently truncated (the same rule list-runs carries). A dead query
 * exits 1: the mode must never read as a clean window.
 *
 * Reuses fetchActions (the one ledgered exec site) so the argv stays
 * behind the same named validators: the URL is env-bounded
 * (REPOSITORY plus the lib half's builder) and the projection is a
 * constant.
 * @param {object} args
 * @param {string} args.ghBin
 * @param {string} args.repository
 * @param {string} args.fetchSinceIso - the FETCH window's lower bound
 *   (the real window pushed back by the fetch slack)
 * @param {number} args.windowHours - the mode's real window hours
 * @param {Date} args.now - the mode's clock
 * @param {object} args.env - the caller's env (unused now; kept for
 *   symmetry with the CLI's other query helpers' future overrides)
 * @returns {Array<{id: string, head_branch: string, head_repo: string, head_sha: string, html_url: string, updated_at: string}>}
 */
function queryUnvalidatedCandidates({ ghBin, repository, fetchSinceIso, windowHours, now, env }) {
  const rows = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = buildUnvalidatedCandidatesUrl(repository, fetchSinceIso, page)
    let text
    try {
      text = fetchActions(ghBin, url, MAX_BUFFER_BYTES, UNVALIDATED_CANDIDATES_JQ)
    } catch (err) {
      process.stderr.write(
        `startup-failure-patrol.mjs: merged-fork-unvalidated-count: gh api failed for repo=${repository} status=failure event=pull_request fetch_window=${fetchSinceIso}..* (page ${page}): ${err.message}\n`,
      )
      process.exit(1)
    }
    let pageRows = 0
    for (const line of text.split('\n')) {
      if (line === '' || line.startsWith('#')) continue
      const [id, head_branch, head_repo, head_sha, html_url, updated_at] = line.split('\t')
      if (id === undefined) continue
      rows.push({
        id,
        head_branch: head_branch ?? '',
        head_repo: head_repo ?? repository,
        head_sha: head_sha ?? '',
        html_url: html_url ?? '',
        updated_at: updated_at ?? '',
      })
      pageRows++
    }
    if (pageRows < PER_PAGE) return filterUnvalidatedCandidatesToWindow(rows, windowHours, now)
  }
  // Capped walk: the window holds more candidate rows than MAX_PAGES
  // pages. Never silently truncate (a partial count could read as a
  // smaller detection or, worse, as clean): fail the mode loudly.
  process.stderr.write(
    `startup-failure-patrol.mjs: merged-fork-unvalidated-count: page cap (${MAX_PAGES}) exhausted for repo=${repository} fetch_window=${fetchSinceIso}..* - refusing to report a partial count\n`,
  )
  process.exit(1)
}

/**
 * Resolves one zero-job candidate's PR rows for the head comparison
 * (issue #4213, the docs #7953 fix shape). Two stages, both through
 * fetchActions (the ledgered exec site; the URLs are env-bounded by
 * REPOSITORY plus the lib half's builders, the projections
 * constants):
 *
 * 1. the commits-association query (`commits/<sha>/pulls`): the
 *    PR(s) whose head is exactly the run's head. Answers for
 *    same-repo heads; returns an EMPTY array for fork-PR head
 *    commits (verified live on docs#7954 - and fork PRs are the
 *    entire class this mode targets).
 * 2. on an empty first stage, the pulls-by-head recovery
 *    (`pulls?head=<owner>:<branch>&state=all`): the one PR whose
 *    head ref is exactly `<head_repo>:<head_branch>`, merged or
 *    not. This is how a fork PR resolves.
 *
 * Both stages return `null` on a dead query (the caller decides the
 * polarity); an empty ANSWER is a valid resolution attempt, not an
 * error. A PR that resolves to zero rows through both stages counts
 * (the classifier's `unresolved` verdict - a dead lookup never reads
 * as an exclusion).
 * @param {object} args
 * @param {string} args.ghBin
 * @param {string} args.repository
 * @param {{id: string, head_branch: string, head_repo: string, head_sha: string}} args.run
 * @returns {Array<{number: string, head_sha: string, merged_at: string}>|null}
 *         the resolved PR rows, or null when a query died
 */
function resolveCandidatePulls({ ghBin, repository, run }) {
  const readRows = (text) =>
    text
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const [number, head_sha, merged_at] = line.split('\t')
        return { number: number ?? '', head_sha: head_sha ?? '', merged_at: merged_at ?? '' }
      })

  let associated = []
  try {
    associated = readRows(
      fetchActions(ghBin, buildCommitPullsUrl(repository, run.head_sha), MAX_BUFFER_BYTES, UNVALIDATED_PULL_ASSOCIATION_JQ),
    )
  } catch {
    return null
  }
  if (associated.length > 0) return associated

  let byHead = []
  try {
    byHead = readRows(
      fetchActions(ghBin, buildPullsByHeadUrl(repository, run.head_repo, run.head_branch), MAX_BUFFER_BYTES, UNVALIDATED_PULLS_BY_HEAD_JQ),
    )
  } catch {
    return null
  }
  return byHead
}

/**
 * Classifies each candidate run by its jobs count and PR head and
 * returns the number of in-class runs - the merged-without-
 * validation signature. One jobs query per candidate (per_page=1,
 * total_count projection), then, for each zero-job run, the PR
 * resolution the head comparison needs (issue #4213): the candidate
 * page is bounded by the window's failure count, and a healthy
 * window's candidates are few.
 *
 * A dead or unparsable jobs query on a candidate that could change
 * the count exits 1: one corrupt row must never silently undercount
 * the class (a partial count reads as a smaller detection; a zero
 * read as clean). A dead jobs query on a candidate the head
 * comparison already EXCLUDES (issue #4220) defers to the
 * classification instead: the run at a superseded head or a
 * closed-unmerged PR cannot count whatever its jobs endpoint would
 * say, so a dead endpoint there protects nothing - it only converts
 * a GitHub-side data defect (measured live: one run record whose
 * jobs endpoint answered 502 for 40+ minutes while its siblings,
 * its own run record and its PR resolution endpoints all answered)
 * into a patrol outage. The dead endpoint still logs a stderr
 * warning naming the run and its verdict, so the skip is visible in
 * the job log; the fatal exit stands on every can-count path
 * (final head, unresolved resolution, malformed head sha).
 *
 * The head comparison (docs #7953's false-positive fix): only a
 * zero-job run at the PR's FINAL head counts. A run at a superseded
 * head - the pre-approval pushes of a fork PR approved mid-flight,
 * whose merged content ran green at its final head - is the
 * approved-mid-flight shape, not the class; a PR that closed
 * unmerged never landed content, so its runs never count. A dead PR
 * resolution keeps the count (never reads as excluded), the same
 * polarity every stage of this mode carries; a run with no head sha
 * in its projection row skips the resolution entirely and counts
 * (the projection guarantees the column, so an empty value means a
 * malformed row, not a basis to exclude).
 * @param {object} args
 * @param {string} args.ghBin
 * @param {string} args.repository
 * @param {Array<{id: string, head_branch: string, head_repo: string, head_sha: string}>} args.candidates
 * @param {object} args.env
 * @returns {string} the in-class count as a string of digits
 */
function countZeroJobRuns({ ghBin, repository, candidates, env }) {
  let count = 0
  for (const run of candidates) {
    const url = buildRunJobsCountUrl(repository, run.id)
    // The classification the dead-jobs deferral needs, computed
    // lazily: only a dead or unparsable jobs query pays for it, so a
    // healthy window's query count is unchanged (one jobs query per
    // candidate, resolution only for zero-job ones).
    let deferredVerdict = null
    const classifyRun = () => {
      if (run.head_sha === '') return 'malformed_head'
      const pulls = resolveCandidatePulls({ ghBin, repository, run })
      return pulls === null
        ? 'unresolved'
        : classifyUnvalidatedCandidate({ headSha: run.head_sha, associated: pulls })
    }
    let jobs
    try {
      jobs = fetchActions(ghBin, url, MAX_BUFFER_BYTES, '.total_count').trim()
      if (!/^\d+$/.test(jobs)) {
        throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(jobs)})`)
      }
    } catch (err) {
      // Issue #4220: the dead jobs query defers to the head
      // classification before it is fatal. An excluded verdict
      // (superseded head, closed-unmerged PR) means the jobs count
      // cannot change this run's contribution, so the dead endpoint
      // is a warning, not an outage; every can-count verdict keeps
      // the exit-1 contract.
      deferredVerdict = classifyRun()
      if (deferredVerdict === 'superseded_head' || deferredVerdict === 'closed_unmerged') {
        process.stderr.write(
          `startup-failure-patrol.mjs: merged-fork-unvalidated-count: jobs query dead for repo=${repository} run=${run.id} (${err.message}); verdict=${deferredVerdict} excludes the run, continuing\n`,
        )
        continue
      }
      process.stderr.write(
        `startup-failure-patrol.mjs: merged-fork-unvalidated-count: gh api failed for repo=${repository} run=${run.id} jobs count: ${err.message} (verdict=${deferredVerdict}, the run could count)\n`,
      )
      process.exit(1)
    }
    if (jobs !== '0') continue
    if (run.head_sha === '') {
      // Malformed candidate row (the projection guarantees the sha
      // column): no basis to exclude the run, so it counts.
      count++
      continue
    }
    const verdict = deferredVerdict ?? classifyRun()
    if (verdict === 'superseded_head' || verdict === 'closed_unmerged') continue
    count++
  }
  return String(count)
}

/**
 * The clock `list-runs` computes its window from. `NOW` is a test
 * override only (the workflow never sets it); absent it, the real
 * clock. Reading it here — not just in patrol-body — keeps the two
 * modes on one clock in tests and stops the CLI tests aging out as
 * the fixture timestamps drift behind the wall clock: with the real
 * clock, filterRunsToWindow drops every fixture line once `now`
 * passes the newest `created_at` + LOOKBACK_HOURS.
 * @param {object} env
 * @returns {Date}
 */
function envNow(env) {
  const raw = env.NOW
  if (raw === undefined || raw === '') return new Date()
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) {
    // Same contract as LOOKBACK_HOURS: a malformed override fails the
    // patrol loudly rather than silently falling back to the real
    // clock (which would widen or narrow the window unnoticed).
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid NOW '${raw}' (expected an ISO-8601 instant)\n`,
    )
    process.exit(1)
  }
  return parsed
}

function fetchActions(ghBin, url, maxBuffer, projection) {
  const args = ['api', url]
  if (projection !== undefined) args.push('--jq', projection)
  return execFileSync(ghBin, args, {
    encoding: 'utf8',
    maxBuffer,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function validatePolicyId(id) {
  if ((typeof id !== 'number' && typeof id !== 'string') || !/^\d+$/.test(String(id))) {
    throw new Error('policy response has an invalid ID')
  }
  return String(id)
}

function policyCutoffMs(ghBin, repository, env) {
  const url = `repos/${repository}/actions/policies`
  const policyBufferBytes = 1024 * 1024
  let fallbackReason = `no active policy allows ${PATROL_EVENT}`
  try {
    const { policies } = JSON.parse(fetchActions(ghBin, url, policyBufferBytes))
    if (!Array.isArray(policies)) throw new Error('policy response is missing the list')
    const details = policies.map((policy) => {
      const id = validatePolicyId(policy?.id)
      return JSON.parse(fetchActions(ghBin, `${url}/${id}`, policyBufferBytes))
    })
    const cutoff = resolvePolicyCutoffMs(details)
    if (cutoff !== null) return cutoff
  } catch {
    fallbackReason = 'policy lookup failed'
  }

  const fallback = env.POLICY_CUTOFF || DEFAULT_POLICY_CUTOFF_ISO
  const cutoff = Date.parse(fallback)
  if (!Number.isFinite(cutoff)) {
    process.stderr.write(`startup-failure-patrol.mjs: invalid POLICY_CUTOFF '${fallback}' (expected an ISO-8601 instant)\n`)
    process.exit(1)
  }
  const source = env.POLICY_CUTOFF ? 'POLICY_CUTOFF' : 'recorded activation instant'
  process.stderr.write(`startup-failure-patrol.mjs: list-runs: ${fallbackReason} for repo=${repository}. Using ${source} ${fallback}.\n`)
  return cutoff
}

function fetchPage(ghBin, repository, sinceIso, page) {
  // Server-side --jq projection (#4049): the raw runs page for the
  // 2026-12-04/05 burst was 1,085,760 bytes, past execFileSync's 1 MiB
  // default maxBuffer, which killed list-runs with ENOBUFS on page 1 on
  // exactly the burst day the patrol exists for. RUNS_JQ projects to
  // the four TSV fields plus the page_runs marker so the child's stdout
  // stays in kilobytes regardless of window size (tap #846 shape); the
  // maxBuffer bound covers the degenerate projected case.
  return fetchActions(ghBin, buildRunsUrl(repository, sinceIso, page), MAX_BUFFER_BYTES, RUNS_JQ)
}

export function main(mode, env = process.env, stdout = process.stdout) {
  switch (mode) {
    case 'list-runs': {
      const repository = requireEnv('REPOSITORY', env)
      const ghBin = env.GH || 'gh'
      const hours = lookbackHours(env)
      const now = envNow(env)
      const sinceIso = lookbackCutoff(hours, now)
      const cutoffMs = policyCutoffMs(ghBin, repository, env)
      const pageLines = []
      // Pages are fetched until one returns fewer than PER_PAGE raw
      // runs (that partial page is the last), with the MAX_PAGES
      // sanity cap so a pathological result set cannot loop a
      // scheduled job forever. Each page arrives pre-projected by the
      // server (--jq, #4049): a `# page_runs <n>` marker line followed
      // by one TSV line per pull_request_target run.
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        let pageTsv
        try {
          pageTsv = fetchPage(ghBin, repository, sinceIso, page)
        } catch (err) {
          log.error('gh api failed', {
            repository,
            page,
            error: err instanceof Error ? err.message : String(err),
          })
          process.exit(1)
        }
        const raw = pageRunCount(pageTsv)
        pageLines.push(pageTsv)
        if (!hasMorePages(raw)) break
      }
      const inWindow = filterRunsToWindow(pageLines.join('\n'), hours, now, cutoffMs)
      stdout.write(stripPageMarkers(inWindow))
      return 0
    }
    case 'patrol-body': {
      const repository = requireEnv('REPOSITORY', env)
      const tsv = stdinText()
      const body = renderPatrolBody({
        repository,
        tsv,
        lookbackHours: lookbackHours(env),
        now: env.NOW || undefined,
        patrolRunUrl: env.PATROL_RUN_URL || '',
      })
      stdout.write(body)
      return 0
    }
    case 'clean-window-body': {
      // The resolution half of the burst-tracking issue's close
      // condition: the burst half was always covered (the burst steps
      // the workflow gates on run_count != '0'), but "and a patrol
      // window reports a clean pass" had no detector - on a clean
      // window every one of those steps is skipped, so the tracker
      // waits forever for an all-clear the patrol never delivers. The
      // body names the clean window and the close condition; the
      // patrol deliberately does not close the issue itself, keeping
      // a person in the loop on ending an incident.
      const repository = requireEnv('REPOSITORY', env)
      stdout.write(
        renderCleanWindowBody({
          repository,
          lookbackHours: lookbackHours(env),
          now: env.NOW || undefined,
          patrolRunUrl: env.PATROL_RUN_URL || '',
        }),
      )
      return 0
    }
    case 'patrol-summary': {
      const repository = requireEnv('REPOSITORY', env)
      const status = requireEnv('PATROL_STATUS', env)
      const runCount = requireEnv('RUN_COUNT', env)
      // The stuck-queued legs (issue #4188, the console #25737 landed
      // shape): STUCK_STATUS and STUCK_RUN_COUNT come from the "Check
      // for stuck queued runs" step's outputs. Both are optional so a
      // caller that measures no stuck window (a sibling port, a
      // by-hand run, the mode's own existing tests) still gets a
      // record - with unknown legs, never clean ones. A bound
      // STUCK_STATUS is validated against stuckQueuedStatus's
      // vocabulary for the same reason PATROL_STATUS is: a typo in the
      // env wiring fails the step instead of emitting a record
      // nothing can interpret.
      const stuckStatus = env.STUCK_STATUS === undefined || env.STUCK_STATUS === '' ? 'unknown' : env.STUCK_STATUS
      const stuckRunCount = env.STUCK_RUN_COUNT === undefined || env.STUCK_RUN_COUNT === '' ? 'unknown' : env.STUCK_RUN_COUNT
      if (stuckStatus === 'unknown') {
        // The unmeasured window: only the fallback pair unknown/unknown
        // reads as an absent measurement (the workflow binding's own
        // `|| 'unknown'` arms, when the stuck step was skipped or its
        // query died before publishing). An unknown status riding a
        // count is the one pair the mode itself can never produce - a
        // successful stuck query prints status=clean|stuck and a dead
        // query exits before any output - so it is a broken binding,
        // and the count cross-check below must not be skipped for it:
        // a record mixing an unmeasured status with a numeric count is
        // a mixed verdict a log pipeline can misread as a stuck count
        // (the header contract's "a disagreeing pair exits 1").
        if (stuckRunCount !== 'unknown') {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_RUN_COUNT '${stuckRunCount}' does not match STUCK_STATUS 'unknown' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else {
        const normalizedStuck = stuckQueuedStatus(stuckStatus === 'clean' ? 0 : stuckStatus === 'stuck' ? 1 : 'unknown')
        if (normalizedStuck !== stuckStatus) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid STUCK_STATUS '${stuckStatus}' (expected clean|stuck|query_error)\n`,
          )
          process.exit(1)
        }
        // A bound status carries a count bound to the same vocabulary:
        // clean pairs with 0, stuck with a positive integer, and
        // query_error with the literal unknown - anything else is a
        // broken binding, not a measurement. The digit-only shape is
        // what queryRunCount emits (a fractional or negative value is
        // a broken capture, not a measurement the stuck window made),
        // so the stuck arm checks it directly instead of delegating to
        // runCountStatus, which accepts any positive finite number
        // while the diagnostic here promises an integer.
        const normalizedCount = stuckQueuedStatus(stuckRunCount)
        const stuckCountIsInteger = /^\d+$/.test(stuckRunCount)
        if (normalizedCount !== stuckStatus || (stuckStatus === 'stuck' && !stuckCountIsInteger)) {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_RUN_COUNT '${stuckRunCount}' does not match STUCK_STATUS '${stuckStatus}' (expected ${stuckStatus === 'clean' ? '0' : stuckStatus === 'stuck' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      // The stuck arm's action leg (issue #4197, the console #25766
      // class): what the stuck step's alarm branch did about the
      // window the stuck legs measured. Optional like they are - unset
      // means no stuck action was bound, and the record carries
      // "unknown", never "none" (an absent binding must not read as a
      // measured did-nothing; "none" is the measured clean window's
      // word). A bound value is validated against the
      // STUCK_ACTION_VOCABULARY for the same reason PATROL_STATUS and
      // STUCK_STATUS are: a typo in the workflow's env wiring fails
      // the step instead of emitting a record nothing can interpret.
      const stuckAction = env.STUCK_ACTION === undefined || env.STUCK_ACTION === '' ? 'unknown' : env.STUCK_ACTION
      if (!STUCK_ACTION_VOCABULARY.includes(stuckAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid STUCK_ACTION '${stuckAction}' (expected ${STUCK_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The stuck-inprogress legs (issue #4532, the #4188/#4224 shape
      // applied to the fifth window - the finished-jobs residue class
      // the #4529 workflow half landed the step for):
      // STUCK_INPROGRESS_STATUS and STUCK_INPROGRESS_RUN_COUNT come
      // from the "Check for stuck in-progress runs" step's outputs.
      // Both are optional so a caller that measures no
      // stuck-inprogress window still gets a record - with unknown
      // legs, never clean ones. A bound STUCK_INPROGRESS_STATUS is
      // validated against stuckInprogressStatus's vocabulary and
      // cross-checked against its count for the same reasons the
      // stuck legs are: only the fallback pair unknown/unknown reads
      // as an absent measurement (a successful query prints
      // clean|stuck and a dead query exits before any output, so an
      // unknown status riding a numeric count is a broken binding),
      // and a stuck status requires a digit-only count.
      const stuckInprogressStatusLeg = env.STUCK_INPROGRESS_STATUS === undefined || env.STUCK_INPROGRESS_STATUS === '' ? 'unknown' : env.STUCK_INPROGRESS_STATUS
      const stuckInprogressRunCount = env.STUCK_INPROGRESS_RUN_COUNT === undefined || env.STUCK_INPROGRESS_RUN_COUNT === '' ? 'unknown' : env.STUCK_INPROGRESS_RUN_COUNT
      if (stuckInprogressStatusLeg === 'unknown') {
        if (stuckInprogressRunCount !== 'unknown') {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_INPROGRESS_RUN_COUNT '${stuckInprogressRunCount}' does not match STUCK_INPROGRESS_STATUS 'unknown' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else {
        const normalizedStuckInprogress = stuckInprogressStatus(stuckInprogressStatusLeg === 'clean' ? 0 : stuckInprogressStatusLeg === 'stuck' ? 1 : 'unknown')
        if (normalizedStuckInprogress !== stuckInprogressStatusLeg) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid STUCK_INPROGRESS_STATUS '${stuckInprogressStatusLeg}' (expected clean|stuck|query_error)\n`,
          )
          process.exit(1)
        }
        const normalizedStuckInprogressCount = stuckInprogressStatus(stuckInprogressRunCount)
        const stuckInprogressCountIsInteger = /^\d+$/.test(stuckInprogressRunCount)
        if (normalizedStuckInprogressCount !== stuckInprogressStatusLeg || (stuckInprogressStatusLeg === 'stuck' && !stuckInprogressCountIsInteger)) {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_INPROGRESS_RUN_COUNT '${stuckInprogressRunCount}' does not match STUCK_INPROGRESS_STATUS '${stuckInprogressStatusLeg}' (expected ${stuckInprogressStatusLeg === 'clean' ? '0' : stuckInprogressStatusLeg === 'stuck' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      // The stuck-inprogress arm's action leg (issue #4532): what the
      // stuck-inprogress step's alarm branch did about the window the
      // stuck-inprogress legs measured. Optional like they are - unset
      // means no stuck-inprogress action was bound, and the record
      // carries "unknown", never "none" (an absent binding must not
      // read as the measured did-nothing; "none" is the measured clean
      // window's word). A bound value is validated against the
      // STUCK_INPROGRESS_ACTION_VOCABULARY for the same reason the
      // other arm action legs are: a typo in the workflow's env
      // wiring fails the step instead of emitting a record nothing can
      // interpret.
      const stuckInprogressActionLeg = env.STUCK_INPROGRESS_ACTION === undefined || env.STUCK_INPROGRESS_ACTION === '' ? 'unknown' : env.STUCK_INPROGRESS_ACTION
      if (!STUCK_INPROGRESS_ACTION_VOCABULARY.includes(stuckInprogressActionLeg)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid STUCK_INPROGRESS_ACTION '${stuckInprogressActionLeg}' (expected ${STUCK_INPROGRESS_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The unvalidated legs (the port of docs' #7929, the same shape
      // the stuck legs carry): UNVALIDATED_STATUS and
      // UNVALIDATED_RUN_COUNT come from the patrol's "Check for
      // merged-without-validation runs" step. Both are optional so a
      // caller that measures no unvalidated window still gets a
      // record - with unknown legs, never clean ones. A bound status
      // is validated against unvalidatedStatus's vocabulary and
      // cross-checked against its count for the same reasons the
      // stuck legs are - including the two arms the stuck leg's own
      // #4189 review gaps forced there (issue #4224): the count
      // cross-check runs on the unknown-status arm too (only the
      // fallback pair unknown/unknown reads as the absent
      // measurement; an unknown status riding a numeric count is a
      // broken binding the step below can never produce, since a
      // successful query prints clean|detected and a dead query
      // exits before any output), and a detected status requires a
      // digit-only count (unvalidatedStatus delegates to
      // runCountStatus, which accepts any positive finite number, so
      // a fractional value like 1.5 passed while the diagnostic
      // itself said "a positive integer"; countZeroJobRuns only ever
      // emits digit-only counts).
      const unvalidatedStatusLeg = env.UNVALIDATED_STATUS === undefined || env.UNVALIDATED_STATUS === '' ? 'unknown' : env.UNVALIDATED_STATUS
      const unvalidatedRunCount = env.UNVALIDATED_RUN_COUNT === undefined || env.UNVALIDATED_RUN_COUNT === '' ? 'unknown' : env.UNVALIDATED_RUN_COUNT
      if (unvalidatedStatusLeg === 'unknown') {
        // The unmeasured window: only the fallback pair unknown/unknown
        // reads as an absent measurement (the workflow binding's own
        // `|| 'unknown'` arms, when the unvalidated step was skipped or
        // its query died before publishing). An unknown status riding a
        // count is the one pair the step below can never produce - a
        // successful unvalidated query prints status=clean|detected and
        // a dead query exits before any output - so it is a broken
        // binding, and the count cross-check must not be skipped for
        // it: a record mixing an unmeasured status with a numeric count
        // is a mixed verdict a log pipeline can misread as an
        // unvalidated count (the same silent-pass class the stuck
        // arm's twin guard closes on its own leg).
        if (unvalidatedRunCount !== 'unknown') {
          process.stderr.write(
            `startup-failure-patrol.mjs: UNVALIDATED_RUN_COUNT '${unvalidatedRunCount}' does not match UNVALIDATED_STATUS 'unknown' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else {
        const normalizedUnvalidated = unvalidatedStatus(unvalidatedStatusLeg === 'clean' ? 0 : unvalidatedStatusLeg === 'detected' ? 1 : 'unknown')
        if (normalizedUnvalidated !== unvalidatedStatusLeg) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid UNVALIDATED_STATUS '${unvalidatedStatusLeg}' (expected clean|detected|query_error)\n`,
          )
          process.exit(1)
        }
        // clean pairs with 0, detected with a positive integer, and
        // query_error with the literal unknown - anything else is a
        // broken binding, not a measurement. The digit-only shape is
        // what countZeroJobRuns emits (a fractional or negative value
        // is a broken capture, not a measurement the window made), so
        // the unvalidated arm checks it directly instead of delegating
        // to unvalidatedStatus alone, which accepts any positive
        // finite number while the diagnostic here promises an integer.
        const normalizedUnvalidatedCount = unvalidatedStatus(unvalidatedRunCount)
        const unvalidatedCountIsInteger = /^\d+$/.test(unvalidatedRunCount)
        if (normalizedUnvalidatedCount !== unvalidatedStatusLeg || (unvalidatedStatusLeg === 'detected' && !unvalidatedCountIsInteger)) {
          process.stderr.write(
            `startup-failure-patrol.mjs: UNVALIDATED_RUN_COUNT '${unvalidatedRunCount}' does not match UNVALIDATED_STATUS '${unvalidatedStatusLeg}' (expected ${unvalidatedStatusLeg === 'clean' ? '0' : unvalidatedStatusLeg === 'detected' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      // The unvalidated arm's action leg (issue #4234, the #4197
      // stuck_action shape applied to the third window): what the
      // unvalidated step's alarm branch did about the window the
      // unvalidated legs measured. Optional like they are - unset
      // means no unvalidated action was bound, and the record carries
      // "unknown", never "none" (an absent binding must not read as
      // the measured did-nothing; "none" is the measured clean
      // window's word). A bound value is validated against the
      // UNVALIDATED_ACTION_VOCABULARY for the same reason the stuck
      // arm validates its own action: a typo in the workflow's env
      // wiring fails the step instead of emitting a record nothing
      // can interpret. The workflow half - the summary step's
      // UNVALIDATED_ACTION binding - is specced in Prevention spec
      // 14's update for a workflows-capable lane; until it lands
      // every record carries the honest "unknown".
      const unvalidatedAction = env.UNVALIDATED_ACTION === undefined || env.UNVALIDATED_ACTION === '' ? 'unknown' : env.UNVALIDATED_ACTION
      if (!UNVALIDATED_ACTION_VOCABULARY.includes(unvalidatedAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid UNVALIDATED_ACTION '${unvalidatedAction}' (expected ${UNVALIDATED_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The event-caller legs (issue #4311, the #4197/#4224 shape
      // applied to the fourth window): EVENT_CALLER_STATUS and
      // EVENT_CALLER_RUN_COUNT come from the patrol's "Check for
      // event-caller startup failures" step. Both are optional so a
      // caller that measures no event-caller window still gets a
      // record - with unknown legs, never clean ones. A bound status
      // is validated against eventCallerStatus's vocabulary and
      // cross-checked against its count for the same reasons the
      // stuck and unvalidated legs are: only the fallback pair
      // unknown/unknown reads as an absent measurement (a successful
      // query prints clean|detected and a dead query exits before
      // any output, so an unknown status riding a numeric count is a
      // broken binding), and a detected status requires a digit-only
      // count (eventCallerStatus delegates to runCountStatus, which
      // accepts any positive finite number, so a fractional value
      // would pass while the diagnostic promises an integer).
      const eventCallerStatusLeg = env.EVENT_CALLER_STATUS === undefined || env.EVENT_CALLER_STATUS === '' ? 'unknown' : env.EVENT_CALLER_STATUS
      const eventCallerRunCount = env.EVENT_CALLER_RUN_COUNT === undefined || env.EVENT_CALLER_RUN_COUNT === '' ? 'unknown' : env.EVENT_CALLER_RUN_COUNT
      if (eventCallerStatusLeg === 'unknown') {
        if (eventCallerRunCount !== 'unknown') {
          process.stderr.write(
            `startup-failure-patrol.mjs: EVENT_CALLER_RUN_COUNT '${eventCallerRunCount}' does not match EVENT_CALLER_STATUS 'unknown' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else {
        const normalizedEventCaller = eventCallerStatus(eventCallerStatusLeg === 'clean' ? 0 : eventCallerStatusLeg === 'detected' ? 1 : 'unknown')
        if (normalizedEventCaller !== eventCallerStatusLeg) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid EVENT_CALLER_STATUS '${eventCallerStatusLeg}' (expected clean|detected|query_error)\n`,
          )
          process.exit(1)
        }
        const normalizedEventCallerCount = eventCallerStatus(eventCallerRunCount)
        const eventCallerCountIsInteger = /^\d+$/.test(eventCallerRunCount)
        if (normalizedEventCallerCount !== eventCallerStatusLeg || (eventCallerStatusLeg === 'detected' && !eventCallerCountIsInteger)) {
          process.stderr.write(
            `startup-failure-patrol.mjs: EVENT_CALLER_RUN_COUNT '${eventCallerRunCount}' does not match EVENT_CALLER_STATUS '${eventCallerStatusLeg}' (expected ${eventCallerStatusLeg === 'clean' ? '0' : eventCallerStatusLeg === 'detected' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      // The event-caller arm's action leg (issue #4311): what the
      // event-caller step's alarm branch did about the window the
      // event-caller legs measured. Optional like they are - unset
      // means no event-caller action was bound, and the record
      // carries "unknown", never "none" (an absent binding must not
      // read as the measured did-nothing; "none" is the measured
      // clean window's word). A bound value is validated against the
      // EVENT_CALLER_ACTION_VOCABULARY for the same reason the other
      // arm action legs are: a typo in the workflow's env wiring
      // fails the step instead of emitting a record nothing can
      // interpret.
      const eventCallerActionLeg = env.EVENT_CALLER_ACTION === undefined || env.EVENT_CALLER_ACTION === '' ? 'unknown' : env.EVENT_CALLER_ACTION
      if (!EVENT_CALLER_ACTION_VOCABULARY.includes(eventCallerActionLeg)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid EVENT_CALLER_ACTION '${eventCallerActionLeg}' (expected ${EVENT_CALLER_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The run-wide action leg (issue #4238, the burst arm's
      // filings - the one leg the workflow already binds): the same
      // fail-fast vocabulary guard the two arm action legs carry, on
      // the same caller-bug class - a typo in the workflow's env
      // wiring (a renamed word, a sibling's vocabulary carried over)
      // exits 1 instead of emitting a record nothing can interpret.
      // The vocabulary is one member wider than the arm legs' because
      // the burst arm has its own resolution half: `clean_window`
      // (the clean-window step's all-clear comment) and `skipped`
      // (the alarm-steps-skipped-after-a-dead-query state the mode's
      // contract has documented since spec 8). The leg defaults to
      // "unknown" like the arm legs - never "none", the measured
      // did-nothing word - though unlike them the binding is live, so
      // an unknown here means a by-hand run or a dropped env line.
      const patrolAction = env.PATROL_ACTION === undefined || env.PATROL_ACTION === '' ? 'unknown' : env.PATROL_ACTION
      if (!PATROL_ACTION_VOCABULARY.includes(patrolAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid PATROL_ACTION '${patrolAction}' (expected ${PATROL_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The run-wide status/action pair coherence (issue #4238, the
      // same broken-hand-off class the stuck and unvalidated pair
      // checks reject): a measured PATROL_STATUS pins what the
      // run-wide action leg may say, because the workflow writes
      // PATROL_ACTION on the exit path the burst window selected -
      // the burst steps are gated on run_count != '0', the
      // clean-window step on run_count == '0', and both sit behind
      // the list step's success. A pass window only reaches the arms
      // that cannot have filed (none, or clean_window when an open
      // tracker got its all-clear); a burst window always reaches a
      // filing arm, so burst/none is the invisible-filing shape (a
      // run that opened a tracker reading as an idle run in the one
      // grep-able line) and burst/clean_window is a crossed binding;
      // a query_error status never reached any burst step at all, so
      // only the absent-binding unknown describes it - plus the
      // documented word `skipped`, should a future wiring write it on
      // the dead-query arm the tap sibling's #855 shape uses (this
      // workflow writes nothing there today, so the binding's
      // `|| 'unknown'` arm is what the record carries). An unknown
      // action keeps every status - the one-sided rule the sibling
      // coherence guards carry (a caller that binds no PATROL_ACTION
      // is unmeasured, not wrong), and the polarity that keeps
      // by-hand runs and pre-binding sibling ports working.
      if (status === 'pass' && !['none', 'clean_window', 'unknown'].includes(patrolAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'pass' (expected none|clean_window|unknown)\n`,
        )
        process.exit(1)
      }
      if (status === 'burst' && !['issue', 'comment', 'unknown'].includes(patrolAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'burst' (expected issue|comment|unknown)\n`,
        )
        process.exit(1)
      }
      if (status === 'query_error' && !['unknown', 'skipped'].includes(patrolAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: PATROL_ACTION '${patrolAction}' does not match PATROL_STATUS 'query_error' (expected unknown|skipped)\n`,
        )
        process.exit(1)
      }
      const record = buildPatrolSummaryRecord({
        status,
        runCount,
        lookbackHours: lookbackHours(env),
        action: patrolAction,
        stuckStatus,
        stuckRunCount,
        stuckAction,
        stuckInprogressStatus: stuckInprogressStatusLeg,
        stuckInprogressRunCount,
        stuckInprogressAction: stuckInprogressActionLeg,
        unvalidatedStatus: unvalidatedStatusLeg,
        unvalidatedRunCount,
        unvalidatedAction,
        eventCallerStatus: eventCallerStatusLeg,
        eventCallerRunCount,
        eventCallerAction: eventCallerActionLeg,
      })
      // The event name stays a literal so the registry-drift scanner
      // (__tests__/render-ci-step-summary-registry-drift.test.mjs)
      // keeps finding this emission site (the check-exec-sites-ledger
      // convention for summary() calls).
      log.summary('startup-failure-patrol-summary', {
        level: record.level,
        status: record.status,
        run_count: record.run_count,
        stuck_status: record.stuck_status,
        stuck_run_count: record.stuck_run_count,
        stuck_action: record.stuck_action,
        stuck_inprogress_status: record.stuck_inprogress_status,
        stuck_inprogress_run_count: record.stuck_inprogress_run_count,
        stuck_inprogress_action: record.stuck_inprogress_action,
        unvalidated_status: record.unvalidated_status,
        unvalidated_run_count: record.unvalidated_run_count,
        unvalidated_action: record.unvalidated_action,
        event_caller_status: record.event_caller_status,
        event_caller_run_count: record.event_caller_run_count,
        event_caller_action: record.event_caller_action,
        lookback_hours: record.lookback_hours,
        action: record.action,
      })
      appendStepSummaryTable(
        'Startup Failure Patrol',
        PATROL_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
        { env, appendFile: appendFileSync },
      )
      // A query_error (or an unexpected status value) must not read as
      // a passing patrol: the record is emitted first (so the failure
      // is still grep-able), then the exit status carries it to the
      // job conclusion for an if: always() step. process.exit, not a
      // returned code: this CLI's entrypoint calls main() without
      // propagating its return value (the file's existing failure
      // paths - requireEnv, the failed query - all exit directly).
      // The stuck legs carry the same rule into that exit: a stuck
      // query_error reds this step even though the stuck step that
      // measured it already red it (the summary step runs if:
      // always(), so it is the step that can wash the red out), while
      // a stuck detection (the patrol detecting its class) is an
      // incident marker, not a patrol failure - the alarm exit
      // belongs to the stuck step that filed the tracker.
      if (record.status !== 'pass' && record.status !== 'burst') process.exit(1)
      if (stuckStatus === 'query_error') process.exit(1)
      // The stuck-inprogress legs carry the identical rule (issue
      // #4532): a dead stuck-inprogress query re-reds this if:
      // always() step (it can wash a red out), while a detected
      // window stays an info-level incident marker whose alarm exit
      // belongs to the step that filed the tracker.
      if (stuckInprogressStatusLeg === 'query_error') process.exit(1)
      // The unvalidated legs carry the identical rule: a dead
      // unvalidated query re-reds this if: always() step (it can wash
      // a red out), while a detected window stays an info-level
      // incident marker whose alarm exit belongs to the step that
      // filed the tracker.
      if (unvalidatedStatusLeg === 'query_error') process.exit(1)
      // The event-caller legs carry the identical rule: a dead
      // event-caller query re-reds this if: always() step (it can
      // wash a red out), while a detected window stays an info-level
      // incident marker whose alarm exit belongs to the step that
      // filed the tracker.
      if (eventCallerStatusLeg === 'query_error') process.exit(1)
      return 0
    }
    case 'stuck-queued-count': {
      // The stuck-run observer (the run-that-never-starts class, the
      // port of kubestellar-mcp's stuck-queued-count #1552; console
      // #25722 and docs #7905 are the Node siblings): counts this
      // repository's workflow runs that are STILL `queued` older than
      // STUCK_THRESHOLD_HOURS. A run that never starts has no
      // conclusion, no jobs and no events, so no other mode or
      // workflow in this repository can observe it (the canary steps
      // count the alert's and the patrol's own runs; list-runs
      // queries concluded startup_failure runs). The window is stated
      // once, server-side, in the created=*..<before> parameter, so
      // legitimately-queued young runs are excluded by the API, not
      // by a client-side filter that could disagree with it.
      const repository = requireEnv('REPOSITORY', env)
      const thresholdHours = stuckThresholdHours(env)
      const now = envNow(env)
      const beforeIso = lookbackCutoff(thresholdHours, now)
      const url = buildStuckQueuedUrl(repository, beforeIso)
      const count = queryRunCount({
        ghBin: env.GH || 'gh',
        url,
        mode: 'stuck-queued-count',
        context: `repo=${repository} status=queued window=*..${beforeIso}`,
      })
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the stuck-run issue, exiting 1 to red the
      // caller) belongs to the caller, not this mode - the same
      // polarity list-runs carries for its burst window.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${stuckQueuedStatus(count)}\n`)
      return 0
    }
    case 'stuck-inprogress-count': {
      // The finished-jobs residue observer (the sibling class of the
      // stuck-queued window above - the console-marketplace
      // #1544/#1545 landed shape, its homebrew-tap sibling #1251):
      // counts this repository's workflow runs that are STILL
      // `in_progress` older than STUCK_INPROGRESS_THRESHOLD_HOURS.
      // A run stuck this way has jobs that ran and completed while
      // the run-level record never closed, which is what
      // distinguishes it from the queued zombie (zero jobs, nothing
      // started) and what makes it strictly worse to triage on a
      // PR-gating workflow: the check sits in progress forever with
      // green jobs behind it, silently blocking the merge with no
      // failure to alert on. No other mode or workflow in this
      // repository can observe the class (every conclusion-reading
      // arm sees no conclusion, every age-based liveness read treats
      // the stuck run's updates as activity, and stuck-queued-count
      // queries `status=queued`, which a run stuck in_progress is
      // outside by definition). The window is stated once,
      // server-side, in the created=*..<before> parameter, so a
      // young run legitimately still executing is excluded by the
      // API, not by a client-side filter that could disagree with
      // it.
      const repository = requireEnv('REPOSITORY', env)
      const thresholdHours = stuckInprogressThresholdHours(env)
      const now = envNow(env)
      const beforeIso = lookbackCutoff(thresholdHours, now)
      const url = buildStuckInprogressUrl(repository, beforeIso)
      const count = queryRunCount({
        ghBin: env.GH || 'gh',
        url,
        mode: 'stuck-inprogress-count',
        context: `repo=${repository} status=in_progress window=*..${beforeIso}`,
      })
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the stuck-run issue, exiting 1 to red
      // the caller) belongs to the caller, not this mode - the same
      // polarity stuck-queued-count carries for its window.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${stuckInprogressStatus(count)}\n`)
      return 0
    }
    case 'merged-fork-unvalidated-count': {
      // The merged-without-validation observer (the port of docs'
      // #7929): counts this repository's `pull_request` runs
      // concluded `failure` whose jobs endpoint reports zero jobs -
      // the record a fork PR leaves when prow's tide merges it while
      // its GitHub Actions workflows were never approved (never
      // started, flipped to `failure` at merge time). No other mode
      // or workflow in this repository can observe the class
      // (list-runs queries `startup_failure`, stuck-queued-count
      // queries runs still `queued`, and the canary steps count the
      // alert's and the patrol's own runs), and a
      // `workflow_run`-triggered arm can never see a run that never
      // started - the same argument that forced the patrol shape.
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = unvalidatedWindowHours(env)
      const now = envNow(env)
      // The real window's lower bound (kept for the record and the
      // client-side filter's semantics) and the FETCH bound (issue
      // #4536): the class's runs conclude `failure` at merge time
      // while the server-side `created=` filter keys on push time,
      // and the endpoint has no `updated=` filter, so the fetch
      // widens to DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS (or the
      // window itself, whichever is larger) and the real window is
      // restored client-side on each row's `updated_at`.
      const sinceIso = lookbackCutoff(windowHours, now)
      const fetchSinceIso = unvalidatedFetchCutoff(windowHours, now)
      const ghBin = env.GH || 'gh'
      const candidates = queryUnvalidatedCandidates({
        ghBin,
        repository,
        fetchSinceIso,
        windowHours,
        now,
        env,
      })
      const count = countZeroJobRuns({
        ghBin,
        repository,
        candidates,
        env,
      })
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the unvalidated-merge issue, exiting 1
      // to red the caller) belongs to the caller, not this mode - the
      // same polarity stuck-queued-count carries for its window.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${unvalidatedStatus(count)}\n`)
      return 0
    }
    case 'event-caller-failure-count': {
      // The event-triggered reusable-caller observer (issue #4311,
      // the five workflows no startup-failure detector can see):
      // add-help-wanted, assignment-helper, copilot-dco, feedback
      // and label-helper run on `issues`/`issue_comment`/`pull_request`
      // events, so the alert's workflow_run watch list never fires
      // for them, RUNS_JQ's pull_request_target filter drops their
      // startup failures, and SCHEDULED_WATCH_TABLE's schedule:
      // keying has no cadence to compare against. A `workflow_run`
      // arm can never observe them either (no downstream run starts
      // for a startup_failure source) - the same argument that
      // forced the patrol shape itself. The count comes from a
      // page-walk of the repository-wide runs query over the window,
      // BOTH window bounds server-side
      // (created=<since>..<until>, the upper bound this walk's own
      // clock - the console #26048 correction: an open-ended page
      // serves the repository's NEWEST matching runs, so a
      // historical by-hand re-read counted zero watched names for a
      // window that held 29), the name filter riding in the --jq
      // projection (buildEventCallerPageJq, the same split RUNS_JQ
      // established), pagination keyed on each page's RAW count
      // (pageRunCount, before the name filter - a full mixed page is
      // the incident shape), a stop on the first partial page, and a
      // fatal page-cap exhaustion (a truncated window must never
      // read as a clean one - the same contract list-runs and the
      // unvalidated walk carry). The exit contract mirrors the other
      // count modes - 0 on a successful walk whether the count is
      // zero or non-zero (the alarm branch belongs to the caller),
      // 1 on a failed or unparsable query or a malformed window, so
      // a dead query can never read as a clean window.
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = eventCallerWindowHours(env)
      const now = envNow(env)
      const sinceIso = lookbackCutoff(windowHours, now)
      // The upper bound is the walk's own clock, floored to the
      // second (lookbackCutoff's precision, so the two bounds share
      // a format): a patrol run counts nothing created after its
      // own clock, and a historical by-hand run (NOW set) counts
      // exactly its window.
      const untilIso = new Date(Math.floor(now.getTime() / 1000) * 1000)
        .toISOString()
        .replace(/\.\d{3}Z$/, 'Z')
      const ghBin = env.GH || 'gh'
      const projection = buildEventCallerPageJq(EVENT_CALLER_WATCH_NAMES)
      let runCount = 0
      for (let page = 1; page <= EVENT_CALLER_MAX_PAGES; page += 1) {
        const url = buildEventCallerFailureUrl(repository, sinceIso, page, untilIso)
        let pageOutput
        try {
          pageOutput = fetchActions(ghBin, url, MAX_BUFFER_BYTES, projection)
        } catch (err) {
          process.stderr.write(
            `startup-failure-patrol.mjs: event-caller-failure-count: gh api failed for repo=${repository} status=startup_failure window=${sinceIso}..${untilIso} (page ${page}): ${err.message}\n`,
          )
          process.exit(1)
        }
        // The id lines are every non-marker, non-empty line of the
        // projected page. An id that is not a number is an
        // unparsable page (stub drift or a corrupt response), never
        // a silent undercount: fail loudly with the page named.
        const ids = pageOutput
          .split('\n')
          .filter((line) => line !== '' && !line.startsWith('#'))
        for (const id of ids) {
          if (!/^\d+$/.test(id)) {
            process.stderr.write(
              `startup-failure-patrol.mjs: event-caller-failure-count: unparsable run id '${id}' for repo=${repository} page=${page}\n`,
            )
            process.exit(1)
          }
        }
        runCount += ids.length
        if (!hasMorePages(pageRunCount(pageOutput))) break
        if (page === EVENT_CALLER_MAX_PAGES) {
          // Cap-exhausted walk: fatal, with the numbers the
          // contract names. The watched-name count so far is
          // deliberately NOT printed as run_count (the alarm
          // contract reads run_count as a measured window; a capped
          // one is a truncated measurement).
          process.stderr.write(
            `startup-failure-patrol.mjs: event-caller-failure-count: page cap (${EVENT_CALLER_MAX_PAGES}) exhausted for repo=${repository} window=${sinceIso}..${untilIso} - fetched ${page} full pages (${page * PER_PAGE} raw runs) without a partial page; refusing to report a partial count\n`,
          )
          process.exit(1)
        }
      }
      const count = String(runCount)
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the event-caller issue, exiting 1 to red
      // the caller) belongs to the caller, not this mode - the same
      // polarity the other count modes carry for their windows.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${eventCallerStatus(count)}\n`)
      return 0
    }
    default:
      process.stderr.write(
        `startup-failure-patrol.mjs: unknown mode '${mode}' (expected list-runs|patrol-body|clean-window-body|patrol-summary|stuck-queued-count|stuck-inprogress-count|merged-fork-unvalidated-count|event-caller-failure-count)\n`,
      )
      process.exit(1)
  }
}

// Reads the piped list-runs TSV from stdin (fd 0). A missing or closed
// stdin renders the clean-window body, never a crash: the patrol-body
// mode is also invoked with no stdin in unit tests.
function stdinText() {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv[2])
}

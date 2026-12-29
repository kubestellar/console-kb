#!/usr/bin/env bash
# startup_failure_patrol.sh - the scheduled Actions-API patrol the
# scheduled-scan-alert-gap runbook's response step 4 proposes for the
# correlated `pull_request_target` `startup_failure` burst class
# (runbooks/scheduled-scan-alert-gap/README.md, "Incident class: correlated
# startup_failure bursts across all pull_request_target workflows").
#
# Why this exists: a `workflow_run`-triggered arm can never observe a
# source run that concluded `startup_failure` - GitHub does not start
# the downstream run for such a source (the constraint proven in
# kubestellar/console-kb#3980) - so
# .github/workflows/workflow-failure-issue.yml cannot be extended to
# cover the burst class. The only viable detector is a scheduled
# workflow querying the Actions API over a lookback window, which is
# what the startup-failure-patrol workflow (issue #1110 step 2, to be
# landed by a workflows-permission lane) runs; this script is its
# tested half (the query, the lookback filter and the body rendering
# live here, not inline in the workflow, matching how
# test_apply-branch-protection.sh serves apply-branch-protection.sh).
# The class recurred here at a 100% rate on both 2026-12-04 (49/49,
# tracked by #1087) and 2026-12-05 (23/23, tracked by #1110), crossing
# the runbook's explicit escalation threshold.
#
# Shape follows the landed, security-reviewed reference implementation
# in kubestellar/homebrew-tap (PR #835, hardened by sec-check
# homebrew-tap#836 in PR #838 and paginated by homebrew-tap#846 in PR
# #845), including its markdown-escaping rule (see md_escape_field
# below) and its window/paging design (see the list-runs case).
#
# Modes: the dispatch delegates by name (issue #1382, the per-mode
# split): each mode's body lives in scripts/patrol-modes/<mode>.sh,
# sourced with the shared environment from
# scripts/patrol-modes/patrol_lib.sh. The contracts below are the
# per-mode files' contracts; they moved with the bodies verbatim.
#   startup_failure_patrol.sh list-runs
#     Queries the Actions API for runs concluded `startup_failure` in
#     this repository, filters to the documented burst class (event
#     `pull_request_target`), to the last LOOKBACK_HOURS hours
#     (default 26, slightly more than a day so a daily patrol never
#     misses a burst that straddles two patrol runs), and to runs
#     created after the repository Actions policy allowing
#     `pull_request_target` was created (the burst cutoff, the console
#     #25668 canonical fix ported: the earliest active enabling
#     policy's created_at from repos/<owner>/<repo>/actions/policies,
#     falling back to the POLICY_CUTOFF override and then a recorded
#     activation instant, so a resolved burst's pre-fix history can
#     never count as current evidence and re-file a settled issue -
#     the 2026-12-10 re-filing the owner ruled detector replay), and
#     prints one TSV line per run:
#     `<run-id>\t<workflow-name>\t<created-at>\t<branch>`.
#     Prints nothing (exit 0) when the window is clean. The window is
#     bounded server-side (`created=<since>..*`) and pages past the
#     100-run API page cap until a partial page (MAX_PAGES=10 sanity
#     cap), so a burst larger than one page is reported in full - the
#     truncation defect homebrew-tap#846 documented on this same patrol
#     shape when its burst put 107 in-window runs in one repository;
#     the fix is issue #1153 here. A cap-exhausted walk (10 full
#     pages) is fatal, not silent (issue #1248, the homebrew-tap #905
#     / kubestellar-mcp #1515 contract): the API's own total_count
#     for the window query is compared against the fetched total, and
#     a window the cap cannot cover exits 1 with both numbers rather
#     than reporting a truncated burst as the whole window.
#   startup_failure_patrol.sh patrol-body
#     Renders the markdown body for the burst issue from the TSV on
#     stdin (the output of list-runs): the lookback window, the run
#     count, the run table, and the runbook link. Used for both the
#     new-issue and the comment-on-existing paths, like
#     workflow-failure-issue.yml's own body-building steps.
#   startup_failure_patrol.sh check-liveness
#     The never-started-class leg (issue #1169): every alerting layer
#     this repository has - workflow-failure-issue.yml,
#     workflow-failure-watcher.yml and this patrol itself - is
#     event-driven (a `workflow_run` `completed` event, or the patrol's
#     own cron run), and a scheduled workflow that stops triggering
#     entirely (GitHub's 60-day repo-inactivity auto-disable, a
#     `schedule:` block dropped in a refactor, a manual disable in the
#     Actions UI) produces no event at all, so no layer can see it.
#     This mode queries the Actions API for each watched scheduled
#     workflow's NEWEST run and compares its `created_at` age to the
#     workflow's cron period plus a grace. Prints one markdown line
#     per late workflow (or nothing when every workflow is within
#     cadence) and exits 0 either way: like list-runs, an empty window
#     is a clean window, not a failure, and the workflow half (the
#     liveness job that files the issue) decides what to do with the
#     output. The watch table (workflow-file:display-name:period:grace) lives in
#     WATCHED_SCHED below; the constants follow the landed
#     kubestellar-mcp canary staleness leg (issue #1432 there):
#     24h/168h cron periods with a 36h grace for dailies and a 36h
#     grace on top of 168h for weeklies, so a single missed or delayed
#     run does not page and a truly stopped workflow pages within two
#     periods at most.
#
#   startup_failure_patrol.sh check-issue-urls
#     The stale-tracker leg (issue #1202): every "Contribute" button the
#     console's Marketplace UI renders opens the help-wanted registry
#     entry's issueUrl directly, and this funnel class has now broken
#     twice by hand (#1121: 30 entries at closed issues; #1194: the
#     remaining 4) with no check holding the fix. This mode reads
#     registry.json, selects the entries with status "help-wanted"
#     (the entries whose Contribute button is live; the "available"
#     entries that still carry closed issueUrls are #1121's documented
#     history decision, not a defect), queries each entry's issueUrl
#     target state via the Issues API, and prints one markdown line
#     per entry whose target is not open. Prints nothing (exit 0)
#     when every help-wanted tracker is open: like list-runs, an
#     empty window is a clean window, not a failure. A failed query
#     exits 1 so a dead check never reports a false all-clear.
#   startup_failure_patrol.sh clean-window-body
#     The resolution half of the burst tracker's close condition (the
#     port of console-kb's spec 8 clean-window-body mode, landed there
#     as PR #4096's script half): the tracker's close condition is
#     "the burst clears AND a patrol window reports a clean pass", but
#     every post-list step of the patrol workflow is gated on
#     run_count != '0', so on a clean window the patrol goes green and
#     silent exactly when the tracker needs its all-clear and waits
#     forever for it. This mode renders that all-clear body: the
#     clean-window heading (the exact string the close-audit mode
#     below accepts as the only compliant close evidence), the
#     repository and lookback window, the patrol run link when set,
#     and the runbook's close-discipline link. It does NOT close the
#     issue - ending an incident stays a human act, so a maintainer
#     closes the tracker with this comment as the evidence.
#   startup_failure_patrol.sh patrol-summary
#     The structured outcome record for every patrol run (the port of
#     console-kb's spec 8 patrol-summary mode): a single-line
#     STARTUP_FAILURE_PATROL_SUMMARY: {json} record with fixed keys
#     (level, status, run_count, lookback_hours, action) on stdout
#     plus the bounded $GITHUB_STEP_SUMMARY table when that variable
#     is set - the same record/table split the repo's other CI summary
#     scripts (fuzz_summary.py, validate_json_summary.py,
#     registry_drift_summary.py) follow, via scripts/step_summary_io.py.
#     Meant for the workflow's final if: always() step so the record
#     appears on every exit path: the patrol is the only detector for
#     its class, so its own outcome record is the one place a silently
#     skipped or failing patrol would otherwise leave nothing
#     grep-able behind. Reads PATROL_STATUS (pass|burst|query_error)
#     and RUN_COUNT (the list step's count, or the literal "unknown"
#     after a failed query so the record can never be read as a clean
#     zero) and the optional PATROL_ACTION (vocabulary-guarded and
#     status-cohered since the fold on #1375: a value outside
#     PATROL_ACTION_VOCABULARY reads query_error at exit 1 after the
#     record is emitted, and a pass/burst/query_error status refuses
#     the actions its step gating cannot produce). The record also carries the
#     second window a patrol run measures - the run-that-never-starts
#     window the stuck step counts (issue #1317, the console #25736
#     class) - as the stuck_status/stuck_run_count legs read from the
#     optional STUCK_STATUS/STUCK_RUN_COUNT: absent means the literal
#     "unknown", never "clean"/"0", so a dropped binding can never turn
#     every patrol run into an all-clear for the stuck class. And it
#     carries the stuck arm's own action (issue #1335, the console
#     #25766 class) as the stuck_action leg read from the optional
#     STUCK_ACTION: the burst arm's PATROL_ACTION cannot speak for the
#     stuck arm, whose steps in the workflow write no action, so a run
#     that detected a zombie and filed or commented on the stuck
#     tracker would record action "none" one second after doing it.
#     Absent means the literal "unknown", never "none" - the same
#     absent-measurement polarity the other stuck legs carry. And it
#     carries the third window a patrol run measures - the merged-
#     without-validation residue the SLO 22 alarm step counts (issue
#     #1400, the docs #7929 sibling's shape) - as the
#     unvalidated_status/unvalidated_run_count legs read from the
#     optional UNVALIDATED_STATUS/UNVALIDATED_RUN_COUNT, plus the
#     unvalidated arm's own action as unvalidated_action read from
#     the optional UNVALIDATED_ACTION: absent means the literal
#     "unknown" on all three, never "clean"/"0"/"none", so a dropped
#     or not-yet-landed binding can never turn every patrol run into
#     an all-clear for the unvalidated class, and a detected
#     unvalidated window can no longer read as a passing patrol in
#     the one grep-able line.
#   startup_failure_patrol.sh liveness-summary
#     The structured outcome record for the liveness job's runs (issue
#     #1281; the same contract patrol-summary holds for the patrol
#     job): a single-line SCHEDULED_LIVENESS_SUMMARY: {json} record
#     with fixed keys (level, status, late_count, action) on stdout
#     plus the bounded $GITHUB_STEP_SUMMARY table when that variable
#     is set, via the same write_step_summary helper. The liveness job
#     is the only detector for the never-started class (issue #1169),
#     so its own outcome record is the one place a silently skipped
#     or failing liveness run would otherwise leave nothing grep-able
#     behind - every other detector workflow in this repo already
#     carries one (the SLO 7/8/9/15/16/17 class). Reads LIVENESS_STATUS
#     (pass|late|query_error - late is the detected state, not a
#     liveness-job failure, the same distinction patrol-summary draws
#     for burst) and LATE_COUNT (the check step's late_count output,
#     or the literal "unknown" after a failed query so the record can
#     never be read as a clean zero) and the optional LIVENESS_ACTION
#     (vocabulary-guarded and status-cohered since the fold on #1375:
#     a value outside LIVENESS_ACTION_VOCABULARY reads query_error at
#     exit 1 after the record is emitted, and a pass/late/query_error
#     status refuses the actions the liveness job's step gating
#     cannot produce).
#   startup_failure_patrol.sh audit-tracker-closes
#     The post-hoc observer of the tracker's close contract (the port
#     of console-kb's spec 9 close audit, landed there as PR #4107's
#     script half and PR #4120's wiring), with TWO evidence classes
#     (the #1262 fix). A BOT-closed burst-tracking issue is compliant
#     ONLY when its comment timeline carries the patrol's clean-window
#     all-clear (the CLEAN_WINDOW_HEADING string the clean-window-body
#     mode renders); whatever bot closed it - a closing keyword, a
#     relay-rewritten citation, a Development-side connection attached
#     hive-side at PR-open, the sweeps' own direct closes - the audit
#     reports the violation. A USER-closed tracker needs no
#     all-clear: the patrol deliberately never closes the tracker
#     itself, so a human close IS the contract's evidence, and a burst
#     that ends by root-cause fix (the 2026-12-09 owner close of
#     #1238 after policy 28093) closes the tracker up to 16 hours
#     before the first clean window could report - the all-clear it
#     waited for can never arrive, because select-tracker searches
#     OPEN issues only. This mode walks the repository's closed-issue
#     listing to its end (paged, with a loud page cap so a truncated
#     read can never read as a clean audit), reads each closed
#     tracker's comment timeline, and prints one verdict line per
#     closed tracker on stdout plus a BURST_TRACKER_CLOSE_AUDIT_SUMMARY:
#     {json} record. Historical violations are reported and exit 0
#     (recorded facts, not gate regressions - the tap's #897 ruling,
#     kept identical); only a failed query exits 1, so a dead query
#     can never read as a clean audit. The record's breach leg (issue
#     #1365, the #1334 badge-ratchet shape) separates the settled war
#     debt (the committed AUDIT_BASELINE_VIOLATIONS census of
#     finally-closed bot closes whose all-clear can never arrive)
#     from a NEW uncontracted close - the one event the mode exists
#     to catch - so a fresh breach reads error-level with breach > 0
#     while the settled census stays warn-level with breach 0.
#   startup_failure_patrol.sh funnel-summary
#     The structured outcome record for the funnel job's runs (issue
#     #1287's script half; the same contract patrol-summary holds for
#     the patrol job and liveness-summary for the liveness job): a
#     single-line FUNNEL_SUMMARY: {json} record with fixed keys
#     (level, status, stale_count, action) on stdout plus the bounded
#     $GITHUB_STEP_SUMMARY table when that variable is set, via the
#     same write_step_summary helper. The funnel job is the only
#     scheduled detector for the closed-tracker funnel class (issue
#     #1202's wiring half; the class is twice hand-fixed #1121/#1194),
#     so its own outcome record is the one place a silently skipped or
#     failing funnel run would otherwise leave nothing grep-able
#     behind. Reads FUNNEL_STATUS (pass|stale|query_error - stale is
#     the detected state, not a funnel-job failure, the same
#     distinction patrol-summary draws for burst and liveness-summary
#     for late) and STALE_COUNT (the check step's stale_count output,
#     or the literal "unknown" after a failed query so the record can
#     never be read as a clean zero) and the optional
#     FUNNEL_CHECKED_COUNT (the check step's checked_count output -
#     the number of help-wanted entries the window actually queried,
#     the scope leg issue #1529 added because since 2026-12-13 the
#     registry has held zero help-wanted entries and the record's
#     stale_count:"0" pass was byte-identical to a measured-clean
#     window over live trackers and to a silently-broken selection;
#     absent means the literal "unknown", never "0", until the
#     workflow half that exports it lands) and the optional FUNNEL_ACTION
#     (vocabulary-guarded and status-cohered since the fold on #1375:
#     a value outside FUNNEL_ACTION_VOCABULARY reads query_error at
#     exit 1 after the record is emitted; a stale window refuses
#     FUNNEL_ACTION none - the arm that measured a stale window
#     always files - and a pass window accepts none or unknown, the
#     former the landed clean-branch write (#1380's workflow half:
#     the check step's stale=false branch writes FUNNEL_ACTION=none),
#     the latter the by-hand run's absent binding).
#   startup_failure_patrol.sh stuck-queued-count
#     The stuck-run observer (issue #1308, the run-that-never-starts
#     class, the port of kubestellar/homebrew-tap PR #973 and
#     kubestellar-mcp PR #1552; kubestellar/console PR #25722 is the
#     Node port): counts this repository's workflow runs that are
#     STILL `queued` older than STUCK_THRESHOLD_HOURS. No existing
#     detector can see this class - workflow-failure-issue.yml and
#     workflow-failure-watcher.yml fire on `workflow_run` completed
#     events (a run that never starts never completes), list-runs
#     queries runs that CONCLUDED `startup_failure` (a zombie queued
#     run never concludes), and check-liveness compares each watched
#     workflow's NEWEST run's created_at against its cron period - and
#     a zombie queued run UPDATES that timestamp, so a workflow whose
#     every run sticks `queued` reads as perfectly alive to the
#     liveness leg (the console runbook's own proof of this blind
#     spot). The worst case is a PR-gating workflow stuck this way:
#     the check sits queued on the PR forever with no failure to
#     alert on, silently blocking the merge. This repository holds
#     zero stuck runs today (verified 2026-12-11), so the mode is
#     preventive coverage for the burst shape the siblings recorded
#     (a 2026-12-07 19:28Z org event left 7 zombies in console, 6 in
#     docs and 1 in kubestellar-mcp). Prints exactly one
#     `run_count=<N>` line on stdout and exits 0 on a successful
#     query whether the count is zero or non-zero (a non-zero count
#     is the detected state, not a failure - the alarm branch
#     belongs to the caller); exits 1 on a failed or unparsable
#     query or a non-numeric STUCK_THRESHOLD_HOURS, so a dead query
#     can never read as a clean queue. Invoked by the patrol job's
#     `Check for stuck queued runs` step in startup-failure-patrol.yml
#     (the daily 08:13 UTC cron), which takes over the alarm branch -
#     deduping onto a stable `Workflow failure: run stuck in queued
#     and never started` title through select-tracker and exiting 0
#     on a non-zero count with the record legs carrying the detected
#     window (issue #1471's fix retired the exit-1-by-design
#     contract, so a red patrol job means only a broken patrol);
#     tests/stuck-queued-wiring-drift.test.mjs holds the runbook to
#     the wired state in both directions.
#   startup_failure_patrol.sh stuck-inprogress-count
#     The finished-jobs residue observer (issue #1544, the sibling
#     class of the stuck-queued detector above): counts this
#     repository's workflow runs that are STILL `in_progress` older
#     than STUCK_INPROGRESS_THRESHOLD_HOURS - runs whose jobs ran
#     and completed while the run-level record never closed, the
#     class console's Label Helper run 30165202220 has held live
#     since 2026-07-25 while console's own hourly patrol printed
#     "No stuck workflow runs found" (console #26612: that patrol
#     queries the runs endpoint without the status filter and only
#     inspects the newest 30 runs, so a run that stops producing
#     newer entries sinks below the default page within hours -
#     the structural blindness the server-side `status=in_progress`
#     filter closes by construction). No existing detector can see
#     this class (the monitor and watcher fire on completed events,
#     list-runs queries concluded startup_failure runs,
#     check-liveness reads the newest run's created_at - which a
#     stuck in_progress run UPDATES, so the liveness leg reads it
#     as alive - and stuck-queued-count scopes to `status=queued`),
#     and the distinction from the queued zombie matters: a stuck
#     in_progress run on a PR-gating workflow sits as a pending
#     check forever with green jobs behind it, silently blocking
#     the merge. This repository holds zero in_progress zombies
#     today (verified 2026-12-28), so the mode is preventive
#     coverage, the same reasoning #1308 and #1169 used. Prints
#     one `run_count=<N>` line plus one `status=clean|detected`
#     line on stdout and exits 0 on a successful query whether the
#     count is zero or non-zero (a non-zero count is the detected
#     state, not a failure - the alarm branch belongs to the
#     caller, the same polarity every count mode carries); exits 1
#     on a failed or unparsable query or a non-numeric
#     STUCK_INPROGRESS_THRESHOLD_HOURS, so a dead query can never
#     read as a clean window. Invoked by the patrol workflow's
#     "Check for stuck in_progress runs" step on every scheduled run
#     (issue #1544's workflow half, landed by the workflows-capable
#     lane), which files or comments on the deduplicated
#     stable-title tracker on a detected window and exits 0 with the
#     record legs carrying it (the #1471 contract);
#     tests/stuck-inprogress-wiring-drift.test.mjs holds the runbook
#     to the wired state in both directions.
#   startup_failure_patrol.sh badge-ratchet
#     The retired-workflow badge ratchet (issue #1334, the owner
#     ruling "approve as a ratchet: record the baseline now, fail only
#     on increases, warning-only for one release then enforce"): the
#     retired `Unit Tests` workflow (id 286081699, the workflow_dispatch-only
#     no-op .github/workflows/unit-tests.yml restored by PR #767)
#     still shows a red badge because its only recorded run is the
#     2026-05-30 failure (#766's closing step - a maintainer dispatch
#     that records a passing run - never ran). GitHub keeps a
#     workflow's badge pinned to its NEWEST run's conclusion, so the
#     badge is red exactly while the newest run of the retired
#     workflow failed. This mode queries that workflow's runs, counts
#     the runs whose conclusion is `failure` (the red-run census the
#     badge summarizes), compares the count against the committed
#     BADGE_RATCHET_BASELINE (1, the 2026-05-30 failure recorded
#     2026-12-12) and prints one `red_runs=<N>` line plus a
#     BADGE_RATCHET_SUMMARY: {json} record. Fails only on INCREASES:
#     a count at or below the baseline is the recorded state (a red
#     badge below the baseline is debt the ratchet carries, exactly
#     the jscpd-baseline.json shape), and a count above it is a NEW
#     failing run of a retired workflow - the event #766's closing
#     step exists to make visible. While BADGE_RATCHET_WARNING_ONLY
#     was true (the ruling's one-release grace period), an increase
#     logged a ::warning:: and exited 0; the grace period closed
#     2026-12-22 and the default constant is false, so an increase
#     now exits 1 - the WARNING_ONLY flip shape
#     tests/scheduled-workflow-failure-signal-drift.test.mjs landed
#     for the #1200 ruling. A failed or unparsable query exits 1 so a
#     dead query can never read as an at-baseline pass.
#   startup_failure_patrol.sh merged-fork-unvalidated-count
#     The merged-without-validation observer (the fold on #1109, the
#     console-marketplace port of kubestellar/docs#7929 and
#     kubestellar/console-kb#4199, with the #1361 head comparison):
#     counts this repository's `pull_request` runs concluded `failure`
#     whose jobs endpoint reports zero jobs AT THE PR'S FINAL HEAD -
#     the record a fork PR leaves when tide merges it while its
#     workflows were never approved to start (never started, flipped
#     to `failure` at merge time; PR #1305's merge left 13 such runs
#     on 2026-12-11 - 6 at the final head, 7 at the superseded
#     pre-approval head - including runs of the six pull_request-only
#     validation workflows that have no post-merge net: TypeScript
#     Unit Tests, Marketplace Quality Gate, JSON Fuzzing, Validate
#     JSON, Lint Workflows, Card Test Coverage). No existing mode or
#     workflow can observe the class (list-runs queries
#     `startup_failure`, stuck-queued-count queries runs still
#     `queued`, check-liveness reads the newest run's age, and the
#     monitor/watcher fire on `workflow_run` completed events - a
#     run that never starts never completes), the same argument that
#     forced the patrol shape. Three-stage query: a candidates page
#     (`status=failure&event=pull_request&created=<since>..*`,
#     UNVALIDATED_WINDOW_HOURS default 26) walked to a partial page
#     under MAX_PAGES (a capped walk is fatal, never a truncated
#     count), then one `repos/<repo>/actions/runs/<id>/jobs`
#     total_count per candidate, then - for each zero-job run - the
#     PR resolution that compares the run's head to the PR's current
#     head (issue #1361, the docs #7953 / console-kb #4213
#     false-positive fix: `repos/<repo>/commits/<sha>/pulls` first,
#     the `pulls?head=<owner>:<branch>&state=all` fork recovery when
#     that answers empty, the fork-PR blind spot the commits-
#     association endpoint carries). A zero-job run at a SUPERSEDED
#     head (a fork PR approved mid-flight: pre-approval pushes leave
#     the same zero-job records while the merged content ran green at
#     its final head) and a run whose PR closed unmerged (content
#     never landed) do NOT count; a dead or empty PR resolution still
#     counts, so an unresolved lookup never reads as an exclusion.
#     Prints `run_count=<N>` plus `status=clean|detected`; a non-zero
#     count is the detected state and still exits 0 (the alarm branch
#     belongs to the caller - the same polarity stuck-queued-count
#     carries); exits 1 on a dead or unparsable query at the first
#     two stages, a capped candidate walk, or a non-numeric
#     UNVALIDATED_WINDOW_HOURS, so a dead query can never read as a
#     clean window.
#   startup_failure_patrol.sh event-caller-failure-count
#     The event-triggered reusable-caller observer (the fold on
#     #1426, the console-kb #4311 / console #26039 /
#     kubestellar-mcp #1712 sibling class, this repository's
#     instance): counts the window's startup_failure runs whose
#     workflow name is in EVENT_CALLER_WATCH_TABLE (patrol_lib.sh)
#     - the seven workflows (add-help-wanted, ai-fix,
#     assignment-helper, copilot-dco, feedback, greetings,
#     label-helper) that fire on `issues`, `issue_comment` and/or
#     `pull_request` events and delegate their
#     entire job bodies to kubestellar/infra reusables at pinned
#     SHA 220beeeb, so no startup-failure detector this repository
#     runs can see them fail at startup (the four-layer blindness
#     the fold records: the burst projection's --jq
#     pull_request_target event select (its cover is event-scoped,
#     not file-scoped - greetings and ai-fix are in the table
#     because their issues-event runs fall through that select; the
#     mcp #1715 class boundary), the liveness table's
#     schedule-only keys, the stuck-queued detector's queued-only
#     window, and the workflow_run arm's never-dispatched
#     downstream runs). One repository-wide runs query over the
#     window with the watch table's name filter riding in the --jq
#     projection, BOTH window ends bounded server-side
#     (`created=<since>..<until>` - an open-ended `..*` page serves
#     the repository's newest matching runs and would count zero
#     watched names on an old window, the exact false clean the
#     mode exists to prevent), the list-runs page walk (per_page=
#     100, partial page ends the walk, a cap-exhausted walk is
#     fatal with both numbers - the #1248/#1515 contract). Prints
#     `run_count=<N>` plus `status=clean|detected`; a non-zero
#     count is the detected state and still exits 0 (the alarm
#     branch belongs to the caller), and exits 1 on a failed or
#     unparsable query, a malformed EVENT_CALLER_WINDOW_HOURS or
#     EVENT_CALLER_MAX_PAGES, or a page-cap-exhausted walk, so a
#     dead query can never read as a clean window.
#   startup_failure_patrol.sh event-caller-clean-window-body
#     The resolution half of the event-caller tracker's close
#     condition (issue #1446, the #1238 recovery-gap class on the
#     fourth window): the event-caller alarm step above fires only on
#     a detected window, so on a clean window the open tracker would
#     otherwise wait forever for the all-clear its own close
#     condition names - the exact gap the burst arm's
#     clean-window-body mode closed for the burst tracker (the #1238
#     folded finding, console-kb spec 8's port). Renders the markdown
#     all-clear body for the event-caller tracker from the shared
#     environment: the class-specific heading (NEVER the burst
#     CLEAN_WINDOW_HEADING - the burst heading names the
#     pull_request_target burst, and closing this tracker on burst
#     evidence would close it on a comment about a different class),
#     the repository, the window (EVENT_CALLER_WINDOW_HOURS, default
#     26 - the event-caller arm's own window constant, not the burst
#     lookback_hours, so the all-clear attests the window the arm
#     actually measured), the timestamp, the optional PATROL_RUN_URL
#     link, the human-closes rule and the runbook deep-link. Like
#     clean-window-body it deliberately does NOT close the issue:
#     ending an incident stays a human act, so a maintainer closes
#     the tracker with this comment as the evidence. Until the
#     workflow half lands (the `Comment clean event-caller window`
#     step issue #1446 specifies for a workflows-permission lane or a
#     human), the by-hand invocation is the between-runs path the
#     runbook's triage step documents.
#   startup_failure_patrol.sh select-tracker
#     The dedup-selection leg (issue #1245): the four alerting sites
#     (this workflow's burst job and liveness job, and
#     workflow-failure-issue.yml's open-issue job and close-on-recovery
#     job) each select their existing open issue with the same
#     search-then-reduce block, pasted inline four times and already
#     drifted between two commits of the same PR (#1244: the patrol
#     variants' warning cites the runbook on tracker flaps, the
#     monitor variants' does not). This mode is that block, extracted:
#     it reads SEARCH_TITLE (required) and LABEL (default
#     "workflow-failure"), runs the gh issue list query with the
#     reduce-to-one jq (a multi-match reduces to the OLDEST open
#     tracker and emits a ::warning:: line naming every match, the
#     2026-12-08 #1192/#1238 flap lesson), splits the warning onto
#     stderr and prints ONLY the selected issue number on stdout -
#     empty output with exit 0 when no open issue carries the title -
#     so every caller collapses to one invocation plus its own
#     exists/issue_number handling. A failed query is fatal (exit 1)
#     like every other mode: a dead dedup must never read as
#     no-open-issue.
#
# Required env vars:
#   REPOSITORY        - e.g. "kubestellar/console-marketplace" (all modes)
#   SEARCH_TITLE      - select-tracker only: the exact issue title to
#                       dedup against (exported so the --jq filter can
#                       read it via env.SEARCH_TITLE, the same
#                       search-then-select shape the four workflow
#                       sites used inline)
# Optional:
#   LOOKBACK_HOURS    - lookback window for list-runs / window line in
#                       the body (default 26)
#   POLICY_CUTOFF     - list-runs only: ISO-8601 instant used as the
#                       burst cutoff when the repository Actions policy
#                       lookup gives none (the "configurable date"
#                       fallback, wired to the
#                       STARTUP_PATROL_POLICY_CUTOFF repository
#                       variable by the workflow half); unset means the
#                       recorded activation instant
#                       2026-12-09T15:27:20Z. A malformed value fails
#                       the patrol (never silently widens it). Epoch 0
#                       (1970-01-01T00:00:00Z) legitimately disables
#                       the cutoff for the window-filter tests.
#   STUCK_THRESHOLD_HOURS - stuck-queued-count only: how old a run
#                       still in `queued` must be before it counts as
#                       stuck (default 6; this repository's queue
#                       latency is ~0s on every run that starts, so 6h
#                       is far above any legitimate delay while still
#                       catching a same-day zombie). A non-numeric
#                       value fails loudly exactly like a malformed
#                       POLICY_CUTOFF, for the same false-all-clear
#                       reason: a broken window computation must not
#                       read as a clean queue.
#   STUCK_INPROGRESS_THRESHOLD_HOURS - stuck-inprogress-count only:
#                       how old a run still `in_progress` must be
#                       before it counts as stuck (default 6; a
#                       genuine run of any workflow in this repository
#                       finishes in minutes, so 6h is far above any
#                       legitimate execution while still catching a
#                       same-day residue, the same discrimination
#                       STUCK_THRESHOLD_HOURS holds for the queued
#                       class). A non-numeric value fails loudly
#                       exactly like a malformed STUCK_THRESHOLD_HOURS,
#                       for the same false-all-clear reason: a broken
#                       window computation must not read as a clean
#                       window.
#   UNVALIDATED_WINDOW_HOURS - merged-fork-unvalidated-count only: the
#                       lookback window the candidate query bounds
#                       server-side (default 26, the same slightly-more-
#                       than-a-day window list-runs uses so a daily
#                       patrol never misses a merge that straddles two
#                       patrol runs). A non-numeric value fails loudly
#                       exactly like a malformed STUCK_THRESHOLD_HOURS,
#                       for the same false-all-clear reason.
#   BADGE_RATCHET_BASELINE - badge-ratchet only: the committed red-run
#                       census of the retired Unit Tests workflow the
#                       ratchet carries (default 1, the 2026-05-30
#                       failure recorded 2026-12-12 when the ratchet
#                       landed). A count at or below it passes; only an
#                       increase fails (the ruling's "fail only on
#                       increases"). Lowering it after a maintainer
#                       dispatch records a passing run is the same
#                       ratchet-down move jscpd-baseline.json carries.
#   AUDIT_BASELINE_VIOLATIONS - audit-tracker-closes only: the committed
#                       census of historical burst-tracker close
#                       violations the audit carries (default 2, the
#                       committed value in patrol_lib.sh's
#                       AUDIT_BASELINE_VIOLATIONS_DEFAULT). A count at
#                       or below it passes with a ::warning:: naming
#                       the debt; only an increase fails (the same
#                       ratchet shape BADGE_RATCHET_BASELINE holds; the
#                       runbook's incident-class.md records the
#                       override). A malformed value fails the patrol
#                       (never silently widens the audit).
#   REGISTRY_PATH - check-issue-urls only: the mission registry file
#                       the closed-tracker scan reads (default
#                       $REPO_ROOT_DIR/registry.json resolved from the
#                       repository root; the suite's fixtures override
#                       it to point at their own registries). An
#                       unparsable registry fails the mode, never reads
#                       as a clean scan.
#   BADGE_RATCHET_WARNING_ONLY - badge-ratchet only: the ruling's
#                       one-release grace period (the #1200 shape),
#                       closed 2026-12-22 by the enforcement flip.
#                       While true an increase logs a ::warning:: and
#                       exits 0; with the default false an increase
#                       exits 1 (the flip's evidence is recorded in
#                       the runbook's detector-classes triage
#                       section; the b5/b6 cases pin both sides).
#   GH                - override the gh binary (used by tests)
#   NOW               - override the timestamp line (used by tests)
#   PATROL_RUN_URL    - link to the patrol run itself, appended to the
#                       body when set (used by the workflow)
#   LABEL             - select-tracker only: the label filter of the
#                       dedup query (default "workflow-failure", the
#                       label every alerting site filters on)
#   PATROL_STATUS     - patrol-summary only: "pass" (query succeeded,
#                       zero runs - a clean window), "burst" (query
#                       succeeded, one or more runs - the detected
#                       state, not a patrol failure) or "query_error"
#                       (the list step's query failed)
#   RUN_COUNT         - patrol-summary only: the list step's run_count
#                       output, or the literal "unknown" after a failed
#                       query so the record can never be read as a
#                       clean zero
#   PATROL_ACTION     - patrol-summary only: what the workflow did
#                       about the window ("none", "issue", "comment",
#                       "clean_window"); defaults to "unknown". A value
#                       outside PATROL_ACTION_VOCABULARY is treated as
#                       "query_error" (the fold on #1375, the kb #4238
#                       class port), and the status/action pair must
#                       cohere with the burst arm's step gating: pass
#                       pairs none/clean_window, burst pairs the two
#                       filings (never none), query_error pairs
#                       unknown. An unknown action keeps every status.
#   STUCK_STATUS      - patrol-summary only: the stuck step's outcome
#                       ("clean", "stuck" - the detected state, not a
#                       patrol failure - or "query_error"); optional,
#                       and absent means the record carries the literal
#                       "unknown", never "clean". A value outside the
#                       vocabulary is treated as "query_error", never as
#                       pass.
#   STUCK_RUN_COUNT   - patrol-summary only: the stuck step's count
#                       output; optional, and absent means the literal
#                       "unknown" so the record can never be read as a
#                       clean zero
#   STUCK_ACTION      - patrol-summary only: what the stuck arm did
#                       about ITS window ("none" - measured clean,
#                       filed nothing; "issue"/"comment" - the stuck
#                       tracker's two filings; "unknown" when unset,
#                       never "none"). Optional, and absent means the
#                       literal "unknown": the burst arm's PATROL_ACTION
#                       cannot speak for the stuck arm, whose steps
#                       write no action today (issue #1335, the console
#                       #25766 class - the run that filed the stuck
#                       tracker recorded action "none" one second after
#                       doing it). A value outside the vocabulary is
#                       treated as "query_error", the same refusal arm
#                       every status leg carries.
#   UNVALIDATED_STATUS - patrol-summary only: the merged-without-
#                       validation step's outcome ("clean", "detected"
#                       - the alarm state, not a patrol failure - or
#                       "query_error"); optional, and absent means the
#                       record carries the literal "unknown", never
#                       "clean" (issue #1400, the docs #7929 sibling's
#                       shape): the third window the patrol job
#                       measures had no legs until these, so a
#                       detected unvalidated window that exited 1
#                       after filing left the record reading status
#                       pass. The workflow half that binds this env
#                       landed with issue #1400's wiring (the summary
#                       step moved after the unvalidated step), so a
#                       skipped step is the only honest "unknown" -
#                       not measured - left.
#   UNVALIDATED_RUN_COUNT - patrol-summary only: the unvalidated
#                       step's count output; optional, and absent
#                       means the literal "unknown" so the record can
#                       never be read as a clean zero
#   UNVALIDATED_ACTION - patrol-summary only: what the unvalidated
#                       arm did about ITS window ("none" - measured
#                       clean, filed nothing; "issue"/"comment" - the
#                       unvalidated tracker's two filings; "unknown"
#                       when unset, never "none"): the burst arm's
#                       PATROL_ACTION cannot speak for the unvalidated
#                       arm either (issue #1400, the #1335 shape on
#                       the third window). Optional, and absent means
#                       the literal "unknown". A value outside
#                       UNVALIDATED_ACTION_VOCABULARY is treated as
#                       "query_error", the same refusal arm every
#                       action leg carries.
#   EVENT_CALLER_WINDOW_HOURS - event-caller-failure-count and
#                       event-caller-clean-window-body only: the
#                       lookback window over the watched workflows'
#                       startup_failure runs (default 26, the same
#                       one-daily-slot-plus-slack shape LOOKBACK_HOURS
#                       and UNVALIDATED_WINDOW_HOURS use, so a daily
#                       patrol never misses a window that straddles
#                       two patrol runs; independent of the stuck
#                       threshold and the unvalidated window so
#                       either can move without dragging this one).
#                       A non-numeric value fails loudly exactly like
#                       a malformed UNVALIDATED_WINDOW_HOURS, for the
#                       same false-all-clear reason: a broken window
#                       computation must not read as a clean window.
#   EVENT_CALLER_MAX_PAGES - event-caller-failure-count only: the
#                       page-walk bound (default 10 pages at
#                       per_page=100). A non-numeric value fails
#                       loudly exactly like LOOKBACK_HOURS. A
#                       cap-exhausted walk whose total_count exceeds
#                       the fetched total (or carries none to verify
#                       against) is fatal, never clean.
#   EVENT_CALLER_STATUS - patrol-summary only: the event-caller
#                       step's outcome ("clean", "detected" - the
#                       alarm state, not a patrol failure - or
#                       "query_error"); optional, and absent means
#                       the record carries the literal "unknown",
#                       never "clean" (the fold on #1426, the #1400
#                       shape on the fourth window): the
#                       event-caller window the patrol job measures
#                       had no legs until these, so a detected
#                       event-caller window that exited 1 after
#                       filing left the record reading status pass.
#   EVENT_CALLER_RUN_COUNT - patrol-summary only: the event-caller
#                       step's count output; optional, and absent
#                       means the literal "unknown" so the record can
#                       never be read as a clean zero
#   EVENT_CALLER_ACTION - patrol-summary only: what the event-caller
#                       arm did about ITS window ("none" - measured
#                       clean, filed nothing; "issue"/"comment" - the
#                       event-caller tracker's two filings; "unknown"
#                       when unset, never "none"): the burst arm's
#                       PATROL_ACTION cannot speak for the
#                       event-caller arm either (the fold on #1426,
#                       the #1400 shape on the fourth window).
#                       Optional, and absent means the literal
#                       "unknown". A value outside
#                       EVENT_CALLER_ACTION_VOCABULARY is treated as
#                       "query_error", the same refusal arm every
#                       action leg carries.
#   STUCK_INPROGRESS_STATUS - patrol-summary only: the
#                       stuck-inprogress step's outcome ("clean",
#                       "detected" - the alarm state, not a patrol
#                       failure - or "query_error"); optional, and
#                       absent means the record carries the literal
#                       "unknown", never "clean" (issue #1544's
#                       workflow half, the #1400 shape on the fifth
#                       window): the stuck-inprogress window the
#                       patrol job measures had no legs until these,
#                       so a detected stuck-inprogress window that
#                       filed left the record reading status pass.
#   STUCK_INPROGRESS_RUN_COUNT - patrol-summary only: the
#                       stuck-inprogress step's count output;
#                       optional, and absent means the literal
#                       "unknown" so the record can never be read as
#                       a clean zero
#   STUCK_INPROGRESS_ACTION - patrol-summary only: what the
#                       stuck-inprogress arm did about ITS window
#                       ("none" - measured clean, filed nothing;
#                       "issue"/"comment" - the stuck-inprogress
#                       tracker's two filings; "unknown" when unset,
#                       never "none"): the burst arm's PATROL_ACTION
#                       cannot speak for the stuck-inprogress arm
#                       either (issue #1544's workflow half, the
#                       #1400 shape on the fifth window). Optional,
#                       and absent means the literal "unknown". A
#                       value outside
#                       STUCK_INPROGRESS_ACTION_VOCABULARY is
#                       treated as "query_error", the same refusal
#                       arm every action leg carries.
#   FLAKY_RUNS_TO_READ - flaky-render-smoke-count only: how many of
#                       the most recent completed console-render-smoke
#                       runs the masked-flaky streak walk reads
#                       (default 26, the measured depth of the live
#                       nodes-overview streak the mode was filed over:
#                       26 consecutive green runs each carrying
#                       tests_flaky 1 from 2026-12-23 through
#                       2026-12-29; at most 100, the Actions runs
#                       endpoint's per_page ceiling - a larger value
#                       is refused, never silently clamped, because
#                       the walk would read only the newest 100 runs
#                       while claiming more). A non-numeric, zero or
#                       over-100 value fails loudly exactly like a
#                       malformed STUCK_THRESHOLD_HOURS, for the same
#                       false-all-clear reason: a walk whose bound
#                       does not parse (or exceeds what one page can
#                       serve) must not read as a clean streak.
#   LIVENESS_STATUS   - liveness-summary only: "pass" (the check
#                       succeeded, zero late workflows), "late" (the
#                       check succeeded, one or more workflows late -
#                       the detected state, not a liveness-job failure)
#                       or "query_error" (the check step's query
#                       failed)
#   LATE_COUNT        - liveness-summary only: the check step's
#                       late_count output, or the literal "unknown"
#                       after a failed query so the record can never
#                       be read as a clean zero
#   LIVENESS_ACTION   - liveness-summary only: what the workflow did
#                       about the window ("none", "issue", "comment");
#                       defaults to "unknown". A value outside
#                       LIVENESS_ACTION_VOCABULARY is treated as
#                       "query_error" (the fold on #1375), and the
#                       status/action pair must cohere with the
#                       liveness job's step gating: pass pairs none,
#                       late pairs the two filings (never none),
#                       query_error pairs unknown. An unknown action
#                       keeps every status.
#   FUNNEL_STATUS     - funnel-summary only: "pass" (the check
#                       succeeded, zero stale trackers), "stale" (the
#                       check succeeded, one or more help-wanted
#                       entries point at closed trackers - the
#                       detected state, not a funnel-job failure) or
#                       "query_error" (the check step's query failed)
#   STALE_COUNT       - funnel-summary only: the check step's
#                       stale_count output, or the literal "unknown"
#                       after a failed query so the record can never be
#                       read as a clean zero
#   FUNNEL_CHECKED_COUNT - funnel-summary only: the check step's
#                       checked_count output (the number of
#                       help-wanted entries the window actually
#                       queried - the selection's own size, the
#                       scope leg issue #1529 added so an
#                       empty-selection pass can never read as a
#                       measured-clean window); optional, and absent
#                       means the literal "unknown", never "0" (the
#                       absent-measurement rule every measurement leg
#                       carries: the workflow half that exports it
#                       landed with issue #1538, so absent now means
#                       only a dead check step - which exits before
#                       its export - or a by-hand run that binds
#                       nothing)
#   FUNNEL_ACTION     - funnel-summary only: what the workflow did
#                       about the window ("none", "issue", "comment");
#                       defaults to "unknown". A value outside
#                       FUNNEL_ACTION_VOCABULARY is treated as
#                       "query_error" (the fold on #1375), and the
#                       status/action pair must cohere with the funnel
#                       job's step gating: pass pairs none OR unknown
#                       (none is the landed clean-branch write,
#                       #1380's workflow half; unknown is the by-hand
#                       run's absent binding, the honest
#                       absent-measurement reading), stale pairs the
#                       two filings (never none), query_error pairs
#                       unknown. An unknown action keeps every status.
#   GITHUB_STEP_SUMMARY - set by the Actions runner; patrol-summary,
#                       liveness-summary, funnel-summary and
#                       audit-tracker-closes append their tables to
#                       this file when it is set
#
# list-runs exit status: 0 on a successful query whether or not any runs
# were found (an empty window is a clean window, not a failure), 1 on a
# failed query so a dead patrol never reports a false all-clear, and 1
# on a cap-exhausted walk: a window the MAX_PAGES cap cannot cover in
# full (or one whose response carried no total_count to verify it
# against) must fail loudly rather than report the newest 1000 runs as
# the whole window (issue #1248, the homebrew-tap #905 /
# kubestellar-mcp #1515 contract).
# patrol-body exit status: 0 on success, 1 on missing env var.
# check-liveness exit status: 0 on a successful pass whether or not any
# workflow is late (late workflows are the mode's OUTPUT, not its
# failure), 1 on a failed query or a missing env var so a dead patrol
# never reports a false all-clear.
# check-issue-urls exit status: 0 on a successful pass whether or not any
# tracker is closed (closed trackers are the mode's OUTPUT, not its
# failure; the workflow half decides what to do with the output), 1 on a
# failed query, an unparsable registry, or a missing env var so a dead
# check never reports a false all-clear.
# select-tracker exit status: 0 on a successful query whether or not an
# open issue was found (no match is no-open-issue, an output, not a
# failure), 1 on a failed query or a missing SEARCH_TITLE so a dead
# dedup never reads as no-open-issue. The selected number (or nothing)
# goes to stdout; a multi-match ::warning:: goes to stderr for the run
# log, never into stdout, so the caller's single-number assumption
# cannot be broken by output mixing.
# clean-window-body exit status: 0 on success, 1 on a missing env var.
# patrol-summary exit status: 0 when PATROL_STATUS is "pass" or "burst",
# 1 on "query_error" or any other value (the record is emitted first so
# the failure stays grep-able, then the exit status carries it to the
# job conclusion for an if: always() step). The stuck legs follow the
# same polarity: STUCK_STATUS "stuck" is an info-level incident marker
# that exits 0 (the alarm exit belongs to the stuck step that filed the
# tracker, the same way a detected burst carries it), while
# STUCK_STATUS "query_error" - or any value outside the vocabulary -
# sets the record level to error and exits 1, so the summary step never
# washes the stuck step's own red out. STUCK_ACTION follows the same
# refusal arm: a value outside its vocabulary sets the record level to
# error and exits 1 (a typo'd workflow binding must fail the step, not
# emit a record nothing can interpret), while a measured action on a
# stuck window - the leg's whole point, issue #1335 - keeps the run at
# info level and exits 0: the filing already happened and the record
# now says so.
# liveness-summary exit status: 0 when LIVENESS_STATUS is "pass" or
# "late", 1 on "query_error" or any other value (the record is emitted
# first so the failure stays grep-able, then the exit status carries it
# to the job conclusion for an if: always() step - the same contract
# patrol-summary holds).
# funnel-summary exit status: 0 when FUNNEL_STATUS is "pass" or
# "stale", 1 on "query_error" or any other value (the record is emitted
# first so the failure stays grep-able, then the exit status carries it
# to the job conclusion for an if: always() step - the same contract
# patrol-summary and liveness-summary hold).
# merged-fork-unvalidated-count exit status: 0 on a successful query
# whether the count is zero or non-zero (a non-zero count is the
# detected state, not a mode failure; the alarm branch belongs to the
# caller), 1 on a failed or unparsable query at either stage, a capped
# candidate walk, a non-numeric UNVALIDATED_WINDOW_HOURS, or a missing
# env var so a dead query can never read as a clean window.
# event-caller-failure-count exit status: 0 on a successful query
# whether the count is zero or non-zero (a non-zero count is the
# detected state, the alarm branch belongs to the caller), 1 on a
# failed or unparsable query, a non-numeric EVENT_CALLER_WINDOW_HOURS
# or EVENT_CALLER_MAX_PAGES, or a page-cap-exhausted walk, so a dead
# or truncated query can never read as a clean window.
# stuck-inprogress-count exit status: 0 on a successful query whether
# the count is zero or non-zero (a non-zero count is the detected
# state, not a mode failure; the alarm branch belongs to the caller),
# 1 on a failed or unparsable query, a non-numeric
# STUCK_INPROGRESS_THRESHOLD_HOURS, or a missing env var so a dead
# query can never read as a clean window.
# flaky-render-smoke-count exit status: 0 on a successful walk whether
# the streak is zero or non-zero (a non-zero streak is the detected
# state, not a mode failure; the alarm branch belongs to the caller),
# 1 on a failed or unparsable run-list, job or log query, a non-numeric,
# zero or over-100 FLAKY_RUNS_TO_READ, or a missing env var, so a dead
# walk can never read as a clean streak. A walked run whose log carries
# no RENDER_SMOKE_SUMMARY line - including a completed run with no jobs
# at all (a cancelled PR-leg run or a zero-job failure run, whose empty
# jobs array the walk discriminates from an unparsable one) - ends the
# streak and exits 0 (absent evidence is neither flaky nor clean).
# audit-tracker-closes exit status: 0 on a successful audit (clean or
# with historical violations), 1 on a failed query (a dead query must
# never read as a clean audit) or a possibly-truncated comment page
# (a full COMMENTS_PAGE_SIZE page is refused, never judged: the
# console-kb #4118/#4119 contract).
#
# Stdout-only structured output: no exporter, metrics backend, or
# off-box data flow is added.

# shellcheck disable=SC2016  # literal backtick/markdown strings in single quotes, not variable expansion
set -uo pipefail

# The per-mode split (issue #1382, the #1379 Option A follow-up): the
# shared environment (option flags, helpers, escaping, step-summary
# writer) lives in scripts/patrol-modes/patrol_lib.sh and every mode
# body lives in its own scripts/patrol-modes/<mode>.sh, moved verbatim
# from this file's former `case` arms. This dispatcher keeps the public
# contract (`startup_failure_patrol.sh <mode>`) and delegates by name:
# one arm per mode, one delegation line, no inline bodies. The
# mode-registry derivation gate (tests/patrol-mode-registry-drift.test.mjs,
# landed with #1379) derives the arm set below and pins the
# unknown-mode error string and the per-mode suite coverage to it in
# both directions, so a new mode still costs exactly one arm here, one
# name in the error string below, one mode file and one suite section -
# and a forgotten site fails its own PR.
MODES_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/patrol-modes"

mode="${1:-}"

. "${MODES_DIR}/patrol_lib.sh"

case "$mode" in
  list-runs)
    . "${MODES_DIR}/list-runs.sh"
    ;;
  patrol-body)
    . "${MODES_DIR}/patrol-body.sh"
    ;;
  check-liveness)
    . "${MODES_DIR}/check-liveness.sh"
    ;;
  check-issue-urls)
    . "${MODES_DIR}/check-issue-urls.sh"
    ;;
  select-tracker)
    . "${MODES_DIR}/select-tracker.sh"
    ;;
  clean-window-body)
    . "${MODES_DIR}/clean-window-body.sh"
    ;;
  patrol-summary)
    . "${MODES_DIR}/patrol-summary.sh"
    ;;
  liveness-summary)
    . "${MODES_DIR}/liveness-summary.sh"
    ;;
  funnel-summary)
    . "${MODES_DIR}/funnel-summary.sh"
    ;;
  audit-tracker-closes)
    . "${MODES_DIR}/audit-tracker-closes.sh"
    ;;
  stuck-queued-count)
    . "${MODES_DIR}/stuck-queued-count.sh"
    ;;
  stuck-inprogress-count)
    . "${MODES_DIR}/stuck-inprogress-count.sh"
    ;;
  flaky-render-smoke-count)
    . "${MODES_DIR}/flaky-render-smoke-count.sh"
    ;;
  badge-ratchet)
    . "${MODES_DIR}/badge-ratchet.sh"
    ;;
  merged-fork-unvalidated-count)
    . "${MODES_DIR}/merged-fork-unvalidated-count.sh"
    ;;
  event-caller-failure-count)
    . "${MODES_DIR}/event-caller-failure-count.sh"
    ;;
  event-caller-clean-window-body)
    . "${MODES_DIR}/event-caller-clean-window-body.sh"
    ;;
  *)
    echo "startup_failure_patrol.sh: unknown mode '$mode' (expected list-runs|patrol-body|check-liveness|check-issue-urls|select-tracker|clean-window-body|patrol-summary|liveness-summary|funnel-summary|audit-tracker-closes|stuck-queued-count|stuck-inprogress-count|flaky-render-smoke-count|badge-ratchet|merged-fork-unvalidated-count|event-caller-failure-count|event-caller-clean-window-body)" >&2
    exit 1
    ;;
esac

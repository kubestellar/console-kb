# KubeStellar Console Marketplace

Community-contributed dashboards, card presets, and themes for [KubeStellar Console](https://github.com/kubestellar/console).

## How It Works

The KubeStellar Console Marketplace lets you browse and install community-created content directly from the Console UI. All content is **config-only** — dashboards are JSON files that define card layouts, card presets add individual cards, and themes change the look and feel. No custom code is executed.

### For Users

1. Open KubeStellar Console
2. Click **Marketplace** in the left sidebar
3. Browse or search for dashboards, card presets, and themes
4. Click **Install** to add content to your console

### For Contributors

We welcome contributions! See [CONTRIBUTING.md](CONTRIBUTING.md) for details.

## Repository Structure

```
console-marketplace/
├── registry.json              # Main registry (items + presets arrays)
├── dashboards/                # Full dashboard exports
│   ├── sre-overview/
│   │   └── dashboard.json
│   └── ...
├── presets/                   # CNCF project catalog entries (cncf-*.json)
│   ├── cncf-kubernetes.json
│   └── ...
├── card-presets/              # General-purpose card presets (non-CNCF)
│   ├── pod-health-monitor.json
│   └── ...
├── themes/                    # Custom themes
│   ├── midnight-blue.json
│   └── ...
├── runbooks/                  # Incident response & pipeline-failure runbooks
│   ├── registry-incident-response.md
│   ├── auto-qa-pipeline-failure.md
│   ├── scheduled-scan-alert-gap/     # Split runbook (issue #1286): README.md index,
│   │                                # runbook.md, incident-class.md, detector-classes.md, maintenance.md
│   ├── fuzz-yml-ci-summary-gap.md
│   ├── validate-json-ci-summary-gap.md
│   ├── python-ts-unit-tests-ci-summary-gap.md
│   ├── render-smoke-ci-summary-gap.md
│   ├── main-push-ci-failure-gap.md
│   ├── workflow-failure-issue-self-monitoring-gap.md
│   ├── lint-workflows-ci-summary-gap.md
│   ├── scan-workflows-ci-summary-gap.md
│   ├── card-test-coverage-ci-summary-gap.md
│   ├── marketplace-quality-ci-summary-gap.md
│   ├── monitor-ci-summary-gap.md
│   ├── postmortem-template.md
│   ├── postmortems/
│   └── SLO.md
├── docs/
│   └── MARKETPLACE-V2-ACCEPTANCE.md   # Marketplace v2 acceptance criteria (per-requirement enforcement + state)
├── CONTRIBUTING.md
└── .github/
    └── ISSUE_TEMPLATE/
        └── new-dashboard.md
```

## Operational Runbooks

If you're triaging a broken Marketplace item, a `[Auto-QA]` finding, or a nightly
scan that stopped producing findings, start here:

| Situation | Runbook |
|-----------|---------|
| A bad `registry.json`/preset/dashboard/theme change reached `main` and broke the Console Marketplace UI | [`runbooks/registry-incident-response.md`](./runbooks/registry-incident-response.md) |
| The nightly Auto-QA scan itself crashed or stopped filing findings (no red run, no `[Auto-QA]` issues) | [`runbooks/auto-qa-pipeline-failure.md`](./runbooks/auto-qa-pipeline-failure.md) |
| The weekly `fuzz.yml`/`codeql.yml`/`scorecard.yml` scans stop completing (or `fuzz.yml` masks a real crash) | [`runbooks/scheduled-scan-alert-gap/README.md`](./runbooks/scheduled-scan-alert-gap/README.md) — automated alert via `workflow-failure-issue.yml`, merged in [PR #758](https://github.com/kubestellar/console-marketplace/pull/758); closed [issue #573](https://github.com/kubestellar/console-marketplace/issues/573) |
| The daily `stale.yml` run stops completing (stale issue/PR triage silently halts) | [`runbooks/scheduled-scan-alert-gap/runbook.md#stale-issues-workflow`](./runbooks/scheduled-scan-alert-gap/runbook.md#stale-issues-workflow) — same `workflow-failure-issue.yml` mechanism, merged in [PR #758](https://github.com/kubestellar/console-marketplace/pull/758); closed [issue #607](https://github.com/kubestellar/console-marketplace/issues/607) |
| A `fuzz.yml` run's Summary tab is missing the structured pass/fail record, or you want to read what a past run actually tested (corpus/edge-case counts) | [`runbooks/fuzz-yml-ci-summary-gap.md`](./runbooks/fuzz-yml-ci-summary-gap.md) — summary step live since commit `378cfdf`; gap record [issue #597](https://github.com/kubestellar/console-marketplace/issues/597) (closed) |
| A `validate-json.yml` run's Summary tab is missing the structured pass/fail record, or you want to read what a past run actually checked | [`runbooks/validate-json-ci-summary-gap.md`](./runbooks/validate-json-ci-summary-gap.md) — summary step live since commit `378cfdf`; gap record [issue #621](https://github.com/kubestellar/console-marketplace/issues/621) (closed) |
| A `python-unit-tests.yml` or `ts-unit-tests.yml` run's Summary tab is missing the structured pass/fail record, or you want to read what a past run actually tested (including the node arm's suite, whose counts live in the `NODE_UNIT_TESTS_SUMMARY` record parsed from the step's own TAP, with a red node run recording `fail` through the `if: always()` summary step) | [`runbooks/python-ts-unit-tests-ci-summary-gap.md`](./runbooks/python-ts-unit-tests-ci-summary-gap.md) — summary live for Python via root `conftest.py`; the TS arm's `TS_UNIT_TESTS_SUMMARY` record is wired through `scripts/ts_unit_summary.py` (the zero-parse defect fixed: the script strips the ANSI coloring and parses the real counts) the node arm's `NODE_UNIT_TESTS_SUMMARY` record is wired (issue #1495: `scripts/node_unit_summary.py`, parsing the step's own TAP counts, absent maps to `unknown` never `0`, invoked by the `Node unit test observability summary` step `if: always()`); the shell arm's `SHELL_UNIT_TESTS_SUMMARY` record is wired on landing (issue #1487): `scripts/shell_unit_summary.py` parses each runner's own verdict line and the emission rides the three shell suite runners' tails (the `conftest.py` shape, no workflow edit needed), so every run of the 756-assertion shell battery leaves one record per suite |
| A completed `console-render-smoke.yml` run left no structured record of what it rendered (sample size, registry coverage, Playwright counts; report artifact uploaded only on failure) — closed 2026-12-05 | [`runbooks/render-smoke-ci-summary-gap.md`](./runbooks/render-smoke-ci-summary-gap.md) — every run now writes the `RENDER_SMOKE_SUMMARY:` record and Summary-tab table via the workflow's "Render smoke observability summary" step (`if: always()`) |
| You want the nightly Auto-QA scan's verdict (error/warning counts, category count, overall status) without reading its free-text Summary tab - closed 2026-12-05 | [`runbooks/auto-qa-pipeline-failure.md`](./runbooks/auto-qa-pipeline-failure.md) - every run's step log now contains the single-line `AUTO_QA_SUMMARY: {...}` record (emitted by `scripts/auto_qa_report.py`, which the scan step already calls; no workflow edit was needed), keys documented in the runbook's "What the record contains" section |
| You want to know what a past nightly Auto-QA filing run actually did (issues created or updated, duplicates skipped, ruled stubs suppressed, findings dropped past `MAX_ISSUES_PER_RUN`, Copilot assignments that failed) without grepping the filing step's free text - **gap open** (script half landed, workflow half pending): `scripts/auto_qa_filing_summary.py` (issue [#1542](https://github.com/kubestellar/console-marketplace/issues/1542)) emits the single-line `AUTO_QA_FILING_SUMMARY: {...}` record with every count leg an integer or the literal `unknown` (never a fabricated zero), but no live run emits it until a workflows-permission lane lands the invoking step in `marketplace-auto-qa.yml` (the exact replacement sits in the runbook's pending paragraph); the live instance is run [52067528815](https://github.com/kubestellar/console-marketplace/actions/runs/52067528815) (2026-12-27: 3 issues created, 1 finding silently dropped past the cap, 3 Copilot-assignment 403s, all free text) | [`runbooks/auto-qa-pipeline-failure.md` filing-arm record section](./runbooks/auto-qa-pipeline-failure.md#the-filing-arm-record-auto_qa_filing_summary) - the record's keys are documented in the runbook's "What the filing-arm record contains" section; the by-hand invocation and the pending workflow-half state are there too |
| You want the daily registry-drift run's verdict (pinned vs. live parse counts, shrink/empty flags) without reading its three bare log lines, **gap closed 2026-12-07**: `console-registry-drift.yml`'s comparison step calls `scripts/registry_drift_summary.py`, which emits the `REGISTRY_DRIFT_SUMMARY: {...}` record and Summary-tab table (SLO 17; the one-step workflow edit was parked for a workflows-permission lane while the tracker chain #1089, #1112, #1110 and #1158 each closed on a different pushable half) | [`runbooks/scheduled-scan-alert-gap/README.md` daily-cross-repo-checks section](./runbooks/scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift) - read the record from the step log or the Summary-tab table; the record's shape and keys are unit-tested in `tests/test_registry_drift_summary.py` |
| A `push`-to-`main` run of `python-unit-tests.yml`/`ts-unit-tests.yml`/`codeql.yml`/`scorecard.yml` fails (merge broke `main` after PR checks passed) | [`runbooks/main-push-ci-failure-gap.md`](./runbooks/main-push-ci-failure-gap.md) — same `workflow-failure-issue.yml` mechanism, merged in [PR #892](https://github.com/kubestellar/console-marketplace/pull/892); closed [issue #890](https://github.com/kubestellar/console-marketplace/issues/890) |
| A PR that fixes a monitor-filed red carries `Closes #N` on the auto-filed `Workflow failure:` issue, closing it at merge time before any green run verified the fix (the `close-on-recovery` job bypassed; zero post-fix signal until the workflow's next scheduled or push run) — the fix-PR citation rule says `Refs #N`, never a closing keyword; measured on #1396 (fix PR #1397 closed the funnel job's issue two seconds after merge, next patrol run 21h away) and #1410 (fix PR #1411 closed the Python Unit Tests issue while the newest pre-merge main run was red) | [`runbooks/main-push-ci-failure-gap.md`](./runbooks/main-push-ci-failure-gap.md) "Closing the Auto-Filed Issue After Recovery" section's fix-PR citation rule (issue [#1415](https://github.com/kubestellar/console-marketplace/issues/1415)); the run-state guard is `tests/workflow-failure-fix-pr-citation.test.mjs` (doc pins + a live scan of merged PR bodies for closing keywords on auto-filed issues whose workflow's newest pre-merge main run was not green, with a pre-rule history floor) |
| Every `pull_request_target` workflow fails `startup_failure` at once (zero jobs, 404 run logs; the patrol files a `workflow-failure` issue on its daily 08:13 UTC run) | [`runbooks/scheduled-scan-alert-gap/README.md` incident-class section](./runbooks/scheduled-scan-alert-gap/incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows); observed across 2026-12-04 through 2026-12-09 at a 100% rate (ended by owner policy fix) (223/223 closed-day `pull_request_target` runs in this repo failed through the 23:14 Dec 7 event, plus 64 of 64 on the still-running Dec 8 at the ~15:0xZ fifth-pass verification, from 04:12 Dec 4 inside a ~108-hour org-wide window that started 02:54 Dec 4, zero successes since 2026-12-01; the 250/250 recorded until 2026-12-08 double-counted 27 Dec-7 runs inside the Dec-6 figure; count records [issue #1125](https://github.com/kubestellar/console-marketplace/issues/1125) / [issue #1140](https://github.com/kubestellar/console-marketplace/issues/1140), and the patrol-filed issue for the Dec-6/7 covered window is [#1171](https://github.com/kubestellar/console-marketplace/issues/1171), whose running count record continues on the re-filed tracker [#1238](https://github.com/kubestellar/console-marketplace/issues/1238) after thirteen collateral closes of #1171, three more of its first re-filing #1185, and twenty-eight closes on Dec 8 of the second re-filing #1192 itself (a likely-done-sweep close/reopen war, then the Development-link close and post-freeze flap) - the first caught by the registry liveness test, which failed the push-to-main unit-test run one second after the #1207 merge and auto-filed issue #1208, and two more red runs through the war, auto-filing issue #1224; a fifth collateral-close vector then closed the tracker on a keyword-free merge at 16:51:18Z (PR #1231's Development-side link, attached by the opening relay at PR-open; no closing keyword in any text surface, `lifecycle/frozen` notwithstanding) and the flap re-fired past the freeze to 28 closes against 27 reopens on the day, reddening the 16:51Z push run on the liveness arm - the fifth vector is recorded in the runbook's Dec-8 continuation section and the rotation deliverable is issue #1233, the day at 71 of 71 in-class runs through the 16:06:13Z event at the ~17:40Z verification, the sixth consecutive 100% day - **the burst ended 2026-12-09T15:38Z by owner action, repository Actions policy 28093 re-allowing `pull_request_target`: 362 in-class runs over six consecutive 100% days Dec 4-9, every `pull_request_target` run since the fix green or condition-skipped, and the burst tracker #1238 closed by the owner at 15:40:07Z, the chain's first legitimate close; the patrol's 2026-12-10 08:13 UTC slot files a fresh tracker for the recovered burst (lookback still holds Dec-9 pre-fix runs) and the 2026-12-11 slot posts its clean-window all-clear - see the runbook's 2026-12-09 end section; the filing half arrived as predicted and the owner closed the fresh tracker as detector replay the same day at 14:34:52Z, superseding the all-clear endgame - see the runbook's 2026-12-10 fresh-filing section**); external/cross-repo class, see the section's response guidance and its explicit escalation threshold before changing any workflow file; the patrol's clean-window leg posts the tracker close condition's all-clear ([Closing the loop](./runbooks/scheduled-scan-alert-gap/incident-class.md#closing-the-loop-the-trackers-close-condition), the port of console-kb's specs 8/9 from the #1238 folded finding) and its `audit-tracker-closes` mode re-derives the close contract post-hoc, reporting the settled war-debt violations against a committed baseline so a NEW collateral close reads `breach > 0` (issue [#1365](https://github.com/kubestellar/console-marketplace/issues/1365)) |
| A scheduled workflow stops running entirely (GitHub 60-day repo-inactivity auto-disable, a `schedule:` block dropped in a refactor, a manual disable in the Actions UI; no `workflow_run` event, so every alert layer is blind) | [`runbooks/scheduled-scan-alert-gap/README.md` liveness section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#scheduled-workflow-liveness-never-started-class); the `liveness` job in `startup-failure-patrol.yml` (issue [#1169](https://github.com/kubestellar/console-marketplace/issues/1169)) runs `scripts/startup_failure_patrol.sh check-liveness` on the patrol's daily cron and files a `workflow-failure`-labeled liveness issue; the runbook's one-line manual invocation remains the final backstop if the workflow itself stops running |
| A workflow run is created but never starts (a stuck `queued` run: it updates the newest-run age, so the liveness leg reads it as alive; no conclusion, no jobs, no events - and a PR-gating workflow stuck this way silently blocks the merge) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` stuck-queued section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#a-run-that-starts-but-never-leaves-queued-stuck-queued-class); `scripts/startup_failure_patrol.sh stuck-queued-count` (issue [#1308](https://github.com/kubestellar/console-marketplace/issues/1308)) counts runs still `queued` older than 6h over a server-side window - the script half is landed and regression-tested, and the patrol job's `Check for stuck queued runs` alarm step (wired 2026-12-12) detects the class on the patrol's daily cron: it exits 0 with the outcome record's `stuck_status`/`stuck_action` legs carrying the detected window while the class tracker it files is the alert (issue [#1471](https://github.com/kubestellar/console-marketplace/issues/1471)'s fix retired the exit-1-by-design contract, so a red patrol run means only a broken patrol); the outcome record's `stuck_action` leg (issue [#1335](https://github.com/kubestellar/console-marketplace/issues/1335)) names what the stuck arm's own branch did - the burst arm's `action` leg cannot speak for it - on every run: the stuck step's clean and filing branches write the action output and the summary step binds it (wired 2026-12-14); the runbook's one-line manual invocation remains the by-hand backstop |
| A workflow run whose jobs finished but whose run-level record never closed (a stuck `in_progress` run: no conclusion, no completed event, and it updates the newest-run age, so the liveness leg reads it as alive; on a PR-gating workflow a green-jobs check silently blocks the merge as pending forever - the recorded org instance is console's Label Helper run 30165202220, five months stuck while console's own status-filter-less patrol stayed green, console #26612) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` stuck-inprogress section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#a-run-whose-jobs-finished-but-which-never-left-in_progress-stuck-inprogress-class); `scripts/startup_failure_patrol.sh stuck-inprogress-count` (issue [#1544](https://github.com/kubestellar/console-marketplace/issues/1544)) counts runs still `in_progress` older than 6h over a server-side window reading the API's own `total_count` - both halves are landed: the mode is regression-tested and the patrol's `Check for stuck in_progress runs` step invokes it on every scheduled run, filing or commenting on the deduplicated stable-title tracker on a detected window (exit 0, the #1471 contract) with the `STUCK_INPROGRESS_*` record legs bound in the outcome record; the runbook section's one-line manual invocation remains the between-runs backstop; the both-directions pins in `tests/stuck-inprogress-wiring-drift.test.mjs` hold the README row, the SLO 32 row and the runbook paragraph to the wired state |
| A green `console-render-smoke.yml` run keeps passing while the same test fails its first attempt on every run (the CI retry erases it; the only observable is the `tests_flaky` leg of the `RENDER_SMOKE_SUMMARY` record, which no alert reads - the recorded instance is the "nodes-overview" dashboard render test failing 26 consecutive green runs with the identical React error #311, 2026-12-23 through 2026-12-29) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` masked-flaky section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#a-green-run-whose-first-attempt-failure-the-retry-erased-masked-flaky-class); `scripts/startup_failure_patrol.sh flaky-render-smoke-count` (issue [#1555](https://github.com/kubestellar/console-marketplace/issues/1555)) counts the consecutive flaky-bearing runs from the newest back over a bounded walk reading each run's own record - the workflow half is **not yet wired** (no executed line of `startup-failure-patrol.yml` invokes the mode; the `Check for masked-flaky green runs` step needs a workflows-permission lane), so the runbook section's one-line manual invocation is the class's only detector; the both-directions pins in `tests/flaky-render-smoke-wiring-drift.test.mjs` hold this row, the SLO 33 row and the runbook paragraph to the unwired state |
| An event-triggered workflow (add-help-wanted, ai-fix, assignment-helper, copilot-dco, feedback, greetings or label-helper - `issues`/`issue_comment`/`pull_request` events, job bodies delegated to `kubestellar/infra` reusables at a pinned SHA) concludes `startup_failure` with zero jobs - green in the Actions tab's default view, dropped by the burst projection's event filter, invisible to every liveness, stuck-queued and workflow_run layer (the recorded instance: greetings' five `issues`-event runs sat undetected for 28.6 hours, issue #355) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` event-caller section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#an-event-triggered-workflow-failing-at-startup-event-caller-class); `scripts/startup_failure_patrol.sh event-caller-failure-count` (the fold on [#1426](https://github.com/kubestellar/console-marketplace/issues/1426), the port of the merged mcp/kb/console siblings) counts the watched workflows' `startup_failure` runs over a 26h window - both halves landed 2026-12-17, so the patrol job's `Check for event-caller startup failures` step detects the window on the patrol's daily cron: it exits 0 with the record's `event_caller_status`/`event_caller_action` legs carrying the detected window while the class tracker it files is the alert (issue [#1471](https://github.com/kubestellar/console-marketplace/issues/1471)'s fix retired the exit-1-by-design contract, so a red patrol run means only a broken patrol); the recovery half's `Comment clean event-caller window` step (issue [#1446](https://github.com/kubestellar/console-marketplace/issues/1446)) posts the tracker's all-clear via `scripts/startup_failure_patrol.sh event-caller-clean-window-body` on the patrol's cron whenever the measured window is clean, and the runbook's one-line manual invocation remains the between-runs backstop |
| A fork PR merges with zero validation (tide merges while the workflows were never approved to start: every `pull_request` run at the head concludes `failure` with zero jobs at the merge timestamp; the landed instance is PR [#1305](https://github.com/kubestellar/console-marketplace/pull/1305), 13 zero-job runs, and the `pull_request`-only validation workflows - TypeScript Unit Tests, Marketplace Quality Gate, JSON Fuzzing, Validate JSON, Lint Workflows, Card Test Coverage - have no post-merge net) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` merged-without-validation section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#a-merge-no-check-ever-ran-for-merged-without-validation-class); `scripts/startup_failure_patrol.sh merged-fork-unvalidated-count` (the fold on [#1109](https://github.com/kubestellar/console-marketplace/issues/1109), the port of docs [#7929](https://github.com/kubestellar/docs/issues/7929)) counts the zero-job `pull_request` failure runs AT THE PR'S FINAL HEAD over a three-stage query (candidates page, one jobs `total_count` per candidate, then the per-run PR resolution that compares the run's head to the PR's current head; a superseded pre-approval head and a closed-unmerged PR do not count, an unresolved resolution still counts; the landed instance's 13 zero-job runs split 6 at the final head) - the script half is landed and regression-tested, and the workflow half (the patrol job's `Check for merges no check ever ran for` alarm step, issue #1380) landed 2026-12-15 on the patrol's daily cron: a detected window exits 0 with the record's `unvalidated_status`/`unvalidated_action` legs carrying it while the stable-titled tracker the same run files is the alert (issue [#1471](https://github.com/kubestellar/console-marketplace/issues/1471)'s fix retired the exit-1-by-design contract, so a red patrol run means only a broken patrol); the runbook's one-line manual invocation remains the cross-check |
| A `help-wanted` registry entry's `issueUrl` points at a closed issue (every Contribute button the console Marketplace UI renders for that entry - `MarketplaceCard.tsx`/`MarketplaceRow.tsx` open `item.issueUrl` directly - dead-ends at a completed tracker; the class was twice hand-fixed at 30+4 entries before the detector existed) | [`runbooks/scheduled-scan-alert-gap/detector-classes.md` Contribute-funnel section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#marketplace-contribute-funnel-stale-tracker-links-help-wanted-class); the `funnel` job in `startup-failure-patrol.yml` (issue [#1287](https://github.com/kubestellar/console-marketplace/issues/1287)'s workflow half, wired 2026-12-11) runs the regression-tested `check-issue-urls` mode on the patrol's daily 08:13 UTC cron - it selects the `help-wanted` entries from `registry.json`, queries each `issueUrl` target's state, files/comments on the `Marketplace Contribute funnel: stale tracker links` tracker on a stale window, and emits the `FUNNEL_SUMMARY` record on every exit path; the runbook's one-line manual invocation (`scripts/startup_failure_patrol.sh check-issue-urls`) remains the between-runs backstop |
| A registry re-pin lands through a squash merge (the branch commit the pin names never reaches `main`; the pinned `downloadUrl`s keep serving only through GitHub's hidden `refs/pull/<n>/head`, which no clone, backup or documented contract provides, and every fresh shallow clone's offline integrity check degrades to a visible skip) | [`runbooks/scheduled-scan-alert-gap/README.md` squash-merge-orphan section](./runbooks/scheduled-scan-alert-gap/detector-classes.md#the-registry-pin-that-names-no-branch-commit-squash-merge-orphan-class); the `pinned-ref-reachability` check in `scripts/validate_marketplace_lib/url_safety.py` runs in every validator mode (static job included) and warns when the registry's shared pin is not an ancestor of the default-branch tip - the landed instance is PR [#1333](https://github.com/kubestellar/console-marketplace/pull/1333) (pin `e6a697c` orphaned by the squash, re-pinned 2026-12-13 at the landed main commit); the remediation is the re-pin CONTRIBUTING.md already documents |
| The daily `console-render-smoke.yml` or `console-registry-drift.yml` run fails, or a `push`-to-`main` render-smoke run is red (merge broke the only check that registry entries actually render) | [`runbooks/scheduled-scan-alert-gap/README.md` daily-cross-repo-checks section](./runbooks/scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift) — watched by `workflow-failure-issue.yml` since 2026-12-04 (a `workflow-failure` issue auto-files on a red run); before that, render-smoke was red on `main` for 24h in October 2026 undetected (gap record: [issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086), collateral-closed while the fix was pending) |
| You are adding a `schedule:` block (or landing a new scheduled workflow) and need the three failure-signal lists it must appear on - the monitor's `workflows:` watch list, the patrol's `WATCHED_SCHED` table, and the scheduled-scan runbook's enumeration - or you saw a `scheduled-workflow drift gate` failure or warning annotation on a test run | [`runbooks/scheduled-scan-alert-gap/README.md` drift-gate section](./runbooks/scheduled-scan-alert-gap/maintenance.md#keeping-the-three-lists-honest-the-drift-gate-issue-1200); the `tests/scheduled-workflow-failure-signal-drift.test.mjs` suite (landed in [PR #1252](https://github.com/kubestellar/console-marketplace/pull/1252) per the owner ruling on [issue #1200](https://github.com/kubestellar/console-marketplace/issues/1200)) derives the scheduled set from the workflow tree and checks all three lists in both directions, enforced since 2026-12-11 with `WARNING_ONLY = false` (the owner approved the flip on #1200 after the ruled grace period) - a mismatch fails the causing PR's own checks; fix it in the same PR |
| You are adding a `push: branches: [main]` trigger to a workflow (or triaging why a red main-push run filed no `workflow-failure` issue) and need the runbook scope and watch state the main-push surfaces state - or you saw a `main-push coverage drift` test failure naming a workflow the runbook never mentions | [`runbooks/main-push-ci-failure-gap.md`](./runbooks/main-push-ci-failure-gap.md) Scope Note - `shellcheck.yml`'s push-to-main leg is unwatched by the failure monitor (tracked on the dedupe checklist, issue [#1426](https://github.com/kubestellar/console-marketplace/issues/1426)); the `tests/main-push-coverage-drift.test.mjs` suite derives the push-to-main set from the workflow tree and holds the runbook's scope, the watched/unwatched state of the shellcheck sentence, and the retired "cannot appear on a `workflow_run` watch list at all" wording to it in both directions, the `scheduled-workflow-failure-signal-drift` shape applied to the push leg |
| `workflow-failure-issue.yml` itself fails (the alert mechanism for the rows above goes down; no `workflow-failure` issue is filed for anything) | [`runbooks/workflow-failure-issue-self-monitoring-gap.md`](./runbooks/workflow-failure-issue-self-monitoring-gap.md) - closed by the mutual-watch pair: the workflow cannot watch its own name (`workflow_run` self-reference is invalid; #970/#981), so the distinct `workflow-failure-watcher.yml` watches it by name and files a `workflow/monitor-down` issue, while the monitor's watch list names the watcher back; decided 2026-12-04 on [#1073](https://github.com/kubestellar/console-marketplace/issues/1073), landed per [issue #1095](https://github.com/kubestellar/console-marketplace/issues/1095) (fired once on a false red: the 2026-12-19 monitor-summary wiring loop, 21 firing runs, tracker [#1462](https://github.com/kubestellar/console-marketplace/issues/1462) filed and closed on recovery; no firing on a real monitor failure yet, so the runbook's manual-detection section remains the fallback for that class) |
| You want a lint run's verdict (actionlint or shellcheck: pass/fail, files linted) without opening the raw step log, or you are watching the advisory shellcheck gate whose `continue-on-error` red steps read green at the run level - `scripts/lint_summary.py` (issue [#1376](https://github.com/kubestellar/console-marketplace/issues/1376)) emits the `LINT_SUMMARY:` record and the Summary-tab table, wired into both workflows by the `Lint observability summary` step (`if: always()`, feeding `steps.lint.outcome`), so a red advisory scan is grep-able in the log line itself | [`runbooks/lint-workflows-ci-summary-gap.md`](./runbooks/lint-workflows-ci-summary-gap.md) |
| You want a CodeQL, Scorecard or Stale run's verdict without opening the raw step log, or a failed stale sweep just concluded GREEN behind its reusable workflow's `continue-on-error` step (so the SLO 6 alert arm, which fires only on `conclusion == 'failure'`, cannot see it either) - `scripts/scan_summary.py` (issue [#1391](https://github.com/kubestellar/console-marketplace/issues/1391)) emits the `SCAN_SUMMARY:` record and the Summary-tab table (the codeql arm's `language_count` derived from `codeql.yml`'s own matrix), both halves landed: the script is unit-tested and each of the three workflows carries an `Emit CI-observability summary` job (`if: always()`, feeding `needs.<job>.result`), so every run of the three emits the record | [`runbooks/scan-workflows-ci-summary-gap.md`](./runbooks/scan-workflows-ci-summary-gap.md) |
| You want a card-test-coverage run's verdict (changed card components, gaps) without opening the PR comment the workflow posts, or you are auditing which PRs added card components without a test file - `scripts/check-card-test-coverage.sh` (the `CARD_TEST_COVERAGE_SUMMARY:` record, live since PR [#600](https://github.com/kubestellar/console-marketplace/pull/600), 2026-09-06) emits the single-line record on every run; the gate is informational-only (the run stays green on gaps), so the record's `gap_count` leg is a gap's only grep-able observable | [`runbooks/card-test-coverage-ci-summary-gap.md`](./runbooks/card-test-coverage-ci-summary-gap.md) |
| You want a quality-gate run's verdict (mode, pass/error/warning counts, exit code) without reading its free-text `ERROR`/`WARN`/`OK` step log, or you are triaging a nightly Auto-QA run and need the validator's own completion evidence - `scripts/validate_marketplace.py` (the `MARKETPLACE_QUALITY_SUMMARY:` record, the repo's first summary record, live since PR [#612](https://github.com/kubestellar/console-marketplace/pull/612), 2026-09-08) emits the single-line record exactly once per run on both PR-gated jobs (`Run static checks`, `Run cross-repo quality checks`); on the nightly auto-qa path the record's stderr leg is surfaced since issue #1496 (the scan step echoes the `--json` redirect's scan log into the step log), so the nightly run's log carries the validator-completion evidence | [`runbooks/marketplace-quality-ci-summary-gap.md`](./runbooks/marketplace-quality-ci-summary-gap.md) |
| A nightly `[Auto-QA]` issue's title carries a raw lowercase-hyphen slug instead of a human name, its label is the generic `auto-qa`, or its "How to Fix" is the generic one-liner - the category maps and the raw-slug fallback in `marketplace-auto-qa.yml` do not cover a validator category; the guard is `tests/auto-qa-category-map-drift.test.mjs` (enforced since 2026-12-13; the eight post-mirror gaps it was filed over are closed by #1352) | [`runbooks/auto-qa-pipeline-failure.md` category maps section](./runbooks/auto-qa-pipeline-failure.md#the-category-maps-and-the-raw-slug-fallback) |

| You want to know what a past failure-monitor or watcher run actually did (filed a new issue, commented on the open one, closed the recovered one, or was gated out entirely) without grepping the raw step log for `gh issue create`, or you are triaging a `skipped` monitor run and need the evidence that separates "correctly did nothing" from "the gate broke" - `scripts/monitor_summary.py` (issue [#1428](https://github.com/kubestellar/console-marketplace/issues/1428)) emits the `MONITOR_SUMMARY:` record and the Summary-tab table (fixed keys, the closed `file`/`comment`/`close`/`none`/`unknown` action vocabulary with absent mapping to `unknown`, never `none`, and `watched_count` derived at run time from each workflow's own watch list); fully wired 2026-12-18: the script is landed and unit-tested, the monitor carries an `if: always()` summary job (every completed monitor run leaves the record, including the skipped checked-nothing class) and the watcher an `if: always()` summary step inside its `watch` job (every FIRING watcher run leaves the record; a green monitor run gates the whole watcher job out, so that class's observable is the monitor's own record) | [`runbooks/monitor-ci-summary-gap.md`](./runbooks/monitor-ci-summary-gap.md) |

See [`runbooks/SLO.md`](./runbooks/SLO.md) for the detection/response targets these runbooks
are measured against, including which targets are currently unmet and why.

Once triage/recovery is done, file an [Incident Report](./.github/ISSUE_TEMPLATE/incident-report.md)
to capture the timeline, root cause, and follow-up actions. If the incident warrants a
retrospective, write one up using [`runbooks/postmortem-template.md`](./runbooks/postmortem-template.md).

## Marketplace v2 Acceptance Criteria

What "ready for the Marketplace v2 quality bar" means for a card preset — which requirements
are enforced by a CI check, which by the [preset review rubric](CONTRIBUTING.md#preset-review-rubric),
and which are still open — is defined in
[`docs/MARKETPLACE-V2-ACCEPTANCE.md`](./docs/MARKETPLACE-V2-ACCEPTANCE.md), tracked in
[#1079](https://github.com/kubestellar/console-marketplace/issues/1079). Contributors adding a
card family should read it alongside [CONTRIBUTING.md](CONTRIBUTING.md); reviewers use the rubric
it links as the review checklist for new presets.

## Registry Format

The `registry.json` file is the source of truth for the marketplace UI. Each entry contains (required fields every entry carries, then the optional fields the Console UI branches on — the consumer-side contract is `MarketplaceItem` in [console's `web/src/hooks/useMarketplace/types.ts`](https://github.com/kubestellar/console/blob/main/web/src/hooks/useMarketplace/types.ts)):

| Field | Type | Description |
|-------|------|-------------|
| `id` | string | Unique identifier (kebab-case) |
| `name` | string | Display name |
| `description` | string | Short description (1-2 sentences) |
| `author` | string | GitHub username or org |
| `authorGithub` | string? | GitHub handle for the author link, when the entry credits an individual (45 of 83 entries) |
| `version` | string | Semver version |
| `sha256` | string | SHA-256 of the asset file (64 lowercase hex chars); Console's installer refuses to install an entry without it (`MissingIntegrityError`), and CI fails a PR whose hash does not match the file — see [CONTRIBUTING.md](CONTRIBUTING.md) |
| `downloadUrl` | string | URL to the JSON file (leave the ref as `main` on a new entry; CI re-checks it and maintainers re-pin after merge) |
| `tags` | string[] | Searchable tags |
| `cardCount` | number | Number of cards (0 for themes) |
| `type` | string | One of: `dashboard`, `card-preset`, `theme` |
| `themeColors` | string[]? | Preview hex colors for theme items (drives the theme preview swatches) |
| `status` | string? | `available` or `help-wanted` (72 of 83 entries); drives the help-wanted card styling and the Get-involved lane |
| `cncfProject` | object? | `{ maturity, category, website? }` on `cncf-*` presets (71 of 83 entries); drives the CNCF maturity badge and the category filter chip |
| `difficulty` | string? | `beginner`, `intermediate`, or `advanced` (41 of 83); drives the difficulty badge |
| `skills` | string[]? | Skill names shown as pills (41 of 83) |
| `issueUrl` | string? | Link to the entry's contribution issue in a `kubestellar/*` tracker (41 of 83); drives the Get-involved link |
| `screenshot` | string? | URL to a screenshot image the card renders as its thumbnail when present. No entry in this registry has ever carried it (dashboards use a `screenshot.png` file next to the asset per [CONTRIBUTING.md](CONTRIBUTING.md) instead, which CI does not check) — the field is part of the Console contract, so it is listed here for completeness |

The optional fields' allowed values are pinned by `tests/test_registry_optional_field_invariants.py` in this repository.

## Content Formats

### Dashboard (`kc-dashboard-v1`)

```json
{
  "format": "kc-dashboard-v1",
  "name": "My Dashboard",
  "description": "What this dashboard shows",
  "exported_at": "2026-02-10T00:00:00Z",
  "layout": { "columns": 12 },
  "cards": [
    { "card_type": "cluster_health", "config": {}, "position": { "x": 0, "y": 0, "w": 6, "h": 4 } }
  ]
}
```

### Card Preset (`kc-card-preset-v1`)

```json
{
  "format": "kc-card-preset-v1",
  "card_type": "pod_issues",
  "title": "Pod Health Monitor",
  "config": {}
}
```

### Theme

Themes follow the Console `Theme` interface. See `themes/midnight-blue.json` for a full example.

## Available Card Types

This table is a curated quick reference of common card types, not the full registry. Console's [`card-registry-manifest.json`](https://github.com/kubestellar/console/blob/main/web/src/components/cards/card-registry-manifest.json) is the authoritative list of every registered card type, and the cross-repo validator accepts any type it lists.

All card types use `snake_case`. Use these in the `card_type` field of dashboards and card presets.

### Core Monitoring
| Card Type | Description |
|-----------|-------------|
| `cluster_health` | Cluster overview with health status |
| `cluster_metrics` | Cluster resource metrics and charts |
| `cluster_focus` | Detailed view of a single cluster |
| `cluster_comparison` | Side-by-side cluster comparison |
| `cluster_costs` | Cluster cost breakdown |
| `cluster_network` | Cluster networking overview |
| `cluster_locations` | Geographic cluster map |
| `cluster_resource_tree` | Full resource tree for a cluster |
| `cluster_health_monitor` | Live cluster health monitoring |
| `compute_overview` | CPU/memory overview |
| `resource_usage` | Resource utilization summary |
| `resource_capacity` | Resource capacity vs usage |
| `resource_trend` | Resource usage over time |
| `upgrade_status` | Kubernetes version upgrade status |
| `provider_health` | Cloud and AI provider status |

### Pods & Workloads
| Card Type | Description |
|-----------|-------------|
| `pod_issues` | Pods with CrashLoopBackOff, OOMKilled, etc. |
| `pod_health_trend` | Pod health over time |
| `top_pods` | Top pods by resource usage |
| `app_status` | Application health overview |
| `deployment_status` | Deployment replica status |
| `deployment_progress` | Rolling update progress |
| `deployment_issues` | Deployments with problems |
| `deployment_missions` | Deploy progress tracking |
| `workload_deployment` | Workload deployment manager |
| `workload_monitor` | Live workload health monitoring |
| `cluster_groups` | Drag-and-drop deploy targets |
| `resource_marshall` | Dependency tree explorer |

### Events
| Card Type | Description |
|-----------|-------------|
| `event_stream` | Live Kubernetes event stream |
| `event_summary` | Event aggregation and counts |
| `events_timeline` | Events over time chart |
| `warning_events` | Warning-level events only |
| `recent_events` | Most recent events |

### Networking
| Card Type | Description |
|-----------|-------------|
| `network_overview` | Network policy and service summary |
| `service_status` | Service health and endpoints |
| `service_exports` | MCS service exports |
| `service_imports` | MCS service imports |
| `gateway_status` | Gateway API status |
| `service_topology` | Service dependency visualization |

### Storage
| Card Type | Description |
|-----------|-------------|
| `storage_overview` | Storage summary |
| `pvc_status` | Persistent Volume Claim status |

### GPU & Compute
| Card Type | Description |
|-----------|-------------|
| `gpu_overview` | GPU fleet summary |
| `gpu_inventory` | GPU hardware inventory |
| `gpu_status` | GPU health status |
| `gpu_workloads` | GPU workload assignments |
| `gpu_utilization` | GPU utilization charts |
| `gpu_usage_trend` | GPU usage over time |
| `hardware_health` | Hardware health indicators |

### Namespaces
| Card Type | Description |
|-----------|-------------|
| `namespace_overview` | Namespace resource summary |
| `namespace_quotas` | Resource quota usage |
| `namespace_rbac` | RBAC analysis per namespace |
| `namespace_events` | Events scoped to namespace |
| `namespace_monitor` | Live namespace monitoring |

### Operators & CRDs
| Card Type | Description |
|-----------|-------------|
| `operator_status` | Operator health |
| `operator_subscriptions` | OLM subscriptions |
| `crd_health` | CRD status |

### Helm & GitOps
| Card Type | Description |
|-----------|-------------|
| `helm_release_status` | Helm release overview |
| `helm_values_diff` | Helm values comparison |
| `helm_history` | Helm release history |
| `chart_versions` | Available chart versions |
| `gitops_drift` | Configuration drift detection |
| `kustomization_status` | Kustomization status |
| `overlay_comparison` | Kustomize overlay diff |

### ArgoCD
| Card Type | Description |
|-----------|-------------|
| `argocd_applications` | ArgoCD application list |
| `argocd_sync_status` | ArgoCD sync state |
| `argocd_health` | ArgoCD health overview |

### Security & Compliance
| Card Type | Description |
|-----------|-------------|
| `security_issues` | Security findings |
| `opa_policies` | OPA Gatekeeper policies |
| `kyverno_policies` | Kyverno policy status |
| `falco_alerts` | Falco runtime alerts |
| `trivy_scan` | Trivy vulnerability scan |
| `kubescape_scan` | Kubescape security scan |
| `policy_violations` | Policy violation summary |
| `compliance_score` | Overall compliance score |
| `vault_secrets` | HashiCorp Vault secrets |
| `external_secrets` | External Secrets Operator |
| `cert_manager` | cert-manager certificates |

### Alerting
| Card Type | Description |
|-----------|-------------|
| `active_alerts` | Active alert rules firing |
| `alert_rules` | Configured alert rules |

### Cost Management
| Card Type | Description |
|-----------|-------------|
| `opencost_overview` | OpenCost breakdown |
| `kubecost_overview` | Kubecost analysis |

### CI/CD & Prow
| Card Type | Description |
|-----------|-------------|
| `prow_jobs` | Prow job list |
| `prow_status` | Prow system status |
| `prow_history` | Prow job history |
| `prow_ci_monitor` | Prow CI monitoring |
| `github_activity` | GitHub activity feed |
| `github_ci_monitor` | GitHub Actions monitoring |

### AI & ML
| Card Type | Description |
|-----------|-------------|
| `llm_inference` | LLM inference endpoints |
| `llm_models` | Deployed LLM models |
| `ml_jobs` | ML training jobs |
| `ml_notebooks` | Jupyter notebooks |
| `llmd_flow` | LLM-d request flow visualization |
| `kvcache_monitor` | KV cache utilization |
| `epp_routing` | EPP routing diagram |
| `pd_disaggregation` | Prefill/Decode disaggregation |
| `llmd_ai_insights` | LLM-d AI insights |
| `llmd_configurator` | LLM-d configuration |
| `llmd_stack_monitor` | LLM-d stack monitoring |

### Kagenti AI Agent Platform
| Card Type | Description |
|-----------|-------------|
| `kagenti_status` | Kagenti platform status |
| `kagenti_agent_fleet` | Agent fleet overview |
| `kagenti_build_pipeline` | Agent build pipelines |
| `kagenti_tool_registry` | Tool registry |
| `kagenti_agent_discovery` | Agent discovery |
| `kagenti_security` | Agent security |
| `kagenti_security_posture` | Security posture |
| `kagenti_topology` | Agent topology map |

### Console AI Missions
| Card Type | Description |
|-----------|-------------|
| `console_ai_issues` | AI-powered issue detection |
| `console_ai_kubeconfig_audit` | Kubeconfig audit |
| `console_ai_health_check` | AI health check |
| `console_ai_offline_detection` | Offline cluster detection |
| `user_management` | User management |

### Utilities & Fun
| Card Type | Description |
|-----------|-------------|
| `weather` | Weather widget |
| `rss_feed` | RSS feed reader |
| `kubectl` | Interactive kubectl terminal |
| `stock_market_ticker` | Stock market ticker |
| `iframe_embed` | Embed any URL |
| `network_utils` | Network diagnostic tools |
| `mobile_browser` | Mobile browser emulator |
| `dynamic_card` | Card Factory meta-component |

### Games
| Card Type | Description |
|-----------|-------------|
| `sudoku_game` | Sudoku |
| `match_game` | Memory match |
| `solitaire` | Solitaire |
| `checkers` | Checkers |
| `game_2048` | 2048 |
| `kubedle` | Wordle for Kubernetes |
| `pod_sweeper` | Minesweeper |
| `container_tetris` | Tetris |
| `flappy_pod` | Flappy Bird |
| `kube_man` | Pac-Man |
| `kube_kong` | Donkey Kong |
| `pod_pitfall` | Pitfall |
| `node_invaders` | Space Invaders |
| `pod_crosser` | Frogger |
| `pod_brothers` | Mario Bros |
| `kube_kart` | Racing |
| `kube_pong` | Pong |
| `kube_snake` | Snake |
| `kube_galaga` | Galaga |
| `kube_doom` | Doom |
| `kube_chess` | Chess |

### Aliases
These map to existing card components with similar functionality:

| Alias | Maps To |
|-------|---------|
| `gpu_list` | `gpu_inventory` |
| `gpu_issues` | `gpu_status` |
| `memory_usage` | `resource_usage` |
| `memory_trend` | `cluster_metrics` |
| `cpu_usage` | `resource_usage` |
| `cpu_trend` | `cluster_metrics` |
| `top_cpu_pods` | `top_pods` |
| `pod_status` | `app_status` |
| `pod_list` | `top_pods` |
| `error_count` | `pod_issues` |
| `security_overview` | `security_issues` |
| `rbac_summary` | `namespace_rbac` |

## Part of the KubeStellar Ecosystem

This marketplace is one component of the KubeStellar platform. The full ecosystem:

| Repository | Role |
|------------|------|
| [kubestellar/kubestellar](https://github.com/kubestellar/kubestellar) | Core multi-cluster orchestration engine (BindingPolicy, WDS, ITS, WEC) |
| [kubestellar/console](https://github.com/kubestellar/console) | AI-powered web dashboard — hosts the Marketplace UI |
| **kubestellar/console-marketplace** (this repo) | Community card presets, dashboards, and themes |
| [kubestellar/console-kb](https://github.com/kubestellar/console-kb) | AI mission knowledge base — community fixes and runbooks |
| [kubestellar/kubestellar-mcp](https://github.com/kubestellar/kubestellar-mcp) | MCP server — AI agent tooling for Claude, Cursor, Windsurf, VS Code |

> Want to build cards for the marketplace? See [CONTRIBUTING.md](CONTRIBUTING.md). Want to operate multi-cluster infrastructure with AI agents? See [kubestellar-mcp](https://github.com/kubestellar/kubestellar-mcp).

## Community

Questions, preset ideas, and bug reports are welcome in the KubeStellar community. The marketplace is one of its contributor entry points, and these are the project's channels:

- **Slack**: the [#kubestellar-dev](https://cloud-native.slack.com/archives/C097094RZ3M) channel in the [CNCF Slack workspace](https://slack.cncf.io/) — development discussion and help
- **Mailing lists**: [kubestellar-dev](https://groups.google.com/g/kubestellar-dev) for development discussion and meeting invitations; [kubestellar-users](https://groups.google.com/g/kubestellar-users) for user discussion and help
- **Community meetings**: calendar, agendas, and recordings are centralized on the [community meetings page](https://kubestellar.io/docs/community/meetings) — open to all participants
- **Marketplace-specific problems** (a preset that will not install, a registry entry pointing at the wrong issue): file them [in this repository's issues](https://github.com/kubestellar/console-marketplace/issues); questions about what a card shows once installed belong with the [console](https://github.com/kubestellar/console/issues)

## License

Apache-2.0 — see [LICENSE](LICENSE).

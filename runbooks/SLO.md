# Marketplace Operational SLOs

**Repository:** `kubestellar/console-marketplace`
**Scope:** This repo is config-only (no runtime backend, no service to keep "up" — see
[issue #542](https://github.com/kubestellar/console-marketplace/issues/542)). Its
operational risk is entirely about *content* reaching users through
`registry.json`/`dashboards/`/`presets/`/`card-presets/`/`themes/`, and about the
detection pipelines that catch bad content. These SLOs define how quickly a problem
should be detected and resolved, not any request-latency/availability target.

---

## SLIs and SLOs

| # | SLI (what we measure) | SLO (target) | Detection mechanism | Runbook |
|---|---|---|---|---|
| 1 | Time from a broken `registry.json`/preset/dashboard/theme merge landing on `main` to a filed `[Auto-QA]` finding | ≤ 24h (one nightly scan cycle) | `marketplace-auto-qa.yml` nightly scan (`0 6 * * *`) | [`registry-incident-response.md`](./registry-incident-response.md) |
| 2 | Time from a PR-time check failure (`Validate JSON` / `Marketplace Quality Gate`) to that PR being blocked from merging | 0 (should never merge with failing checks) | PR status checks | [`registry-incident-response.md`](./registry-incident-response.md) — **met**: a repository administrator applied `required_status_checks` (`static-validation`, `card-quality-gate`, `validate`) to the live branch protection settings on `main`, confirmed via `gh api repos/kubestellar/console-marketplace/branches/main/protection` ([issue #935](https://github.com/kubestellar/console-marketplace/issues/935), closed `/fixed` by a maintainer with verification, not auto-closed by an unrelated PR like the prior trackers #866/#932) |
| 3 | Time from the nightly Auto-QA *pipeline itself* crashing (not a content finding) to an alert | ≤ 24h | `Alert on scan pipeline failure` step in `marketplace-auto-qa.yml`, merged in [PR #755](https://github.com/kubestellar/console-marketplace/pull/755) | [`auto-qa-pipeline-failure.md`](./auto-qa-pipeline-failure.md) — **met**: mechanism is live and closed [issue #545](https://github.com/kubestellar/console-marketplace/issues/545); files/updates an `auto-qa:pipeline-failure`-labeled issue whenever the scan step fails (see [Current Status](./auto-qa-pipeline-failure.md#current-status)); not yet observed firing on a real failure |
| 4 | Time from a rollback PR being opened to it merging, for a confirmed user-visible break | Same-day (hive agents never merge their own PRs, so this always needs a maintainer) | Manual, maintainer-driven | [`registry-incident-response.md`](./registry-incident-response.md#rolling-back) |
| 5 | Time from `fuzz.yml`/`codeql.yml`/`scorecard.yml` (weekly scheduled scans) failing to complete, to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | `.github/workflows/workflow-failure-issue.yml`'s `workflow_run` trigger, merged in [PR #758](https://github.com/kubestellar/console-marketplace/pull/758) | [`scheduled-scan-alert-gap.md`](./scheduled-scan-alert-gap/README.md) — **met**: mechanism is live and closed [issue #573](https://github.com/kubestellar/console-marketplace/issues/573); not yet observed firing on a real failure (see [Current Status](./scheduled-scan-alert-gap/runbook.md#current-status)) |
| 6 | Time from `stale.yml` (daily scheduled stale-issue/PR triage) failing to complete, to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | Same `workflow-failure-issue.yml` mechanism as SLO 5, merged in [PR #758](https://github.com/kubestellar/console-marketplace/pull/758) | [`scheduled-scan-alert-gap.md`](./scheduled-scan-alert-gap/runbook.md#stale-issues-workflow) — **met**: closed [issue #607](https://github.com/kubestellar/console-marketplace/issues/607); not yet observed firing on a real failure |
| 7 | Whether a completed `fuzz.yml` run left a bounded, machine-readable record of what it tested (corpus files fuzzed, edge cases tested, pass/fail) | Every run's Summary tab shows this record | `Fuzzing observability summary` step calling `scripts/fuzz_summary.py`, `if: always()` | [`fuzz-yml-ci-summary-gap.md`](./fuzz-yml-ci-summary-gap.md) — **met**: applied in commit `378cfdf`, closing [issue #597](https://github.com/kubestellar/console-marketplace/issues/597) |
| 8 | Whether a completed `validate-json.yml` run left a bounded, machine-readable record of what it checked (registry entries checked, dashboards checked, error count, pass/fail) | Every run's Summary tab shows this record | `Validate JSON observability summary` step calling `scripts/validate_json_summary.py`, `if: always()` | [`validate-json-ci-summary-gap.md`](./validate-json-ci-summary-gap.md) — **met**: applied in commit `378cfdf`, closing [issue #621](https://github.com/kubestellar/console-marketplace/issues/621) |
| 9 | Whether a completed `python-unit-tests.yml` / `ts-unit-tests.yml` / `card-test-coverage-check.yml` run left a bounded, machine-readable record of pass/fail counts (all four arms: pytest, TypeScript, node, shell) | Every run's Summary tab shows this record | Python: root `conftest.py` `pytest_terminal_summary`/`pytest_sessionfinish` hook (no workflow edit needed) emits the `PYTHON_UNIT_TESTS_SUMMARY` record for every run. TS: `TypeScript unit test observability summary` step, `if: always()`, invokes `scripts/ts_unit_summary.py` so `TS_UNIT_TESTS_SUMMARY` carries the real counts (the zero-parse defect's fix wired: the script strips vitest's ANSI-colored summary lines and parses the real counts, unit-tested in `tests/test_ts_unit_summary.py` at the 100% gate and pinned by `tests/ts-unit-summary-drift.test.mjs`, which now holds the wired state). Node: `NODE_UNIT_TESTS_SUMMARY` — **wired 2026-12-23, issue #1495**: `scripts/node_unit_summary.py` parses the node step's own TAP counts, unit-tested in `tests/test_node_unit_summary.py` at the 100% gate and pinned by `tests/node-unit-summary-drift.test.mjs`, and `python-unit-tests.yml`'s `Node unit test observability summary` step (`if: always()`, fed `steps.node-tests.outcome` and the tee'd `node-tap.log`, the runbook's Applying-the-Fix YAML landed verbatim) invokes it, so the node arm's runs emit the record green and red alike Shell: `SHELL_UNIT_TESTS_SUMMARY` — **wired on landing** ([issue #1487](https://github.com/kubestellar/console-marketplace/issues/1487), the family's last measurement surface): `scripts/shell_unit_summary.py` parses each shell suite runner's own verdict line (`PASS: N   FAIL: M` / `Results: N passed, M failed`), and the emission rides the three runners' own tails (the `conftest.py` shape applied to shell — no workflow edit needed: the runners are invoked by name and `$GITHUB_STEP_SUMMARY` is a runner-provided env var), so every run of the 756-assertion shell battery (patrol 714 + branch-protection 5 + card-coverage 37) emits one record per suite, green and red alike (emit-before-exit), unit-tested in `tests/test_shell_unit_summary.py` at the 100% gate and pinned in both directions by `tests/shell-unit-summary-drift.test.mjs` | [`python-ts-unit-tests-ci-summary-gap.md`](./python-ts-unit-tests-ci-summary-gap.md) — **met for all four arms (the TS arm's zero-parse defect fixed: the summary step now invokes `scripts/ts_unit_summary.py`; the node arm's summary step wired 2026-12-23, issue #1495; the shell arm wired on landing 2026-12-22, issue #1487)** (verified on green runs 50295299520 / 50278961148, 2026-12-18: 708 tests passed, the record read zero): Python side closed via merged [issue #636](https://github.com/kubestellar/console-marketplace/issues/636) fix (`conftest.py`); TS side applied in commit `cd698b0`, also closing #636; the node arm's script half was landed with its workflow half parked until issue #1495 wired the summary step (the pre-wiring evidence: runs 50256932539 green and 50295452149 red, 2026-12-18, the node step's 421 tests left zero structured lines while the pytest arm's record never fires on a red node run); the shell arm is wired on landing (issue #1487: every run of the three shell suites emits `SHELL_UNIT_TESTS_SUMMARY` from its runner's own tail, no workflow edit needed) |
| 10 | Time from a `push`-to-`main` CI failure on `python-unit-tests.yml` / `ts-unit-tests.yml` / `codeql.yml` / `scorecard.yml` to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | `workflow-failure-issue.yml`'s `workflows:` watch list now includes `Python Unit Tests` and `TypeScript Unit Tests`, and its `if:` guard allows `push` events on `head_branch == 'main'` (in addition to `schedule`/`workflow_dispatch`), merged in [PR #892](https://github.com/kubestellar/console-marketplace/pull/892) | [`main-push-ci-failure-gap.md`](./main-push-ci-failure-gap.md) — **met**: originally confirmed by a real undetected incident (commit `27b7773` broke `main` for ~2h40m on 2026-10-03, caught only by manual follow-up in [issue #884](https://github.com/kubestellar/console-marketplace/issues/884)); closed [issue #890](https://github.com/kubestellar/console-marketplace/issues/890) |
| 11 | Time from `workflow-failure-issue.yml` (the alert mechanism for SLOs 5, 6, and 10) itself failing, to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | **Implemented (mutual watch):** the workflow cannot watch its own name — a `workflow_run` self-reference is invalid YAML on GitHub Actions ([#970](https://github.com/kubestellar/console-marketplace/pull/970) applied it, [#981](https://github.com/kubestellar/console-marketplace/pull/981) reverted it as a regression) — so a second watcher workflow, [`workflow-failure-watcher.yml`](../.github/workflows/workflow-failure-watcher.yml), watches the monitor by name and files a deduplicated `workflow/monitor-down`-labeled issue, while the monitor's own watch list names the watcher back (`Workflow Failure Watcher`), so the pair mutually monitor each other and no third layer is needed (mutual watch between two distinct files is valid; only same-file self-reference is rejected). Decision record: maintainer Option B on [#1073](https://github.com/kubestellar/console-marketplace/issues/1073) (2026-12-04); landed per [issue #1095](https://github.com/kubestellar/console-marketplace/issues/1095). The watcher's gate also lists `startup_failure`, but that arm is inert for the never-started class (a `workflow_run`-triggered run never starts for a `startup_failure` source, kubestellar/console-kb#3980); the working detector for that class is the SLO 12 patrol | [`workflow-failure-issue-self-monitoring-gap.md`](./workflow-failure-issue-self-monitoring-gap.md) — **met with the landing of the mutual-watch pair**: gap confirmed in [issue #941](https://github.com/kubestellar/console-marketplace/issues/941); #941's exact two-part YAML diff is known un-appliable (see #981) and must not be re-applied; mechanism decided (Option B, mutual watch) on #1073, landed per [issue #1095](https://github.com/kubestellar/console-marketplace/issues/1095); fired once on a false red (the 2026-12-19 monitor-summary wiring loop, issue [#1465](https://github.com/kubestellar/console-marketplace/issues/1465): 21 firing runs 02:12-05:23Z, tracker [#1462](https://github.com/kubestellar/console-marketplace/issues/1462) filed and closed on recovery at 07:19:24Z - the watcher worked as designed on a false red, per the postmortem); a firing on a real monitor failure is still unobserved |
| 12 | Time from a correlated `pull_request_target` `startup_failure` burst (all `pull_request_target` workflows rejected with zero jobs at once) to a tracked issue | Same-day (manual detection via the runbook's command until an alert exists) | **Implemented 2026-12-06:** the scheduled Actions-API patrol ([`startup-failure-patrol.yml`](../.github/workflows/startup-failure-patrol.yml), daily 08:13 UTC cron, 26-hour lookback) queries the Actions API for `pull_request_target` runs concluded `startup_failure` and files/comments a deduplicated `workflow-failure`-labeled issue via the regression-tested `scripts/startup_failure_patrol.sh`, the only viable detector, since per kubestellar/console-kb#3980 a `workflow_run` arm can never see them (startup_failure runs) | [`scheduled-scan-alert-gap.md` incident-class section](./scheduled-scan-alert-gap/incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows); **met since 2026-12-06**: observed all day 2026-12-04 in this repository — 49 of 49 `pull_request_target` runs failed `startup_failure` across 04:12:39Z-23:58:38Z (21 PR events on 14 branches, zero jobs, 404 logs; first three on PRs [#1071](https://github.com/kubestellar/console-marketplace/pull/1071)/[#1072](https://github.com/kubestellar/console-marketplace/pull/1072)) inside a 20+-hour org-wide window with a 100% failure rate in every checked `kubestellar/*` repository, and recurred at 100% on 2026-12-05 (54 of 54 runs through 23:50:27Z) and again on 2026-12-06 (22 of 22 runs through the 09:11:29Z event at the [issue #1140](https://github.com/kubestellar/console-marketplace/issues/1140) verification, the third consecutive 100% day, ~54 hours org-wide; zero successes since 2026-12-01T06:28:15Z - Dec-5 count record [issue #1125](https://github.com/kubestellar/console-marketplace/issues/1125), three-day record [issue #1140](https://github.com/kubestellar/console-marketplace/issues/1140)); no issue auto-filed for either day (the patrol did not exist yet); the 2026-12-05 recurrence crossed the runbook's explicit escalation threshold, which is why the patrol landed rather than staying a proposal. Detection is now the patrol; classification still follows the runbook's response ladder (verify the signature, corroborate siblings, no workflow churn on a sibling-correlated burst). **Coverage boundary:** the patrol landed 2026-12-06 21:23Z (PR #1111, merge `0e35420`) and had run zero times as of 2026-12-06 23:35Z (no `workflow_dispatch` was made after the merge), so Dec-4/5 detection was manual audit only (#1087/#1125/#1140). Its first scheduled run (2026-12-07 08:25:40Z, run [47780244436](https://github.com/kubestellar/console-marketplace/actions/runs/47780244436)) fired green and auto-filed the first patrol issue, [#1171](https://github.com/kubestellar/console-marketplace/issues/1171), with 75 in-window runs (window edge 2026-12-06 ~06:25Z: 48 Dec-6 runs + all 27 runs of the fourth consecutive 100% day, 2026-12-07 through 06:16:17Z, which stood at 30 of 30 runs through the 09:54:20Z event when the count first closed here and kept climbing through the PR stream to 57 of 57 through the 23:14:22Z event at the 23:50Z verification - the 09:54Z triple fell outside the first patrol window, and the day's post-window runs are carried on the re-filed tracker [#1192](https://github.com/kubestellar/console-marketplace/issues/1192), #1171's successor after thirteen collateral closes and #1185's after three more on 2026-12-08); the Dec-6 count closed at 63 of 63 (the 22-of-22 through 09:11Z in the count records was a same-day snapshot; the "90 of 90" recorded until 2026-12-08 double-counted the 27 Dec-7 pre-window runs this row already counts in Dec-7's day), and Dec-6/7 before the window edge remains manual-audit-only (issue #1172 records the first-firing evidence); a fifth consecutive 100% day followed (2026-12-08, 28 of 28 runs through the 09:26:10Z event at the ~09:35Z verification, the day still producing events - the runbook's Dec-8 continuation section carries the snapshot, the tracker's fourth collateral close that morning, and the fifth close on the #1207 merge that the registry liveness test caught, auto-filing issue #1208) |
| 13 | Time from `console-render-smoke.yml` failing (daily scheduled or `push`-to-`main` leg) to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | **Implemented 2026-12-04:** `workflow-failure-issue.yml` watches `Console Render Smoke Test` (the existing `if:` admits `schedule`/`workflow_dispatch` failures plus `push`-to-`main` failures for watched names) | [`scheduled-scan-alert-gap.md` daily-cross-repo-checks section](./scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift); **met since 2026-12-04**: before the watch landed, the workflow was red on `main` for 24h on 2026-10-19/20 (runs [39235675266](https://github.com/kubestellar/console-marketplace/actions/runs/39235675266)/[39402141800](https://github.com/kubestellar/console-marketplace/actions/runs/39402141800)) with zero alerts and zero `workflow-failure` issues; the gap's record is [issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086) (collateral-closed while this half was pending) |
| 14 | Time from `console-registry-drift.yml` failing (daily scheduled leg) to an alert | Within one `workflow_run` `completed` event of the failing run (near-immediate) | **Implemented 2026-12-04:** `workflow-failure-issue.yml` watches `Console Registry Drift Check` (the existing `if:` admits `schedule`/`workflow_dispatch` failures for watched names; this workflow runs only on those triggers) | [`scheduled-scan-alert-gap.md` daily-cross-repo-checks section](./scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift); **met since 2026-12-04; first observed firing 2026-12-26**: run [51913070179](https://github.com/kubestellar/console-marketplace/actions/runs/51913070179) (07:04:55Z, the first failure in the workflow's 73-run history) fired the watch within one `workflow_run` event - auto-filed issue [#1516](https://github.com/kubestellar/console-marketplace/issues/1516) at 07:05:23Z, 28 seconds after the run started, before the run itself had even finished (14s run duration). The tracker's lifecycle then exercised both halves of the close contract: a relay-rewritten closing keyword closed it 2 seconds after PR #1519's 08:07:15Z merge (recovered by the citation guard's firing, issue #1521, and the 09:23:50Z reopen), and the hive's verify-close autoclose closed it again at 20:41:10Z with no green run on `main` (recovered by the 21:02:45Z reopen; the issue-state vector's record is in `main-push-ci-failure-gap.md`'s "Closing the Auto-Filed Issue After Recovery" section). The close condition then fired on schedule: the 2026-12-27 07:04:21Z scheduled run [52072627471](https://github.com/kubestellar/console-marketplace/actions/runs/52072627471) completed green and the close-on-recovery job closed #1516 at 07:04:53Z with a comment naming that run - the tracker's only legitimate close path, 20 hours after the double close; before the watch landed nothing would have fired; the gap's record is [issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086) (collateral-closed while this half was pending) |
| 15 | Whether a completed `console-render-smoke.yml` run left a bounded, machine-readable record of what it exercised (sample size per type, registry coverage, Playwright pass/fail counts) | Every run's Summary tab shows this record | Implemented 2026-12-05: `scripts/render_smoke_summary.py` (emits `RENDER_SMOKE_SUMMARY:` + `$GITHUB_STEP_SUMMARY` table, unit-tested at 100% coverage) is wired into `console-render-smoke.yml` by its "Render smoke observability summary" step (`if: always()`), pushed by a workflows-permission lane | [`render-smoke-ci-summary-gap.md`](./render-smoke-ci-summary-gap.md) — **met since 2026-12-05**: same gap class as SLO 7/8/9 (fuzz.yml #597, validate-json.yml #621, unit-test workflows #636), which are all closed; render-smoke was the last workflow in the repo with no summary record |
| 16 | Whether a completed `marketplace-auto-qa.yml` run (the nightly scan that is SLO 1's entire detection mechanism) left a bounded, machine-readable record of what it found (error/warning counts, category count, overall verdict) | Every run's step log contains the `AUTO_QA_SUMMARY:` line | Implemented 2026-12-05: `scripts/auto_qa_report.py` (which the scan step already calls unconditionally inside its `continue-on-error` body, so no workflow edit was needed) emits the single-line `AUTO_QA_SUMMARY: {...}` record with fixed keys only, unit-tested in `tests/scripts/test_auto_qa_report.py` and pinned by `tests/auto-qa-summary-drift.test.mjs` | [`auto-qa-pipeline-failure.md`](./auto-qa-pipeline-failure.md) - **met since 2026-12-05**: last workflow of the SLO 7/8/9/15 gap class (`MARKETPLACE_QUALITY_SUMMARY`, `FUZZ_SUMMARY`, `VALIDATE_JSON_SUMMARY`, `PYTHON_UNIT_TESTS_SUMMARY`/`TS_UNIT_TESTS_SUMMARY`, `RENDER_SMOKE_SUMMARY` all predate it; `REGISTRY_DRIFT_SUMMARY` joined the set later, see SLO 17); tracked as issue [#1110](https://github.com/kubestellar/console-marketplace/issues/1110)'s folded telemetry variant at the time, after its original fold tracker #1099 was auto-closed by #1105's `Closes` keyword before the variant landed |
| 17 | Whether a completed `console-registry-drift.yml` run left a bounded, machine-readable record of what it compared (pinned vs. live parse counts per check, shrink/empty flags, overall verdict) | Every run's step log contains the `REGISTRY_DRIFT_SUMMARY:` line and its Summary tab shows the table | Implemented 2026-12-07: `scripts/registry_drift_summary.py` (17 unit tests, 100% branch coverage, `tests/test_registry_drift_summary.py`) emits the record and the table, and is wired into `console-registry-drift.yml` by its "Compare pinned vs. live registry parse results" step (the one-step replacement [issue #1112](https://github.com/kubestellar/console-marketplace/issues/1112) specified, pushed by a workflows-permission lane after the tracker chain #1089 → #1112 → #1110 → #1158 each closed on a different pushable half); `tests/registry-drift-summary-wiring-drift.test.mjs` pins the wired state | [`scheduled-scan-alert-gap.md` daily-cross-repo-checks section](./scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift) - **met since 2026-12-07**: before the wiring landed, no run had ever emitted the record (verified on run [47621084042](https://github.com/kubestellar/console-marketplace/actions/runs/47621084042), 2026-12-06T07:05Z: zero `REGISTRY_DRIFT_SUMMARY:` matches, three bare `parse_*: pinned=N live=N` lines only). SLO 14 (the failure alert for this workflow) is met and unaffected; this row tracks the summary record, the same shape as SLO 15 does for render-smoke |
| 18 | Time from a scheduled workflow stopping running entirely (GitHub 60-day repo-inactivity auto-disable, a `schedule:` block dropped in a refactor, a manual disable in the Actions UI) to a tracked issue | Within two of the workflow's cron periods at most (the liveness limit is period + grace: 60h for dailies, 204h for weeklies) | **Implemented 2026-12-07:** `scripts/startup_failure_patrol.sh` `check-liveness` mode (91-assertion regression suite in `scripts/test_startup_failure_patrol.sh`; the class's tracker, [issue #1169](https://github.com/kubestellar/console-marketplace/issues/1169), closed once both halves landed) compares each of the eight scheduled workflows' newest-run age against its cron period plus grace, so no event-driven layer is needed to see the class (a workflow that stops triggering produces no `workflow_run` event at all, so `workflow-failure-issue.yml`, `workflow-failure-watcher.yml` and the patrol's own `workflow_run` watch are all blind to it); the workflow wiring - the `liveness` job in `startup-failure-patrol.yml`, riding the patrol's daily cron - files/comments the `workflow-failure`-labeled liveness issue from that output | [`scheduled-scan-alert-gap.md` liveness section](./scheduled-scan-alert-gap/detector-classes.md#scheduled-workflow-liveness-never-started-class) - **met since 2026-12-08**: the liveness job's first scheduled run completed green ([run 48018976257](https://github.com/kubestellar/console-marketplace/actions/runs/48018976257), 2026-12-08T08:22:37Z, `all scheduled workflows within cadence`, no late workflow), the tracker's close condition; the manual fallback (the runbook's one-line `check-liveness` invocation) remains the final backstop (if the workflow stops running entirely, both halves go silent together); the sibling repos filed the same class (kubestellar/kubestellar-mcp#1432 landed its staleness leg, kubestellar/homebrew-tap#837 parked) |
| 19 | Whether a `schedule:` block (new or added to an existing workflow) lands with its failure-signal wiring - the monitor watch list, the `WATCHED_SCHED` row, and the runbook enumeration - or lands unwired and silently widens the coverage gap | The gate fails the PR that causes the drift, not after a red or silent window | **Enforced 2026-12-11:** `tests/scheduled-workflow-failure-signal-drift.test.mjs` ([PR #1252](https://github.com/kubestellar/console-marketplace/pull/1252), per the owner ruling on [issue #1200](https://github.com/kubestellar/console-marketplace/issues/1200): "do it, as a warning-only gate first (one release), then enforce") derives the scheduled set from `.github/workflows/*.yml` and checks all three lists in both directions; it landed warning-only 2026-12-09 and the owner approved the enforcement flip 2026-12-11 (`/hive approve` on #1200's window-state record: 13 consecutive green Python Unit Tests main runs carrying the suite, the tree flip-clean, and the tap sibling's identical flip landed as kubestellar/homebrew-tap#946), so `WARNING_ONLY` is `false` and a mismatch is a hard failure on the causing PR's own checks; runs in the existing `node --test` step of Python Unit Tests | [`scheduled-scan-alert-gap.md` drift-gate section](./scheduled-scan-alert-gap/maintenance.md#keeping-the-three-lists-honest-the-drift-gate-issue-1200) - **met since 2026-12-11**: the seven prior instances of the class (#573/#545, #598, #849, #890, #1086, #1116, #1169) were each found only after the fact; the gate's red-first verification (a `schedule:` block injected with no list edits) emitted the four expected warnings in grace mode and failed four tests in enforcement mode, so the detection now fails the causing PR |
| 20 | Time from a workflow run being created but never starting (a stuck `queued` run: no conclusion, no jobs, no events, and it updates the newest-run age so the liveness leg reads it as alive) to a detected state | Same-day at most (the count mode runs on the patrol's daily cron, by hand between runs; 6h threshold) | **Script half landed 2026-12-11:** `scripts/startup_failure_patrol.sh` `stuck-queued-count` mode (issue [#1308](https://github.com/kubestellar/console-marketplace/issues/1308); the s1-s10 section of `scripts/test_startup_failure_patrol.sh`; the port of homebrew-tap #973 and kubestellar-mcp #1552) counts runs still `queued` older than `STUCK_THRESHOLD_HOURS` (default 6h) over a server-side `created=*..<before>` window reading the API's server-computed `total_count`, one `run_count=<N>` line, dead-query fatal. The workflow half - the patrol job's `Check for stuck queued runs` alarm step in `startup-failure-patrol.yml`, deduping onto the stable title through `select-tracker` and exiting 0 on a non-zero count (issue #1471's fix retired the exit-1-by-design contract) - landed with the script half's tracker successor (#1312's folded telemetry variant, 2026-12-12), so the class is now detected on the patrol's daily cron (this repository holds zero stuck runs today, verified 2026-12-11) | [`scheduled-scan-alert-gap.md` stuck-queued section](./scheduled-scan-alert-gap/detector-classes.md#a-run-that-starts-but-never-leaves-queued-stuck-queued-class) - **met since 2026-12-11 (script) and 2026-12-12 (wiring)**: the both-directions drift pins (`tests/stuck-queued-wiring-drift.test.mjs`) hold this row and the runbook paragraph to the wired state in both directions |
| 21 | Time from a registry re-pin whose PR lands as a squash merge (the pinned branch commit never reaches `main`) to a detected state | Same-day at most (the check runs in every validator mode: the fast static job on every PR, plus the nightly scan and any by-hand run) | **Landed 2026-12-13:** the `pinned-ref-reachability` check in `scripts/validate_marketplace_lib/url_safety.py` warns when the registry's shared pin is not an ancestor of the default-branch tip (`git merge-base --is-ancestor`, `origin/<branch>` as the tip when the local branch is absent), wired into static mode beside `check_pinned_content`; `tests/test_url_safety_pinned_ref_reachability.py` pins the three verdicts and both visible-skip arms, and `tests/test_validate_marketplace_main.py`'s wiring arm holds the CLI call. The landed instance is PR [#1333](https://github.com/kubestellar/console-marketplace/pull/1333) (pin `e6a697c` orphaned by the squash merge at 2026-12-12T18:17Z, detected on re-verification 2026-12-13, re-pinned at the landed main commit the same day) | [`scheduled-scan-alert-gap.md` squash-merge-orphan section](./scheduled-scan-alert-gap/detector-classes.md#the-registry-pin-that-names-no-branch-commit-squash-merge-orphan-class) - **met since 2026-12-13**: the check runs in every validator mode and the unit suite holds both directions |
| 22 | Time from a fork PR merging with zero validation (tide merges while the workflows were never approved to start: every `pull_request` run at the head concludes `failure` with zero jobs at the merge timestamp, and the `pull_request`-only workflows have no post-merge net) to a detected state | Same-day at most (the count mode runs on the patrol's daily cron, by hand between runs; 26h window) | **Script half landed 2026-12-13, head comparison added the same day ([#1361](https://github.com/kubestellar/console-marketplace/issues/1361)):** `scripts/startup_failure_patrol.sh` `merged-fork-unvalidated-count` mode (the fold on [#1109](https://github.com/kubestellar/console-marketplace/issues/1109); the port of docs [#7929](https://github.com/kubestellar/docs/issues/7929) and console-kb [#4199](https://github.com/kubestellar/console-kb/issues/4199), with the #1361 head comparison - the docs [#7953](https://github.com/kubestellar/docs/issues/7953) / kb [#4213](https://github.com/kubestellar/console-kb/issues/4213) false-positive fix; the u1-u17 section of `scripts/test_startup_failure_patrol.sh`) counts `pull_request` runs concluded `failure` whose jobs endpoint reports zero jobs AT THE PR'S FINAL HEAD over a three-stage query (candidates page, one jobs `total_count` per candidate, then the per-run PR resolution that compares the run's head to the PR's current head: `commits/<sha>/pulls` first, the `pulls?head=<owner>:<branch>&state=all` fork recovery on an empty answer; a superseded pre-approval head and a closed-unmerged PR do not count, an unresolved resolution still counts), `run_count=<N>` plus `status=clean\|detected` lines, dead-query fatal at the first two stages. The workflow half - a `Check for merges no check ever ran for` alarm step in `startup-failure-patrol.yml`, deduping onto the stable `Workflow failure: merge no check ever ran for` title through `select-tracker` and exiting 0 on a detected window (issue #1471's fix retired the exit-1-by-design contract) - landed 2026-12-15 ([#1380](https://github.com/kubestellar/console-marketplace/issues/1380)'s half 2, the workflow half of the folded #1375), so the patrol's daily cron now detects the class. The landed instances are PR [#1305](https://github.com/kubestellar/console-marketplace/pull/1305) (merged 2026-12-11T19:43:40Z; 13 zero-job failure runs total, 6 at the PR's final head) and PR [#1367](https://github.com/kubestellar/console-marketplace/pull/1367) (merged 2026-12-14T14:26:42Z, the second instance, 49 seconds from `approved` to merge; 6 zero-job failure runs at its final head) - the head-comparing mode read `run_count=12, status=detected` over a 168h window and `run_count=6, status=detected` on the default 26h window at 2026-12-14T22:00Z (the second instance inside the window). The wired step's first live catch: the third instance, PR #1448 (Kanzlemar, merged 2026-12-18T08:28:18Z, 7 zero-job runs at its final head `df23731dfc`, the landed content broken and fixed forward the same day as #1449/PR #1450), counted `run_count=7, status=detected` and filed issue #1469 on the 2026-12-19 patrol - detection within one daily cron of the merge | [`scheduled-scan-alert-gap.md` merged-without-validation section](./scheduled-scan-alert-gap/detector-classes.md#a-merge-no-check-ever-ran-for-merged-without-validation-class) - **met for both halves since 2026-12-15**: the script half is landed and regression-tested, and the alarm step now runs on the patrol's daily cron (the both-directions drift pins, `tests/merged-fork-unvalidated-wiring-drift.test.mjs`, hold this row and the runbook paragraph to the wired state) |
| 23 | Time from a validator category landing (a new check in `scripts/validate_marketplace_lib/`) to its three Auto-QA map rows (categoryLabels/categoryNames/categoryFixes in `marketplace-auto-qa.yml`) landing, so the nightly scan files that category with a category label, a human title and category-specific fix guidance instead of the raw-slug fallback | The rows land in the same change as the check (the drift gate fails the causing PR) | **Landed 2026-12-13 and enforced:** `tests/auto-qa-category-map-drift.test.mjs` (issue [#1352](https://github.com/kubestellar/console-marketplace/issues/1352)) derives the emitted-category set from the validator's own source and checks all three maps in both directions; the workflow half - the eight map rows for `registry-sha256`, `preset-metadata`, `duplication`, `unified-controls`, `workflow-concurrency`, `pinned-content`, `pinned-ref-reachability`, `installability` - landed with `WARNING_ONLY` flipped to `false` in the same change, so all 22 emitted categories map and a future mismatch fails the causing PR | [`auto-qa-pipeline-failure.md` category maps section](./auto-qa-pipeline-failure.md#the-category-maps-and-the-raw-slug-fallback) - **met since 2026-12-13**: the guard is landed and enforcing, and the map rows it was filed over landed in the same change |
| 24 | Whether a completed `actionlint.yml` / `shellcheck.yml` run (the two repo-local lint jobs) left a bounded, machine-readable record of what it linted (input file count) and its verdict (notably: `shellcheck.yml`'s `continue-on-error` advisory gate means a red scan reads green at the run level, so the record line is that failure's only grep-able observable) | Every run's step log contains the `LINT_SUMMARY:` line and its Summary tab shows the table | **Landed 2026-12-15:** `scripts/lint_summary.py` (issue [#1376](https://github.com/kubestellar/console-marketplace/issues/1376); the port of the homebrew-tap sibling's `actionlint_summary.sh` into this repo's Python summary family) emits the record and the table, unit-tested in `tests/test_lint_summary.py` at the 100% gate and pinned by `tests/lint-summary-drift.test.mjs`; the `Lint observability summary` step (`if: always()`, feeding `steps.lint.outcome`) is wired into both `actionlint.yml` and `shellcheck.yml`, and both workflows' `paths:` filters name the script and its `step_summary_io.py` import (the `check_workflow_paths.py` gate) | [`lint-workflows-ci-summary-gap.md`](./lint-workflows-ci-summary-gap.md) - **met since 2026-12-15**: every run of either workflow emits the record (the pre-wiring runs 49349401057/49366196190, 2026-12-14, were the last with zero structured lines) |
| 25 | Whether a completed `codeql.yml` / `scorecard.yml` / `stale.yml` run left a bounded, machine-readable record of its verdict (notably: `stale.yml` delegates to `kubestellar/infra`'s `reusable-stale.yml`, whose `actions/stale` step is `continue-on-error: true`, so a failed stale sweep concludes with a GREEN run and the SLO 6 alert arm - which fires only on `conclusion == 'failure'` - cannot see it; the record's `status` leg is that failure's only grep-able observable) | Every run's step log contains the `SCAN_SUMMARY:` line and its Summary tab shows the table | **Landed 2026-12-16:** `scripts/scan_summary.py` (issue [#1391](https://github.com/kubestellar/console-marketplace/issues/1391); the Python-family port of the homebrew-tap sibling's `scan_summary.sh`) emits the record and the table, unit-tested in [`tests/test_scan_summary.py`](../tests/test_scan_summary.py) at the 100% gate; each of the three workflows carries an `Emit CI-observability summary` job (`if: always()`, feeding `needs.<job>.result`, so the record can never disagree with the job conclusion - PRs [#1392](https://github.com/kubestellar/console-marketplace/pull/1392) and [#1393](https://github.com/kubestellar/console-marketplace/pull/1393)), and the codeql arm's `language_count` is derived at run time from `codeql.yml`'s own matrix (never a pasted constant) | [`scan-workflows-ci-summary-gap.md`](./scan-workflows-ci-summary-gap.md) - **met since 2026-12-16**: every scheduled, push and dispatch run of the three workflows emits the record (verified on main runs 49835736091 and 49835736912, 2026-12-16T15:40Z); the pre-wiring runs 49721711328 / 49721711626 / 49680483995, 2026-12-16, were the last with zero structured lines |
| 26 | Time from a `help-wanted` registry entry's `issueUrl` target closing (so every "Contribute" button the console Marketplace UI renders for that entry - `MarketplaceCard.tsx:171`/`MarketplaceRow.tsx:78` open `item.issueUrl` directly - dead-ends at a completed tracker) to the class being detected | Same-day at most (the funnel job rides the patrol's daily 08:13 UTC cron; 24h worst case between runs, plus the by-hand backstop between runs) | **Wired 2026-12-11:** the `funnel` job in `startup-failure-patrol.yml` (issue [#1287](https://github.com/kubestellar/console-marketplace/issues/1287)'s workflow half, commit `25e2c3c`; the script half, `check-issue-urls`, landed 2026-12-08 under [#1202](https://github.com/kubestellar/console-marketplace/issues/1202)) selects the `help-wanted` entries from `registry.json`, queries each entry's `issueUrl` target state, files/comments on the `Marketplace Contribute funnel: stale tracker links` tracker through the tested `select-tracker` mode on a stale window, and emits the `FUNNEL_SUMMARY` record (`if: always()`) on every exit path; the mode exits 1 only on an unparsable registry, an off-shape `issueUrl` or a dead query, so a dead check never reports a false all-clear | [`scheduled-scan-alert-gap.md` Contribute-funnel section](./scheduled-scan-alert-gap/detector-classes.md#marketplace-contribute-funnel-stale-tracker-links-help-wanted-class) - **met since 2026-12-11**: the class was twice hand-fixed before the detector existed (#1121: 30 entries; #1194: four entries repointed), the 2026-12-12 graduation closed the ruled-stub window (#1332), and the job went incident-live on 2026-12-16 (the #1382 split regression redden its first post-split run, issue #1396, fixed 11:06Z the same day); the runbook's one-line manual invocation remains the between-runs backstop |
| 27 | Whether a completed `card-test-coverage-check.yml` run left a bounded, machine-readable record of what it measured (changed card-component count, gap count) - notably: the gate is informational-only (the script always exits 0, gaps never block), so a run whose diff added untested card components concludes green and the record's `gap_count` leg is that gap's only grep-able observable | Every run's `Detect untested card components` step log contains the `CARD_TEST_COVERAGE_SUMMARY:` line | **Wired 2026-09-06:** `scripts/check-card-test-coverage.sh` (PR [#600](https://github.com/kubestellar/console-marketplace/pull/600), the repo's second summary record after `MARKETPLACE_QUALITY_SUMMARY`) emits the record on every run; the workflow's existing step runs the script and echoes its stdout, so no separate summary step exists or is needed; the record's shape and its exit-code-polarity arm (`exit_code:0` even on a run with gaps) are unit-tested in `tests/scripts/test_check_card_test_coverage{,_branches}.py` | [`card-test-coverage-ci-summary-gap.md`](./card-test-coverage-ci-summary-gap.md) - **met since 2026-09-06** (indexed 2026-12-17, issue [#1419](https://github.com/kubestellar/console-marketplace/issues/1419)): the record predates its SLO row by three months with no runbook, README row or drift pin naming it - the newest verified live run at indexing is [49147756542](https://github.com/kubestellar/console-marketplace/actions/runs/49147756542) (2026-12-13); the drift suite `tests/card-test-coverage-summary-drift.test.mjs` holds the script, runbook, this row, the README row, the workflow invocation and the auto-qa runbook's record enumeration together in both directions |
| 28 | Whether a completed `marketplace-quality.yml` run left a bounded, machine-readable record of what it checked (mode, pass/error/warning counts, duration, aggregated exit code) - notably: the record is the repo's FIRST summary record (PR [#612](https://github.com/kubestellar/console-marketplace/pull/612), 2026-09-08, the pattern every sibling cites) and the only one that reports whether the validator ITSELF completed rather than what the run found, with its stderr leg surfaced on the nightly `marketplace-auto-qa.yml` path since issue [#1496](https://github.com/kubestellar/console-marketplace/issues/1496) (the `--json` run redirects stderr into `/tmp/scan-log.txt`, which the scan step now echoes into the step log) | Every PR-gated run's `Run static checks` / `Run cross-repo quality checks` step logs contain the `MARKETPLACE_QUALITY_SUMMARY:` line | **Wired 2026-09-08:** `scripts/validate_marketplace_lib/results.py`'s `Results.summary_line()` (PR [#612](https://github.com/kubestellar/console-marketplace/pull/612), closing issue #611; the `--json` stderr leg PR [#595](https://github.com/kubestellar/console-marketplace/pull/595), 2026-09-11) builds the record and `scripts/validate_marketplace.py`'s CLI prints it exactly once per run in both output modes (the #1132 single-record contract, pinned by `tests/test_validate_marketplace_main.py`'s `TestSingleSummaryRecordPerRun`); both `marketplace-quality.yml` jobs invoke the CLI without `--json`, so the record lands on stdout in their step logs | [`marketplace-quality-ci-summary-gap.md`](./marketplace-quality-ci-summary-gap.md) - **met since 2026-09-08** on the PR-gated path (indexed 2026-12-17, issue [#1425](https://github.com/kubestellar/console-marketplace/issues/1425)): the record predates its SLO row by four months with no runbook, README row or drift pin naming it, while every sibling record (SLOs 7, 8, 9, 15, 16, 17, 24, 25, 27) was indexed on at least this table and the README table - the newest verified live runs at indexing are [49930965864](https://github.com/kubestellar/console-marketplace/actions/runs/49930965864) (2026-12-16T23:23Z, both jobs greppable); the nightly auto-qa path is met since 2026-12-23, issue [#1496](https://github.com/kubestellar/console-marketplace/issues/1496) landed the one-step fix (the pre-landing evidence: run [49990474998](https://github.com/kubestellar/console-marketplace/actions/runs/49990474998), 2026-12-17T06:16Z, zero record matches, the `--json` invocation redirected the stderr leg into a file the workflow never surfaced; the runbook's nightly-path section carried the exact replacement that landed); the drift suite `tests/marketplace-quality-summary-drift.test.mjs` holds the script, runbook, this row, the README row, both PR-gated workflow invocations and the auto-qa runbook's record enumeration together in both directions |
| 29 | Whether a completed `workflow-failure-issue.yml` ("Open Issue on Workflow Failure") or `workflow-failure-watcher.yml` ("Workflow Failure Watcher") run left a bounded, machine-readable record of what it did (the alert layer behind SLOs 5, 6, 10, 11, 13 and 14; notably: of the monitor's last 100 runs, 55 concluded `skipped` and produce zero log lines at all, so "the monitor saw a green run and correctly did nothing" and "the monitor's gate broke" are indistinguishable from the Actions tab, and the pair's filing actions are readable only from free text) | Every completed monitor run's step log contains the `MONITOR_SUMMARY:` line, and every FIRING watcher run's does (the watcher's green-source runs skip the whole `watch` job - its gate is the monitor concluding `failure`/`startup_failure` - so the pair's green-source observable is the monitor's own close-on-recovery record, not the watcher's) | **Fully landed** (script half 2026-12-17, issue [#1428](https://github.com/kubestellar/console-marketplace/issues/1428); workflow half 2026-12-18, the folded ask on [#1457](https://github.com/kubestellar/console-marketplace/issues/1457)): `scripts/monitor_summary.py` emits the record and the table (fixed keys `job`/`status`/`action`/`watched_count`/`overall_status`; the action vocabulary is the closed set `file`/`comment`/`close`/`none`/`unknown`, absent mapping to `unknown`, never `none`; `watched_count` derived at run time from each workflow's own `workflows:` watch list, never a pasted constant), unit-tested in [`tests/test_monitor_summary.py`](../tests/test_monitor_summary.py) at the 100% gate and pinned by `tests/monitor-summary-drift.test.mjs`; the workflow half landed 2026-12-18 (the folded ask on issue #1457): `workflow-failure-issue.yml`'s `if: always()` `summary` job reads `needs.<job>.result` and the `open-issue` job's `exists` output, and `workflow-failure-watcher.yml`'s `if: always()` summary step reads the filing step's outcome, so every completed monitor run - including the skipped checked-nothing class - emits the record, while the watcher's record covers its firing class (the `watch` job gates on the monitor concluding `failure`/`startup_failure`, so a green-source watcher run skips the whole job - the monitor's own close-on-recovery arm is that class's observable) | [`monitor-ci-summary-gap.md`](./monitor-ci-summary-gap.md) - **met since 2026-12-18** (script half indexed on filing, issue #1428; workflow half landed via the folded ask on issue #1457): the pre-record runs 49752723586 / 49880723549 / 47733124144 (filing, filing, comment) were the verified zero-record evidence; the runbook's Current Status and the drift suite's wiring pins hold the wired state in both directions; the action leg's `close` word conflates a real close with the nothing-to-close success branch (measured 2026-12-27: one real close in fifteen `close` records; five tracker closes since the 2026-12-18 wiring), recorded in `monitor-ci-summary-gap.md`'s Current Status with the workflow-file change that would split them |
| 30 | Time from an event-triggered reusable-caller workflow (add-help-wanted, ai-fix, assignment-helper, copilot-dco, feedback, greetings or label-helper: `issues`/`issue_comment`/`pull_request` events, job bodies delegated to `kubestellar/infra` reusables at a pinned SHA) concluding `startup_failure` to a detected state | Same-day at most (the count mode runs on the patrol's daily cron, by hand between runs; 26h window) | **Both halves landed 2026-12-17:** `scripts/startup_failure_patrol.sh` `event-caller-failure-count` mode (the fold on [#1426](https://github.com/kubestellar/console-marketplace/issues/1426); the org-wide class filed as console-kb #4311 / console #26039 / kubestellar-mcp #1712 / homebrew-tap #1108; the port of the merged mcp #1714 / kb #4312 / console #26050 siblings) counts the window's `startup_failure` runs whose workflow name is in the script's `EVENT_CALLER_WATCH_TABLE` over a both-ends-bounded server-side `created=<since>..<until>` window with the name filter riding the `--jq` projection, one `run_count=<N>` line plus one `status=clean\|detected` line, dead-query and page-cap-exhausted walks fatal (the #1248/#1515 contract), pinned in both directions by `tests/event-caller-watch-table-drift.test.mjs`. The workflow half - the patrol job's `Check for event-caller startup failures` alarm step in `startup-failure-patrol.yml`, deduping onto the stable title through `select-tracker` and exiting 0 on a detected window (issue #1471's fix retired the exit-1-by-design contract), with the `event_caller_status`/`event_caller_run_count`/`event_caller_action` record legs bound by the summary step - landed in the same change, so the class is detected on the patrol's daily cron (the five pure event callers held zero `startup_failure` runs ever at the landing, verified 2026-12-17, and the two dual-trigger members - greetings, whose `issues`-event runs ARE the class's recorded instance (five runs, 28.6 hours undetected, issue #355), and ai-fix - joined the table with the mcp #1715 class-boundary correction: the burst projection's event-scoped select covers their `pull_request_target` runs only) | [`scheduled-scan-alert-gap.md` event-caller section](./scheduled-scan-alert-gap/detector-classes.md#an-event-triggered-workflow-failing-at-startup-event-caller-class) - **met since 2026-12-17 (both halves)**: the both-directions drift pins (`tests/event-caller-wiring-drift.test.mjs`) hold this row and the runbook paragraph to the wired state in both directions |
| 31 | Whether the nightly scan's filing arm (`Create issues for findings` in `marketplace-auto-qa.yml`) left a bounded, machine-readable record of what it did (issues created/updated, duplicates skipped, ruled stubs suppressed, findings dropped past `MAX_ISSUES_PER_RUN`, Copilot assignments that failed) | Every completed filing run's step log contains the `AUTO_QA_FILING_SUMMARY:` line | **Script half landed** (the re-file of the telemetry fold stranded on the dedupe checklist, issue [#1542](https://github.com/kubestellar/console-marketplace/issues/1542)): `scripts/auto_qa_filing_summary.py` emits the single-line record (fixed keys only; every count leg is an integer or the literal `unknown`, never a fabricated zero) and is unit-tested at 100% line and branch coverage in `tests/test_auto_qa_filing_summary.py`, pinned in both directions by `tests/auto-qa-filing-summary-drift.test.mjs`. **Workflow half not met**: no executed line of `marketplace-auto-qa.yml` invokes the script yet (the invoking step needs a workflows-permission lane; the exact replacement text sits in the runbook's pending paragraph), so no live run emits the record - verified on run 52067528815 (2026-12-27: 3 issues created, 1 finding dropped past the cap, 3 assignment 403s, all free text) | [`auto-qa-pipeline-failure.md` filing-arm section](./auto-qa-pipeline-failure.md#the-filing-arm-record-auto_qa_filing_summary) - **not met (workflow half)**: the drift suite's side-3 arm holds the pending state and flips with the landing |
| 32 | Time from a workflow run whose jobs finished but whose run-level record never closed (a stuck `in_progress` run: no conclusion, no completed event, and it updates the newest-run age so the liveness leg reads it as alive - while the jobs behind it completed, so on a PR-gating workflow a green-jobs check silently blocks the merge as pending forever) to a detected state | Same-day at most (the count mode runs on the patrol's daily cron; by hand between runs; 6h threshold) | **Both halves landed:** `scripts/startup_failure_patrol.sh` `stuck-inprogress-count` mode (issue [#1544](https://github.com/kubestellar/console-marketplace/issues/1544); the si1-si9 section of `scripts/patrol-suite/stuck-inprogress-count.test.sh`; the sibling of the stuck-queued detector #1308, filed over the class console's Label Helper run 30165202220 proved real while console's own status-filter-less patrol stayed green, console #26612) counts runs still `in_progress` older than `STUCK_INPROGRESS_THRESHOLD_HOURS` (default 6h) over a server-side `created=*..<before>` window reading the API's server-computed `total_count`, one `run_count=<N>` line plus one `status=clean\|detected` line, dead-query fatal; the patrol's `Check for stuck in_progress runs` step invokes the mode on every scheduled run, files or comments on the deduplicated stable-title tracker on a detected window, exits 0 with the record legs carrying it (the #1471 contract), and the `Write patrol outcome record` step binds the `STUCK_INPROGRESS_STATUS`/`STUCK_INPROGRESS_RUN_COUNT`/`STUCK_INPROGRESS_ACTION` legs with the #1317/#1335/#1400 polarity | [`scheduled-scan-alert-gap.md` stuck-inprogress section](./scheduled-scan-alert-gap/detector-classes.md#a-run-whose-jobs-finished-but-which-never-left-in_progress-stuck-inprogress-class) - **met (same-day at most, wired)**: the both-directions drift pins (`tests/stuck-inprogress-wiring-drift.test.mjs`) hold this row and the runbook paragraph to the wired state in both directions, so the coverage claim cannot silently disappear once the step lands nor the caveat stay after it does |
| 33 | Time from a green `console-render-smoke.yml` run whose first-attempt test failure Playwright's CI retry erased (recorded only in the `RENDER_SMOKE_SUMMARY` record's `tests_flaky` leg, which no alert reads: the run stays green so SLO 13's watch - which fires only on `conclusion == 'failure'` - can never see it, and a one-run flake is indistinguishable from a deterministic defect wearing green) to a detected state | Same-day at most (the count mode runs on the patrol's daily cron; by hand between runs) | **Script half landed:** `scripts/startup_failure_patrol.sh` `flaky-render-smoke-count` mode counts the consecutive flaky-bearing completed runs of `console-render-smoke.yml` from the newest back over a `FLAKY_RUNS_TO_READ` (default 26, the measured live streak) bounded walk - each run's job log read for its one `RENDER_SMOKE_SUMMARY` line, a record-less or `tests_flaky: 0` run ending the streak honestly (absent evidence is neither flaky nor clean), a failed run-list, job or log query fatal (exit 1) so a dead walk never reads as a clean streak; the fr1-fr15 section of `scripts/patrol-suite/flaky-render-smoke-count.test.sh` (fr13-fr15: the zero-job run breaks the streak instead of exiting 1 as an unparsable job id - the cancelled PR-leg / zero-job shapes the conclusion-less `status=completed` walk meets - and a `FLAKY_RUNS_TO_READ` above the endpoint's 100 `per_page` ceiling is refused rather than silently clamped) - the recorded instance is the dashboard "nodes-overview" render test's React-error-#311 streak: 26 consecutive green runs each `tests_flaky: 1` from 2026-12-23 through 2026-12-29, the root cause a console-side Rules-of-Hooks race in the pinned build's `node_status` unified-card path that this repository can only detect. **Workflow half not met**: no executed line of `startup-failure-patrol.yml` invokes the mode yet (the `Check for masked-flaky green runs` step needs a workflows-permission lane; the step text sits in the runbook section's pending paragraph), so no live patrol run emits the `FLAKY_RENDER_SMOKE_*` record legs | [`scheduled-scan-alert-gap.md` masked-flaky section](./scheduled-scan-alert-gap/detector-classes.md#a-green-run-whose-first-attempt-failure-the-retry-erased-masked-flaky-class) - **not met (workflow half)**: the drift suite's unwired arm holds the pending state and flips with the landing |

## SLO Status Notes

This document intentionally states the current gaps rather than describing an
aspirational, already-healthy state:

- **SLO 2** is now met. [Issue #560](https://github.com/kubestellar/console-marketplace/issues/560)
  tracked — and is now closed for — the earlier, narrower gap of the *documented
  recommendation* itself defaulting to `required_status_checks: null`; it never tracked
  whether that corrected recommendation had actually been applied to the live settings
  on `main`. [Issue #866](https://github.com/kubestellar/console-marketplace/issues/866)
  was filed to replace #560 as that tracker, but was itself auto-closed by its own
  doc-currency fix PR (#867) using a `Fixes #866` closing keyword — before the live
  setting was ever applied or verified. [Issue #932](https://github.com/kubestellar/console-marketplace/issues/932)
  was filed to replace #866, and its companion doc PR (#933) deliberately avoided any
  closing keyword — but #932 was still closed when an unrelated PR (#934) merged,
  because #934 had been manually linked to #932 via GitHub's "Development" sidebar
  panel (confirmed via `closingIssuesReferences` on #934, whose body/commit text used
  only `Refs #932`, no closing verb). [Issue #935](https://github.com/kubestellar/console-marketplace/issues/935)
  replaced #932 as tracker and was closed directly (not via a linked PR) by a repo
  maintainer who applied the live setting and verified it with
  `gh api repos/kubestellar/console-marketplace/branches/main/protection`, posting the
  confirmation and `/fixed` on the issue. **Note:** required pull-request reviews were
  deliberately left out of the live policy (unlike the original
  `branch-protection-policy.json`'s `required_approving_review_count: 1`) because the
  hive bot merges its own PRs with 0 approvals and has no admin access — enabling that
  setting would have stalled the hive. See
  [`branch-protection-policy.md`](../.github/branch-protection-policy.md) for the
  reconciled policy. Re-verify by re-reading the live branch protection settings on
  `main` directly if this is ever in doubt — don't rely solely on this note staying
  current (see #560/#866/#932's history above for why).
- **SLO 3** is met: the `Alert on scan pipeline failure` step landed in
  `.github/workflows/marketplace-auto-qa.yml` in
  [PR #755](https://github.com/kubestellar/console-marketplace/pull/755), closing
  [issue #545](https://github.com/kubestellar/console-marketplace/issues/545). It runs
  `if: always() && steps.scan.outcome == 'failure'` and files/updates an
  `auto-qa:pipeline-failure`-labeled issue whenever the scan step fails — see the
  [Current Status](./auto-qa-pipeline-failure.md#current-status) note in the
  pipeline-failure runbook. Not yet observed firing on a real failure.
- **SLO 5** and **SLO 6** are now met: `.github/workflows/workflow-failure-issue.yml`
  (merged in [PR #758](https://github.com/kubestellar/console-marketplace/pull/758),
  closing [issue #573](https://github.com/kubestellar/console-marketplace/issues/573)
  and [issue #607](https://github.com/kubestellar/console-marketplace/issues/607))
  subscribes to `workflow_run` `completed` events for `JSON Fuzzing`,
  `CodeQL Analysis`, `OpenSSF Scorecard`, and `Stale Issues`, and files or updates a
  `workflow-failure`-labeled issue on any `schedule`/`workflow_dispatch` failure.
  `fuzz.yml` also no longer masks real Atheris-detected crashes with `|| true` — see
  [`scheduled-scan-alert-gap.md`](./scheduled-scan-alert-gap/README.md) for the mechanism
  detail. Neither has yet been observed firing on a genuine failure in production, so
  re-verify against the workflow file (not just this note) before relying on it for an
  active incident. `scorecard.yml`'s GCR-billing-gate outage (documented in the
  runbook's [Current Status](./scheduled-scan-alert-gap/runbook.md#current-status)) is a
  separate problem that this alert mechanism only makes *visible*, not fixed —
  as of 2026-09-26 both the `push`-triggered runs and the weekly
  `schedule`-triggered leg (run 35567533814, 2026-09-21T06:13:34Z) have
  reconfirmed recovery; see the runbook's dated update for the outage's full
  closure.
- **SLO 7** and **SLO 8** are now met: the ready-to-apply diffs were applied
  directly to `.github/workflows/fuzz.yml` and `.github/workflows/validate-json.yml`
  in commit `378cfdf` ("wire step-summary into fuzz.yml and validate-json.yml"),
  landed by a differently-scoped automation run that carries the `workflows`
  GitHub App permission — not by telemetry. See
  [`fuzz-yml-ci-summary-gap.md`](./fuzz-yml-ci-summary-gap.md) and
  [`validate-json-ci-summary-gap.md`](./validate-json-ci-summary-gap.md) for the
  applied diffs, and [issue #597](https://github.com/kubestellar/console-marketplace/issues/597) /
  [issue #621](https://github.com/kubestellar/console-marketplace/issues/621), both closed.
- **SLO 9** is met on all four arms. Its Python half was met first: a merged
  `conftest.py` hook (closing
  [issue #636](https://github.com/kubestellar/console-marketplace/issues/636))
  writes a structured summary for every `python-unit-tests.yml` run with no
  workflow-file edit required. Its TypeScript half was the same class of gap as
  SLO 7/8 and is now closed the same way: the ready-to-apply diff was applied to
  `.github/workflows/ts-unit-tests.yml` in commit `cd698b0` ("add CI summary to
  ts-unit-tests.yml"). Its node half landed 2026-12-23 (issue
  [#1495](https://github.com/kubestellar/console-marketplace/issues/1495):
  the `if: always()` summary step reading `steps.node-tests.outcome` and the
  tee'd TAP log) and its shell half landed wired 2026-12-22 (issue
  [#1487](https://github.com/kubestellar/console-marketplace/issues/1487):
  the three suite runners emit `SHELL_UNIT_TESTS_SUMMARY` from their own
  tails, the `conftest.py` shape, no workflow edit). See
  [`python-ts-unit-tests-ci-summary-gap.md`](./python-ts-unit-tests-ci-summary-gap.md)
  for all four arms' applied diffs and wiring records.

- **SLO 10** is now met: `workflow-failure-issue.yml`'s `workflows:` watch list
  includes `Python Unit Tests` and `TypeScript Unit Tests`, and its `if:` guard
  allows failed `push` runs when `head_branch == 'main'` (in addition to
  `schedule`/`workflow_dispatch`), merged in
  [PR #892](https://github.com/kubestellar/console-marketplace/pull/892), closing
  [issue #890](https://github.com/kubestellar/console-marketplace/issues/890). The
  gap was originally confirmed by a real undetected incident — commit `27b7773`
  breaking `Python Unit Tests` on a `main` push for ~2h40m on 2026-10-03, caught
  only by manual follow-up in
  [issue #884](https://github.com/kubestellar/console-marketplace/issues/884) —
  see [`main-push-ci-failure-gap.md`](./main-push-ci-failure-gap.md) for the
  mechanism detail and manual-fallback detection command.

- **SLO 12** is met as of 2026-12-06 by the scheduled Actions-API patrol
  ([`startup-failure-patrol.yml`](../.github/workflows/startup-failure-patrol.yml)),
  the detector the revisit criterion below named. "Met" means the mechanism is
  live on `main` (PR #1111, merge `0e35420`, 2026-12-06T21:23:14Z): the patrol
  had zero runs at that date's end, so its earliest possible window edge was
  ~2026-12-06 06:13Z and no earlier burst day was patrol-covered (Dec-4/5 were
  manual-audit findings, #1087/#1125/#1140). The first scheduled run fired
  2026-12-07T08:25:40Z (run
  [47780244436](https://github.com/kubestellar/console-marketplace/actions/runs/47780244436),
  `success`, ~12 minutes past its 08:13 cron slot) and completed green with a
  non-empty window: it auto-filed the patrol's first issue,
  [#1171](https://github.com/kubestellar/console-marketplace/issues/1171), with
  75 in-window runs, so "met" is now backed by an observed firing, not just a
  live mechanism (the first-firing evidence is recorded in issue #1172; that
  issue was collateral-closed thirteen times on 2026-12-07 by a relay-rewritten
  closing keyword and the sweeps that re-fired it, so the running count record
  rotated to the re-filed tracker
  [#1238](https://github.com/kubestellar/console-marketplace/issues/1238),
  filed under the patrol's exact dedup title so its next run comments there
  (the second re-filing, #1192, was itself closed twenty-eight times on
  2026-12-08 - the war, then the Development-link close and the post-freeze
  flap - so the record rotated a third time);
  its first re-filing, #1185, was itself collateral-closed three times within
  17 minutes on 2026-12-08 - the same relay-rewrite vector on PR #1190, then
  the closed-by-merged-pr sweep twice over `lifecycle/frozen` - so the record
  rotated on). The patrol's resolution and observability legs landed
  2026-12-09 (the port of console-kb's specs 8/9, from the #1238 folded
  finding): the clean-window comment step delivers the tracker close
  condition's second half (a patrol window reporting a clean pass, which no
  step delivered while every post-list step was gated on a non-zero window),
  every run leaves a `STARTUP_FAILURE_PATROL_SUMMARY` record, and the
  audit-tracker-closes step re-derives the tracker's close contract post-hoc
  (see [Closing the loop](./scheduled-scan-alert-gap/incident-class.md#closing-the-loop-the-trackers-close-condition));
  since issue
  [#1365](https://github.com/kubestellar/console-marketplace/issues/1365)
  the audit's own record separates the settled war debt (the committed
  two-violation baseline, #1171/#1185) from a fresh breach (a new
  uncontracted close reads error-level `breach > 0`), so the close
  contract's observer can actually signal the event it exists to catch.
  The
  three dates in row 12 were originally written as
  2026-12-05, the sibling tap repository's landing date for the same patrol
  shape (homebrew-tap #835); this repository's patrol landed a day later and
  the dates are corrected to match the merge (issue #1155). The paragraph that follows
  records why the gap was first left open and when that judgement was reversed:
  the burst recurred on 2026-12-05 at the same 100% rate (48 of 48 runs through
  the 22:34Z event, issues #1110 and
  [#1125](https://github.com/kubestellar/console-marketplace/issues/1125)),
  crossing the revisit criterion, so the patrol landed rather than staying a
  proposal. The 2026-12-04 burst (all 28 `pull_request_target` runs in this
  repository across 04:12:39-09:56:23Z, evidence in the
  [incident-class section](./scheduled-scan-alert-gap/incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows))
  hit sibling repositories in the same window, including self-contained workflows that
  call no reusable workflow, while the affected files here were byte-identical to
  their last-known-good versions: the external, cross-repo class. Alerting on every
  such burst would page on an upstream condition this repository cannot act on
  beyond the runbook's response steps, and the alert edit itself lives under
  `.github/workflows/` (needs the `workflows` permission to land). Duration does not
  change the classification: the condition ran the full day org-wide (49 of 49 runs
  here, 100%
  failure rate in every checked sibling) and, after a second consecutive 100% day
  (2026-12-05, 54 of 54 runs - the corrected count record is
  [issue #1125](https://github.com/kubestellar/console-marketplace/issues/1125),
  closed by [issue #1140](https://github.com/kubestellar/console-marketplace/issues/1140))
  and a third (2026-12-06, closed at 63 of 63 runs - the 22-of-22 through the
  09:11Z verification triple was a same-day snapshot, and the "90 of 90" this
  row carried until 2026-12-08 double-counted the 27 Dec-7 runs through
  06:16:17Z that the fourth-day figures below count in Dec-7's own day; the
  three-day record is
  [issue #1140](https://github.com/kubestellar/console-marketplace/issues/1140)),
  and a fourth (2026-12-07, 57 of 57 runs through the 23:14:22Z event at the
  23:50Z verification, the day still producing no successes; the first
  patrol-detected day - issue
  [#1171](https://github.com/kubestellar/console-marketplace/issues/1171),
  whose running count record continues on the re-filed tracker
  [#1238](https://github.com/kubestellar/console-marketplace/issues/1238)
  after thirteen collateral closes of #1171, three more of its first
  re-filing #1185, and twenty-eight of the second re-filing #1192),
  and a fifth day is running as of the ~15:0xZ fifth-pass verification on
  2026-12-08
  (64 of 64 runs through the 14:43:00Z event, the day still producing
  events; the runbook's Dec-8 continuation section carries the snapshot,
  and the tracker took its fourth collateral close that morning on the
  #1193 merge's `hive-close-on-merge` marker before the 04:55Z reopen,
  while the fifth day's own record PR survived a supersession misfire -
  closed unmerged on the wrong tracker number at ~06:0xZ, re-landed
  byte-identical as PR #1204 and merged 07:00:24Z, with the misfire
  recorded as issue #1205 - then a fifth collateral close on the
  #1207 merge at 09:04:17Z through a relay-appended closing keyword, the
  first in the chain the registry liveness test caught: it failed the
  push-to-main unit-test run one second after the merge, the monitor
  auto-filed issue #1208, and the reopen at 09:23:17Z followed the
  main-push runbook's triage steps, with two further sweep closes and
  reopens inside the following half hour - and then an afternoon
  close/reopen war, the likely-done sweep closing the tracker twenty more
  times 09:57Z-15:02Z (24 closes on the day against 24 reopens) while the
  liveness guard reddened four more push-to-main runs, the monitor
  auto-filing issue #1224 for the 12:28Z red; the war and its deadlock are
  diagnosed in issue #1225, and the tracker was open again at the
  fifth-pass verification, reopened 15:04:15Z - then a fifth
  collateral-close vector closed it on a keyword-free merge (PR #1231's
  Development-side link, prow closing at 16:51:18Z three seconds after
  the 16:51:15Z merge; no closing keyword in the PR body, its commits,
  or the merge commit, `lifecycle/frozen` notwithstanding) and the flap
  re-fired past the freeze to 28 closes against 27 reopens on the day by
  17:42Z, reddening the 16:51Z push run 48111095463 on the liveness arm;
  the fifth vector and the flap are recorded in the runbook's Dec-8
  continuation section and the rotation deliverable is issue #1233; the
  day closed the day's count at 71 of 71 in-class runs through the
  16:06:13Z event at the ~17:40Z verification, the sixth consecutive
  100% day),
  still cleared with no repository change
  here — **until 2026-12-09T15:38Z, when the owner applied repository Actions
  policy 28093 re-allowing `pull_request_target` for this repo's PR-automation
  workflows, ending the six-day, 362-run outage** (the last in-class
  `startup_failure` run landed 11:29:16Z; every `pull_request_target` run
  since the fix is green or condition-skipped; the burst tracker #1238 was
  closed by the owner at 15:40:07Z, the chain's first legitimate close; the
  runbook's 2026-12-09 end section carries the full record and the
  expected-fresh-filing note for the next patrol slots). The revisit criterion is now explicit in the runbook's response section: a
  burst day on which 100% of this repository's `pull_request_target` runs fail
  crosses "materially delays PR processing" and the next such day warrants a
  detection-proposal issue — and any such proposal must be a scheduled Actions-API
  patrol, not a `workflow_run` arm, which
  [kubestellar/console-kb#3980](https://github.com/kubestellar/console-kb/issues/3980)
  proved cannot fire (GitHub never starts a `workflow_run`-triggered run for a
  source run that failed at startup).

- **SLO 13 and SLO 14** are met as of 2026-12-04, when the two-line watch-list
  addition landed from the workflows-permission lane. Until then the two workflows
  had no detection of any kind: they postdate the last watch-list expansion
  (#850, 2026-09-29; #892, 2026-10-04), and the "Reviewing These SLOs" rule below
  ("a new scheduled workflow is added that can affect content reaching users") was
  not applied when either landed (#974 on 2026-10-15, #1000 on 2026-10-19). SLO 13
  has a real missed-detection window on the books from that period:
  `console-render-smoke.yml` was red on `main` for 24 hours on 2026-10-19/20 with
  zero alerts (runs [39235675266](https://github.com/kubestellar/console-marketplace/actions/runs/39235675266)
  and [39402141800](https://github.com/kubestellar/console-marketplace/actions/runs/39402141800),
  root cause [#1001](https://github.com/kubestellar/console-marketplace/issues/1001),
  detected 55 minutes in only because an agent happened to be auditing the Actions
  tab). The gap's record is [issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086),
  which was collateral-closed by a closing-reference created for the docs-half PR
  [#1088](https://github.com/kubestellar/console-marketplace/pull/1088) while this
  half was pending; the manual detection commands in the
  [daily-cross-repo-checks section](./scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift)
  remain useful for spot-checks outside the alert's trigger arms.

- **SLO 18**'s workflow wiring has landed (2026-12-07): the `liveness` job in
  `startup-failure-patrol.yml` runs the patrol script's `check-liveness` mode
  on
  the patrol's daily cron and files/comments the `workflow-failure`-labeled
  liveness issue, so the never-started class now has an automated detector.
  The class's tracker,
  [#1169](https://github.com/kubestellar/console-marketplace/issues/1169),
  closed once both halves landed. The close condition - the job's first
  scheduled run completing green - was met 2026-12-08T08:22Z
  ([run 48018976257](https://github.com/kubestellar/console-marketplace/actions/runs/48018976257):
  `all scheduled workflows within cadence`, `late_count=0`, the empty-window
  clean-run contract), recorded in the runbook's liveness section.
  The class is invisible to every event-driven layer by construction - a
  scheduled workflow that stops triggering produces no `workflow_run` event at
  all - which is why this row exists separately from rows 5-14 (those cover a
  workflow that *runs and fails*; this one covers a workflow that *never runs*).
  The manual fallback (the runbook's one-line invocation) remains documented as
  the final backstop: the patrol's own watch-table row is the belt to the
  liveness job's braces, and a workflow that stops running entirely silences
  both halves together.

- **SLO 19**'s gate is enforced as of 2026-12-11. The gate
  (`tests/scheduled-workflow-failure-signal-drift.test.mjs`, landed warning-only
  2026-12-09 in [PR #1252](https://github.com/kubestellar/console-marketplace/pull/1252)
  per the owner ruling on [#1200](https://github.com/kubestellar/console-marketplace/issues/1200):
  "do it, as a warning-only gate first (one release), then enforce. The
  workflow-without-test pattern has recurred; a ratchet with a grace period is
  the low-risk form.") derives the scheduled set from the workflow tree and
  binds the three hand-maintained failure-signal lists to it in both
  directions. The owner approved the flip on 2026-12-11 (`/hive approve` on
  #1200's window-state record: 13 consecutive green Python Unit Tests main
  runs carrying the suite since the landing, spanning two days; the tree
  verified flip-clean with zero present mismatches; and the tap sibling's
  identical flip already landed as
  [kubestellar/homebrew-tap#946](https://github.com/kubestellar/homebrew-tap/pull/946)),
  so `WARNING_ONLY` is `false`: a mismatch is now a hard failure on the
  causing PR's own checks rather than a `::warning::` annotation a responder
  could ignore. The grace period's condition was satisfied on the main-branch
  carry window (this repository has no releases or tags, so the main-branch
  carry is the operative reading of "one green release window", as the
  original note recorded).

- **SLO 20**'s script half landed 2026-12-11 (issue
  [#1308](https://github.com/kubestellar/console-marketplace/issues/1308)):
  `scripts/startup_failure_patrol.sh` gained the `stuck-queued-count`
  mode (the port of homebrew-tap #973 and kubestellar-mcp #1552,
  completing the five-repo sibling sync for the run-that-never-starts
  class - console #25720/#25722, docs #7904, kubestellar-mcp #1552,
  homebrew-tap #971's folded variant in tap #973), with the s1-s10
  regression section in `scripts/test_startup_failure_patrol.sh`
  holding its query shape, single-line stdout contract,
  dead-query-fatal polarity and threshold refusal. The workflow half -
  the `Check for stuck queued runs` alarm step in
  `startup-failure-patrol.yml`'s patrol job, deduping onto a stable
  title through `select-tracker` and exiting 0 on a non-zero count
  (issue #1471's fix retired the exit-1-by-design contract) -
  landed 2026-12-12 with the script half's tracker successor (#1312's
  folded telemetry variant), completing the detector: the patrol's
  daily cron now alarms on the class (it holds zero live instances
  here today, verified 2026-12-11, so the wiring is preventive
  coverage), and the `tests/stuck-queued-wiring-drift.test.mjs`
  both-directions pins hold this note, the row above and the runbook
  paragraph to the wired state, so the unwired caveat can never
  silently return. The patrol's outcome record carries both legs now
  (`stuck_status`/`stuck_run_count` beside the burst
  `status`/`run_count`; issue
  [#1317](https://github.com/kubestellar/console-marketplace/issues/1317)),
  so a detected stuck window can no longer record a passing patrol: read
  `stuck_status: stuck` as a detection, `unknown` as not measured (never
  as an all-clear) and `query_error` as the dead-query state. The stuck
  arm's own filing carries its own leg
  (`stuck_action`; issue
  [#1335](https://github.com/kubestellar/console-marketplace/issues/1335),
  the console kubestellar/console#25766 class): the burst arm's `action`
  cannot speak for the stuck arm, whose steps write no action, so a run
  that filed the stuck tracker recorded `action: "none"` one second after
  doing it. `stuck_action` names what the stuck arm's branch did
  (`none` measured-clean, `issue`/`comment` the tracker filings,
  `unknown` the absent binding, never `none`); the workflow-side binding
  is wired (2026-12-14, PR #1350): the stuck step's clean branch writes
  `action=none`, its comment and issue branches write
  `action=comment`/`action=issue` ahead of the exit each precedes, and
  the `Write patrol outcome record` step binds `STUCK_ACTION` from the
  step output (a step that failed before publishing maps to
  `query_error`, a skipped step stays `unknown`), so a measured window
  no longer reads `unknown` by absence.
- **SLO 22**'s script half landed 2026-12-13 (the fold on
  [#1109](https://github.com/kubestellar/console-marketplace/issues/1109)):
  `scripts/startup_failure_patrol.sh` gained the
  `merged-fork-unvalidated-count` mode (the port of
  kubestellar/docs#7929 and kubestellar/console-kb#4199), with the
  u1-u11 regression section in `scripts/test_startup_failure_patrol.sh`
  holding its two-stage query shape, detected/clean outputs and
  dead-query-fatal polarity at both stages. [#1361](https://github.com/kubestellar/console-marketplace/issues/1361)
  added the head comparison the same day (the docs #7953 / kb #4213
  false-positive fix, u12-u17): the mode counts a zero-job run only
  at the PR's FINAL head, because a pre-approval push of a PR that
  later approves and merges green leaves an identical zero-job record
  at a superseded head - without the comparison, the first
  mid-flight-approved fork PR merge would file a false-premise
  tracker for content that ran the full suite green (the docs sibling
  measured 18 such runs on one clean window). The workflow half - the
  `Check for merges no check ever ran for` alarm step in
  `startup-failure-patrol.yml`'s patrol job - **landed 2026-12-15**
  (issue #1380's half 2, the workflow half of the folded #1375): the
  patrol's daily cron now counts the class, and a detected window is a
  green run whose record legs carry it (issue #1471's fix retired the
  exit-1-by-design contract; the runbook's
  merged-without-validation section documents the landed step; the
  manual command there stays the cross-check). Both landed instances
  pre-date the wiring and were counted by hand: PR #1305's 13 zero-job runs
  - 6 at the final head - and PR #1367's 6 at its final head, the
  second instance merged 2026-12-14 while the alarm half was still
  unwired; the default 26h window's reading moves with the residue -
  it read `run_count=6, status=detected` at 2026-12-14T22:00Z, with
  #1367 inside the window and #1305's residue only visible after
  widening `UNVALIDATED_WINDOW_HOURS`. The wired step's first live
  catch came 2026-12-19 (issue #1469): the third instance, PR #1448
  (Kanzlemar, merged 2026-12-18T08:28:18Z, 7 zero-job runs at its
  final head), counted `run_count=7, status=detected` on the Dec-19
  patrol, filed the tracker and reddened the run - the SLO 22
  same-day target met by the wired detector for the first time
  (detection within one daily cron of the merge; the broken landed
  content was fixed forward the same day, issue #1449/PR #1450). The
  `tests/merged-fork-unvalidated-wiring-drift.test.mjs` both-direction
  pins hold this note, the row above and the runbook paragraph to the
  wired state, so the wiring can never land silently or disappear
  silently. The alarm window also reaches the patrol's own outcome
  record now: the record's `unvalidated_status`/`unvalidated_run_count`/`unvalidated_action`
  legs (issue #1400, the #1317 stuck-legs shape) sit after the stuck
  block, so a detected unvalidated window can never read as a passing
  patrol in the one grep-able line and `unknown` - never `clean`/`0` -
  is the not-measured reading. The legs' script half landed first;
  their workflow-side env bindings landed with it (issue #1400's
  wiring: the summary step moved after the unvalidated step and binds
  the three legs from its outputs), so every run now reads a measured
  verdict on the three legs - `clean`/`detected` on a measured window,
  `query_error` on a dead query, `unknown` only when the step was
  skipped (the honest absent-measurement polarity, never a silent
  all-clear).

- **SLO 23**'s guard landed warning-only on 2026-12-13 (issue
  [#1352](https://github.com/kubestellar/console-marketplace/issues/1352))
  and was enforced the same day: the drift suite derives the validator's
  emitted-category set from source and checks all three maps in both
  directions; the workflow half (eight rows per map, the eight
  post-mirror gates) landed with `WARNING_ONLY` flipped to `false` in
  the same change, so all 22 emitted categories now map and a future
  mismatch fails the causing PR. The live instance of the class is
  [#1343](https://github.com/kubestellar/console-marketplace/issues/1343)
  (raw slug in the title, generic guidance, generic label).

- **SLO 26** records a detector that predates its row by five days: the
  `funnel` job (running the regression-tested `check-issue-urls` mode)
  landed 2026-12-11 (issue
  [#1287](https://github.com/kubestellar/console-marketplace/issues/1287)'s
  workflow half, commit `25e2c3c`) but neither the SLO table nor the
  README's Operational Runbooks index carried the class until this row
  (issue [#1414](https://github.com/kubestellar/console-marketplace/issues/1414)):
  the four sibling patrol classes (SLO 12 burst, 18 liveness, 20
  stuck-queued, 22 merged-without-validation) each had both surfaces,
  pinned by their own wiring-drift suites. The class's incident history
  a reader of this row needs: twice hand-fixed before any detector
  existed ([#1121](https://github.com/kubestellar/console-marketplace/issues/1121):
  30 entries at issues closed April-June 2026;
  [#1194](https://github.com/kubestellar/console-marketplace/issues/1194):
  the remaining four repointed at fresh trackers #1195-#1198), the
  2026-12-08 owner ruling that made five entries an accepted stub state,
  the 2026-12-12 re-point and graduation that closed it (issue
  [#1332](https://github.com/kubestellar/console-marketplace/issues/1332)),
  and the 2026-12-16 first post-split run reddening on the #1382
  `REPO_ROOT_DIR` regression (issue
  [#1396](https://github.com/kubestellar/console-marketplace/issues/1396),
  fixed the same day 11:06Z by PR
  [#1397](https://github.com/kubestellar/console-marketplace/pull/1397))
  - the window in which the repository's top-level indexes named none
  of this. The drift arms
  `tests/funnel-guard-wiring-drift.test.mjs` gained in the same change
  hold this row and the README row to the wired state in both
  directions, the same shape the stuck-queued (SLO 20) and
  merged-without-validation (SLO 22) pins hold theirs.
- **SLO 27** records a record that predates its row by three months:
  `CARD_TEST_COVERAGE_SUMMARY` landed 2026-09-06 (PR
  [#600](https://github.com/kubestellar/console-marketplace/pull/600),
  this repo's second summary record after `MARKETPLACE_QUALITY_SUMMARY`)
  and fired on every run of `card-test-coverage-check.yml` since, but no
  runbook, no SLO row, no README Operational Runbooks row and no drift
  pin named it until this row (issue
  [#1419](https://github.com/kubestellar/console-marketplace/issues/1419),
  2026-12-17). Every sibling record was indexed on at least the SLO
  table and the README table with a drift suite holding it there - the
  #1376 filing's own peer table listed this record as a live peer
  ("pre-#1110") without noticing it had no docs, and the auto-qa
  runbook's "every other workflow in this repo already has" enumeration
  omitted it. The polarity a reader of this row needs: the gate is
  informational-only (the script always exits 0; the workflow's own
  comment says "This check is informational - it does not block
  merge"), so a run whose diff added untested card components concludes
  green and the record's `gap_count` leg is that gap's only grep-able
  observable - the same green-run blindness shape SLO 24 was filed over
  for shellcheck's advisory gate. The drift arms
  `tests/card-test-coverage-summary-drift.test.mjs` gained in the same
  change hold the row, the runbook, the README row, the workflow's
  script invocation and the auto-qa enumeration together in both
  directions, the same shape the lint (SLO 24) and scan (SLO 25) pins
  hold theirs.

- **SLO 28** records the family's FIRST member: `MARKETPLACE_QUALITY_SUMMARY`
  landed 2026-09-08 (PR
  [#612](https://github.com/kubestellar/console-marketplace/pull/612),
  closing issue #611 - two days after `CARD_TEST_COVERAGE_SUMMARY`, PR
  #600, and eleven days before the #595 PR that gave `--json` mode its
  stderr leg) and has fired on every `marketplace-quality.yml` run since,
  but no runbook, no SLO row, no README Operational Runbooks row and no
  drift pin named it until this row (issue
  [#1425](https://github.com/kubestellar/console-marketplace/issues/1425),
  2026-12-17) - the exact #1419 shape one record earlier: the #1376
  filing's own peer table listed it first ("pre-#1110"), the auto-qa
  runbook's "every other workflow in this repo already has" enumeration
  cited it as the pattern, and #1419's status note itself says "this
  repo's second summary record after `MARKETPLACE_QUALITY_SUMMARY`"
  without asking where the first one's row was. What the row adds over
  its siblings: the record is the only one that reports whether the
  validator ITSELF completed (its `exit_code`, `pass_count` and `mode`
  legs, versus `AUTO_QA_SUMMARY`'s findings-derived counts), and its
  reach splits by path - PR-gated runs carry the record on stdout
  (verified on run 49930965864, both jobs), while the nightly auto-qa
  path carried it only in `/tmp/scan-log.txt` until issue #1496 landed
  the echo on 2026-12-23 (the pre-landing evidence: zero matches on
  run 49990474998, 2026-12-17T06:16Z, while the same job's
  `AUTO_QA_SUMMARY:` line was present - the `--json` invocation
  redirected the stderr leg into a file no step echoed or uploaded).
  The workflow-side fix sat parked for a workflows-permission lane in
  the runbook's nightly-path
  section (this lane's token cannot push workflow files) until
  issue #1496 landed it; the drift
  arms `tests/marketplace-quality-summary-drift.test.mjs` gained in the
  same change hold the row, the runbook, the README row, both PR-gated
  workflow invocations and the auto-qa enumeration together in both
  directions.

- **SLO 30**'s both halves landed together 2026-12-17 (the fold on
  [issue #1426](https://github.com/kubestellar/console-marketplace/issues/1426),
  the console-marketplace port of the org-wide event-caller class:
  console-kb #4311, kubestellar/console #26039,
  kubestellar/kubestellar-mcp #1712, homebrew-tap #1108): the
  `event-caller-failure-count` mode (five `file|name` watch rows in
  `scripts/patrol-modes/patrol_lib.sh`'s `EVENT_CALLER_WATCH_TABLE`,
  both-ends-bounded window, name filter in the `--jq` projection, the
  #1248/#1515 page-cap contract) and the patrol job's
  `Check for event-caller startup failures` alarm step (stable title
  `Workflow failure: event-triggered workflow failing at startup`,
  `select-tracker` dedup, exit 0 on a detected window (issue #1471's
  fix retired the exit-1-by-design contract), the
  `event_caller_status`/`event_caller_run_count`/`event_caller_action`
  record legs bound by the summary step with the `|| 'unknown'`
  outcome mapping) landed in one change, because this lane holds the
  Workflows permission - unlike the class's earlier siblings, whose
  script halves landed first and parked the workflow half (the #1317
  and #1375 tracker losses the both-directions wiring pins exist to
  prevent). The watch table is pinned to the workflow tree in both
  directions by `tests/event-caller-watch-table-drift.test.mjs` (a
  stale entry fails; an eighth event-triggered infra-delegating caller
  lands un-enumerated; the dual-trigger members are held in the table
  by their own pin), the wiring state by
  `tests/event-caller-wiring-drift.test.mjs`, and the record's legs
  by the `tests/outcome-record-action-legs-drift.test.mjs` class gate
  plus the shell regression suite's new section. The five pure event
  callers hold zero `startup_failure` runs ever (verified
  2026-12-17), so the class is preventive coverage for them: the
  recorded instance is greetings' five `issues`-event runs (June 30 -
  July 1, 28.6 hours undetected, issue #355), whose `pull_request_target`
  siblings the burst patrol caught while the `issues`-event runs
  fell between every detector - and greetings itself sat outside the
  watch table until the mcp #1715 class-boundary correction added it
  and ai-fix (the burst projection's event-scoped select covers a
  dual-trigger workflow's `pull_request_target` runs only, so its
  file-scoped exclusion was over-broad). The arm's recovery half
  landed in two steps (issue
  [#1446](https://github.com/kubestellar/console-marketplace/issues/1446),
  2026-12-18): the `event-caller-clean-window-body` mode renders the
  tracker's all-clear, and the `Comment clean event-caller window`
  workflow step posts it on the patrol's cron whenever the measured
  window is clean (gated on `steps.event-caller.outputs.count == '0'`,
  never a bare outcome), because the patrol's burst all-clear step is
  burst-scoped (gated on the burst window's count, searching
  the burst dedup title, rendering the burst heading), so it can
  neither select this tracker nor attest this class's window; the
  both-directions pins in
  `tests/event-caller-clean-window-drift.test.mjs` hold the SLO's
  wired state to the mechanism in both directions.

- **SLO 32** landed 2026-12-28, both halves (issue
  [#1544](https://github.com/kubestellar/console-marketplace/issues/1544)):
  `scripts/startup_failure_patrol.sh` gained the
  `stuck-inprogress-count` mode (the sibling of the stuck-queued
  detector #1308, filed over the class console's `Label Helper` run
  30165202220 proved real: five months `status=in_progress`,
  `conclusion=null`, its one job `success` seven seconds in, invisible
  the whole time to console's own hourly patrol because that patrol
  queries the runs endpoint without the `status` filter and so only
  ever inspects the newest 30 runs - console #26612; the mode closes
  the same blindness here by construction, the filter server-side in
  `?status=in_progress&created=*..<before>`), with the si1-si9
  regression section in
  `scripts/patrol-suite/stuck-inprogress-count.test.sh` holding its
  query shape, two-line stdout contract, dead-query-fatal polarity and
  threshold refusal. This repository holds zero in_progress zombies
  today (verified 2026-12-28), so the coverage is preventive, the same
  reading SLO 20's landing carried. **The workflow half is wired** and
  this row's verdict is **met (same-day at most)**: the patrol's
  `Check for stuck in_progress runs` step (an executed line of
  `startup-failure-patrol.yml`, landed by the workflows-capable
  scanner lane the same day the script half landed) invokes the mode
  on every scheduled run in the stuck step's own shape - stable title
  `Workflow failure: run stuck in_progress after its jobs completed`,
  `select-tracker` dedup, exit 0 on a detected window (the #1471
  contract), and the `STUCK_INPROGRESS_STATUS`/
  `STUCK_INPROGRESS_RUN_COUNT`/`STUCK_INPROGRESS_ACTION` record legs
  bound in the `Write patrol outcome record` step with the
  #1317/#1335/#1400 absent-means-unknown polarity. The
  both-directions pins in
  `tests/stuck-inprogress-wiring-drift.test.mjs` hold this note, the
  row above and the runbook paragraph to the wired state, so the
  coverage claim cannot silently disappear once the step lands, nor
  the caveat stay after it does (the #1484 false-close class the
  wiring pins exist to prevent).

- **SLO 33's script half landed 2026-12-29**; the workflow half is
  **not yet invoked** by any executed line of `startup-failure-patrol.yml`. `scripts/startup_failure_patrol.sh` gained the
  `flaky-render-smoke-count` mode (the masked-flaky class: a green
  `console-render-smoke.yml` run whose first-attempt Playwright test
  failure the CI retry erased, recorded only in the
  `RENDER_SMOKE_SUMMARY` record's `tests_flaky` leg that no alert
  reads), with the fr1-fr15 regression section in
  `scripts/patrol-suite/flaky-render-smoke-count.test.sh` holding its
  walk shape, two-line stdout contract, dead-query-fatal polarity,
  walk-bound refusal (an over-100 bound refused, not silently clamped
  to the endpoint's `per_page` ceiling) and zero-job-run streak-break
  (a completed run with no jobs breaks the streak, never exits 1 as
  an unparsable job id - the cancelled PR-leg shape that would kill
  the detector during PR-heavy windows). Unlike SLO 32's preventive landing, this
  repository's instance is LIVE at the landing: the dashboard
  "nodes-overview" render test has failed its first attempt with the
  identical React error #311 on 26 consecutive green runs
  (2026-12-23 through 2026-12-29, run 51282757542 through
  52448552310), every one `tests_flaky: 1`, the mode reading
  `flaky_streak=13, status=detected` live (the two cancelled
  PR-leg runs of 2026-12-27 break the all-completed streak honestly).
  The root cause is console-side (a Rules-of-Hooks race in the pinned
  build's `node_status` unified-card path: `makeUnifiedEntry` mounts
  `UnifiedCard` past `UnifiedCardAdapter`, the only consumer of the
  registry-version remount key, while `main.tsx` registers the
  resource hooks in a background dynamic import) and this
  repository's half is detection only. The workflow half - the
  `Check for masked-flaky green runs` step invoking the mode on the
  patrol's cron with the stable title `Workflow failure: render-smoke
  flaky streak behind green runs` - needs a workflows-permission lane;
  the both-directions pins in
  `tests/flaky-render-smoke-wiring-drift.test.mjs` hold this note,
  the row above and the runbook paragraph to the unwired state, and
  flip with the landing.

- **The record family's shared enumerations are now tree-derived**
  (issue
  [#1439](https://github.com/kubestellar/console-marketplace/issues/1439),
  2026-12-17): the auto-qa runbook's "every other workflow in this repo
  already has" completeness claim - the one sentence that states what
  records a run's log can carry - had named 8 of the 17 record families
  the tree emits, omitting every record that landed after its last
  clause (`LINT_SUMMARY` Dec 15, `SCAN_SUMMARY` Dec 16,
  `MONITOR_SUMMARY` Dec 17) and every record the patrol workflow itself
  emits (`STARTUP_FAILURE_PATROL_SUMMARY`,
  `BURST_TRACKER_CLOSE_AUDIT_SUMMARY`, `SCHEDULED_LIVENESS_SUMMARY`,
  `FUNNEL_SUMMARY`, `BADGE_RATCHET_SUMMARY`) - the #1419 omission class
  (it omitted `CARD_TEST_COVERAGE_SUMMARY` then) re-opened family-wide,
  because the per-record drift suites each pin only their own member's
  presence and nothing derived the enumeration from the tree. The same
  finding's second half: the monitor runbook's watched-set sentence
  named `LINT_SUMMARY` - whose `actionlint.yml`/`shellcheck.yml` were
  then believed `pull_request`-gated and so unable to sit on a
  `workflow_run` watch list - while omitting the watched
  `FUZZ_SUMMARY` and `REGISTRY_DRIFT_SUMMARY`. (That belief was the
  #1477 finding's own subject: it is true for `actionlint.yml`, whose
  only trigger is `pull_request`, but false for `shellcheck.yml`,
  which has carried `push: branches: [main]` and `workflow_dispatch`
  legs since it landed - a `workflow_run` arm can name any workflow
  that records completed runs, and shellcheck records them on every
  leg; the name is off the monitor's list because no one added it, not
  because the trigger shape forbids it. The correction and the
  push-leg drift gate are
  [`tests/main-push-coverage-drift.test.mjs`](../tests/main-push-coverage-drift.test.mjs),
  tracked on the dedupe checklist, issue
  [#1426](https://github.com/kubestellar/console-marketplace/issues/1426).)

  Both enumerations are now held to
  derivations in both directions by
  `tests/record-family-enumeration-drift.test.mjs`: the record
  inventory from the emitting sites (`SUMMARY_PREFIX` constants,
  f-string/printf/echo emitters, the one inline workflow step), the
  watched set from `workflow-failure-issue.yml`'s own watch list, so a
  record that lands without its enumeration line reddens the causing
  PR and a name the tree cannot produce reddens the doc edit.

## Reviewing These SLOs

Re-check this table whenever:
- `marketplace-auto-qa.yml` or its scan step (`scripts/validate_marketplace.py`) changes.
- Branch protection settings on `main` change.
- A new scheduled workflow is added that can affect content reaching users.
  (This rule was missed for `console-registry-drift.yml` (#974) and
  `console-render-smoke.yml` (#1000) in October 2026, which is why SLO 13/14 and
  [issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086)
  exist: apply the rule on the adding PR, not in a later audit.)
- A `pull_request_target` workflow is added, renamed, or made self-contained
  (changes the SLO 12 burst signature), or a `startup_failure` burst recurs.
- `workflow-failure-issue.yml`'s watch list changes: a name added or removed there
  flips the corresponding SLO row's detection mechanism (currently SLO 5, 6, 10,
  12, 13, 14 - 12's is the patrol-watch entry for `Startup Failure Patrol`, not a
  burst arm).
- `console-registry-drift.yml`'s comparison step changes: if the step starts calling
  `scripts/registry_drift_summary.py` instead of its inline heredoc, SLO 17 flips to
  met in the same change (flip the assertions in
  `tests/registry-drift-summary-wiring-drift.test.mjs` and
  `tests/registry-drift-summary-doc-drift.test.mjs` together with it, and drop the
  not-yet-wired parentheticals from the four doc sites that name the record).

SLO 2 is marked met above because a maintainer applied and verified the live branch
protection setting directly (see [issue #935](https://github.com/kubestellar/console-marketplace/issues/935)) —
not merely because a tracking issue was closed; re-verify with
`gh api repos/kubestellar/console-marketplace/branches/main/protection` before relying
on this note, given this exact SLO's history of stale closures (#866, #932). SLO 3,
SLO 5, SLO 6, SLO 7, SLO 8, and SLO 9 are marked met above because their mechanisms are
merged and present on `main` today — re-verify the referenced workflow file(s) still
contain the summary/alert step(s) before relying on this note.

SLO 17 is marked **met since 2026-12-07** because the wiring landed that day
([PR #1168](https://github.com/kubestellar/console-marketplace/pull/1168), commit
`34e2823`): the workflow's "Compare pinned vs. live registry parse results" step
now calls `scripts/registry_drift_summary.py` instead of its pre-extraction
inline heredoc, and every daily run since has emitted the
`REGISTRY_DRIFT_SUMMARY:` record (the 2026-12-07 and 2026-12-08 runs both
carried it). The tracker chain that the parked workflow edit kept losing to
collateral closes — [issue #1112](https://github.com/kubestellar/console-marketplace/issues/1112)
(closed on its pushable half alone, [PR #1113](https://github.com/kubestellar/console-marketplace/pull/1113)),
then [#1110](https://github.com/kubestellar/console-marketplace/issues/1110)'s
folded telemetry variant (closed in turn when [PR #1111](https://github.com/kubestellar/console-marketplace/pull/1111)
landed the patrol, a different folded variant), then
[issue #1158](https://github.com/kubestellar/console-marketplace/issues/1158)'s —
ended when the wiring landed. This paragraph previously described the not-met
state and was not flipped with the wiring (the table row above and the README
row were); re-verify by grepping the latest daily run's log for
`REGISTRY_DRIFT_SUMMARY:` (a count of 0 would mean the wiring regressed) rather
than trusting this note.

# KubeStellar Operational Runbooks

This directory contains **production-grade, execution-ready operational runbooks** for KubeStellar core operations.

## What Are Runbooks?

Unlike the community-contributed `fixes/` (which resolve Kubernetes issues), runbooks here are **SRE-authored, deterministic, step-by-step guides** for critical lifecycle operations. Each runbook:

- Is idempotent — safe to re-run at any point
- Includes validation after every critical step
- Uses `kubectl wait` instead of `sleep` for new submissions (a small grandfathered set of pre-bar runbooks still carries bounded `sleep` waits — see the note under "Contributing a Runbook")
- Provides explicit failure handling and remediation
- Is compatible with KubeStellar Console's Mission Control agent

## Format

All runbooks follow the `kc-mission-v1` schema with `missionClass: "runbook"`. They are indexed alongside the `fixes/` directory and discoverable by the Console's Mission Control AI.

## Available Runbooks

| File | Operation | Difficulty |
|------|-----------|------------|
| [`install-kubestellar-controller.json`](./install-kubestellar-controller.json) | Install KubeStellar core controllers via Helm (`kubestellar/kubestellar-core` chart, standalone mode). **Does NOT provision KubeFlex, ITS, or WDS.** | Intermediate |
| [`upgrade-kubestellar-controller.json`](./upgrade-kubestellar-controller.json) | In-place Helm upgrade of `kubestellar-core` with health gates, dry-run diff, and `--atomic` rollback safety. | Intermediate |
| [`rollback-kubestellar-controller.json`](./rollback-kubestellar-controller.json) | Helm rollback of `kubestellar-core` to a known-good revision after a failed upgrade. Pairs with `upgrade-kubestellar-controller.json`. | Intermediate |
| [`certificate-rotation.json`](./certificate-rotation.json) | Rotate kubeadm control-plane certificates and refresh kubeconfig. Resolves preflight `EXPIRED_CREDENTIALS`. | Intermediate |
| [`cluster-upgrade.json`](./cluster-upgrade.json) | Upgrade a kubeadm-managed cluster with health gates. | Intermediate |
| [`node-drain.json`](./node-drain.json) | Cordon, drain, and uncordon a node for maintenance. | Beginner |
| [`rbac-audit.json`](./rbac-audit.json) | Audit and remediate `RBAC_DENIED` with least-privilege bindings. | Beginner |
| [`disaster-recovery.json`](./disaster-recovery.json) | Back up and restore etcd state on a kubeadm cluster. Validated end-to-end on kind v1.35 / etcd v3.6.6. | Advanced |
| [`restore-etcd-snapshot.json`](./restore-etcd-snapshot.json) | Restore a kubeadm-managed control plane from a previously captured etcd snapshot. | Advanced |
| [`restore-velero-backup.json`](./restore-velero-backup.json) | Restore namespaces, volumes, and workloads from an existing Velero backup. | Intermediate |
| [`verify-cnpg-backup.json`](./verify-cnpg-backup.json) | Verify a CloudNativePG Barman backup with a disposable restore, application-data assertions, and cleanup checks. | Intermediate |

> **⚠️ Deprecation notice — legacy `kubestellar/kubestellar` Helm components**
>
> The `kubestellar/kubestellar` Helm chart and its associated components (BindingPolicy, WECs,
> ITSs, `control.kubestellar.io`) are **deprecated and no longer actively maintained**.
> Users should migrate to [kubestellar/console](https://github.com/kubestellar/console) as the
> actively maintained replacement. Runbooks that target the legacy chart should carry this notice
> and link readers to the migration guide at <https://docs.kubestellar.io/main/direct/get-started/>.

## Repository Incident Response

Unlike the runbooks above (which target KubeStellar cluster/controller
operations), the following documents cover incidents in **this repository's
own publish pipeline**:

| File | Purpose |
|------|---------|
| [`incident-response-index-publish-failure.md`](./incident-response-index-publish-failure.md) | Detect and recover from a bad `fixes/index.json` auto-publish (the `Build Mission Index` workflow pushes directly to `master`, bypassing PR review and safety/schema checks). |
| [`incident-response-search-state-corruption.md`](./incident-response-search-state-corruption.md) | Detect and recover from a corrupted `search-state.json` (the `CNCF Mission Generation` workflow pushes it directly to `master` daily, bypassing PR review and *all* content-validation gates, with a silent parse-failure fallback that can reset scan dedup state). |
| [`incident-response-unsafe-mission-merge.md`](./incident-response-unsafe-mission-merge.md) | Detect and recover from a mission merged to `master` via the `CNCF Mission Generation` workflow's `--admin` auto-merge bypassing `Mission Safety Scan`/`Validate Mission Schema` (fixed in #3418), from `Validate Mission Schema` never validating `runbooks/**` (fixed in #3410), from `Mission Safety Scan` skipping `runbooks/**` in its own scan logic (fixed in #3444), and from `KB Quality Enforcement` skipping `runbooks/**`-only PRs (fixed in #3633), and from `Mission Content Validation` never validating `runbooks/**`-only PRs (fixed by extending the step's `git diff` pathspec to match the trigger) — retained for historical incident recovery. |
| [`incident-response-scheduled-workflow-failure/`](./incident-response-scheduled-workflow-failure) | Manually detect and respond to a silent job failure (or missing run) in `build-index.yml`, `validate-schema.yml`, `cncf-mission-gen.yml`, `cncf-install-gen.yml`, `scan-missions.yml`, `platform-install-gen.yml`, `fuzz.yml`, `codeql.yml`, `scorecard.yml`, `stale.yml`, `mission-freshness-audit.yml`, `startup-failure-patrol.yml`, or `alert-canary.yml` - all of which the automated alert now watches for job-level failure (the runbook's Scope table is the fleet inventory; its Detection section is the manual fallback) - plus the same failure mode in event-triggered reusable-workflow callers, with `pr-verifier.yml`'s 100% `startup_failure` rate from 2026-08-30 to 2026-09-17 (#3336, fixed by #3441) as a worked example, and the correlated `startup_failure` bursts that took out all four `pull_request_target` workflows at once on 2026-11-09 and 2026-12-04 while every `pull_request` gate stayed green (the 2026-12-04 window stayed open five-plus days and ended 2026-12-09 by owner Actions policy, not by any repository change: 607 `startup_failure` runs over 130.7h (last in-class failure 2026-12-09T13:39:36Z, first healthy start 16:44:06Z), zero `pull_request_target` successes from 2026-12-02 until the policy, 104 PRs merged with no verify check; never visible to the automated alert: the `startup_failure` arm added by #3972 cannot fire, because GitHub never starts a `workflow_run`-triggered run for a source run that failed at startup - the working patrol specified in that runbook's "Prevention (specs tracked, not implemented)" section, spec 1, origin issue #3980, landed 2026-12-07 as `startup-failure-patrol.yml` and run: both first cron slots completed success 2026-12-08 (canary 06:39:45Z green with the watched alert demonstrably alive; patrol 08:22:17Z found the burst in its 26-hour lookback, 87 runs/19 branches, and opened tracker #4095, which carries the running count record; the first run predates the spec 8 steps' merge, so the Dec 9 slot is the first to exercise the clean-window all-clear path and the outcome record); the tracker was collateral-closed one second after the spec 8 wiring PR #4096 merged, via a `Fixes #4095` keyword the relay rewrote into the PR body over the commit's `Refs` (the same rewrite caught pre-merge on kubestellar/docs#7830), and was reopened the same evening by the operations lane over its unmet close condition; a sixth collateral close followed at 20:21:38Z, one second after the count-refresh PR #4104 merged, with no closing keyword anywhere - the close rode the hive sweep's association over the PR's `Refs` citation, a second mechanism beyond the rewritten keyword - and was reopened 21:28 UTC over live burst evidence (all five sibling repos still firing); a seventh collateral close followed at 22:38:39Z, one second after the audit-landing PR #4107 merged (its `Fixes` legitimately closed the audit-gap issue #4106, but the sweep's association had also connected it to the tracker), was reopened 23:30 UTC over live burst evidence, and the landed audit observed it as a VIOLATION on its first by-hand run; an eighth followed at 23:48:13Z when the hive's own sweep closed the tracker directly over stale PR claim metadata (no merge, no keyword; reopened 23:57 UTC); a ninth followed at 2026-12-09T00:06:43Z, silent in both directions - no comment, no marker, no merge (PR #4108 still open then), reopened 01:51 UTC just as silently, so only the window row contradicted the closed state; the window itself ended 2026-12-09 when the org owner applied repository Actions policies re-allowing `pull_request_target` (last in-class failure 13:39:36Z, first healthy start 16:44:06Z; 607 in-window runs over 130.7h, 104 PRs merged with no verify feedback), and a tenth silent sweep close followed at 17:03:22Z, over the owner's `hold` label, 19 minutes after the owner's stated close condition was met but before the patrol's clean-window all-clear can first arrive (the 2026-12-11 08:13 UTC slot) - the first close in the class whose legitimacy the runbook contract and the owner's stated condition disagree on, recorded without a reopen; the next patrol run (the 2026-12-10 08:13 UTC slot) then files a successor burst tracker - its 26h lookback still sees the pre-recovery runs and its dedup read is open-only over the finally-closed tracker - which is the reporting half of the close condition, not a defect, and whose own all-clear can first arrive at the 2026-12-11 slot; the successor was then owner-closed 2026-12-10T14:34:56Z with a detector-replay ruling (the event gate open since the 2026-12-09 policy, the filing's lookback still holding pre-policy runs; a `User` close, its own evidence, not a collateral close - and a standing false VIOLATION in the close audit as first landed until its spec 9 follow-up taught the classifier the closer-actor read (the human-close arm, #4158, landed 2026-12-11)), so the 2026-12-11 slot's expected shape became a green silent clean window over no open tracker; the durable signal remains the patrol's clean-window all-clear, not the tracker's closed state - so a burst tracker's closed state is never evidence the window closed: check the runbook's window row), and the push-triggered `Fuzzing`/`Scripts Tests` failures on master that the same alert could not see either until the runbook's spec 2 landed (gate was `event == 'schedule'` plus the name-based `Build Mission Index` case; seventeen silent red push runs 2026-11-08 to 2026-12-05 across three causes: eleven merge-race red flashes, whose false-red half is fixed in `runbook-catalog-invariants.test.mjs`'s race discriminator, four 2026-12-05 coverage-threshold failures where a merge dropped the suite's branch ratio below `vitest.config.mjs`'s 84% floor and nothing alerted, and two 2026-12-05 exec-site-ledger line-drift failures where a merge moved a ledgered exec site the branch's checks predated (44 minutes red, recorded only in closed issue #4018 until the runbook carried it as cause C); the alert half for all three causes, the runbook's spec 2, landed 2026-12-05: the alert now watches both test workflows on master push runs).; the patrol's own liveness - a patrol that silently stops running re-opens the burst class's blindness with zero signal anywhere - has its tested script half landed (`patrol-canary-run-count`/`patrol-canary-body` in `scripts/workflow-failure-notify.mjs`, helpers in `scripts/lib/patrol-canary.mjs`, issue #4135) with the workflow-half step - a `Check startup-failure patrol ran in last 24h` step in `alert-canary.yml` - landed from that runbook's spec 10 in the same PR, so the canary job now counts the patrol's own runs through `patrol-canary-run-count` and raises the `Workflow failure: Startup Failure Patrol` alarm on a zero-run window. | |
| [`fuzz-yml-ci-summary-gap.md`](./fuzz-yml-ci-summary-gap.md) | **Resolved (historical context only)** — preserved diff and rationale for the `$GITHUB_STEP_SUMMARY`/step-`id`/`if: always()` gap in `fuzz.yml`'s three test steps (#3316); PR #3431 fixed the gap with a different, already-merged implementation, so this diff is not a pending action. |
| [`POSTMORTEM_TEMPLATE.md`](./POSTMORTEM_TEMPLATE.md) | Template for writing up any repository-operations incident. |
| [`postmortem-2026-08-stale-workflow-startup-failure.md`](./postmortem-2026-08-stale-workflow-startup-failure.md) | Filled-in postmortem for the `stale.yml`/`add-help-wanted.yml` `startup_failure` incident (2026-08-27 to 2026-08-30, #3057/#3058/#3071/#3074) — a worked example of the gap this runbook and `docs/slo.md` still track today (no automated alert on a scheduled workflow's own job failure). |
| [`postmortem-2026-09-pr-verifier-chronic-startup-failure.md`](./postmortem-2026-09-pr-verifier-chronic-startup-failure.md) | Retrospective covering `pr-verifier.yml`'s five recorded `startup_failure` incidents since 2026-06-29 (#2704, #2780, #2883, #2975, #3336) — the first four produced no postmortem or safeguard against the recurring caller/callee pin-drift pattern; the fifth was finally fixed by #3441, which replaced the reusable-workflow call with a self-contained check. |
| [`../docs/slo.md`](../docs/slo.md) | SLIs/SLOs for the mission index publish/validation pipeline (publish integrity, content safety, time-to-detect, time-to-rollback). |

## Planned Runbooks

_All originally planned runbooks have been delivered. Future additions tracked via `runbooks/` directory contributions._

## Contributing a Runbook

Runbooks must pass the following quality bar before merge:

1. **No new `sleep` commands** — use `kubectl wait --for=condition=... --timeout=Xs`, or a bounded poll loop with a hard timeout (`SECONDS < N` guard) where `kubectl wait` cannot express the wait
2. **Every step has `validation`** — a deterministic command that exits 0 on success
3. **Every step has `failureHandling`** — actionable remediation, not "check the docs"
4. **All commands are namespace-explicit** — never rely on the default namespace
5. **All commands are idempotent** — `helm upgrade --install`, not `helm install`

> **Grandfathered `sleep` sites.** Four runbooks shipped before the bar was enforced carry bounded `sleep` waits (`disaster-recovery.json`, `restore-etcd-snapshot.json`, `install-kubestellar-controller.json`, `verify-cnpg-backup.json` — 7 commands total, each bounded at 5–30 seconds). The etcd-family sleeps wait on kubelet's static-pod reconciliation, which `kubectl wait --for=delete pod/...` or a condition on the pod can target; `install-kubestellar-controller.json`'s stability-guard sleeps pace three API-server probes; `verify-cnpg-backup.json`'s sleep paces a poll iteration inside a 40-minute bounded wait. Modernizing them is welcome but was never a merge blocker. The ratchet (`scripts/__tests__/runbook-sleep-ratchet.test.mjs`) baselines exactly these sites: a new `sleep` in any other runbook (or a new site in these four) fails CI.

See [CONTRIBUTING.md](../CONTRIBUTING.md) for submission guidelines.

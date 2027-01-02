[![License](https://img.shields.io/badge/License-Apache%202.0-blue.svg)](https://opensource.org/licenses/Apache-2.0)
[![Part of Console Ecosystem](https://img.shields.io/badge/KubeStellar-Console%20Ecosystem-blue)](https://github.com/kubestellar/console)

Community knowledge base for [KubeStellar Console](https://github.com/kubestellar/console) AI missions — share, discover, and import proven fixes to save tokens and time.

## Overview

Console KB is the community hub for sharing AI mission fixes created in the KubeStellar Console. When you solve a complex Kubernetes problem using the Console's AI-powered missions, you can export and publish your solution here so others can:

- **Import** proven fixes directly into their Console
- **Discover** community-tested fixes to common challenges
- **Save tokens** by reusing fixes instead of re-prompting AI
- **Learn** from real-world multi-cluster Kubernetes fixes

## How It Works

```
┌─────────────────────┐     Export      ┌─────────────────────┐
│  KubeStellar        │ ──────────────▶ │  Console KB         │
│  Console            │                 │  (This Repo)        │
│                     │ ◀────────────── │                     │
│  AI Missions        │     Import      │  Community Fixes │
└─────────────────────┘                 └─────────────────────┘
```

### Fixer Format

Each fixer mission is a self-contained package that includes:

- **Mission definition** — the AI prompt and parameters
- **Expected outcomes** — what the mission produces
- **Prerequisites** — required cluster setup, CRDs, or tools
- **Tags** — categories for discovery (e.g., `multi-cluster`, `security`, `networking`)
- **Compatibility** — Console version and tested Kubernetes versions

See [CONTRIBUTING.md](CONTRIBUTING.md) for the submission flow and [`docs/fixer-schema.yaml`](docs/fixer-schema.yaml) for the annotated format reference.

## Getting Started

### Browse Fixes

Explore the [`fixes/`](fixes/) directory to find community-contributed AI mission fixes organized by category.

### Import a Fix

1. Copy the fix file from this repository (mission files are JSON; hand-authored YAML submissions are also accepted, see [CONTRIBUTING.md](CONTRIBUTING.md))
2. In KubeStellar Console, open the **AI Missions** panel (the sparkle icon in the top navbar), click the **+** button, and choose **Browse Community** — this repository's catalog opens as the *KubeStellar Community* tree
3. Either drag the copied file onto the *Drop mission file (JSON, YAML, MD) or click to browse* zone at the bottom of the sidebar, or click the download icon on any listed mission file to import it directly
4. The mission is ready to run in your environment

### Share Your Fix

1. Create a successful AI mission in KubeStellar Console
2. Save the resolution, open it from the mission's **All Saved** history, and use the row's **Submit** button (book icon, titled *Submit to KB* in its dialog) to open a pre-filled PR against this repository, or the export button (download icon) to download the mission JSON
3. Fork this repo and add your fix to the appropriate category under `fixes/`
4. Submit a PR with a description of what the mission fixes

See [CONTRIBUTING.md](CONTRIBUTING.md) for detailed submission guidelines.

## Operational Runbooks

In addition to community-contributed fixes, this repository ships a curated `runbooks/` catalog for deterministic day-2 operations. These runbooks use the same `kc-mission-v1` format as fixes, but they are written for repeatable operational tasks such as upgrades, restores, certificate rotation, and RBAC remediation.

Browse [`runbooks/`](runbooks/) or start with [`runbooks/README.md`](runbooks/README.md) for authoring expectations and operational context.

| Runbook | Purpose |
|---------|---------|
| [`install-kubestellar-controller.json`](runbooks/install-kubestellar-controller.json) | Install the KubeStellar core controller in standalone mode with Helm. |
| [`upgrade-kubestellar-controller.json`](runbooks/upgrade-kubestellar-controller.json) | Perform an in-place KubeStellar controller Helm upgrade with health gates and rollback readiness. |
| [`rollback-kubestellar-controller.json`](runbooks/rollback-kubestellar-controller.json) | Roll back `kubestellar-core` to a known-good Helm revision after a failed or regressing upgrade. |
| [`certificate-rotation.json`](runbooks/certificate-rotation.json) | Rotate kubeadm control-plane certificates, refresh kubeconfig, and clear expired credential issues. |
| [`cluster-upgrade.json`](runbooks/cluster-upgrade.json) | Upgrade a kubeadm-managed cluster with prechecks, package updates, and post-upgrade validation. |
| [`node-drain.json`](runbooks/node-drain.json) | Cordon, drain, validate, and restore a node during planned maintenance. |
| [`rbac-audit.json`](runbooks/rbac-audit.json) | Audit RBAC access and apply least-privilege remediation for `RBAC_DENIED` failures. |
| [`disaster-recovery.json`](runbooks/disaster-recovery.json) | Back up and restore kubeadm etcd state during disaster recovery for self-managed control planes. |
| [`restore-etcd-snapshot.json`](runbooks/restore-etcd-snapshot.json) | Restore a Kubernetes control plane from an existing etcd snapshot with rollback safeguards. |
| [`restore-velero-backup.json`](runbooks/restore-velero-backup.json) | Restore namespaces, volumes, and workloads from a completed Velero backup. |
| [`verify-cnpg-backup.json`](runbooks/verify-cnpg-backup.json) | Verify a CloudNativePG Barman backup with a disposable restore, application-data assertions, and cleanup checks. |
| [`incident-response-index-publish-failure.md`](runbooks/incident-response-index-publish-failure.md) | Detect and recover from a bad `fixes/index.json` auto-publish that broke the Console KB page. |
| [`incident-response-search-state-corruption.md`](runbooks/incident-response-search-state-corruption.md) | Detect and recover from a corrupted `search-state.json` pushed directly to `master` by the `CNCF Mission Generation` workflow. |
| [`incident-response-unsafe-mission-merge.md`](runbooks/incident-response-unsafe-mission-merge.md) | Detect and recover from a mission merged via `--admin` auto-merge that bypassed `Mission Safety Scan`/`Validate Mission Schema`. |
| [`incident-response-scheduled-workflow-failure.md`](runbooks/incident-response-scheduled-workflow-failure.md) | Manually detect and respond to a silent job failure (or missing run) in a scheduled/publish workflow. |
| [`incident-response-scheduled-workflow-failure/`](runbooks/incident-response-scheduled-workflow-failure) | The same runbook, split into four section files (#4145): scope and the correlated `startup_failure` burst class, the push-triggered test-failure class, detection and response, and the tracked prevention specs. |
| [`fuzz-yml-ci-summary-gap.md`](runbooks/fuzz-yml-ci-summary-gap.md) | **Resolved (historical context only)** — `fuzz.yml`'s missing `$GITHUB_STEP_SUMMARY` output (#3316) was fixed by PR #3431 with a different implementation than the diff preserved here; kept for how the gap was first analyzed, not a pending action. |
| [`postmortem-2026-08-stale-workflow-startup-failure.md`](runbooks/postmortem-2026-08-stale-workflow-startup-failure.md) | Filled-in postmortem for the `stale.yml`/`add-help-wanted.yml` `startup_failure` incident (2026-08-27 to 2026-08-30, #3057/#3058/#3071/#3074) — a worked example of the detection gap (no automated alert on a scheduled workflow's own job failure) that `scheduled-workflow-failure-issue.yml` closed on 2026-10-07 (PR #3719); the postmortem's remaining value is historical. |
| [`postmortem-2026-09-pr-verifier-chronic-startup-failure.md`](runbooks/postmortem-2026-09-pr-verifier-chronic-startup-failure.md) | Retrospective covering `pr-verifier.yml`'s five recorded `startup_failure` incidents since June 2026 (fifth and last fixed 2026-09-17 by #3441) and why no safeguard against recurrence has been added. |
| [`POSTMORTEM_TEMPLATE.md`](runbooks/POSTMORTEM_TEMPLATE.md) | Template for writing up any repository-operations incident. |

You can import runbooks into KubeStellar Console the same way you import fixes: copy the mission file, open the **AI Missions** panel's **Browse Community** browser (see [Import a Fix](#import-a-fix)), and drop the JSON payload into the sidebar's upload zone.

See [`docs/slo.md`](docs/slo.md) for the SLIs/SLOs behind the mission index publish/validation pipeline these incident-response runbooks protect.

## Fix Categories

Add new fixes under the category whose scope best matches the problem you solved. If a fix clearly matches an existing category, keep related missions together there instead of creating a new top-level directory.

| Category | Scope | Example fix type |
|----------|-------|------------------|
| `cncf-generated/` | Auto-generated fixer missions grouped by CNCF project and maintained by repository automation. | A generated Alertmanager or Argo CD bug-fix mission sourced from upstream issue data. |
| `cncf-install/` | Install missions for CNCF projects. | Installing cert-manager, Cilium, or another CNCF project into a cluster. |
| `cost-optimization/` | Resource efficiency, right-sizing, and spend reduction guidance. | Reducing idle capacity or tuning requests and limits. |
| `llm-d/` | Missions for the LLM-D stack and related AI inference components. | Installing inference scheduling, benchmark, or prefix-cache features. |
| `multi-cluster/` | Cross-cluster deployment, federation, placement, and sync patterns. | Setting up multi-tenancy or propagating workloads across clusters. |
| `networking/` | Service mesh, ingress, DNS, traffic, and connectivity fixes. | Repairing a NetworkPolicy or cross-namespace service path. |
| `observability/` | Monitoring, logging, tracing, and alerting workflows. | Adding cluster diagnostics dashboards or alert investigation steps. |
| `orbit/` | KubeStellar Orbit operational tasks and lifecycle checks. | Orbit backup verification, certificate rotation, or version-drift checks. |
| `platform-install/` | Auto-generated install missions for Kubernetes platforms, distributions, and operators. | Installing Agones, CloudNativePG, or a managed-platform add-on. |
| `security/` | RBAC, secret management, policy, and vulnerability remediation. | Fixing an RBAC denial or remediating a published CVE. |
| `troubleshooting/` | General diagnostic and recovery missions. | Restoring expired credentials, pruning kubeconfig entries, or etcd backup checks. |
| `workloads/` | Application deployment, rollout, storage, and workload behavior fixes. | Migrating workload storage or updating deployment patterns. |

### Category Notes

- **Choosing a category:** pick the directory that matches the dominant user problem, not every tag a mission might include. For example, an RBAC error belongs in `security/` even if it happens during a multi-cluster workflow.
- **General diagnostics:** add new diagnostic and recovery fixes under `fixes/troubleshooting/`.
- **`fixes/index.json`:** this file is auto-generated by `node scripts/build-index.mjs` and is refreshed by the `Build Mission Index` GitHub Actions workflow whenever `fixes/**` or `runbooks/**` changes land on `master` (excluding `fixes/index.json` itself). Do not edit it by hand.

## Part of the KubeStellar Ecosystem

| Repository | Description |
|------------|-------------|
| [kubestellar/kubestellar](https://github.com/kubestellar/kubestellar) | Core multi-cluster orchestration engine (BindingPolicy, WDS, ITS, WEC) |
| [kubestellar/console](https://github.com/kubestellar/console) | AI-powered multi-cluster Kubernetes dashboard |
| [kubestellar/console-marketplace](https://github.com/kubestellar/console-marketplace) | Community dashboards, card presets, and themes |
| **kubestellar/console-kb** (this repo) | AI mission knowledge base — share and discover fixes |
| [kubestellar/kubestellar-mcp](https://github.com/kubestellar/kubestellar-mcp) | MCP server — AI agent tooling for Claude, Cursor, Windsurf, VS Code |

## Contributing

We welcome contributions! Whether you're sharing a fix that saved you hours of debugging or improving an existing fix, every contribution helps the community. The direction the catalog is heading - the community-contribution flywheel, import-driven curation, and the generated-catalog scope - is in [ROADMAP.md](ROADMAP.md).

Please see [CONTRIBUTING.md](CONTRIBUTING.md) for details on submitting fixes, local validation, and the purpose of generated repository files such as `generation-report.md` and `search-state.json`.

## License

This project is licensed under the Apache License 2.0 - see the [LICENSE](LICENSE) file for details.

## Community

KubeStellar is a CNCF sandbox project with an active community, and this repository is part of it. The channels below are the parent project's; they are where console-kb development is discussed too.

- Instantly get access to our documents and meeting invites at [kubestellar.io/joinus](https://kubestellar.io/joinus)
- The [`#kubestellar-dev` channel](https://cloud-native.slack.com/archives/C097094RZ3M) in the [CNCF Slack workspace](https://slack.cncf.io/)
- The [kubestellar-dev](https://groups.google.com/g/kubestellar-dev) mailing list for development discussions and the [kubestellar-users](https://groups.google.com/g/kubestellar-users) mailing list for user discussions
- The [community meetings page](https://kubestellar.io/docs/community/community-meetings) for calendar, agendas, notes, and recordings
- [Website](https://kubestellar.io)
- [Console Documentation](https://github.com/kubestellar/console#readme)

# Contributing to Console KB

Welcome! The Console KB (Knowledge Base) is the community hub for sharing AI mission fixes created in the [KubeStellar Console](https://github.com/kubestellar/console). This repository contains mission definition files that users can import directly into their Console to solve common Kubernetes challenges.

We're grateful for your interest in contributing! Whether you're sharing a fix that saved you hours of debugging, improving an existing mission, or enhancing documentation, your contributions help the entire community.

If you have any questions, please reach out to us on [Slack](https://cloud-native.slack.com/archives/C097094RZ3M).

## What is Console KB?

This repository stores **fixer mission files** — self-contained AI mission definitions that include:

- AI prompt and mission parameters
- Step-by-step instructions for solving a specific Kubernetes problem
- Prerequisites (cluster setup, CRDs, tools)
- Validation commands to verify success
- Tags and metadata for discovery

Users import these fixes into KubeStellar Console to:
- Save tokens by reusing proven fixes instead of re-prompting AI
- Discover community-tested solutions to common challenges
- Learn from real-world multi-cluster Kubernetes problem-solving

## How to Contribute a Fix

### 1. Create or Refine a Mission in KubeStellar Console

1. Use KubeStellar Console's AI Missions to solve a Kubernetes problem
2. Test and validate the mission works in your environment
3. Save the resolution from the mission chat (*Save this resolution for next time?*), then export it from the **All Saved** history (download icon) or use the row's **Submit** button (book icon) to open a pre-filled PR against this repository

### 2. Prepare Your Fixer File

Your fixer file must conform to the `kc-mission-v1` format:

- **Format**: JSON (`.json`) or YAML (`.yaml` / `.yml`)
  - YAML is preferred for hand-authored fixes because it supports comments
- **Naming**: Use kebab-case for the filename and `name` field (e.g., `install-cert-manager.yaml`)
- **Required fields**: `version`, `name`, `mission`
- **Author fields**: set `author` to the human contributor's name (and `authorGithub` to their GitHub handle) so the catalog's community-vs-generated author split stays meaningful (#4087); automation and placeholder labels are excluded from the community count
- **Schema reference**: [`docs/fixer-schema.yaml`](docs/fixer-schema.yaml) contains the complete annotated field reference and example (note: beyond schema validity, every mission is also scored against the 60/100 quality bar described in Step 3)
- **Publish category**: the category a mission publishes under in `fixes/index.json` (and therefore the Console KB page) defaults to the file's `fixes/<directory>/` segment and can be overridden per-mission with a top-level `category` field (or `metadata.category`); the declared value need not match any `fixes/` directory and does not move the file. Shipped examples: [`fixes/troubleshooting/etcd-backup.json`](fixes/troubleshooting/etcd-backup.json) declares `metadata.category: "cluster-operations"` and [`fixes/workloads/storage-migration.json`](fixes/workloads/storage-migration.json) declares `metadata.category: "storage"`
- **Local validation**: Before opening a PR, run the mission validator described in Step 3 (`npm run validate` or `node scripts/validate-schema.mjs <path>`) to catch schema issues early

**Minimal example:**

```yaml
version: "kc-mission-v1"
name: "install-cert-manager"
missionClass: "install"

mission:
  title: "Install cert-manager"
  description: "Install cert-manager for automated TLS certificate management"
  type: "deploy"
  status: "completed"
  estimatedMinutes: 10

  steps:
    - title: "Apply cert-manager manifests"
      description: "Install cert-manager using kubectl"
      commands:
        - "kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.0/cert-manager.yaml"

  resolution:
    summary: "cert-manager installed successfully and all pods are running"
    codeSnippets:
      - "kubectl get pods -n cert-manager"

metadata:
  tags:
    - "cert-manager"
    - "tls"
    - "security"
  difficulty: "beginner"
  platform: "kubernetes"

prerequisites:
  kubernetes: ">=1.24"
  tools:
    - "kubectl"
```

### 3. Validate Your Fix or Runbook Locally

Before submitting, run the mission validation and repository checks that back the automation in `scripts/`.

#### Install validation tooling

```bash
cd scripts
npm install
```

#### Validate schema for your changed file

Run schema validation from the repository root so paths match CI:

```bash
# From the repository root
node scripts/validate-schema.mjs fixes/your-category/your-fix.yaml

# Runbooks use the same validator
node scripts/validate-schema.mjs runbooks/your-runbook.json
```

If you prefer npm scripts, the equivalent command is:

```bash
cd scripts
npm run validate -- ../fixes/your-category/your-fix.yaml
# or
npm run validate -- ../runbooks/your-runbook.json
```

#### Run the script test suite

```bash
cd scripts
npm run test
```

The `mission-executor-execute-mission` tests import the executor once with
dry-run settings for their common cases. Its timeout case imports a separate
module graph because `MISSION_TIMEOUT_MS` is captured at import time. When
adding cases that change import-time settings, isolate that import rather than
resetting the shared module graph before every test.

A fourth ratchet rides inside the same `npm test`: the slow-shaped-test timeout
gate (`scripts/__tests__/slow-shaped-test-timeout-drift.test.mjs`, issue #4328's
accepted Option A) walks every `scripts/__tests__/*.test.mjs` and fails when a
"slow-shaped" file carries no explicit per-test timeout. A slow shape is a test
whose per-test wall cost can approach vitest's 5000ms default `testTimeout` on
a loaded runner: a subprocess spawn of a script/CLI inside an `it()` body, a
module-graph re-import (`vi.resetModules()` + dynamic import, wherever in the
file the call sits), or an enumeration of the real `fixes`/`runbooks/` catalog
or repository tree - including one performed inside a driven CLI's `main()`
(issue #4340 widened the detector after two shapes escaped the it()-body-only
reading) and including one defined in a helper BEFORE the file's first `it()`
token, which no it()-to-it() block span can cover (issue #4492 widened the
detector again after both of one session's 5000ms flakes sat in files the
per-block walk read as unshaped; the helper region is walked file-level, and a
`readdirSync` over an identifier resolves through its const initializer so an
indirect catalog walk counts too). Such a
test ships green on a quiet runner and red on a loaded one (seven prior
instances: #3156/#3851/#3903, #3387, #4191, #4316, #4326), so the gate asks
every flagged file to carry a recognized timeout: `vi.setConfig({ testTimeout
})`, a `{ timeout: <n> }` options object on the `describe`/`it` (preferred at
describe level, so an unprotected sibling test in the same file cannot hide
behind a protected one), or the legacy trailing-number form. Only for a
file reviewed as honestly sub-second per test, an entry in
`scripts/slow-shaped-test-exemptions.json` carrying its measured reason. Ledger
entries are not permanent: the gate fails an entry whose file is gone, already
carries a timeout, or no longer has a slow shape, and the four files the gate
was filed against (#4329's timeouts) must never ride it.

#### Run integration testing for install missions

For install missions, run the mission executor against a disposable cluster (for example, Kind) before opening your PR. This mirrors the integration-style validation done by automation.

```bash
# From the repository root
export LLM_BASE_URL=<proxy-base-url>   # e.g. https://llm-proxy.example.com/v1
export LLM_API_KEY=<proxy-api-key>
export LLM_MODEL=<model-name>          # optional, defaults to gpt-4o-mini
export KUBECONFIG=~/.kube/config
node scripts/mission-executor.mjs fixes/your-category/your-install-mission.json
```

The executor drives step extraction and failure diagnosis through an
OpenAI-compatible LLM proxy configured exclusively via these env vars
(`scripts/lib/llm-proxy-config.mjs` — the same proxy the scheduled
generation workflows use through their `LLM_BASE_URL`/`LLM_API_KEY` repo
secrets; see `cncf-install-gen.yml`). A local proxy or any
OpenAI-compatible endpoint works: the base URL must be https (http only
on loopback), `/chat/completions` is appended unless already present,
and `LLM_MODEL` is optional. The executor fails fast with a structured
error before touching the cluster when the env is unset. The executor
never reads `GITHUB_TOKEN`; the older guidance to export it predates
the #3702 proxy migration.

You can validate command extraction without executing cluster changes by enabling dry-run mode:

```bash
DRY_RUN=true node scripts/mission-executor.mjs fixes/your-category/your-install-mission.json
```

#### Optional: run the mission scanner locally

This mirrors the PR scanning workflow and catches schema or safety issues before you open a pull request, including `$()` command-injection strings and base64-obfuscated payloads (checks the Mission Safety Scan below does not carry):

```bash
# From the repository root
node scripts/scan-pr.mjs fixes/your-category/your-fix.yaml
# or
node scripts/scan-pr.mjs runbooks/your-runbook.json
```

Every run also writes `scan-results.md` at the repository root — the same file the `Scan Mission Files` workflow reads on the runner to build its PR comment. A local run leaves it behind as a scratch file; it is gitignored, so leave it or delete it, but never commit it.

One caveat when the file you touched is already on `master`: the malicious-content
checks (curl pipes, backticks, privileged containers and the like) fire on some
shipped catalog files - the runbook that quotes Helm's official install script, a
mission whose pod spec documents `privileged: true` - so a red here on a file you
did not author is pre-existing catalog debt, not your diff's fault. The weekly
`--all` run the workflow performs skips exactly these checks, which is why the
debt sits dormant until a PR touches the file. The catalog-wide coherence gate
(`node scripts/mission-safety-catalog-scan.mjs` from the repository root) pins
that dormant surface with a ratchet baseline
(`scripts/mission-safety-catalog-malicious-baseline.json`), so whether a file
carries pre-existing debt is a one-command check. Check whether the flagged
string is one you introduced; if it is not, point at the finding in your PR
description and proceed.

#### Run the other PR gates locally

Every check that will judge your PR has a local entry point. Running them before pushing saves a review round-trip:

```bash
# From the repository root

# Mission Safety Scan: dangerous-command patterns (curl|bash from
# non-allow-listed hosts, placeholder images, dangerous deletes). A
# distinct check from Scan Mission Files above, which carries the $()
# command-injection and base64-obfuscation checks; exit 0 = pass.
node scripts/mission-safety-scan.mjs fixes/your-category/your-fix.yaml

# Mission Content Validation: skeleton steps, unreachable Helm repos,
# missing inline manifests, container image references. NOTE: makes the
# same network calls the workflow makes (Helm index.yaml fetches, crane
# digest lookups, HTTP HEAD probes), so it is not an offline check.
node scripts/mission-content-validation.mjs fixes/your-category/your-fix.json

# KB Quality Enforcement: scores the mission against the quality bar
# (see below). Exit 1 = below threshold.
node scripts/test-kb-quality-ci.mjs fixes/your-category/your-fix.json
```

For changes under `scripts/`, the `Scripts Tests` check also carries two ratchets that run from the `scripts/` directory:

```bash
cd scripts

# jscpd duplication ratchet: fails only when the clone count grows past
# scripts/jscpd-baseline.json (existing debt never fails; a PR that
# lowers duplication should lower the baseline in the same PR).
npm run duplication-check

# Exec-site ledger: every subprocess call site under scripts/ must be
# listed in .github/exec-sites.txt with its named validators. A NEW or
# MOVED exec site fails until a maintainer reviews it and the ledger is
# updated - see the ledger file's header for the format.
node check-exec-sites-ledger.mjs --strict
```

A third ratchet rides inside `npm test` itself: when the vitest coverage collector runs (CI always, locally via `CI_COVERAGE=1`), `scripts/ci-test-summary.mjs` compares each top-level `scripts/*.mjs` CLI entry point's measured statements percentage against the per-file floor table `CLI_ENTRY_FLOORS` in `scripts/lib/ci-test-summary.mjs` (issue #4149). v8 coverage does not attribute a spawned child process's execution to the file under test, so a CLI mode tested only through `spawnSync` measures as uncovered — the per-file floor is what fails that PR instead of a follow-up finding. A new top-level `scripts/*.mjs` file must add its floor to the table in the same PR (the gate names un-enumerated files); a suite that raises a file's coverage should bump its floor in the same PR. Floors move up, never down.

A fourth ratchet rides inside the same suite: the slow-shaped-test timeout
gate (`scripts/__tests__/slow-shaped-test-timeout-drift.test.mjs`, issue
#4328's accepted Option A), described under "Run the script test suite" above.
It needs no separate command: it reddens `npm test` itself when a new
spawn/re-import/catalog-walk test file lands with no explicit timeout and no
measured exemption entry.

#### The quality bar

`KB Quality Enforcement` scores every changed mission on five dimensions (clarity, completeness, correctness, structure, observability) and fails below **60/100** (`MIN_SCORE` in `scripts/advanced-quality-scorer.mjs`). The scorer prints the per-dimension breakdown and actionable suggestions; the most common miss is observability, which wants expected outputs or log checks in the resolution. The threshold can be overridden locally via the `KB_QUALITY_THRESHOLD` environment variable for tuning experiments, but CI always uses the default.

#### What CI checks run on pull requests?

The repository runs these checks automatically on PRs (the full required-checks list for `master`, including the `actionlint` and CodeQL checks that run on `.github/workflows/**` PRs, is in [`docs/BRANCH_PROTECTION.md`](docs/BRANCH_PROTECTION.md)):

- **Validate Mission Schema** (`.github/workflows/validate-schema.yml`) — checks changed `fixes/` and `runbooks/` files with `scripts/validate-schema.mjs`
- **Scan Mission Files** (`.github/workflows/scan-missions.yml`) — runs `scripts/scan-pr.mjs` against changed mission files
- **Mission Safety Scan** (`.github/workflows/mission-safety-scan.yml`) — checks changed `fixes/` and `runbooks/` files for dangerous command patterns with `scripts/mission-safety-scan.mjs`
- **Mission Content Validation** (`.github/workflows/mission-content-validation.yml`) — validates changed JSON mission content and referenced assets
- **KB Quality Enforcement** (`.github/workflows/kb-quality-enforcement.yml`) — scores changed JSON KB entries against the quality threshold (60/100)
- **Scripts Tests** (`.github/workflows/scripts-tests.yml`) — runs the `scripts/` vitest suite plus the jscpd duplication ratchet and the exec-site ledger; triggers on PRs to `master` for any file, not only `scripts/`

**Checklist:**
- [ ] File uses `kc-mission-v1` format
- [ ] `name` field matches filename (without extension) in kebab-case
- [ ] All required fields are present (`version`, `name`, `mission`)
- [ ] `node scripts/validate-schema.mjs <path>` passes for every changed fix or runbook
- [ ] `node scripts/mission-safety-scan.mjs <path>` and `node scripts/test-kb-quality-ci.mjs <path>` pass for every changed mission
- [ ] `cd scripts && npm run test` passes (plus `npm run duplication-check` and `node check-exec-sites-ledger.mjs --strict` when `scripts/` changed)
- [ ] Install missions have integration validation via `node scripts/mission-executor.mjs <path>`
- [ ] Mission has been tested in a real environment
- [ ] Tags and metadata accurately describe the fix
- [ ] Prerequisites clearly state what's needed to run the mission

## Generated Automation Files

One tracked file in the repository root is written by the CNCF mission generation automation; one further run output is written on every generation run but is **not** tracked. Neither is a hand-authored content file.

### `generation-report.md` (untracked, gitignored)

- **Purpose:** Human-readable summary of a CNCF mission generation run.
- **Produced by:** `node scripts/generate-cncf-missions.mjs` from the repository root and the `.github/workflows/cncf-mission-gen.yml` workflow.
- **What it contains:** Run timestamp, mission/PR counts, skipped/error totals, per-project summary rows, and links to created Copilot issues or PRs. Batched CI runs create `generation-report-<batch>.md` files that the workflow's `collect` job merges into a top-level report on the runner.
- **How to read it:** From the workflow run page, not the repository: the run's **Artifacts** (`report-batch-*`) carry the per-batch reports, and the run's step summary aggregates the mission/skipped/error counts. A merged top-level report never leaves the runner.
- **Why it is not tracked:** A committed copy went stale for 8 months with broken `[#undefined]` PR links (issue #3901), so PR #3902 removed it and added `generation-report.md` / `generation-report-*.md` to `.gitignore`. A local generator run writes the file, but it cannot be committed, by design; do not force it in with `git add -f`.
- **PR expectation:** No PR should carry this file. If you changed generation logic and reran the generator locally, read the local report and leave it untracked.

### `search-state.json` (tracked)

- **Purpose:** Persistent search ledger for incremental mission generation.
- **Produced by:** `scripts/sources/search-state.mjs`, which is used by `scripts/generate-cncf-missions.mjs`.
- **What it contains:** A versioned JSON object keyed by source repository and knowledge source (`github-issues`, `github-discussions`, `reddit`, `stackoverflow`). Each entry stores `lastSearched`, `processedIds`, and `cursor` so later runs can skip already-processed items and continue pagination safely.
- **How to maintain it:** Do **not** edit it manually unless you are intentionally resetting or repairing generator state. The GitHub Actions workflow merges batch outputs and commits updated search state automatically when generation runs succeed.
- **PR expectation:** For normal contributor PRs, leave this file alone. Only include changes when your work specifically targets the generator or its state-management behavior.

### Regenerating these files

If you are working on the generation pipeline itself:

```bash
cd scripts
npm install
cd ..
node scripts/generate-cncf-missions.mjs
```

Run the generator from the **repository root** so it updates the tracked root-level file (`search-state.json`) and the generated mission directories in the correct locations. The `generation-report.md` it writes is untracked run output (see above); `.gitignore` already keeps it out of your commits.

### CI enforcement status

- Normal contribution PR checks do **not** require contributors to regenerate these files.
- The CNCF mission generation workflow is the automation that updates them.
- `search-state.json` is the file that the workflow currently persists back to the repository; reports are also used as workflow artifacts and summaries.

### Do not commit local scratch notes

If you write a local scratch file while investigating or manually fixing a
workflow, CI failure, or PR (e.g. `WORKFLOW_FIX.md`, `pr-body.txt`), do not
commit it — it is not part of the tracked mission content or generated
automation files above, and it stops being maintained the moment the PR
merges, so it silently goes stale and misleads future readers. `.gitignore`
excludes the common `WORKFLOW_FIX.md`/`pr-body.txt` patterns for this reason
(see issue #3260, which removed one such stale file that had been
accidentally committed in #3159).

### 4. Add Your Fix to the Repository

1. **Fork this repository**
2. **Choose the appropriate category** under `fixes/`:

   | Category | Description |
   |----------|-------------|
   | `multi-cluster/` | Cross-cluster deployment, federation, sync patterns |
   | `security/` | RBAC, network policies, secret management |
   | `networking/` | Service mesh, ingress, DNS, connectivity |
   | `observability/` | Monitoring, logging, alerting |
   | `workloads/` | Application deployment strategies |
   | `troubleshooting/` | Diagnostic missions for common issues |
   | `cost-optimization/` | Resource right-sizing, cluster efficiency |
   | `orbit/` | KubeStellar-specific orbit configuration |
   | `llm-d/` | LLM-D stack and related AI inference components (hand-contributed) |
   | `cncf-generated/` | Auto-generated fixer missions from CNCF project issue data (managed by automation) |
   | `cncf-install/` | Install missions for CNCF projects (managed by automation) |
   | `platform-install/` | Auto-generated install missions for Kubernetes platforms, distributions, and operators (managed by automation) |

   The last three categories (`cncf-generated/`, `cncf-install/`, `platform-install/`) are owned by the generation workflows ([`cncf-mission-gen.yml`](.github/workflows/cncf-mission-gen.yml), [`cncf-install-gen.yml`](.github/workflows/cncf-install-gen.yml), [`platform-install-gen.yml`](.github/workflows/platform-install-gen.yml)); do not target them with a hand-authored PR. The root [README](README.md) carries the same category table with scope examples.

3. **Add your file** to the appropriate category:
   ```bash
   # Example: adding a cert-manager installation fix
   cp my-fix.yaml fixes/security/install-cert-manager.yaml
   ```

4. **Test the file can be imported**: If you have access to a KubeStellar Console instance, test importing your fix to ensure it loads correctly

### 5. Submit Your Pull Request

1. **Commit with DCO sign-off** (required):
   ```bash
   git add fixes/your-category/your-fix-file.yaml
   git commit -s -m "Add [mission name] fix"
   git push origin your-branch-name
   ```

2. **Create a pull request** with:
   - **Title**: Brief description of the fix (e.g., "Add cert-manager installation fix")
   - **Description**: Include:
     - What problem the mission solves
     - What Kubernetes version(s) you tested it on
     - Any special prerequisites or environment requirements
     - Link to any related issues

#### Splitting a fix into a script half and a workflow half

Many automation fixes in this repository split naturally into a pushable
**script half** (`scripts/*.mjs`, its tests, docs) and a **workflow half** (an
edit to `.github/workflows/*.yml` that needs a workflows-capable lane or a
maintainer, because the App tier most automation lanes run on cannot push
workflow files). When your PR lands only the script half:

- **Never close the tracker issue.** Use `Refs #N (workflow half remains;
  needs workflows lane)` in the PR body, not `Closes #N` / `Fixes #N`.
  GitHub's closing keywords are file-blind: a scripts-only merge closes the
  issue exactly like a complete fix does, and the workflow half's exact
  replacement YAML is then readable only inside a closed issue. This has
  orphaned specs three times already (#3980, #4030, #4063), each time by one
  word of drift in an otherwise-correct PR body that stated the workflow half
  remained.
- **Carry the spec in-repo**: the workflow half's exact YAML belongs in the
  tracker issue body (or the runbook's "Prevention (specs tracked, not
  implemented)" section, the convention `runbooks/incident-response-scheduled-workflow-failure/prevention-specs.md`
  established), never only in a PR body — PRs merge, issues close, runbooks
  stay. A closed issue is not a durable home for a spec (#3992).
- `scripts/__tests__/workflow-half-tracker-drift.test.mjs` pins this rule:
  while any of the known workflow halves has no workflow file invoking its
  tested mode, that half's spec must stay pointed at from an open tracker
  or a runbook spec section the docs name. The suite enumerates every
  half the runbook's Prevention section carries (derived from the
  runbook's own spec headings, so the list never needs a manual
  spec-number refresh), so a new spec filed there extends the suite's
  `SPLIT_HALVES` list in the same change; the two lists must not be
  allowed to diverge.

**Example PR description:**

```markdown
## Summary
Adds a mission fix for installing cert-manager on Kubernetes clusters.

## Problem Solved
Automates cert-manager installation and verification, saving users from manual YAML application and pod checking.

## Testing
- Tested on Kubernetes 1.28 and 1.29
- Verified in GKE and EKS clusters
- All cert-manager pods start successfully

## Prerequisites
- Kubernetes cluster >=1.24
- kubectl configured
```

## Developer Certificate of Origin (DCO)

All commits must be signed off to indicate your agreement with the [Developer Certificate of Origin](https://developercertificate.org/):

```bash
git commit -s -m "Your commit message"
```

The `-s` flag adds a "Signed-off-by" line to your commit message automatically.

## Review and Security Policy

Beyond DCO sign-off, every change goes through the review requirements in
[`docs/security/code-review-policy.md`](docs/security/code-review-policy.md) (code owner
approvals, the `[HOTFIX]` path, and how branch protection enforces the policy), and the
recommended `master` branch protection rules live in
[`docs/BRANCH_PROTECTION.md`](docs/BRANCH_PROTECTION.md).

## Improving Existing Fixes

Found a bug or improvement in an existing fix?

1. Open an issue describing the problem
2. Submit a PR with your improvements
3. Include testing details in your PR description

## Repository Structure

```
console-kb/
├── fixes/                    # Community-contributed mission fixes
│   ├── multi-cluster/        # Cross-cluster patterns
│   ├── security/             # Security-related fixes
│   ├── networking/           # Network configuration
│   ├── observability/        # Monitoring and logging
│   ├── workloads/            # Application deployment
│   ├── troubleshooting/      # Diagnostic missions
│   ├── cost-optimization/    # Resource optimization
│   ├── orbit/                # KubeStellar orbit configs
│   ├── llm-d/                # LLM-D stack components (hand-contributed)
│   ├── cncf-generated/       # Auto-generated from CNCF project issue data
│   ├── cncf-install/         # Auto-generated CNCF project install missions
│   └── platform-install/     # Auto-generated platform install missions
├── runbooks/                 # Operational runbooks (same kc-mission-v1 format)
├── docs/                     # Documentation
│   ├── fixer-schema.yaml     # Authoritative format reference
│   ├── slo.md                # SLIs/SLOs for the publish pipeline
│   ├── BRANCH_PROTECTION.md  # Recommended branch protection settings
│   └── security/             # Branch protection and code review policy
├── scripts/                  # Validation and automation scripts
├── CONTRIBUTING.md           # This guide
└── README.md                 # Repository overview
```

## Slash Commands for Issue/PR Management

KubeStellar uses Prow and GitHub bots to help manage issues and pull requests:

**Issue Management:**
- `/assign` - Assign the issue to yourself
- `/unassign` - Remove your assignment
- `/good-first-issue` - Add the "good first issue" label
- `/help-wanted` - Add the "help wanted" label

**Pull Request Review:**
- `/lgtm` - Indicate "looks good to me"
- `/approve` - Approve the PR for merging
- `/hold` - Prevent the PR from being merged
- `/unhold` - Remove the hold

## Getting Help

- **Slack**: [#kubestellar-dev on CNCF Slack](https://cloud-native.slack.com/archives/C097094RZ3M)
- **Issues**: [GitHub Issues](https://github.com/kubestellar/console-kb/issues)
- **Documentation**: [Console Documentation](https://github.com/kubestellar/console#readme)

## Code of Conduct

Please refer to the KubeStellar [Code of Conduct](https://github.com/kubestellar/.github/blob/main/CODE_OF_CONDUCT.md).

---

Thank you for contributing to Console KB! Every fix you share helps developers worldwide solve Kubernetes challenges more efficiently. 🚀

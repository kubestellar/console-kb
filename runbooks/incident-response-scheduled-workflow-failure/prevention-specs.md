# Incident Response: Scheduled/Publish Workflow Job Failure — part 4

<!-- Part 4 of the split runbook (#4145): Prevention (specs tracked, not implemented by this runbook). Index: ./README.md -->

## Prevention (specs tracked, not implemented by this runbook)

Several detection gaps above have fully specified fixes that live under
`.github/workflows/**`. Each was originally filed in an issue whose
docs-only companion PR closed it, which orphaned the spec inside a
closed issue; this section is the durable in-repo home for those
specs, so a workflows-capable lane (label `hive/workflows-lane`) or a
maintainer can apply them mechanically without archaeology. Each spec
names its origin issue for the full rationale and evidence.

### Spec 1: hourly Actions-API `startup_failure` patrol (from #3980)

**Landed 2026-12-07** (the workflow-file half of #4048's split, applied
by a workflows-capable lane): `.github/workflows/startup-failure-patrol.yml`
exists and wires the tested `list-runs`/`patrol-body` modes of
`scripts/startup-failure-patrol.mjs` exactly as the spec's shape
prescribes - the one deliberate deviation is the cadence: daily at
08:13 UTC on the script's 26-hour lookback rather than hourly, matching
the sibling repos' landed patrols (kubestellar/homebrew-tap,
kubestellar/console-marketplace, kubestellar/kubestellar-mcp) instead
of this spec's earlier hourly proposal; a 26-hour window on a daily
cadence still never misses a burst that straddles two patrol runs. The
prose and YAML that follow describe the pre-landing spec and are kept
as the record of what this spec closed and why the patrol is shaped
the way it is.

**Feedback loop into the alert, verified 2026-12-07**: the alert
workflow's watch list (`scheduled-workflow-failure-issue.yml`, added to
by #4068 in the same landing) now names "Startup Failure Patrol" and
"Alert Workflow Canary", but its job gate is
`(failure AND (schedule OR name == 'Build Mission Index' OR (push AND
Fuzzing/Scripts Tests))) OR startup_failure`. Patrol and canary runs
are `schedule`/`workflow_dispatch`-event runs whose conclusions are
`success` or `failure`, so a healthy patrol never trips the gate (the
gate skips `success`) and a `failure` of either pages through the
`failure AND schedule` arm - the wiring is correct. Recording this
here because a patrol that never trips the alert is not evidence of
non-coverage: the only signals the alert can carry for these two
workflows are their own `failure` conclusions, and a patrol that
finds nothing (clean window) or finds bursts (its job) both exit 0.
A dead patrol is caught by the alert canary's
`Check startup-failure patrol ran in last 24h` step (spec 10 below,
landed from #4135): the canary job now also counts the PATROL's own
runs through the tested `patrol-canary-run-count` mode and alarms on
a zero-run window, so a patrol that silently stops being scheduled
files the same `Workflow failure: Startup Failure Patrol` tracker a
failing patrol run already files (previously only the manual history
check below detected it - the same liveness hole the canary closed
for the alert itself, one workflow short).

Before the patrol landed, the only reliable detection surface for
`startup_failure` was querying
the Actions API on a schedule. Add `.github/workflows/startup-failure-patrol.yml`:

```yaml
name: Startup Failure Patrol

# The scheduled-workflow-failure-issue.yml alert cannot see startup_failure
# runs: GitHub does not start a workflow_run-triggered run for a source run
# that failed at startup, so its startup_failure arm (added in #3972,
# verified unreachable 2026-12-04) never fires. This patrol queries the
# Actions API directly, where startup_failure conclusions ARE visible.

on:
  schedule:
    - cron: '23 * * * *'  # hourly; bursts last minutes, an hour of lag is fine
  workflow_dispatch: {}

permissions: read-all

jobs:
  patrol:
    permissions:
      contents: read
      issues: write
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Setup Node.js
        uses: actions/setup-node@949feb2413d6458794dcd2491c4babbbce0c15c1 # v7.1.0
        with:
          node-version: '22'
      - name: Install scripts dependencies
        working-directory: scripts
        run: npm ci
      - name: Detect startup_failure runs in the last 2 hours
        id: detect
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          SINCE=$(date -u -d '2 hours ago' +%Y-%m-%dT%H:%M:%SZ)
          FOUND=$(gh run list --repo "$REPOSITORY" --limit 100 \
            --json conclusion,createdAt,workflowName,databaseId,headBranch \
            --jq --arg since "$SINCE" '
            [.[] | select(.conclusion == "startup_failure" and .createdAt >= $since)] | length')
          echo "count=${FOUND}" >> "$GITHUB_OUTPUT"
          gh run list --repo "$REPOSITORY" --limit 100 \
            --json conclusion,createdAt,workflowName,databaseId,headBranch \
            --jq --arg since "$SINCE" '
            [.[] | select(.conclusion == "startup_failure" and .createdAt >= $since)] | .[] |
            "\(.workflowName) run \(.databaseId) on \(.headBranch) at \(.createdAt)"' \
            > startup-failures.txt || true
          cat startup-failures.txt
      - name: Check for existing open tracking issue
        if: steps.detect.outputs.count != '0'
        id: check
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search 'in:title "startup_failure burst detected"' \
            --json number --jq 'length')
          echo "exists=$([[ -n "$EXISTING" && "$EXISTING" != "0" ]] && echo true || echo false)" >> "$GITHUB_OUTPUT"
      - name: Open or comment on the tracking issue
        if: steps.detect.outputs.count != '0' && steps.check.outputs.exists == 'false'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          gh label create "workflow-failure" --repo "$REPOSITORY" \
            --description "Automated: scheduled workflow failed" \
            --color "d93f0b" 2>/dev/null || true
          {
            echo "## startup_failure burst detected"
            echo
            echo "The hourly Startup Failure Patrol found \`startup_failure\` runs in the last 2 hours:"
            echo
            echo '```'
            cat startup-failures.txt
            echo '```'
            echo
            echo "Triage per the runbook's \"Incident class: correlated \`startup_failure\` bursts\" section:"
            echo "https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-scheduled-workflow-failure.md"
            echo
            echo "Do not close until the affected workflows run clean. Auto-filed issues keep the"
            echo "\`lifecycle/frozen\` label convention; a human should add it if stale.yml is a concern."
          } > issue-body.md
          gh issue create --repo "$REPOSITORY" \
            --title "startup_failure burst detected (hourly patrol)" \
            --label workflow-failure --label kind/bug \
            --body-file issue-body.md
      - name: Comment on the existing tracking issue
        if: steps.detect.outputs.count != '0' && steps.check.outputs.exists == 'true'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: |
          NUMBER=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search 'in:title "startup_failure burst detected"' \
            --json number --jq '.[0].number')
          {
            echo "**Still failing** - patrol found \`startup_failure\` runs in the last 2 hours:"
            echo
            echo '```'
            cat startup-failures.txt
            echo '```'
          } > comment-body.md
          gh issue comment "$NUMBER" --repo "$REPOSITORY" --body-file comment-body.md
```

Notes on the shape (from #3980's folded finding):

- The 2-hour lookback on an hourly cadence tolerates one missed patrol
  run (each burst is seen twice).
- Dedup is by issue title search, the same convention the existing
  alert uses.
- `lifecycle/frozen` should be applied to auto-filed issues so
  `stale.yml` cannot auto-close them mid-burst; add
  `--label lifecycle/frozen` to the create, after ensuring the label
  exists, if exact parity with the existing alert is preferred.
- After this lands, update this runbook's "not covered" claims and
  `scripts/__tests__/pr-target-startup-failure-doc-drift.test.mjs` in
  the same change (the test's header says exactly this).
- Optional cleanup in the same change: the now-proven-dead
  `startup_failure` arm and the four `pull_request_target` names on
  the watch list of `scheduled-workflow-failure-issue.yml` can be
  removed (nothing can fire them), or left with a comment pointing at
  this section.

### Spec 2: `Fuzzing`/`Scripts Tests` push-failure watch (from #3980, extended by #4001)

**Landed 2026-12-05** (the workflow-file half of #4030, applied by a
workflows-capable lane): `scheduled-workflow-failure-issue.yml` now names
`Scripts Tests` in its watch list and its failure arm carries the
event-scoped push arm below, verbatim. The prose that follows describes
the pre-landing gap and is kept as the record of what this spec closed
and why the arm is shaped the way it is; the applier notes remain the
triage guidance for a firing.

Before the arm landed, `Fuzzing` and `Scripts Tests` failures on
`master` push runs raised no
`workflow-failure` issue: `Scripts Tests` was missing from the alert's
watch list entirely, and the gate fired only on
`event == 'schedule'` or the name-based `Build Mission Index` case, while
both workflows run `on: push` to `master` with no `paths:` filter. The
original #3980 finding observed this for `Scripts Tests` during the
2026-12-04 morning red window; the 2026-12-04 19:38Z instance (Fuzzing
run 47410367160 and Scripts Tests run 47410367167 on merge `9005acb`,
both failing the orphan-index invariant, both silent) plus the
incident-class section above confirm it for `Fuzzing` too, with
seventeen verified silent push failures since 2026-11-08 across three
causes (eleven cause-A race runs through 2026-12-04, then the four
cause-B coverage-threshold runs of 2026-12-05, which are NOT
self-limited to the race class: the coverage-threshold cause recurs
whenever a merge lowers the aggregate ratio below the floor, and the
2026-12-05 instance reached `master` precisely because the alert could
not see it; plus the two cause-C ledger-drift runs at 2026-12-05T00:42Z,
which likewise recur whenever a merge moves a ledgered exec site that the
merging branch's checks predated). Two edits in
`.github/workflows/scheduled-workflow-failure-issue.yml`:

Edit 1 - add `Scripts Tests` to the watch list (after `"Fuzzing"`;
`Fuzzing` is already listed):

```yaml
      - "Fuzzing"
      - "Scripts Tests"
      - "Build Mission Index"
```

Edit 2 - extend the job gate so push-triggered failures of the two test
workflows on master also fire, without changing what fires on
`pull_request` (routine PR-rejection noise stays excluded; the original
#3980 text used a bare `name == 'Scripts Tests'` arm and flagged the
pull_request noise as an open consideration - the event-scoped shape
below resolves it, and adds `Fuzzing`'s push arm alongside):

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index' ||
        (github.event.workflow_run.event == 'push' &&
         (github.event.workflow_run.name == 'Fuzzing' ||
          github.event.workflow_run.name == 'Scripts Tests')))) ||
      github.event.workflow_run.conclusion == 'startup_failure'
```

Considerations for the applier:

- The dominant historical noise source for this arm is the merge-race
  red flash documented in the incident-class section above (cause A), and
  that false-red is fixed by `runbook-catalog-invariants.test.mjs`'s race
  discriminator (see the incident section's "Fixed" paragraph). With
  that fix in, a push `Fuzzing`/`Scripts Tests` failure means a real
  suite regression, so alerting on it is the point. If this spec is
  applied BEFORE the invariants fix, expect one issue (or one commented
  issue, via the dedup-by-open-issue check) per mission merge.
- Cause B (the 2026-12-05 coverage-threshold instances) is not noise and
  is not fixed by the race discriminator: those failures are the gate
  correctly detecting a coverage regression that reached master only
  because nothing alerted. When this arm fires on a cause-B run, the
  follow-up is coverage restoration or threshold re-baselining, per the
  incident-class section's mitigation steps.
- `workflow-failure-notify.mjs`'s dedup keys on
  `Workflow failure: <name>`, so a persistent red state comments on one
  issue rather than filing one per run, same as the schedule arm today.

### Spec 3: `search-state.json` push-retry exhaustion guard (from #3785)

`cncf-mission-gen.yml`'s "Commit search state" step retries the push
up to 3 times but never checks whether any attempt succeeded: on
exhaustion the loop ends with exit 0 and the run reports success, so
the alert never fires and the next run re-scans against stale dedup
state. Replace the retry-loop body (inside the "Commit search state"
step) with:

```bash
            # Retry loop handles concurrent push conflicts from parallel batch runs
            PUSHED=false
            MAX_RETRIES=3
            for attempt in $(seq 1 $MAX_RETRIES); do
              git fetch origin master
              git rebase origin/master || {
                echo "Rebase failed on attempt $attempt, aborting and retrying..."
                git rebase --abort || true
                sleep 2
                continue
              }
              git stash pop || true
              git add search-state.json
              git diff --cached --quiet && { echo "No changes after rebase"; PUSHED=true; break; }
              git commit -s -m "🌱 Update CNCF mission search state ($(date +%Y-%m-%d))" || true
              if git push origin master; then
                echo "Search state pushed (attempt $attempt)"
                PUSHED=true
                break
              fi
              echo "Push failed (attempt $attempt/$MAX_RETRIES), retrying..."
              # Undo the commit so next iteration can retry after fetching
              git reset --soft HEAD~1 2>/dev/null || true
              git stash
              sleep 2
            done
            if [ "$PUSHED" != "true" ]; then
              echo "::error::search-state.json push exhausted $MAX_RETRIES retries without landing on master - failing the job so the existing scheduled-workflow failure alert fires instead of reporting a silent success"
              echo "⚠️ search-state.json push failed after $MAX_RETRIES retries; dedup state on master is now stale" >> "$GITHUB_STEP_SUMMARY"
              exit 1
            fi
          fi
```

The `PUSHED` flag is set `true` on the two success paths ("no changes
after rebase" and "push succeeded"); exhaustion fails the step with an
`::error::` annotation and a step-summary warning, letting the
existing alert do its job.

### Spec 4: `mission-safety-scan.yml` `startup_failure` arm (from #3774)

**The arm half of this spec is superseded by spec 1 (the patrol,
landed 2026-12-07) and must not be applied.** The spec was written
before the 2026-12-04 verification
(#3980's window, against #3972's identical arm) that GitHub never
dispatches a `workflow_run`-triggered run for a source run that failed
at startup: the arm's condition below is never evaluated against a
`startup_failure` payload, so adding it lands dead logic while reading
as coverage. #3972's arm — merged, verified 2026-12-04 producing 81
alert runs, all skipped, against 22 `startup_failure` completions and
zero issues — is still present in the live gate as inert text (its
removal is noted in the caveat below). The working `startup_failure`
detector is the patrol (spec 1, landed 2026-12-07), which queries the
Actions API where the conclusion is visible. The spec is kept as the
record of the gap and of why this gate cannot be covered the way the
scheduled fleet is.

The gap itself is unchanged and real: `mission-safety-scan.yml` runs
`on: pull_request` only, so neither the `event == 'schedule'` arm nor
the `build-index.yml`-style name special case covers it, and gating it
on plain `conclusion == 'failure'` would wrongly alert on every routine
content rejection (its three `failure` runs in the last 100 — 47266287714,
47266712621, 47267217533, all 2026-12-04 — are genuine scan rejections
of bad mission content, each "Install mission has no actual install
commands" or a curl-to-shell warning, the expected and frequent shape).
The correct discriminator for this gate is GitHub's distinct
`conclusion == 'startup_failure'` value — but no `workflow_run`-triggered
arm can see it (the verification above), and the landed patrol scopes to
`pull_request_target` runs only (`PATROL_EVENT` in
`scripts/lib/startup-failure-patrol.mjs` is `'pull_request_target'`;
widening it to include `pull_request` events would pull every
`startup_failure` of every PR gate into the burst tracker and needs its
own scope decision plus a workflows-capable lane for the workflow half).
`mission-safety-scan.yml` startup failures therefore remain
manually detected via this runbook's Detection section (the fallback
history-check loop includes it) until the owner either extends the
patrol's scope or records an acceptance of the manual detection for
this one PR-only gate.

What is still live from the original spec is its watch-list addition:
`"Mission Safety Scan"` on `scheduled-workflow-failure-issue.yml`'s
`on.workflow_run.workflows` list is harmless and forward-compatible
(it does not affect the `failure` arms' scoping; a plain `failure` of
this workflow stays excluded by the gate's event/name arms). The block
below is the **current** live list plus that entry — splicing it must
not drop the entries added since the spec was written (the eight
listed by name below the original ten: `Scripts Tests`, `Mission
Freshness Audit`, `Startup Failure Patrol`, `Alert Workflow Canary`,
and the four `pull_request_target` names from #3972's arm;
`scheduled-fleet-inventory-drift.test.mjs` fails the build if any
scheduled workflow leaves the list, so the safe splice compares names,
not counts):

```yaml
    workflows:
      - "CodeQL Security Analysis"
      - "OpenSSF Scorecard"
      - "Stale Issues"
      - "Generate CNCF Install Missions"
      - "Generate CNCF Missions"
      - "Generate Platform Install Missions"
      - "Scan Mission Files"
      - "Validate Mission Schema"
      - "Fuzzing"
      - "Scripts Tests"
      - "Build Mission Index"
      - "Mission Freshness Audit"
      - "Startup Failure Patrol"
      - "Alert Workflow Canary"
      - "PR Verifier"
      - "Greetings"
      - "AI Fix with Copilot"
      - "Copilot PR Automation"
      - "Mission Safety Scan"
```

The original edit-2 arm text, kept as the record of what was proposed
and why it is dead (do not apply; see the supersession note above):

```yaml
    if: >-
      (github.event.workflow_run.conclusion == 'failure' &&
       (github.event.workflow_run.event == 'schedule' ||
        github.event.workflow_run.name == 'Build Mission Index')) ||
      (github.event.workflow_run.name == 'Mission Safety Scan' &&
       github.event.workflow_run.conclusion == 'startup_failure')
```

No other changes needed for the watch-list addition: the existing
`workflow-failure-notify.mjs` comment/issue rendering, dedup-by-open-issue
check, and `workflow-failure,kind/bug,lifecycle/frozen` labeling all
work unchanged.

**Caveat for the applier:** spec 1 supersedes every `startup_failure`
arm in this section — GitHub never dispatches a `workflow_run` run for
a `startup_failure` source (verified 2026-12-04, #3980), so those arms
are dead logic the same way #3972's was. Apply the patrol (spec 1) as
the primary detector; treat any arm addition here as harmless but
inert unless GitHub's behavior changes, and prefer the name/watch-list
additions (which do work for `failure` conclusions) over arm text.
Spec 4 states its own supersession above; #3972's arm remains in the
live gate as inert text (removing it needs a workflows-capable lane;
when one next edits the gate, drop it in the same change).

### Spec 5: daily liveness canary for the alert workflow itself (from the "alerting workflow's own silent failure" bullet)

**Landed 2026-12-07** (the workflow-file half of the tested script half
#4048's siblings landed, applied by a workflows-capable lane):
`.github/workflows/alert-canary.yml` exists and follows the shape below
verbatim - daily 06:30 UTC, `canary-run-count` window guard, dedup by
the alert's own title shape, `canary-body` for the alarm text, exit 1
when the alert looks dead. The prose and YAML that follow describe the
pre-landing spec and are kept as the record of what this spec closed.

Before the canary landed, the alert workflow
(`scheduled-workflow-failure-issue.yml`, "Open Issue
on Scheduled Workflow Failure") was the only automated detector for a
job-level `failure` of every workflow in the Scope table above, with its
own never-runs mode invisible to every layer this repository had: a
`workflow_run`-triggered arm only fires when a source run completes, so
zero source runs means zero signal, forever. Both sibling repositories
already run this canary (kubestellar/homebrew-tap
`.github/workflows/alert-canary.yml`, kubestellar/kubestellar-mcp
`.github/workflows/alert-canary.yml`); the shape below is this
repository's port of it, on the tested modes that have already landed
in `scripts/workflow-failure-notify.mjs` (`canary-run-count`,
`canary-body`; pure helpers in `scripts/lib/alert-canary.mjs`).

Add `.github/workflows/alert-canary.yml`:

```yaml
# Canary for scheduled-workflow-failure-issue.yml. That workflow cannot
# safely watch itself (self-listing in workflow_run.workflows
# re-triggers on every completion, including its own skipped runs), so
# this independently scheduled workflow checks it has run at all
# recently. The alert triggers on every workflow_run completion, and
# its runs are overwhelmingly `skipped` (the if: gate rejects the vast
# majority of source completions), so ANY run in the window - whatever
# its conclusion - proves the trigger is alive; zero means it stopped
# firing (disabled, broken trigger list, watch-list/`name:` mismatch).
name: Alert Workflow Canary

on:
  schedule:
    - cron: '30 6 * * *'
  workflow_dispatch:

permissions: read-all  # default read; writes scoped to job below

jobs:
  canary:
    permissions:
      actions: read   # needed: list the alert workflow's runs
      issues: write   # needed: comment on / open the liveness issue
      contents: read  # needed: checkout for the notify script
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1

      - name: Check alert workflow ran in last 24h
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        # Count query delegated to the regression-tested canary-run-count
        # mode of scripts/workflow-failure-notify.mjs
        # (scripts/__tests__/workflow-failure-notify-canary-cli.test.mjs):
        # queries `gh run list` scoped to scheduled-workflow-failure-issue.yml
        # with a server-side length projection, prints one run_count=<N>
        # line, and exits 1 on a failed query - so a dead query reds this
        # job instead of leaving COUNT empty for the `-gt 0` guard below
        # (the empty-string false-alarm path an inline query would take).
        run: |
          COUNT=$(node scripts/workflow-failure-notify.mjs canary-run-count)
          COUNT=${COUNT#run_count=}
          echo "Alert workflow runs in the last 24h: $COUNT"
          if [ "$COUNT" -gt 0 ]; then
            exit 0
          fi

          # Dedup + body rendering: the same check-existing-issue shape the
          # alert workflow itself uses (gh issue list --state open --label
          # workflow-failure --search in:title), then the tested canary-body
          # mode for the alarm text.
          WORKFLOW_NAME="Open Issue on Scheduled Workflow Failure"
          TITLE="Workflow failure: $WORKFLOW_NAME"
          export WORKFLOW_NAME
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search "in:title \"$TITLE\"" \
            --json number,title \
            --jq "[.[] | select(.title == \"$TITLE\")] | .[0].number // empty")
          BODY=$(node scripts/workflow-failure-notify.mjs canary-body)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            gh label create workflow-failure --repo "$REPOSITORY" \
              --description "Automated: scheduled workflow failed" \
              --color d93f0b 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          exit 1
```

Notes for the applier:

- The dedup title `Workflow failure: Open Issue on Scheduled Workflow
  Failure` reuses the alert's own `Workflow failure: <name>` shape so
  the liveness issue dedups against any existing tracker for the alert
  workflow by the same title search the alert uses.
- `GITHUB_SERVER_URL` and `GITHUB_RUN_ID` are default runner env vars;
  `canary-body` reads them for the canary run link, so the step needs
  only `REPOSITORY` set explicitly.
- The count step's `gh run list` runs authenticated as the workflow's
  own `GH_TOKEN`; the tested mode passes that binary through the `GH`
  env override in tests and defaults to `gh` here.
- The cron `30 6 * * *` is offset from the 06:00 UTC batch
  (cncf-mission-gen, platform-install-gen, fuzz, codeql 05:30) so the
  canary does not contend with the same-window runners; it also lands
  after `stale.yml`'s midnight sweep.
- **The patrol-liveness half this note deferred is now fully landed**
  ([#4135](https://github.com/kubestellar/console-kb/issues/4135),
  the port of kubestellar/homebrew-tap's #837 shape): the note below
  said "keep it out of this spec until the patrol exists here", the
  patrol landed 2026-12-07, and both the tested modes a
  patrol-liveness step calls and the step itself
  (alert-canary.yml's `Check startup-failure patrol ran in last 24h`,
  spec 10 below) are landed -
  `patrol-canary-run-count` / `patrol-canary-body` of
  `scripts/workflow-failure-notify.mjs`, pure helpers in
  `scripts/lib/patrol-canary.mjs`, pinned by
  `scripts/__tests__/patrol-canary.test.mjs` and
  `scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs`.
  The count query scopes to the patrol's own runs endpoint
  (`repos/<repo>/actions/workflows/startup-failure-patrol.yml/runs`)
  with the window stated server-side and `.total_count` as the count,
  so a window holding more runs than any client page still counts
  exactly; a failed query exits 1 with no count line (a dead query
  must never read as a clean window); and `PATROL_FILE` - which must
  equal the lib-pinned watched workflow, not `ALERT_FILE` - is the
  required variable, so a step that sets the alert's variable or any
  renamed file fails loudly instead of silently counting the wrong
  workflow's runs (the exact one-workflow-short hole #4135 filed).
- After this lands, update the "alerting workflow's own silent failure"
  bullet above (the tested-half note) and the corresponding
  `docs/slo.md` paragraph in the same change: both must flip from
  "manual history check is the only detector" to naming the canary.

### Spec 6: `mission-freshness-audit.yml` tier-growth issue-filing step (from #3975 step 3, via #4063)

**Landed 2026-12-16** (issue #4290, applied by a workflows-capable
lane): the "File or comment the tier-growth issue" step below runs on
every audit run in `.github/workflows/mission-freshness-audit.yml`
(after `id: audit` was added to the audit step and the job gained
`issues: write`), so the gap this spec closed - the audit's findings
reaching only the step summary and the report artifact - is no longer
live. The YAML block below is the CORRECTED form (the folded finding
on #4289, verified against the PR #4291 branch and the real Dec-14
report artifact before filing): the wiring as it landed reads
`.counts.broken` - a key no report since the broken tier's
remediation carries, so the tracker title renders a literal `null`
and omits `stale-app` - and its dedup capture has no failure check,
so a dead `gh issue list` query reads as no-open-issue and the create
branch files a duplicate tracker. A workflows-capable lane applied
the block's title and dedup lines to the live workflow step as a
follow-up (the step now reads the three action tiers with `// 0` and
captures the listing before the select, exiting 1 on a dead query);
the runbook block is the record of the corrected form that runs.

**Tier-set widening applied** (the second folded finding on this
block, fixed): the title line now names all five action tiers the
renderer's body tables carry - `broken`, `behind-prerelease`,
`stale-chart`, `stale-app` and `unknown`. Before the widening the
live step named only three, and the omission was invisible while
both omitted tiers held zero rows (an absent tier folds to `0`
under `// 0`), but the first week either recurs the tracker's title
would have read those tiers as zero while its own body carried
their tables. Both recurrence vectors are live: a merged mission
whose pinned chart version does not resolve against its chart index
lands in `broken` (the merge-time content validation probes the repo
URL for reachability, never the pin against the index), and a
mission pinned below a prerelease latest lands in
`behind-prerelease` (the catalog carries one mission at a
prerelease-latest pin today: `install-tremor.json` at
`v0.13.0-rc.33`, currently classified `current`). The live step's
TITLE line now carries the widened five-tier form verbatim, and
`scripts/__tests__/mission-freshness-audit-title-tier-set-drift.test.mjs`
holds the runbook block, the exactness sentence and the live
workflow line to the renderer's `TIER_COLUMNS`-derived action-tier
set (a future sixth action tier fails the set-equality arm the day
it lands, naming the exact tier the title is missing).

**Scope widening applied** (issue #4388, 2026-12-22): the audit
step's invocation now names BOTH install-mission directories —
`--fixes-dir fixes/cncf-install,fixes/platform-install` — so the
weekly run, the tier-body tracker it files, and the Monday re-file
cover `fixes/platform-install`'s 65 missions alongside the 200
`cncf-install` ones. Before the widening the step hardcoded the one
directory (and the script's own default matched it), so the catalog's
second install-mission directory had zero freshness coverage: no
automated detector compared its pinned chart versions against the
indexes its own `helm repo add` steps name, and six of its missions
were broken (pinned versions no longer present in the chart index -
the install command fails as written) with five more stale, all
invisible until someone noticed the drift by hand (#4375 was filed
that way). The script half landed in the same change
(`scripts/mission-freshness-audit.mjs` accepts `--fixes-dir`
repeated and/or comma-separated, its default set covers both
directories, and every tier row in the report and the tracker body
carries the directory it came from - the two directories share
filename collisions today, `README.md` and `install-openeverest.json`,
so a bare file name does not identify a mission); the first run of
the widened audit enumerates the platform-install remediation work in
the tracker the filing step already maintains, the same way the
#3975/#4374 batches followed the cncf-install tracker.

The banner below records why the spec existed; the YAML block is
kept as the record of what runs, the same shape spec 8 keeps. The
tested script half that landed earlier:
`scripts/mission-freshness-audit.mjs`'s `tier-body` mode
(`scripts/__tests__/mission-freshness-audit-tier-body.test.mjs`), which
renders the per-tier tracking issue/comment body from the JSON report
the audit workflow already writes (`--report-out /tmp/freshness.json`,
uploaded as the `mission-freshness-report` artifact). The
filing step below now invokes that mode, so the audit's findings reach
an open tracker a human is notified on. This spec is the durable in-repo home for the filing-step
YAML: it was first carried inside issue #4063, which was closed one
second after its script-half PR #4064 merged (the #4065
closing-keyword drift class), and a closed issue is not a durable home
for a spec. This section moves the spec beside the runbook's other
specs so a workflows-capable lane can apply it mechanically without
archaeology, the same recovery #4067 performed for specs 1 and 5 after
#4065 documented the drift.

Add one step to `.github/workflows/mission-freshness-audit.yml`, after
the `Write freshness audit summary` step, and grant the job the
permissions the step needs (`issues: write` alongside the job's
existing `contents: read`; the file-level `permissions:` stays
`contents: read`):

```yaml
      - name: File or comment the tier-growth issue
        if: always() && steps.audit.outcome == 'success'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          AUDIT_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          if [ ! -f /tmp/freshness.json ]; then
            echo "no report artifact; skipping"
            exit 0
          fi
          node scripts/mission-freshness-audit.mjs tier-body \
            --report /tmp/freshness.json > tier-body.md
          TITLE="Catalog freshness: broken=$(jq -r '.counts["broken"] // 0' /tmp/freshness.json) behind-prerelease=$(jq -r '.counts["behind-prerelease"] // 0' /tmp/freshness.json) stale-chart=$(jq -r '.counts["stale-chart"] // 0' /tmp/freshness.json) stale-app=$(jq -r '.counts["stale-app"] // 0' /tmp/freshness.json) unknown=$(jq -r '.counts.unknown // 0' /tmp/freshness.json)"
          LISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --search 'in:title "Catalog freshness:"' --json number,title) || exit 1
          EXISTING=$(printf '%s' "$LISTING" \
            | jq -r '.[] | select(.title | startswith("Catalog freshness:")) | .number' | head -n1)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body-file tier-body.md
          else
            gh issue create --repo "$REPOSITORY" \
              --title "$TITLE" \
              --label "kind/bug,lifecycle/frozen" \
              --body-file tier-body.md
          fi
```

Notes for the applier:

- The step needs `steps.audit.outcome` to be readable, so the
  `Run freshness audit` step must carry `id: audit`; it has none today.
  The `if: always() &&` prefix keeps the step running even when a
  later step (artifact upload, summary render) is skipped or fails,
  while the `outcome == 'success'` guard prevents filing from a report
  the audit never finished writing.
- The `Run freshness audit` step sets `GITHUB_TOKEN` for the script's
  authenticated `releases/latest` fallback, but not `REPOSITORY` or
  `AUDIT_RUN_URL`; the filing step carries its own env block because
  `tier-body` requires `REPOSITORY` (exit 1 without it, by design).
- Dedup is by open-issue title prefix (`Catalog freshness:`), the same
  title-anchored dedup the alert workflow (spec 2's alert) and the
  patrol use, so weekly runs during growth comment one issue instead
  of filing one per week. The listing capture exits 1 on a failed
  query (the polarity rule the tested `select-tracker` mode carries:
  a broken dedup must never read as no-open-issue, because the create
  branch would then file a duplicate tracker); the prefix select
  cannot delegate to `select-tracker` itself because that mode matches
  exact titles while this tracker's title embeds the counts. Consider
  posting a clean-window body when a run reports all action tiers zero
  (the tap patrol's `clean-window-body` is the reference shape) so the
  tracker gets its all-clear instead of waiting forever.
- The `lifecycle/frozen` label keeps `stale.yml` from auto-closing an
  unresolved rot tracker (the tap learned this the hard way,
  homebrew-tap#838).
- `jq` is preinstalled on `ubuntu-latest`; the counts in the title
  come from the same report the body renders, so they cannot disagree.
  The title names exactly the action tiers the renderer's body tables
  can carry (`behind-prerelease`, `broken`, `stale-app`, `stale-chart`,
  `unknown`), each read with
  `// 0`: `auditCatalog` builds `counts` only from the tiers that
  occur, so a tier absent from a report is a zero in the title, never
  a `jq -r` null (the pre-correction title read `broken=null` on every
  report since the broken tier's remediation, and omitted `stale-app`,
  the largest action tier). The pre-widening corrected line named only
  three of the five (omitting `broken` and `behind-prerelease`); the
  widening is pinned by
  `scripts/__tests__/mission-freshness-audit-title-tier-set-drift.test.mjs`,
  which holds this sentence's tier list, the YAML block's TITLE line
  and the renderer's TIER_COLUMNS to one set, and carries the
  pending-widening banner below until the live step is widened.
- When this lands, the doc-drift suite added with the script half
  flips in the same change: its wiring assertions detect the
  `tier-body` invocation in any workflow file and require the
  not-yet-wired wording in `docs/slo.md` to be dropped in the same PR
  (`scripts/__tests__/mission-freshness-audit-tier-body-doc-drift.test.mjs`
  and the tier-body arm of
  `scripts/__tests__/workflow-half-tracker-drift.test.mjs` both carry
  the flip in tests).

### Spec 7: `scripts-tests.yml` pre-filled label-gate job (from #4055, via #4081)

**Landed 2026-12-27** (the `issue-labels` job in
`.github/workflows/scripts-tests.yml`, beside `exec-sites-ledger`
exactly as the YAML block below carries it): the job runs
`node check-issue-labels.mjs --strict` on every pull request and
push, so the pre-filled label gate is now enforced by its own
dedicated CI job rather than only the real-tree arm under `npm
test`.

The tested script half is on `master` (PR #4056):
`scripts/check-issue-labels.mjs` (PR #4056, issue #4055), the offline
pre-filled-label gate ported from kubestellar/console#25368, with its
allowlist (`.github/issue-labels-allowlist.txt`) and behavior suite
(`scripts/__tests__/check-issue-labels.test.mjs`, including the real-tree
arm that fails when any label site in the repository is unregistered).
This section was the durable in-repo home for the job YAML while no
workflows-capable lane could land it: the spec was first carried
inside issue #4055, which was closed by its script-half PR #4056
(the #4065 closing-keyword drift class), and a closed issue is not
a durable home for a spec - the recovery #4067 performed for specs
1 and 5 and the tier-body filing step's spec 6. Tracked as #4081,
its remaining workflow half closed by the landing this banner
records.

The applied job, the record of what runs:

```yaml
  issue-labels:
    name: scripts/ pre-filled label gate
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - name: Checkout repository
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Setup Node.js
        uses: actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0
        with:
          node-version: '22'
      - name: Issue-label allowlist check (port of kubestellar/console#25368)
        working-directory: scripts
        run: node check-issue-labels.mjs --strict
```

Operational notes:

- The `Setup Node.js` step pins the runtime the way the
  `exec-sites-ledger` job does; the gate itself has no dependencies,
  so a future simplification that drops the step is safe as long as
  the invocation line stays byte-identical.
- The applied workflow file is dependabot's to sweep (issue #4487's
  pin-staleness finding held the spec block equal to the file while
  the job was unwired, so a verbatim application could never land a
  stale pin; with the job landed,
  `scripts/__tests__/spec7-pin-drift.test.mjs`'s equality arm is off
  and the YAML block above is the record, swept with the file it
  sits in).
- `--strict` is load-bearing: it is the mode the exec-sites ledger's
  own job uses, and the one the behavior suite's failure classes
  assume (class L is hard only under `--strict`).

### Spec 8: `startup-failure-patrol.yml` clean-window and patrol-summary steps (the patrol's two silent modes)

**Landed 2026-12-08** (PR #4096, commit `c62ec606`): both steps below
run on every patrol run - the "Comment clean window on open tracker"
step and the "Write patrol outcome record" step in
`.github/workflows/startup-failure-patrol.yml` - so the two gaps this
spec closed are no longer live. The banner below records why the spec
existed; the YAML blocks are kept as the record of what runs, the same
shape spec 9 keeps. (The banner itself drifted stale for six days
after the landing - PR #4096 flipped the Scope table row and
`docs/slo.md` but missed this section's own opening sentence - which
is why the drift pin now holds this banner to the wiring state in both
directions; issue #4223.) The two gaps the steps close were:

1. **On a clean window the patrol goes silent.** Every post-list step
   of `startup-failure-patrol.yml` is gated on
   `steps.list.outputs.run_count != '0'`, so when the burst clears
   the run ends green having done nothing. The burst-tracking issue's
   close condition - "the burst clears **and** a patrol window
   reports a clean pass" - therefore has no detector for its second
   half: the tracker waits forever for an all-clear the patrol never
   delivers (see "Closing the loop" in the incident-class section
   above).
2. **The run's job log cannot say what the patrol found.** A clean
   window, a detected burst and a dead query all leave the same
   traces (a list step log line and the issue action, if any); no
   structured record names the patrol's outcome. The patrol is the
   only detector for its class, so its own outcome record is the one
   place a silently skipped or failing patrol would otherwise leave
   nothing grep-able behind.

This spec was the durable in-repo home for the two workflow steps
(#4065's convention: the exact YAML lives in the runbook, not only in
a PR body or a closed issue); the steps it carried landed, and the
YAML below is the applied record.

The two edits that landed in `.github/workflows/startup-failure-patrol.yml`. First,
the clean-window resolution step, placed after the "Open new issue"
step (the last `run_count != '0'` step), reusing the same dedup search
the check step uses so a clean window finds the open tracker before
commenting:

```yaml
      - name: Comment clean window on open tracker
        if: steps.list.outputs.run_count == '0'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
        run: |
          LABEL="workflow-failure"
          SEARCH_TITLE="Workflow failure: pull_request_target startup_failure burst"
          export SEARCH_TITLE
          EXISTING=$(gh issue list \
            --repo "$REPOSITORY" \
            --state open \
            --label "$LABEL" \
            --search "in:title \"${SEARCH_TITLE}\"" \
            --json number,title \
            --jq '.[] | select(.title == env.SEARCH_TITLE) | .number' \
          )
          if [ -n "$EXISTING" ]; then
            BODY_FILE="$GITHUB_WORKSPACE/clean-window-comment.md"
            node scripts/startup-failure-patrol.mjs clean-window-body > "$BODY_FILE"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body-file "$BODY_FILE"
            rm -f "$BODY_FILE"
            echo "PATROL_ACTION=clean_window" >> "$GITHUB_ENV"
          else
            echo "No open burst tracker; nothing to resolve."
            echo "PATROL_ACTION=none" >> "$GITHUB_ENV"
          fi
```

Second, the outcome-record step, near-last in the job (after the
stuck step whose outputs it reads, before the close-audit step) with
`if: always()` so it fires on every exit path. `PATROL_STATUS` keys
on the list step's *outcome*, not its count: the count output alone
cannot distinguish a clean window from a dead query, and keying on
the count is exactly how a failed query reads as clean.

```yaml
      - name: Write patrol outcome record
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          PATROL_STATUS: ${{ steps.list.outcome == 'success' && (steps.list.outputs.run_count == '0' && 'pass' || 'burst') || 'query_error' }}
          RUN_COUNT: ${{ steps.list.outputs.run_count || 'unknown' }}
          PATROL_ACTION: ${{ env.PATROL_ACTION || 'unknown' }}
        run: node scripts/startup-failure-patrol.mjs patrol-summary
```

The record carries both windows a patrol run measures (issue #4188,
the console #25737 landed shape): the burst legs (`status`,
`run_count`) from the list step and the stuck legs (`stuck_status`,
`stuck_run_count`) from the stuck step's outputs. The stuck legs sit
between the burst legs and `lookback_hours` in the record and in the
step-summary table, and read as the stuck window's own verdict:
`stuck` is the detection (an incident marker, not a patrol failure -
the same polarity a detected burst carries), `query_error` is a dead
stuck query (raises the record's level to `error` and exits 1 so the
`if: always()` summary step cannot wash the stuck step's red out),
and the literal `unknown` means no stuck measurement was bound
(never a clean window). The stuck-leg wiring has landed with the
record: the stuck step (spec 13) sits before this step, publishes
its verdict through `id: stuck` outputs, and the summary step's env
map carries the two bindings below, so a run whose list step
succeeded records a measured stuck verdict while a skipped or
dead-before-publish stuck step still records `unknown`/`unknown` -
the correct absent-measurement encoding:

```yaml
          # the two stuck-leg bindings reading the stuck step's
          # published outputs (#4188's workflow half, landed)
          STUCK_STATUS: ${{ steps.stuck.outputs.status || 'unknown' }}
          STUCK_RUN_COUNT: ${{ steps.stuck.outputs.count || 'unknown' }}
```

The stuck arm's *action* has its own leg beside its measurements
(issue #4197, the console #25766 class): the record's `action` leg
names only the burst arm's filings (`PATROL_ACTION` is written by the
burst steps alone), so a run whose stuck arm filed or commented on
the stuck tracker would record `action: "none"` - a filing reads as
an idle run in the one grep-able line. Both halves have landed:
`stuck_action` in the record with the closed vocabulary
`none|issue|comment|cancel_clean|unknown`, vocabulary-validated env
`STUCK_ACTION`, and the `Stuck arm action` summary row (the script
half); `none` is a MEASURED clean window, `issue`/`comment` name the
alarm branch's filing, `cancel_clean` is reserved for a self-heal
sweep (none is wired here yet), and `unknown` - never `none` - is
the absent-measurement default. The workflow half, landed by a
workflows-capable lane, is the step shapes below - the stuck step's
(spec 13's step, which carries `id: stuck` and publishes
`count=`/`status=` before its alarm branch) three `stuck_action`
writes on its non-error exit paths, each BEFORE the exit it follows
so the output survives into `steps.stuck.outputs`. On the
measured-clean branch:

```yaml
          if [ "$COUNT" -eq 0 ]; then
            # A MEASURED clean window: the stuck arm did nothing
            # because there was nothing to do (never the absent
            # measurement, which stays 'unknown').
            echo "stuck_action=none" >> "$GITHUB_OUTPUT"
            exit 0
          fi
```

and on the alarm branch's two filings (the branch no longer ends in
`exit 1` - issue #4360 dropped the by-design red so a detected
window concludes `success` and the record carries the verdict):

```yaml
          if [ -n "$EXISTING" ]; then
            echo "stuck_action=comment" >> "$GITHUB_OUTPUT"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            echo "stuck_action=issue" >> "$GITHUB_OUTPUT"
            gh label create "workflow-failure" --repo "$REPOSITORY" \
              --description "Automated: a workflow-failure class the alert gates cannot see" \
              --color "d93f0b" 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$SEARCH_TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
```

Second, in this step's `env:` map, beside the two stuck-leg
bindings:

```yaml
          # the stuck arm's action leg (#4197's workflow half): reads
          # the stuck step's stuck_action output when it wrote one,
          # 'unknown' when it did not - the absent-measurement
          # default, never the measured did-nothing 'none'.
          STUCK_ACTION: ${{ steps.stuck.outputs.stuck_action || 'unknown' }}
```

A dead stuck query exits the step before any output, which is the
correct not-measurement encoding - the leg keeps its `unknown`
default. `SUMMARY_STEP_BINDS_STUCK_ACTION` sits at `true` in
`scripts/__tests__/stuck-queued-wiring-doc-drift.test.mjs`, flipped
in the same change that landed these edits (the #25697
recorded-broken-state convention; the pin fails in both directions -
a dropped binding or write, or a flip without them).

Notes for the applier:

- The `PATROL_STATUS` expression must not be simplified to read the
  count alone: `run_count` is empty (not `0`) when the list step
  failed, and the mode treats a missing count as `query_error` only
  because the step outcome says the query failed. The compound
  `steps.list.outcome == 'success' && (...) || 'query_error'` shape
  keeps both facts in one expression; `RUN_COUNT`'s `|| 'unknown'`
  fallback keeps the record honest when the output never landed.
- `PATROL_ACTION` is exported through `$GITHUB_ENV` by the earlier
  steps so the summary can name what the workflow actually did
  (`issue`, `comment`, `clean_window`, `none`); the existing burst
  steps that file or comment should add the same one-line export
  (`echo "PATROL_ACTION=issue" >> "$GITHUB_ENV"` in "Open new issue",
  `"PATROL_ACTION=comment"` in "Comment on existing issue") so the
  record carries the real action rather than the `unknown` default.
- The summary step exits 1 on `query_error` after emitting the
  record (the mode's own contract), so a dead query reds the job
  through this `if: always()` step even though the list step already
  red it - belt and braces, matching the canary's exit discipline.
- When this lands, the doc-drift suite added with the script half
  flips in the same change: its wiring assertions detect the
  `clean-window-body` and `patrol-summary` invocations in any
  workflow file and require the not-yet-wired wording in the
  "Closing the loop" paragraph above and in `docs/slo.md` to be
  dropped in the same PR
  (`scripts/__tests__/startup-failure-patrol-doc-drift.test.mjs`).

### Spec 9: `startup-failure-patrol.yml` close-audit step (from #4106)

**Landed**: the patrol workflow's "Audit closed burst trackers" step
runs the audit on every patrol run. The tested script half exists on
`master`: `scripts/check-burst-tracker-closes.mjs`'s live `--audit`
mode (pure helpers in `scripts/lib/burst-tracker-close-audit.mjs`,
pinned by `scripts/__tests__/burst-tracker-close-audit.test.mjs` and
`burst-tracker-close-audit-cli.test.mjs`). The step YAML below is the
wiring that landed, kept here as the record of what runs; the contract
it re-derives - a closed burst-tracking issue must carry the patrol's
clean-window all-clear comment - is now checked on every patrol run,
not only by hand.

Why the audit exists: the tracker-state contract this runbook carries
was violated ten times in this repository in under 58 hours while the
burst was verifiably live (#4106: four sweep closes on Dec 7, PR
#4096's relay-rewritten `Fixes` at 2026-12-08T14:07:18Z, PR
#4104's keywordless close at 20:21:38Z, and PR #4107's at 22:38:39Z -
both rode the `connected`
event the association sweep created over the PR's own `Refs`
citation; #4107 is the audit's own landing PR, and the by-hand run
after its reopen was the audit's first live violation verdict; the
sweep's own direct close at 23:48:13Z over stale PR claim
metadata, no merge involved; and a second silent direct sweep close
at 2026-12-09T00:06:43Z with no comment, no marker and no merge -
PR #4108 was still open then, and both the close and its 01:51:12Z
reopen left the timeline unexplained, the audit-blind shape that
only the window row could contradict; and a third silent direct
sweep close at 2026-12-09T17:03:22Z, over the owner's `hold` label,
after the owner's stated close condition was met but before the
patrol's clean-window all-clear could arrive - the one this audit's
own post-#4131 reopened-tracker read judged as its sixth violation
on the tracker, and the one the tenth-close paragraph above records
without a reopen). The
written Refs-not-Closes rule cannot observe a close
that arrives through no keyword at all; the audit classifies the
close, not the mechanism: whatever closed it, a close with no
all-clear on the timeline is reported as a contract violation with
the evidence.

One edit to `.github/workflows/startup-failure-patrol.yml`: a step
after the "Write patrol outcome record" step, so the audit observes
the tracker state on every patrol run (burst and clean window alike;
the close it audits may have landed hours before, between runs):

```yaml
      - name: Audit closed burst trackers
        # The close-event observer for the tracker-state contract
        # (#4106): whatever closed a burst-tracking issue - keyword,
        # association-sweep connection, or hand - the close is
        # compliant only when the issue's own timeline carries the
        # patrol's clean-window all-clear comment. Historical
        # violations are reported (exit 0, warn-level record); only a
        # failed query reds the job (a dead query must never read as
        # a clean audit).
        if: always() && steps.list.outcome == 'success'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/check-burst-tracker-closes.mjs --audit "$REPOSITORY"
```

Notes for the applier:

- The `if: always() && steps.list.outcome == 'success'` gate keeps the
  audit running on every exit path the patrol itself can reach except
  a dead query (which already red the job through the summary step);
  the audit's own `query_error` exit 1 then reds the job through this
  step too, belt and braces.
- The step needs `actions: read` (already granted to the job for the
  list step) and nothing beyond it; the queries are the same read-only
  REST reads the patrol's dedup path uses (`gh issue list` there,
  `gh api repos/.../issues` here, paginated to the listing's end with
  a loud page cap), and every `gh api` call carries a server-side
  `--jq` projection (`map({number, title, closed_at, state})` on the
  listing, `map({body, created_at})` on the comments) - the #4049
  maxBuffer fix, load-bearing here: this repository's raw
  closed-issue page is 1,012,668 bytes for 100 items (measured
  2026-12-08), past `execFileSync`'s 1 MiB default, and the audit's
  first live run died with `spawnSync gh ENOBUFS` on page 1 until the
  projection landed. Verified live 2026-12-08: the audit walks this
  repository's 41-page listing to its short page in seconds and
  cross-validates against the tap's own closed trackers (#867, #890,
  #906 - three violations, the same verdicts the tap's Python audit
  returns).
- The audit's verdict lines and its
  `burst-tracker-close-audit-summary` structured record land in the
  job log and the step summary; the record is already registered in
  `render-ci-step-summary.mjs`'s KNOWN_EVENTS, so a tee'd log through
  that renderer posts the same table the CLI appends in-process.
- The landing carried the doc flip the spec's own note named: the
  `burst-tracker-close-audit-doc-drift` suite
  (`scripts/__tests__/burst-tracker-close-audit-doc-drift.test.mjs`)
  pins the wired state - the workflow step invoking the mode, the
  runbook no longer carrying the not-yet-wired wording - the same
  flip the spec 8 wiring made.

**2026-12-09 fix (#4131): the audit now judges reopened trackers
too.** The audit as landed walked only the closed-issue listing, so a
collateral-closed tracker that a lane reopens - the established
remediation for this class - returned to `state=open` and vanished
from the audit's read entirely, taking its past closes with it. The
live proof was the 2026-12-09 08:26Z patrol run: the wired audit step
reported `no closed ... issues found` with a `pass`/`trackers: 0`
record minutes after the same run's comment step posted run 130's
burst table on #4095 - the tracker whose five recorded collateral
closes (14:07:19Z, 20:21:38Z, 22:38:39Z, 23:48:13Z, 00:06:43Z) every
one ended in a reopen and zero carried a clean-window all-clear. A
green observer over the exact state it exists to judge is the worst
reading an audit can produce. The fix, all in the pushable script
half (the workflow step needs no change; it flows through on the
next patrol run): `buildIssuesPath` gained a state parameter so the
walk covers the open listing beside the closed one (deduped by
number); each tracker's close-event history is read from
`repos/{repo}/issues/{n}/events` (paged, with the same
loud-refusal-at-the-cap polarity the listing walk and the #4118
comment guard carry, because a missed close event is a missed
verdict); the new pure classifier `classifyTrackerCloses` returns
one verdict per close event judged by the same all-clear rule
`classifyClose` applies, notes the reopen in each violation reason,
and falls back to the listing's `closed_at` for a finally-closed
tracker whose events read returns nothing; and the
`burst-tracker-close-audit-summary` record gained a `closes` count
beside `trackers` and `violations` so "N closes judged on M
trackers" is distinguishable from "M trackers found". Verified live
after the fix: the by-hand run returns one VIOLATION line per
recorded close on #4095 (`trackers:1, closes:5, violations:5`) where
the pre-fix run returned `trackers:0`.

The live audit is also runnable by hand at any time, no workflow
change needed:

```bash
node scripts/check-burst-tracker-closes.mjs --audit kubestellar/console-kb
```

**Follow-up (the human-close arm, from the 2026-12-10 successor
owner-close record) - landed 2026-12-11 in #4158:** the classifier
as first landed accepted exactly one compliant shape - the patrol's
clean-window comment on the timeline - so it reported a `User`
close as a VIOLATION. The first human close of a burst tracker this
repository has recorded (the successor's detector-replay close,
2026-12-10T14:34:56Z, ruling on the timeline, verified live as the
audit's seventh standing violation: `trackers:2, closes:7,
violations:7`) was therefore a false VIOLATION on every future
patrol run until the classifier learned the closer-actor read the
reopened-tracker walk already fetches: the events endpoint carries
each close event's actor, so the projection now carries
`actor.type` beside `event`/`created_at`, and `classifyClose`
carries the `User`-close arm - a human close is its own evidence,
exactly the trust the all-clear grants the patrol's comment, and
the shape the console-marketplace sibling's audit already carries
as its #1262 human-close arm. `selectCloseEvents` keeps the
collapsed actor object, `classifyTrackerCloses` judges each close
by its own actor (a history mixing a bot close and a human close
returns one violation and one OK), the `--selftest` mode prints the
human-close fixture, and the finally-closed fallback keeps the
all-clear-only judgment because the listing read carries no actor.
Bot closes keep the all-clear requirement
unchanged: every collateral close in this repository's class was a
bot close, and that is the class the audit exists to catch. The
by-hand run after the fix returns the owner close as OK with the
record `trackers:2, closes:7, violations:6` (verified live
2026-12-11 ~01:35 UTC), so the wired step's verdict count no longer
carries the owner close. The scope-and-incident-classes part's
post-close verification paragraph carries the full record.

### Spec 10: `alert-canary.yml` patrol-liveness step (from #4135)

**Landed** (the workflow-file half of #4135, applied from this spec):
alert-canary.yml's `Check startup-failure patrol ran in last 24h`
step runs after the alert check. The tested script half it calls:
`patrol-canary-run-count` / `patrol-canary-body` modes of
`scripts/workflow-failure-notify.mjs` (pure helpers in
`scripts/lib/patrol-canary.mjs`, pinned by
`scripts/__tests__/patrol-canary.test.mjs` and
`scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs`).
The step YAML below is the wiring that landed, kept here as the
record of what runs (the same record shape specs 6 and 9 keep for
the folded specs #4063 and #4106 carried).

Why the step exists (the pre-landing state this spec closed): the
spec 1 "Feedback loop into the alert" paragraph above recorded that
"a dead patrol is caught by nothing automated today: the canary
counts the ALERT's runs, not the patrol's, and no other workflow
watches the patrol's own run history" - the gap this step closed.
The alert's gate reaches the patrol only through
`failure AND schedule`, so a patrol run that merely fails is seen
(it reds the alert) while a patrol that NEVER runs produces zero
`workflow_run` events, zero gate evaluations and zero signal - and a
healthy patrol never trips the gate either, so silence cannot
distinguish alive-and-clean from dead. The never-runs modes are real:
GitHub's 60-day scheduled-workflow inactivity auto-disable, a
`schedule:` block dropped or renamed in a refactor, a cron-parsing
regression, or a manual disable in the Actions UI - each leaves the
burst class with no detector at all (the pre-#3980 state) while every
`pull_request` merge gate stays green. The patrol was verified alive
at filing (two daily slots green, 2026-12-08 08:22:17Z run 48018929376
and 2026-12-09 08:26:03Z run 48260786961) and the class it watches
was live again in the filing window (76 in-class `startup_failure`
runs in the 26 hours to 2026-12-09 23:38Z; last in-class
`startup_failure` 13:39:36Z run 48314746508, first post-policy
`pull_request_target` successes from 16:44Z). The port is
kubestellar/homebrew-tap's #837 shape (its script half PR #872),
adapted to this repository's Node layout.

The landed step, as applied to `.github/workflows/alert-canary.yml`
(a second step in the existing `canary` job, after the "Check alert
workflow ran in last 24h" step; the job's existing permissions
already cover it: `actions: read` for the runs query, `issues:
write` for the alarm, `contents: read` for the script checkout):

```yaml
      - name: Check startup-failure patrol ran in last 24h
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_FILE: startup-failure-patrol.yml
        # The patrol is the only detector for the pull_request_target
        # startup_failure burst class, and a patrol that never runs at
        # all is invisible to every existing layer: the alert's
        # workflow_run arm fires only when a patrol run completes, and
        # the step above checks only scheduled-workflow-failure-issue.yml
        # (#4135). The count query is delegated to the tested
        # patrol-canary-run-count mode of
        # scripts/workflow-failure-notify.mjs (pinned by
        # scripts/__tests__/workflow-failure-notify-patrol-canary-cli.test.mjs):
        # it queries the Actions API scoped to the patrol's own runs
        # endpoint with the window stated server-side and .total_count
        # as the count, prints one run_count=<N> line, and exits 1 on a
        # failed query - so a dead query reds this step instead of
        # leaving COUNT empty for the -gt 0 guard below (the
        # empty-string false-alarm path). Any conclusion counts: the
        # patrol's job is to run, whatever it finds.
        run: |
          COUNT=$(node scripts/workflow-failure-notify.mjs patrol-canary-run-count)
          COUNT=${COUNT#run_count=}
          echo "Patrol runs in the last 24h: $COUNT"
          if [ "$COUNT" -gt 0 ]; then
            exit 0
          fi

          # Dedup + body rendering: the same check-existing-issue shape
          # the step above uses, against the alert workflow's own
          # "Workflow failure: <name>" title shape with the PATROL's
          # workflow name - so a dead-patrol alarm dedups onto the same
          # tracker a FAILING patrol run already files through the
          # alert's failure arm, instead of opening a second one.
          WORKFLOW_NAME="Startup Failure Patrol"
          TITLE="Workflow failure: $WORKFLOW_NAME"
          export WORKFLOW_NAME
          EXISTING=$(gh issue list --repo "$REPOSITORY" --state open \
            --label workflow-failure \
            --search "in:title \"$TITLE\"" \
            --json number,title \
            --jq "[.[] | select(.title == \"$TITLE\")] | .[0].number // empty")
          BODY=$(node scripts/workflow-failure-notify.mjs patrol-canary-body)
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            gh issue create --repo "$REPOSITORY" --title "$TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          exit 1
```

Notes for the applier:

- `PATROL_FILE` is the mode's required variable, and its value must
  equal the lib-pinned watched workflow
  (`PATROL_WORKFLOW_FILE` in `scripts/lib/patrol-canary.mjs`):
  setting `ALERT_FILE` instead fails the step loudly (the tested
  mode refuses the substitution), and so does any other value - the
  guard against the two misconfigurations that would defeat the
  step's purpose: silently counting the alert's runs, and silently
  counting the pinned constant's runs after a rename (the PR #4136
  review's rename-divergence finding; update the pin and the step
  together when the patrol file is renamed).
- The dedup title `Workflow failure: Startup Failure Patrol` reuses
  the alert's own `Workflow failure: <name>` shape with the patrol's
  workflow name, so the dead-patrol alarm and a failing-patrol alarm
  (the alert's `failure AND schedule` arm) share one tracker. The
  label set matches the alert's arm; `lifecycle/frozen` keeps
  `stale.yml` from auto-closing an unresolved dead-patrol alarm.
- The body comes from the tested `patrol-canary-body` mode, whose
  wording names the schedule-trigger failure modes a patrol dies of -
  not the alert's `workflow_run` wording, which would send an
  operator hunting for a trigger the patrol does not have.
- `WORKFLOW_NAME` must be exported for the
  `check-existing-issue`-shaped dedup (the same export the step above
  uses); if the dedup is delegated to a tested
  `check-existing-issue` mode later (the tap's shape), the step
  shrinks to the count guard, the body call and the create/comment.
- The docs flipped in the same change that landed the step: the
  spec 5 note's "patrol-liveness half" paragraph, the "Feedback loop
  into the alert" paragraph's "caught by nothing automated today"
  line, and the corresponding `docs/slo.md` paragraph all flipped
  from the not-yet-wired caveat to naming the landed step, exactly
  as the `patrol-canary-doc-drift` suite
  (`scripts/__tests__/patrol-canary-doc-drift.test.mjs`) pins in
  both directions - the same flip the alert canary's own
  `alert-canary-doc-drift.test.mjs` enforces.

The by-hand form, between canary runs:

```bash
node scripts/workflow-failure-notify.mjs patrol-canary-run-count
```

(with `REPOSITORY=kubestellar/console-kb` and
`PATROL_FILE=startup-failure-patrol.yml` in the environment), which
prints the patrol's own run count for the last 24 hours straight
from the Actions API - the exact query the step wires.

### Spec 11: `select-tracker` dedup-selection mode, the five sites' rewiring (from #4156)

**Landed** (both halves: the script half by PR #4157, the workflow
half by the workflows-capable lane that landed on top of it; issue
#4156, this repository's instance of the accepted
kubestellar/console-marketplace#1245 ruling, Option A: extract the
mode now + land the copy-identity drift gate): the tested
`select-tracker` mode of `scripts/workflow-failure-notify.mjs` (pure
helpers in `scripts/lib/tracker-select.mjs`, pinned by
`scripts/__tests__/tracker-select.test.mjs` and
`scripts/__tests__/workflow-failure-notify-select-tracker-cli.test.mjs`)
prints the open issue number whose title exactly equals the required
`SEARCH_TITLE` env, reduces a multi-match to the oldest with a
`::warning::` on stderr naming every match, and exits 1 on a dead or
unparsable query so a broken dedup never reads as no-open-issue - the
polarity rule canary-run-count and the patrol's list-runs already
carry. The title crosses to the jq program through `env.SEARCH_TITLE`
(never `--arg`: gh's embedded `--jq` rejects the external jq binary's
flag; and never interpolation: the env form is the shell-injection
hardening console's #13720 fix established for this same query).
`LABEL` defaults to `workflow-failure`.

All five sites that pasted the search-then-select dedup block inline
now invoke the mode instead (`EXISTING=$(node
scripts/workflow-failure-notify.mjs select-tracker)`):
`scheduled-workflow-failure-issue.yml`'s open-issue check (exports
`SEARCH_TITLE="Workflow failure: ${WORKFLOW_NAME}"` at call time),
`alert-canary.yml`'s alert-liveness and patrol-liveness legs (export
their dynamic titles at call time; `LABEL` stays unset for the
workflow-failure default), and `startup-failure-patrol.yml`'s
open-issue check and clean-window comment step (export the stable
burst title). The copy-identity drift gate
`scripts/check_workflow_inline_drift.py` (the
console-marketplace #1247 shape, which console ported as #25601 and
kubestellar-mcp as PR #1550) landed with the rewiring in
`scripts-tests.yml`'s `workflow-inline-drift` job with its
suite `scripts/__tests__/check-workflow-inline-drift.test.py`,
warning-only first per the console-marketplace#1200 owner-ruling
shape: the three divergent pairs it reports on today's tree (the
cncf-install-gen label-create pair and cncf-mission-gen's two
report-counter pairs, unrelated to the dedup class) print as
`::warning::` and the gate exits 0; the enforcement flip waits for a
green release window. The suite's landing census pins the sites
invoking the mode (five at the rewiring, six since spec 13's
stuck-queued step added the patrol's third, seven since spec 14's
merged-without-validation step added the patrol's fourth, eight
since #4256's scheduled-staleness step added the canary's third,
nine since spec 18's event-caller step added the patrol's fifth) and
no workflow carrying
either filter variant of the inline jq shape anymore.

### Spec 12: `alert-canary.yml` canary outcome-record step (the canary's own silent modes)

**Landed** (both halves: the script half by PR #4184, the workflow
half by the workflows-capable lane that landed on top of it from
this spec, closing issue #4183). The `canary-summary`
mode of `scripts/workflow-failure-notify.mjs` emits the canary run's
bounded outcome record (the spec 8 "Write patrol outcome record"
shape): one `alert-canary-summary` JSON
line - status (`pass`/`stale`/`query_error`), run_count,
patrol_liveness, scheduled_staleness, late_count, patrol_run_count,
alert_health, window_hours, action - keyed on `CANARY_STATUS`,
never the count alone, with `run_count` carrying the literal
`unknown` after a failed query so the record can never read as a
clean zero. The two magnitude legs (issue #4299, the script half
landed) carry the second and third windows' published counts
(`PATROL_RUN_COUNT` reads the patrol-liveness step's `run_count`
output, `LATE_COUNT` its `late_count`), each optional with the same
literal-`unknown` absent-measurement default and a polarity-only
cross-check against its status leg (a bound count must be a
non-negative integer, and a count bound while its status leg reads
`unknown` is a broken binding) - the workflow half that binds them
into the record step's env is the step-update below, applied to
`.github/workflows/alert-canary.yml` by a workflows-capable lane.
Exit 0 on `pass` and `stale` (a stale window is the canary
DETECTING its class - the alarm branch belongs to the workflow's
issue/comment steps, the same distinction `patrol-summary` draws for
`burst`), 1 on `query_error` or any other value, the record emitted
first. The pure record builder and table rows live in
`scripts/lib/alert-canary.mjs` (`buildCanarySummaryRecord` /
`CANARY_SUMMARY_ROWS`), the event is registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS`, and the coverage is
in-process
(`scripts/__tests__/workflow-failure-notify-canary-summary-main.test.mjs`,
per the CLI entry coverage floor) plus the lib suite
(`scripts/__tests__/alert-canary.test.mjs`). The wiring state is
pinned in both directions by
`scripts/__tests__/canary-summary-wiring-doc-drift.test.mjs` (the
homebrew-tap `test_canary_summary_wiring_doc_drift.py` shape, its
#901 family): while no workflow step invoked the mode the slo.md
entry carried the not-yet wording, and the landed step's
`PATROL_LIVENESS` binding is asserted against the workflow file.

The record's `patrol_liveness` leg (the homebrew-tap #978 shape)
carries the canary's SECOND detector window: one canary run measures
both the alert workflow's liveness (the `status`/`run_count` legs)
and the patrol's (spec 10's step), and a record that describes only
the first makes a detected patrol window read as a clean canary in
the one grep-able line. The leg is optional env `PATROL_LIVENESS`
(the patrol-liveness step's outcome), defaults to the literal
`unknown` - never `success`, so an unbound leg cannot read as a
measured-clean window - validates its vocabulary
(`success|failure|skipped|cancelled|unknown`) with a fail-fast exit
before any emission, and keeps a detected patrol window (`failure`)
at info level and exit 0: that step files its own alarm, the same
polarity the record's own `stale` status carries.

The record's run-wide `action` leg is guarded the same way (the
tracker's #4249 fold, the #4238 `PATROL_ACTION` class ported to the
canary record - its last unguarded leg): `CANARY_ACTION` validates
against `CANARY_ACTION_VOCABULARY`
(`none|issue|comment|skipped|unknown`) with the same fail-fast exit
before any emission, and a status/action coherence check keyed on
this workflow's own step gating refuses the pairs a wired run can
never produce (`stale`+`none` - the invisible-filing shape, a stale
window's alarm branch always reached its write; a filing on a `pass`
status unless `patrol_liveness` is `failure` or `scheduled_staleness`
is `failure`, the patrol window's and the scheduled-set window's
alarms being the two reachable writers - the third leg was
conditioned into the pair check after the #4256 landing, because the
patrol-only shape would have refused the first real staleness
detection's own record; a filing on a `pass` status with both
liveness legs `skipped` unless `alert_health` is `failure` - the
health step's alarm (spec 16) runs SECOND of the four writers, so
its detected exit 1 skips the patrol-liveness and
scheduled-staleness steps and its coherent pair is the both-skipped
tuple no other writer can produce; the fourth conditioning rides the
record's optional `ALERT_HEALTH` leg, without which the first real
health detection's own record was refused with no emission; any
measured action on a
`query_error` status, the dead alert query skipping the
patrol-liveness step). The `none` word has its write: every pass arm
in `alert-canary.yml` writes the leg (issue #4269's three-writer
wiring - the `COUNT -gt 0` arm of both liveness steps and the
`LATE_COUNT -eq 0` arm of the scheduled-staleness step each publish
`canary_action=none` to `$GITHUB_OUTPUT`), all six alarm-arm
writes moved to `$GITHUB_OUTPUT` ahead of the `gh` calls they
precede (the homebrew-tap #1028 wiring's shape, so a `gh` failure
under `set -e` can no longer lose the write while the filing may
have landed), and the summary binding reads all four writer steps
- `steps.scheduled-staleness.outputs.canary_action || steps.patrol-liveness.outputs.canary_action || steps.alert-health.outputs.canary_action || steps.alert-liveness.outputs.canary_action || 'unknown'`
(the four-writer fall-through chain, ordered last-run first per
issue #4287: the #4249 fold comment's two-term spec predated the
#4256 landing that added the third writer, and a lane applying it
verbatim would have read the first real staleness detection's
filing as `action:"none"` on a pass-status run; a chain of ANY
length does the same whenever its earlier terms are always-written
pass arms - the alert-first order the #4269 landing carried read
the pass arms' `none` writes and left the chain's later terms
unreachable on exactly the runs where they mattered, the
invisible-filing shape the coherence guard accepts by design,
which is why the binding chain's ORDER, not its term count, is
what carries the fix: read the last-run step - the only one whose
output can be a filing - before the pass arms that always write
`none`, and PREPEND a future fourth writer step, never append
it).

Why the step is owed: the canary is the alerting layer's own
watchdog, and its job log before the step carried only the two
run-count echo lines - a green window, a detected dead alert or
patrol (the alarm branch files an issue and exits 1), and a dead
query were indistinguishable from the log alone. The `exit 1` on the
alarm branch reds the job, but a red job with no record still leaves
nothing for a log query or the close-audit class to consume.

The landed step, as applied to `.github/workflows/alert-canary.yml`
(last step of the `canary` job, after both liveness steps, the same
final-record position the patrol's summary step takes):

```yaml
      - name: Write canary outcome record
        # The canary run's outcome record (the patrol's spec 8 shape,
        # one workflow short): the canary is the alerting layer's own
        # watchdog, so its run must leave a grep-able record on every
        # exit path - a green window, a detected dead alert or patrol,
        # and a dead query are indistinguishable from the job log
        # alone without it.
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          CANARY_STATUS: ${{ steps.alert-liveness.outcome == 'success' && 'pass' || (steps.alert-liveness.outputs.run_count == '0' && 'stale' || 'query_error') }}
          RUN_COUNT: ${{ steps.alert-liveness.outputs.run_count || 'unknown' }}
          PATROL_LIVENESS: ${{ steps.patrol-liveness.outcome || 'unknown' }}
          SCHEDULED_STALENESS: ${{ steps.scheduled-staleness.outcome || 'unknown' }}
          CANARY_ACTION: ${{ steps.scheduled-staleness.outputs.canary_action || steps.patrol-liveness.outputs.canary_action || steps.alert-liveness.outputs.canary_action || 'unknown' }}
        run: node scripts/workflow-failure-notify.mjs canary-summary
```

(As applied, the two liveness steps carry `id: alert-liveness` and
`id: patrol-liveness`, and both write `run_count=<N>` to
`$GITHUB_OUTPUT`, so the record step's env reads
`steps.alert-liveness.outputs.run_count` and
`steps.patrol-liveness.outcome` directly. `CANARY_STATUS` derives
from the alert-liveness step's outcome plus its published count the
same way the patrol's summary step derives `PATROL_STATUS` from the
list step's outcome: outcome `success` is a pass, outcome `failure`
with a published `run_count` of `0` is the stale window the alarm
branch just filed (info level, exit 0 in the mode), and outcome
`failure` with no published count is a dead query (the count step
exits under `bash -e` before writing its output, so the leg falls to
`query_error`, never a fake zero) - keying on either window's
success alone would make a detected-stale or dead-query alert window
read as `pass` whenever the patrol window is green. The
`PATROL_LIVENESS` binding requires the patrol-liveness step to carry
`id: patrol-liveness` - the spec 10 step - and its `|| 'unknown'`
default is the absent-measurement polarity: a measured `skipped` is
an outcome, an absent binding is not. The `SCHEDULED_STALENESS`
binding and the three-term `CANARY_ACTION` fall-through chain are
the #4269 three-writer wiring, its order corrected by #4287 (read
the last-run step first): the scheduled-staleness step
(#4261's scheduled-set half) publishes both its outcome and its
`canary_action` output, so a future fourth writer step must be
PREPENDED to the chain in the same PR that adds it - appending it
re-opens the invisible-filing shape the reversed order closes. A `stale` window - the canary's
alarm condition - keeps exit 0 here; the alarm branch's issue/comment
steps are what act on it.)

The by-hand form still works from any checkout:

```sh
REPOSITORY=kubestellar/console-kb CANARY_STATUS=pass RUN_COUNT=100 \
  PATROL_LIVENESS=success \
  node scripts/workflow-failure-notify.mjs canary-summary
```

The step-update for the magnitude half (issue #4299's workflow half,
the body the "step-update below" sentence above promises; held by
`scripts/__tests__/spec12-step-update-drift.test.mjs` in both
directions, the mission-freshness-audit spec 6 suite's shape): a
workflows-capable lane replaced the record step's env block with the
one below - the same step, two new bindings - and appended the
summary step after it, as applied to
`.github/workflows/alert-canary.yml`
verbatim, replacing the landed step's env block in place (the step
keeps its name, its `if: always()` and its run line; only the two
bindings are new):

```yaml
      - name: Write canary outcome record
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          CANARY_STATUS: ${{ steps.alert-liveness.outcome == 'success' && 'pass' || (steps.alert-liveness.outputs.run_count == '0' && 'stale' || 'query_error') }}
          RUN_COUNT: ${{ steps.alert-liveness.outputs.run_count || 'unknown' }}
          PATROL_LIVENESS: ${{ steps.patrol-liveness.outcome || 'unknown' }}
          PATROL_RUN_COUNT: ${{ steps.patrol-liveness.outputs.run_count || 'unknown' }}
          SCHEDULED_STALENESS: ${{ steps.scheduled-staleness.outcome || 'unknown' }}
          LATE_COUNT: ${{ steps.scheduled-staleness.outputs.late_count || 'unknown' }}
          CANARY_ACTION: ${{ steps.scheduled-staleness.outputs.canary_action || steps.patrol-liveness.outputs.canary_action || steps.alert-health.outputs.canary_action || steps.alert-liveness.outputs.canary_action || 'unknown' }}
        run: node scripts/workflow-failure-notify.mjs canary-summary

      - name: Write scheduled-staleness outcome record
        # The third window's own record (issue #4299's second half):
        # the canary record above carries the staleness window's
        # verdict and count as two legs; this step emits the window's
        # own watched/late_count/status record - the rows
        # SCHEDULED_STALENESS_ROWS has described since #4256 - so the
        # watched-set size (the number of scheduled workflows the
        # cadence check actually measures) rides the run too. The
        # mode exits 0 on pass and late (late is the DETECTED state;
        # the alarm belongs to the count step that filed) and 1 on
        # query_error AFTER emitting, so an always() step re-reddens
        # a dead query instead of washing it green. STALENESS_STATUS
        # keys on the step's PUBLISHED COUNT, not its outcome: the
        # detected arm exits 1 (a red step) with late_count=<N> set,
        # so an outcome-keyed derivation would read that run as
        # query_error and the mode's own cross-check (query_error
        # requires the literal unknown) would refuse the record of
        # the run that detected the class - the #4263 refusal shape,
        # one window over. The count is the measurement; the outcome
        # carries only whether the query lived.
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          STALENESS_STATUS: ${{ steps.scheduled-staleness.outputs.late_count == '0' && 'pass' || (steps.scheduled-staleness.outputs.late_count && 'late' || 'query_error') }}
          LATE_COUNT: ${{ steps.scheduled-staleness.outputs.late_count || 'unknown' }}
        run: node scripts/workflow-failure-notify.mjs scheduled-staleness-summary
```

(Applier notes: the `PATROL_RUN_COUNT` binding reads the
patrol-liveness step's published `run_count` output, the same output
`RUN_COUNT` reads from the alert step - the two steps write the same
key to their own outputs, so the bindings differ only in the step id
they read. Both new bindings carry `|| 'unknown'`, the
absent-measurement polarity every leg of this record takes: a
skipped or dead step leaves its output unset, and an unset output
must read `unknown`, never a fake zero - the mode's cross-check
exits 1 on a numeric count under an `unknown` status leg, so a
half-bound step fails loudly rather than emitting a partial record.
The `LATE_COUNT` env name is used by BOTH steps deliberately: the
canary record reads it as the third window's magnitude leg, and the
staleness summary reads it as its own `late_count` - both bind the
same published output, so the two records can never disagree about
the count. `WATCHED` is left unbound in the summary step on purpose:
the mode defaults it to the lib-pinned watch table's own length, so
a by-hand run cannot paste a stale count. Until this update lands,
every canary record reads `patrol_run_count` and `late_count` as the
literal `unknown`, which is the correct absent-measurement reading.
The by-hand form for the new mode:

```sh
REPOSITORY=kubestellar/console-kb STALENESS_STATUS=pass LATE_COUNT=0 \
  node scripts/workflow-failure-notify.mjs scheduled-staleness-summary
```

### Spec 13: `startup-failure-patrol.yml` stuck-queued step (the run-that-never-starts class)

**Landed 2026-12-11** (the workflow-file half of #4181's script half,
applied by a workflows-capable lane; updated 2026-12-12 by #4188's
workflow half):
`.github/workflows/startup-failure-patrol.yml` carries the
`Check for stuck queued runs` step exactly as the spec's shape
prescribes - the count read through the mode's `run_count=` line,
the stable tracker title, dedup through the tested
`select-tracker` mode, and the alarm branch's filing (its `exit 1`
is dropped, issue #4360, the #4355 workflow half: a detected window
concludes `success` and the record carries the verdict) - with one
#4188 change over the original landing: the step now sits before the
"Write patrol outcome record" step (not after the close-audit step),
carries `id: stuck`, and publishes its measured `count=`/`status=`
to `$GITHUB_OUTPUT` before the alarm branch so the patrol's outcome
record can carry the stuck window's verdict (spec 8's stuck legs).
The prose and
YAML that follow describe the pre-landing spec and are kept as the
record of what this spec closed and why the step is shaped the way it
is; the applier notes remain the triage guidance for a firing.

**Both halves landed.** The `stuck-queued-count`
mode of `scripts/startup-failure-patrol.mjs` (pure helpers
`buildStuckQueuedUrl` / `stuckQueuedStatus` /
`DEFAULT_STUCK_THRESHOLD_HOURS` in
`scripts/lib/startup-failure-patrol.mjs`, pinned by
`scripts/__tests__/startup-failure-patrol.test.mjs` and the in-process
`scripts/__tests__/startup-failure-patrol-main.test.mjs`) counts the
repository's runs still `queued` older than `STUCK_THRESHOLD_HOURS`
(default 6h) over a server-side `created=*..<before>` window, reading
the Actions API's server-computed `total_count` so a fetched-page cap
can never undercount it, printing one `run_count=<N>` line plus the
status vocabulary line, exiting 0 whether the count is zero or
non-zero (a non-zero count is the detected state) and 1 on a failed or
unparsable query or a malformed threshold. The workflow half is
landed too (the banner above); the wired state is pinned in both
directions by
`scripts/__tests__/stuck-queued-wiring-doc-drift.test.mjs`.

Why the step is owed: a run that enters `queued` and never starts has
no conclusion, no jobs and no events, so every other detector this
runbook names is blind to it (the detection section's "A run that
never starts" bullet records the full blindness proof and the sibling
evidence: console 35 live instances, docs 27, mcp 1, all found by
hand). The worst case is a PR-gating workflow stuck this way: the
check sits `queued` on the PR forever with no failure to alert on,
silently blocking the merge. Console landed this exact step as its
PR #25734 (in the patrol workflow, not the canary - either home
satisfies the binding requirements, and the patrol is the landed
sibling precedent); this spec is this repository's mechanical apply
sheet for the same step.

One edit to `.github/workflows/startup-failure-patrol.yml`: a step
after the "Audit closed burst trackers" step (the last step at
spec-writing time; the #4188 workflow half later moved the step
before the "Write patrol outcome record" step so the record can read
its outputs - the banner above records the landed position), so the
stuck check runs on every patrol regardless of what the burst
window held:

```yaml
      - name: Check for stuck queued runs
        # The run-that-never-starts leg (this spec's script half): a
        # run that enters `queued` and never starts has no
        # conclusion, no jobs and no events, so every other detector
        # is blind to it - list-runs queries runs that CONCLUDED
        # startup_failure, and a zombie queued run never concludes.
        # The count comes from the regression-tested
        # stuck-queued-count mode of
        # scripts/startup-failure-patrol.mjs: the server-side
        # created=*.. window (STUCK_THRESHOLD_HOURS, default 6)
        # excludes legitimately-queued young runs, and the exit
        # contract mirrors list-runs - 0 on a successful query
        # whether the count is zero or non-zero (the alarm branch
        # belongs to this step), 1 on a failed or unparsable query or
        # a malformed threshold, which reds the patrol job instead of
        # reading as a clean window. The sed pipe reads the count
        # line only (the mode also prints a `status=` line; a plain
        # $(...) capture would carry both lines into the -gt guard
        # and break it).
        if: always() && steps.list.outcome == 'success'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          # select-tracker reads SEARCH_TITLE through requireEnv:
          # the value must sit in this step's env: map, never only in
          # an inline export the run block could drop. This step's
          # stable title is the stuck-queued tracker's own, not the
          # burst tracker's - a different class, a different issue.
          SEARCH_TITLE: "Workflow failure: run stuck in queued and never started"
        run: |
          set -euo pipefail
          COUNT=$(node scripts/startup-failure-patrol.mjs stuck-queued-count | sed -n 's/^run_count=//p')
          echo "Runs stuck queued older than the threshold: $COUNT"
          if [ "$COUNT" -eq 0 ]; then
            exit 0
          fi
          # Dedup onto one stable title so a multi-day zombie comments
          # one issue instead of filing one per day. The selection
          # uses the tested select-tracker mode with the default
          # workflow-failure label, the same label the else-branch
          # below creates.
          EXISTING=$(node scripts/workflow-failure-notify.mjs select-tracker)
          BODY="A workflow run has been \`queued\` with zero jobs for longer than the stuck threshold (${COUNT} run(s) currently match). A run that never starts has no conclusion, so no failure-based alert can see it; on a PR-gating workflow this silently blocks the merge. Find and cancel the run(s): \`gh api \"repos/$REPOSITORY/actions/runs?status=queued&per_page=100\" --jq '.workflow_runs[] | [.id, .name, .created_at] | @tsv'\`, then \`gh api -X POST repos/$REPOSITORY/actions/runs/RUN-ID/cancel\` (a maintainer step; agents' tokens are denied the Actions write endpoints). See runbooks/incident-response-scheduled-workflow-failure/detection-and-response.md, 'A run that never starts (stuck queued)'. Patrol run: ${PATROL_RUN_URL}."
          if [ -n "$EXISTING" ]; then
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            gh label create "workflow-failure" --repo "$REPOSITORY" \
              --description "Automated: a workflow-failure class the alert gates cannot see" \
              --color "d93f0b" 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$SEARCH_TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          # No exit 1 (issue #4360, the #4355 workflow half): a
          # detected window concludes success; the record step
          # carries the verdict and the class tracker the filing.
```

Notes for the applier:

- The step needs `actions: read` (already granted to the job) for the
  runs query and `issues: write` (already granted) for the
  comment/create; nothing beyond the job's existing permissions.
- `PATROL_RUN_URL` is the same env the patrol's comment steps already
  export
  (`${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}`);
  carry it into this step's env the same way, or drop the sentence
  from the body.
- The dedup title `Workflow failure: run stuck in queued and never
  started` is the stable cross-repo title every sibling port uses
  (console's landed step, docs' #7910 spec, mcp's #1567 branch): keep
  it byte-identical so a responder greps one shape org-wide.
- The `if: always() && steps.list.outcome == 'success'` gate keeps
  the stuck check running on every patrol exit path except a dead
  list query (which already reds the job); the mode's own exit 1 on a
  dead count query reds the job through this step.
- The docs flip in the same change that lands the step: the detection
  section's "The mode is not yet invoked by any workflow" caveat and
  the `docs/slo.md` entry's pending wording drop, exactly as the
  `stuck-queued-wiring-doc-drift` suite pins in both directions.

Until the step lands, the by-hand form works from any checkout:

```sh
REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs stuck-queued-count
```

### Spec 14: `startup-failure-patrol.yml` merged-without-validation step (the zero-validation merge class)

**Landed 2026-12-13** (the workflow-file half of #4199/#4213's
script half, applied from this spec by a workflows-capable lane,
closing issue #4216):
`.github/workflows/startup-failure-patrol.yml` carries the
`Check for merged-without-validation runs` step exactly as the
spec's shape prescribes - the count read through the mode's
`run_count=` line via the one-pass capture, the stable tracker
title, dedup through the tested `select-tracker` mode, and the alarm
branch's filing (its `exit 1` is dropped, issue #4360, the #4355
workflow half: a detected window concludes `success` and the record
carries the verdict) - sitting after the stuck step and before the
"Write patrol outcome record" step, with `id: unvalidated` and the
record step's `UNVALIDATED_STATUS`/`UNVALIDATED_RUN_COUNT` env
bindings landed in the same change. The tested script half exists on
`master`: the
`merged-fork-unvalidated-count` mode of
`scripts/startup-failure-patrol.mjs` (the port of docs' #7929, the
same class docs wired as its alert-canary third leg, with the #4213
head comparison - the docs #7953 false-positive fix - landed
2026-12-13), with the pure
helpers `buildUnvalidatedCandidatesUrl` /
`buildRunJobsCountUrl` / `buildCommitPullsUrl` /
`buildPullsByHeadUrl` / `classifyUnvalidatedCandidate` /
`UNVALIDATED_CANDIDATES_JQ` / `UNVALIDATED_PULL_ASSOCIATION_JQ` /
`UNVALIDATED_PULLS_BY_HEAD_JQ` /
`unvalidatedStatus` / `DEFAULT_UNVALIDATED_WINDOW_HOURS` in
`scripts/lib/startup-failure-patrol.mjs`, pinned by
`scripts/__tests__/startup-failure-patrol.test.mjs` (spawn),
`scripts/__tests__/startup-failure-patrol-main.test.mjs`
(in-process, per the CLI entry coverage floor), and the wiring pins
in `scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs`.
The prose and YAML that follow describe the pre-landing spec and are
kept as the record of what this spec closed and why the step is
shaped the way it is; the applier notes remain the triage guidance
for a firing.

Why the step is owed: a fork PR merged by tide while its workflows
were never approved leaves every `pull_request` run at its head
concluded `failure` with zero jobs - created at push, flipped to
`failure` at merge, 404 logs - and no detector this runbook names
queries that shape (`list-runs` reads `startup_failure`, the stuck
step reads still-queued, and a `workflow_run` arm can never observe a
run that never started). This repository carries three instances
already (PR #4161/#4167, 12 zero-job red runs, merged 2026-12-11; PR
#4324, 9 zero-job red runs, merged 2026-12-18 - the landed step's
first live catch, issue #4349, triaged green at the merge commit the
next morning);
docs, console-marketplace and homebrew-tap carry five more the same
week. Docs landed this exact step as its PR #7930 (in its alert
canary, with the patrol-summary record's unvalidated legs following
in the same change) - either home satisfies the binding
requirements, and the patrol is this repository's landed precedent
for the stuck step (spec 13), so the step below follows it.

One edit to `.github/workflows/startup-failure-patrol.yml`: a step
after the `Check for stuck queued runs` step (so the patrol measures
all three windows on every run whose list step succeeded), with the
same shape the stuck step carries:

```yaml
      - name: Check for merged-without-validation runs
        # The zero-validation merge leg (the port of docs' #7929, the
        # workflow half of the merged-fork-unvalidated-count mode): a
        # fork PR merged while its workflows were never approved
        # leaves every pull_request run at its head concluded
        # `failure` with ZERO jobs - created at push, flipped to
        # `failure` at merge, 404 logs. No existing detector queries
        # that shape: list-runs reads startup_failure, the stuck step
        # reads still-queued, and a workflow_run arm can never observe
        # a run that never started. The count comes from the
        # regression-tested merged-fork-unvalidated-count mode of
        # scripts/startup-failure-patrol.mjs: a staged query (the
        # status=failure&event=pull_request candidates page over the
        # window, one jobs total_count per candidate, then the #4213
        # head comparison per zero-job run - the PR resolution that
        # excludes superseded pre-approval heads and closed-unmerged
        # PRs, so the count names final-head zero-job runs only), and
        # the
        # exit contract mirrors the stuck step - 0 on a successful
        # query whether the count is zero or non-zero (the alarm
        # branch belongs to this step), 1 on a failed or unparsable
        # query at any stage, which under set -euo pipefail reds
        # the patrol job instead of reading as a clean window. The
        # run block captures the mode's whole two-line output in one
        # pass (a second invocation would re-query the Actions API)
        # and writes count/status to $GITHUB_OUTPUT before any alarm
        # branch, so the record step's unvalidated legs survive this
        # step's detected window (a detected window no longer exits
        # 1, issue #4360; the write-ahead still holds for the
        # query_error path).
        if: always() && steps.list.outcome == 'success'
        id: unvalidated
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
          # select-tracker reads SEARCH_TITLE through requireEnv
          # (workflow-failure-notify.mjs, the #4156/#4157 extraction):
          # the value must sit in this step's env: map, never only in
          # an inline export the run block could drop. This step's
          # stable title is the unvalidated-merge tracker's own, not
          # the stuck-queued or burst tracker's - a different class,
          # a different issue. Kept byte-identical to docs' landed
          # tracker title (#7930) so a responder greps one shape
          # org-wide.
          SEARCH_TITLE: "Workflow failure: merge no check ever ran for"
        run: |
          set -euo pipefail
          # One pass, both lines (the #4189 record-half shape, the
          # stuck step's twin): the mode prints run_count= and
          # status= back to back, so capture the whole output once
          # and read each line out of it. Written to $GITHUB_OUTPUT
          # before any alarm branch so the record step's unvalidated
          # legs survive the step's detected window (issue #4360
          # dropped the detected-window exit 1; the write-ahead
          # still holds for the query_error path); a dead
          # query exits 1 before any output, which leaves both legs
          # at their safe 'unknown' default (never clean) in the
          # record.
          UNVALIDATED_OUT="$(node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count)"
          COUNT="$(printf '%s\n' "$UNVALIDATED_OUT" | sed -n 's/^run_count=//p')"
          UNVALIDATED_ST="$(printf '%s\n' "$UNVALIDATED_OUT" | sed -n 's/^status=//p')"
          echo "Merged-without-validation runs in the window: $COUNT"
          {
            echo "count=$COUNT"
            echo "status=$UNVALIDATED_ST"
          } >> "$GITHUB_OUTPUT"
          if [ "$COUNT" -eq 0 ]; then
            echo "unvalidated_action=none" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          # Dedup onto one stable title so a multi-day detection
          # comments one issue instead of filing one per day. The
          # selection uses the tested select-tracker mode of
          # workflow-failure-notify.mjs (the stuck step's twin) with
          # the default workflow-failure label, the same label the
          # else-branch below creates.
          EXISTING="$(node scripts/workflow-failure-notify.mjs select-tracker)"
          BODY="A fork PR merged while its workflows were never approved: ${COUNT} pull_request run(s) in the window concluded \`failure\` with zero jobs at the PR's final head (created at push, flipped at merge, never ran; superseded pre-approval heads and closed-unmerged PRs are excluded by the mode's head comparison). The merged content landed unvalidated. Re-run the validation the merge skipped (checkout the merge commit, run the suite) and fix forward if it broke something. See runbooks/incident-response-scheduled-workflow-failure/detection-and-response.md, 'A merge no check ever ran for'. Patrol run: ${PATROL_RUN_URL}."
          if [ -n "$EXISTING" ]; then
            echo "unvalidated_action=comment" >> "$GITHUB_OUTPUT"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            echo "unvalidated_action=issue" >> "$GITHUB_OUTPUT"
            gh label create "workflow-failure" --repo "$REPOSITORY" \
              --description "Automated: a workflow-failure class the alert gates cannot see" \
              --color "d93f0b" 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$SEARCH_TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          # No exit 1 (issue #4360, the #4355 workflow half): a
          # detected window concludes success; the record step
          # carries the verdict and the class tracker the filing.
```

Notes for the applier:

- The step needs `actions: read` (already granted to the job) for the
  runs and jobs queries and `issues: write` (already granted) for the
  comment/create; nothing beyond the job's existing permissions.
- `PATROL_RUN_URL` is the same env the patrol's comment steps already
  export
  (`${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}`);
  carry it into this step's env the same way.
- The dedup title `Workflow failure: merge no check ever ran for` is
  the stable cross-repo title docs' landed step uses (its #7930):
  keep it byte-identical so a responder greps one shape org-wide.
- The `if: always() && steps.list.outcome == 'success'` gate keeps
  the check running on every patrol exit path except a dead list
  query (which already reds the job); the mode's own exit 1 on a dead
  count query reds the job through this step.
- The record step's env must gain the two bindings in the same
  change, so the patrol's outcome record carries the unvalidated
  window (the #4188 stuck-legs shape the script half already
  supports):
  `UNVALIDATED_STATUS: ${{ steps.unvalidated.outputs.status || 'unknown' }}`
  and
  `UNVALIDATED_RUN_COUNT: ${{ steps.unvalidated.outputs.count || 'unknown' }}`.
- The unvalidated arm's ACTION has its own record leg (issue #4234,
  the #4197 stuck-action shape one window later): the step above
  writes `unvalidated_action` to `$GITHUB_OUTPUT` on each of its
  three non-error exit paths (`none` on the measured-clean branch,
  `comment`/`issue` on the alarm branch's two filings, each before
  the exit it follows), and the summary step binds it in its `env:`
  map beside the two measurement bindings, so a run whose
  unvalidated arm filed its tracker records the filing - not an
  idle `action: "none"`. Both halves are landed (the script half:
  the record leg with the
  closed vocabulary `none|issue|comment|cancel_clean|unknown`, the
  vocabulary-validated env `UNVALIDATED_ACTION`, and the
  `Unvalidated arm action` summary row; the workflow half applied
  from this spec's YAML by a workflows-capable lane):

```yaml
          # the unvalidated arm's action leg (#4234's workflow half,
          # the #4197 shape one window later): reads the unvalidated
          # step's unvalidated_action output when it wrote one,
          # 'unknown' when it did not - the absent-measurement
          # default, never the measured did-nothing 'none'.
          UNVALIDATED_ACTION: ${{ steps.unvalidated.outputs.unvalidated_action || 'unknown' }}
```

  The same change that lands this binding must flip
  `SUMMARY_STEP_BINDS_UNVALIDATED_ACTION` from `false` to `true` in
  `scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs`
  (the #25697 recorded-broken-state convention; the pin fails in both
  directions - a landing without the flip, or a flip without the
  binding). A dead unvalidated query exits the step before any
  output, which is the correct not-measurement encoding: the leg
  keeps its `unknown` default.
- The docs flip in the same change that lands the step: the
  detection section's "The mode is not yet invoked by any workflow"
  caveat and this spec's "Not yet landed" banner drop, exactly as the
  `merged-fork-unvalidated-wiring-doc-drift` suite pins in both
  directions.

Since the step landed, the by-hand form still works from any
checkout between patrol runs:

```sh
REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count
```

### Spec 15: `actionlint.yml` lint-summary step (the last repo-local check with no structured record)

**Landed** (the script half on `master`, the workflow half applied
from this spec by a workflows-capable lane): the `Emit
CI-observability summary` step in `.github/workflows/actionlint.yml`
invokes `scripts/lint-summary.mjs` with `if: always()` on every run
of the lint job, so green and red runs both leave the
`actionlint-summary` record behind. The YAML block below is the
applied step, kept as the record of what runs, the same shape spec
8 keeps. The tested script half is on `master` (PR #4247):
`scripts/lint-summary.mjs` with its pure helpers in
`scripts/lib/lint-summary.mjs` (the
`actionlint-summary` record - status, job, file_count, repository -
keyed on the job's own outcome through `LINT_JOB_STATUS`, never on
the job's log, with `file_count` derived from the scanned
`.github/workflows/` directory at run time), pinned by
`scripts/__tests__/lint-summary.test.mjs` and registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS`. No executed line of
any workflow invokes the script yet. This spec is the durable
in-repo home for the step YAML.

The gap this step closes: `actionlint.yml` ("Lint Workflows") is a
PR-gated check (`docs/BRANCH_PROTECTION.md`'s required-status-checks
row deliberately excludes it because its path filter means it does not
report on every PR) whose green runs leave nothing
machine-readable behind - no `*_SUMMARY:` line in the step log, no
`$GITHUB_STEP_SUMMARY` entry, no scanned-file count. A green run's
downloaded log carries only the runner's docker-build noise around
the `rhysd/actionlint` container invocation (verified live on run
[49391372236](https://github.com/kubestellar/console-kb/actions/runs/49391372236):
exactly one line between the docker-run command and the post-job
cleanup, both runner plumbing). Every other repo-local check
workflow already emits a structured record, and the job is
`pull_request`-triggered (not `schedule`), so the
`workflow_run`-watched alert never fires for it either: a red run's
only observable is the red check icon on the PR itself. This is the
console-kb instance of the class the homebrew-tap sibling closed for
its own lint workflows (`scripts/actionlint_summary.sh`, its
#712/#810 family: a `JOB_NAME` arm with no file-counter reported
`file_count: 0` on every run until a maintainer noticed - the count
must be derived, never pasted).

Add one step to `.github/workflows/actionlint.yml`, after the
existing actionlint step (the `if: always()` + `job.status` shape the
tap sibling's "Emit CI-observability summary" step established):

```yaml
      - name: Emit CI-observability summary
        if: always()
        env:
          LINT_JOB_STATUS: ${{ job.status }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/lint-summary.mjs
```

Operational notes:

- `if: always()` is load-bearing: the record must be emitted on the
  failed path too, because the red check icon is otherwise the only
  observable a failed run leaves. The step exits 1 on a
  non-`success` job status after emitting (emit-before-exit), so an
  `if: always()` step still surfaces the failure through the job
  conclusion.
- `LINT_JOB_STATUS` keys on `job.status`, the job's own outcome
  expression - never on anything parsed from the actionlint log,
  because the log is exactly what the gap leaves empty on a green
  run. The vocabulary is GitHub's own job-outcome set
  (`success|failure|cancelled|skipped`); `failure`, `cancelled` and
  `skipped` all map to `fail` because each leaves the workflows
  directory unlinter-verified by that run - a skipped check is no
  window at all, not a clean one.
- `file_count` is derived from `.github/workflows/` at run time by
  the script itself; no count is pasted into the step (the tap #810
  lesson).
- When this lands, the wiring doc-drift suite added with this spec
  (`scripts/__tests__/lint-summary-wiring-doc-drift.test.mjs`) flips
  in the same change: its wiring assertion detects the
  `scripts/lint-summary.mjs` invocation in any workflow file and
  requires this spec's not-yet wording to be replaced by the
  landed-note shape specs 1, 5, 6, and 14 carry, and the
  `SUMMARY_STEP_INVOKE` constant in the same suite flips from
  `false` to `true`.
- The by-hand form works from any checkout between runs:

```sh
LINT_JOB_STATUS=success REPOSITORY=kubestellar/console-kb node scripts/lint-summary.mjs
```

### Spec 16: `alert-canary.yml` alert-health step (the alert's own job-level failure mode, from #4268)

**Landed** (the script half on `master`, the workflow half applied
from this spec by a workflows-capable lane): the `Check the alert
workflow's recent runs succeeded` step in
`.github/workflows/alert-canary.yml` invokes the
`alert-canary-failure-count` / `alert-canary-failure-body` modes
after the liveness step, and its `canary_action` writer sits in the
record step's `CANARY_ACTION` chain at its REVERSE RUN ORDER
position (between `steps.patrol-liveness.outputs` and
`steps.alert-liveness.outputs`), per the operational note below. The
YAML block below is the applied step, kept as the record of what
runs, the same shape spec 8 keeps. The YAML block below is the CORRECTED form (the
`#4269`/`#4287` three-writer wiring postdates this spec's first
draft): the original draft wrote `CANARY_ACTION` to `$GITHUB_ENV`
after the `gh` calls, a shape the landed canary no longer carries
anywhere - after #4269 every action write in `alert-canary.yml` is a
`canary_action=` output written AHEAD of the `gh` call it precedes,
so a `gh` failure under `set -e` cannot lose the write while the
filing may have landed server-side, and the record step's
fall-through chain reads step outputs, never job env. The block
carries that shape; the operational notes name the fourth-writer
PREPEND rule the landing PR must follow for the chain. The tested
script half exists on `master`:
`scripts/workflow-failure-notify.mjs`'s `alert-canary-failure-count`
and `alert-canary-failure-body` modes, with the pure helpers
(`healthJq`, `buildHealthArgv`, `alertHealthStatus`,
`renderAlertHealthBody`) in `scripts/lib/alert-canary.mjs`, covered by
`scripts/__tests__/alert-canary.test.mjs` (the pure helpers) and the
in-process `main()` suite
`scripts/__tests__/workflow-failure-notify-alert-health-main.test.mjs`.
No executed line of any workflow invokes either mode yet. This spec is
the durable in-repo home for the step YAML.

The gap this step closes: the alert workflow
(`scheduled-workflow-failure-issue.yml`) is the only automated
detector for a job-level `failure` of every workflow in this runbook's
Scope table, and its own three failure modes have three different
coverage states. The never-runs mode is covered (the canary's
`Check alert workflow ran in last 24h` step counts its runs
conclusions-free). The `startup_failure` mode is uncovered by physics
(a `workflow_run`-triggered arm never fires for a source run that
failed at startup, and the alert cannot watch itself). The job-level
`failure` mode - the alert RUNS, its `if:` gate correctly selects a
failing source run, and the alert's own steps die - was uncovered by
anything: the liveness count reads `run_count=100` on a fleet stuck at
100% `failure` (any conclusion proves the trigger is alive, which is
correct for liveness and blind to health), the patrol scopes to
`pull_request_target` `startup_failure` bursts only, and the
scheduled-set staleness watch reads only run age, which a failing run
keeps fresh forever. Verified on master @ `b621d3d4`: the alert holds
zero failures ever (55 `success`, ~2500 `skipped`), which is when the
detector should land, before the first instance.

Add one step to `.github/workflows/alert-canary.yml`, after the
existing `Check alert workflow ran in last 24h` step (the same
dedup + alarm shape that step and the patrol-liveness step carry):

```yaml
      - name: Check the alert workflow's recent runs succeeded
        id: alert-health
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
        # The health half of the alert canary (issue #4268): the
        # liveness step above counts the alert's runs conclusions-free
        # (correctly - its runs are overwhelmingly `skipped`, so a
        # conclusion filter cannot answer "did it run"), which means
        # an alert stuck failing reads run_count=100 and this canary
        # reports pass while every protection the alert owes the
        # watched workflows is offline. This step asks the
        # complementary question through the tested
        # alert-canary-failure-count mode: of the runs the same
        # window counted, how many concluded
        # `failure`/`startup_failure`. Zero total runs exits 0 here -
        # that is the liveness step's alarm, not this one's - and a
        # dead query exits 1 inside the mode so a broken query reds
        # this step instead of reading as a healthy window.
        run: |
          OUT=$(node scripts/workflow-failure-notify.mjs alert-canary-failure-count)
          FAILURE_COUNT="$(printf '%s\n' "$OUT" | sed -n 's/^failure_count=//p')"
          TOTAL_RUNS="$(printf '%s\n' "$OUT" | sed -n 's/^total=//p')"
          echo "Alert workflow failing runs in window: $FAILURE_COUNT of $TOTAL_RUNS"
          echo "failure_count=$FAILURE_COUNT" >> "$GITHUB_OUTPUT"
          echo "total=$TOTAL_RUNS" >> "$GITHUB_OUTPUT"
          if [ "$FAILURE_COUNT" -eq 0 ]; then
            echo "canary_action=none" >> "$GITHUB_OUTPUT"
            exit 0
          fi

          # Dedup + body rendering: the same check-existing-issue shape
          # the liveness step above uses, against the alert's own
          # "Workflow failure: <name>" title shape, so a failing-alert
          # alarm dedups onto the same tracker a dead-alert alarm or a
          # failing patrol run already files, instead of opening a
          # second one. The selection is the tested select-tracker mode
          # (#4156); the alarm text is the tested
          # alert-canary-failure-body mode.
          WORKFLOW_NAME="Open Issue on Scheduled Workflow Failure"
          TITLE="Workflow failure: $WORKFLOW_NAME"
          export WORKFLOW_NAME
          export SEARCH_TITLE="$TITLE"
          export FAILURE_COUNT
          export TOTAL_RUNS
          EXISTING=$(node scripts/workflow-failure-notify.mjs select-tracker)
          BODY=$(node scripts/workflow-failure-notify.mjs alert-canary-failure-body)
          if [ -n "$EXISTING" ]; then
            echo "canary_action=comment" >> "$GITHUB_OUTPUT"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            echo "canary_action=issue" >> "$GITHUB_OUTPUT"
            gh label create workflow-failure --repo "$REPOSITORY" \
              --description "Automated: scheduled workflow failed" \
              --color d93f0b 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          exit 1
```

Operational notes:

- The step MUST sit AFTER the liveness step, not before it: an empty
  window (total 0) is the liveness step's alarm, and this step exits 0
  on it. The two alarms file onto the same deduplicated tracker title
  (`Workflow failure: Open Issue on Scheduled Workflow Failure`), so
  whichever fires first owns the tracker and the other comments.
- `FAILURE_COUNT -eq 0` is the measured-clean arm; the mode already
  exits 1 on a dead query before printing any count, so the step's
  capture cannot read an unmeasured window as clean (the #4263
  defect-2 class - keep the plain `$(...)` capture, no `|| true`).
- The exit 1 on a detected window is what reds the canary job; the
  filing itself is the tracker the triage starts from.
- `canary_action` rides `$GITHUB_OUTPUT`, written AHEAD of the `gh`
  call it precedes - the #4269 three-writer shape (itself the
  homebrew-tap #1028 wiring): under `set -e` a failed `gh` call can no
  longer lose the write while the filing may have landed server-side,
  and after #4269 no `CANARY_ACTION` write to `$GITHUB_ENV` remains
  anywhere in the landed canary. The clean arm above writes
  `canary_action=none` for the same reason every pass arm does.
- The step's write makes it a FOURTH writer in the record step's
  `CANARY_ACTION` fall-through chain, and the chain rule is REVERSE
  RUN ORDER, not plain prepend: this step runs SECOND of the four
  writers (after alert-liveness, before patrol-liveness and
  scheduled-staleness), so the landing PR must insert
  `steps.alert-health.outputs.canary_action` between
  `steps.patrol-liveness.outputs.canary_action` and
  `steps.alert-liveness.outputs.canary_action` - never at the front.
  Prepending it would read its pass arm's truthy `none` before the
  later steps' terms and hide a scheduled-staleness filing (the
  #4287 invisible-filing shape: in GitHub's expression syntax a
  bound `none` short-circuits the `||` chain, so only the LAST-RUN
  writer may sit first). A filing run makes the order moot the
  correct way - the step's `exit 1` skips the later writer steps,
  leaving only its own output set - but the clean-run order is what
  the chain must get right, and reverse run order is the only
  arrangement that does. (The landed file's own comment says a
  future fourth writer must be PREPENDED; that rule holds for a
  writer that runs LAST among writers - e.g. a step appended at the
  job's end. This step does not run last, so its slot is not the
  front.)
- The by-hand form works from any checkout between canary runs:

```sh
REPOSITORY=kubestellar/console-kb node scripts/workflow-failure-notify.mjs alert-canary-failure-count
```

- When this lands, flip the recorded-broken-state constant in the
  wiring doc-drift suite added with this spec (see below) in the same
  change, exactly as spec 15's landing flips its
  `SUMMARY_STEP_INVOKE`.

#### The `alert_health` leg's step-update (the record step's fourth-window binding, from #4386)

**Landed** (the workflow half applied from this spec's step-update
by a workflows-capable lane, issue #4386). The leg's script half
landed first (PR #4384, issue #4383): `canary-summary` reads
optional `ALERT_HEALTH` env with the absent-measurement default and
the fail-fast vocabulary guard, `canaryActionCoheres`'s fourth
conditioning keys on it, and `buildCanarySummaryRecord` emits the
`alert_health` key (`CANARY_SUMMARY_ROWS` renders it). The `Write
canary outcome record` step's env map - the five-halves landing's
own step-update from spec 12 - predates the leg by one landing and
carried no `ALERT_HEALTH` binding, so between the two halves two
defects rode every canary run:

1. every record read `alert_health: "unknown"` forever (the health
   window's verdict was dead data on the wired fleet - the step ran,
   its writer term sat in the `CANARY_ACTION` chain, its outcome
   simply never reached the record); and
2. the first real health detection's own record was refused with
   exit 1 and NO emission: this step's detected `exit 1` skips the
   patrol-liveness and scheduled-staleness steps, so the wired tuple
   is `CANARY_STATUS=pass`, both liveness legs `skipped`,
   `CANARY_ACTION` this step's filing, and the leg unbound - the
   exact tuple the fourth conditioning exists to accept and could
   not, because it read a leg nothing bound (the #4263 refusal
   class, one window over; verified by hand on pristine master: the
   tuple exited 1 with the crossed-binding diagnostic and nothing
   emitted).

The applied binding, in the `Write canary outcome record` step's
env map in `.github/workflows/alert-canary.yml` (after the
`SCHEDULED_STALENESS`/`LATE_COUNT` lines, beside the other three
window-outcome bindings; the step keeps its name, its `if:
always()` and its run line - only the one binding was new):

```yaml
          ALERT_HEALTH: ${{ steps.alert-health.outcome || 'unknown' }}
```

Held in both directions by
`scripts/__tests__/alert-health-leg-wiring-doc-drift.test.mjs` (the
spec-12 step-update suite's shape): while no workflow bound the leg
the spec carried the exact binding text and the not-yet wording,
and the landing PR flipped the recorded-broken-state constant
`LEG_BINDING_LANDED` to `true` and dropped this banner in the same
change, exactly as it did.

#### The `alert_failure_count`/`alert_total_runs` legs' step-update (the record step's fourth-window magnitude bindings, the #4421 folded finding)

**Landed** (the workflow half applied from this spec's step-update
by a workflows-capable lane, issue
[#4472](https://github.com/kubestellar/console-kb/issues/4472); held
in both directions by
`scripts/__tests__/alert-health-magnitude-wiring-doc-drift.test.mjs`).
The legs' script half: `canary-summary` reads
optional `ALERT_FAILURE_COUNT` / `ALERT_TOTAL_RUNS` env with the
absent-measurement defaults (the literal `unknown`, never a number)
and the polarity-only cross-checks against `ALERT_HEALTH` (a bound
count must be a non-negative integer; a count bound while
`ALERT_HEALTH` reads `unknown` is a broken binding that exits 1
before any emission), `buildCanarySummaryRecord` emits the
`alert_failure_count` / `alert_total_runs` keys, and
`CANARY_SUMMARY_ROWS` renders both rows beside `alert_health`. This
is issue #4299's magnitude class one window later: the health step
publishes its `failure_count`/`total` pair to `$GITHUB_OUTPUT`
ahead of its `-eq 0` guard (lines 130-131 of
`.github/workflows/alert-canary.yml`), the alarm body it files
carries the pair, and the record bound only the window's outcome -
so the pair that says how many of the alert's runs are failing, of
how many, died in the step log while the tracker got it. The pair
is the verdict's denominator story:
`failure_count=0, total=0` is the liveness step's alarm (an empty
window), while `failure_count=0, total=100` is a measured-clean
fleet - indistinguishable magnitudes with opposite meanings.

The applied bindings, in the `Write canary outcome record` step's
env map in `.github/workflows/alert-canary.yml` (after the
`ALERT_HEALTH:` line, which stays; the step keeps its name, its
`if: always()` and its run line - only the two bindings are new):

```yaml
          # The fourth window's magnitude legs: the health step
          # publishes its pair ahead of its -eq 0 guard, so both
          # counts reach this record on every measured path. The
          # absent-measurement default matches the other magnitude
          # legs (PATROL_RUN_COUNT / LATE_COUNT).
          ALERT_FAILURE_COUNT: ${{ steps.alert-health.outputs.failure_count || 'unknown' }}
          ALERT_TOTAL_RUNS: ${{ steps.alert-health.outputs.total || 'unknown' }}
```

(Applier notes: both bindings carry `|| 'unknown'`, the
absent-measurement polarity every leg of this record takes - a
skipped or dead step leaves its output unset, and an unset output
must read `unknown`, never a fake zero; the mode's cross-check
exits 1 on a numeric count under an `unknown` outcome leg, so a
half-bound step fails loudly rather than emitting a partial record.
The `total` binding reads the output key the step names `total=`,
which is `steps.alert-health.outputs.total` - not
`total_runs`, the env var name this record uses for the same value;
the two names differ deliberately, the env name describing its role
in the record and the output key the shape the step publishes.)

### Spec 17: `codeql.yml` / `scorecard.yml` / `stale.yml` scan-summary steps (the last Scope-table workflows with no structured record)

**Landed.** The tested script half is on `master` (PR #4283):
`scripts/scan-summary.mjs` with its pure helpers in
`scripts/lib/scan-summary.mjs` (the `scan-summary` record - status,
workflow, job, matrix, repository - keyed on the job's own outcome
through `SCAN_JOB_STATUS`, never on the job's log, with the
per-workflow legs derived from the `SCAN_WORKFLOW_JOBS` table rather
than pasted), pinned by `scripts/__tests__/scan-summary.test.mjs` and
registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`. The step
YAML below is the form that landed in the three workflow files; it is
kept verbatim as the reference for the shape any future
Scope-workflow summary step follows.

The gap these steps close: `codeql.yml` ("CodeQL Security Analysis"),
`scorecard.yml` ("OpenSSF Scorecard") and `stale.yml` ("Stale Issues")
are the last workflows in this runbook's Scope table whose runs leave
no bounded, machine-readable record. Verified live 2026-12-16: zero
`SUMMARY` record matches in CodeQL run 49741680316, Scorecard run
49734549778 (its one grep hit is the docker env passthrough, not a
record) and the daily stale run 49683484606, while the newest Fuzzing
run carries fourteen distinct structured records. The alert layer
(`scheduled-workflow-failure-issue.yml`) tells you a run FAILED;
nothing tells you a run RAN. This is the console-kb instance of the
class both sibling repositories closed for the same three workflows
(kubestellar/homebrew-tap #1059/#1060, `scripts/scan_summary.sh`;
kubestellar/console-marketplace #1391/#1392, `scripts/scan_summary.py`).

Add one step per workflow. All three run no repo job script today, so
the step reads the job's own outcome expression directly:

`codeql.yml` (after the `Perform CodeQL Analysis` step, inside the
`analyze-javascript` job):

```yaml
      - name: Emit CI-observability summary
        if: always()
        env:
          SCAN_JOB_STATUS: ${{ job.status }}
          SCAN_WORKFLOW: codeql
          REPOSITORY: ${{ github.repository }}
        run: node scripts/scan-summary.mjs
```

`scorecard.yml` (the workflow delegates its whole job to
`kubestellar/infra/.github/workflows/reusable-scorecard.yml`, so the
caller owns no job body to read `job.status` from; the step is a
separate always-run job whose `needs` reads the reusable job's
result, beside the existing `analysis` job):

```yaml
  summary:
    name: Emit CI-observability summary
    if: always()
    needs: analysis
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Emit CI-observability summary
        env:
          SCAN_JOB_STATUS: ${{ needs.analysis.result }}
          SCAN_WORKFLOW: scorecard
          REPOSITORY: ${{ github.repository }}
        run: node scripts/scan-summary.mjs
```

`stale.yml` (same shape: the job body lives in
`kubestellar/infra/.github/workflows/reusable-stale.yml`, so the
caller-side summary job reads the reusable job's result through
`needs`):

```yaml
  summary:
    name: Emit CI-observability summary
    if: always()
    needs: stale
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: Emit CI-observability summary
        env:
          SCAN_JOB_STATUS: ${{ needs.stale.result }}
          SCAN_WORKFLOW: stale
          REPOSITORY: ${{ github.repository }}
        run: node scripts/scan-summary.mjs
```

Operational notes:

- `if: always()` is load-bearing on every step: the record must be
  emitted on the failed path too, because the alert only fires on
  `conclusion == 'failure'` and a skipped or cancelled run otherwise
  leaves nothing behind at all.
- `SCAN_JOB_STATUS` keys on `job.status` (the direct job) or
  `needs.<job>.result` (the reusable-caller shapes), the job's own
  outcome expression - never on anything parsed from a run log,
  because the log is exactly what the gap leaves empty on a green
  run. `failure`, `cancelled` and `skipped` all map to `fail` because
  each leaves the scanned surface unverified by that run - a skipped
  check is no window at all, not a clean one. The script exits 1 on
  a non-`pass` status AFTER emitting (emit-before-exit), so the
  record rides every path and the exit status still carries the
  failure to the job conclusion.
- The step exits 0 on `pass`; a wired `if: always()` step therefore
  does not change the workflow's own conclusion on the green path,
  and re-reddens it on the failed path the alert already covers.
- The `SCAN_WORKFLOW` leg names which of the three workflows the
  record describes; the script validates it against
  `SCAN_WORKFLOW_JOBS` and fails fast on anything else, so a copy-
  pasted step into a fourth workflow cannot emit a record describing
  a check this repository does not run.
- The landing PR flipped the recorded-broken-state constant in the
  wiring doc-drift suite added with this spec (see below) in the same
  change, exactly as spec 15's landing flipped its
  `SUMMARY_STEP_INVOKE`.
- The by-hand form works from any checkout between runs:

```sh
SCAN_JOB_STATUS=success SCAN_WORKFLOW=codeql REPOSITORY=kubestellar/console-kb node scripts/scan-summary.mjs
```

### Spec 18: `startup-failure-patrol.yml` event-caller step (the event-triggered reusable-caller class)

**Landed 2026-12-17** (issue #4311, both halves in one change - the
script half's `event-caller-failure-count` mode and this workflow
step): `.github/workflows/startup-failure-patrol.yml` carries the
`Check for event-caller startup failures` step after the
`Check for merged-without-validation runs` step and before the
`Write patrol outcome record` step, exactly the stuck and
unvalidated steps' shape one window later: the count read through
the mode's `run_count=` line in one pass, the measured `count=`/
`status=` published to `$GITHUB_OUTPUT` before the alarm branch, the
stable tracker title, dedup through the tested `select-tracker`
mode, and the alarm branch's filing (its `exit 1` is dropped, issue
#4360, the #4355 workflow half: a detected window concludes
`success` and the record carries the verdict). The record step's env map
binds `EVENT_CALLER_STATUS`, `EVENT_CALLER_RUN_COUNT` and
`EVENT_CALLER_ACTION` from the step's `id: event-caller` outputs
with `|| 'unknown'` arms, so every patrol run whose list step
succeeded carries a measured event-caller verdict.

The class this closes: `add-help-wanted.yml`,
`assignment-helper.yml`, `copilot-dco.yml`, `feedback.yml` and
`label-helper.yml` fire on `issues`, `issue_comment` and
`pull_request` events and delegate their job bodies to
`kubestellar/infra` reusables at a pinned SHA. No other detector can
see their startup failures - the alert's `workflow_run` watch list
arms for completed runs of watched names (and GitHub never starts
the downstream run for a `startup_failure` source), the patrol's
burst projection filters to `pull_request_target`, and the
staleness table keys on `schedule:`-bearing files only. The
confirmed instance: `feedback.yml` sat in continuous
`startup_failure` 3.4 days in Aug 2026 before a chance agent audit
found it (#3068/#3069/#3071).

The step's YAML, the landed shape:

```yaml
      - name: Check for event-caller startup failures
        if: always() && steps.list.outcome == 'success'
        id: event-caller
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
          SEARCH_TITLE: "Workflow failure: event-triggered workflow failing at startup"
        run: |
          set -euo pipefail
          EVENT_CALLER_OUT="$(node scripts/startup-failure-patrol.mjs event-caller-failure-count)"
          COUNT="$(printf '%s\n' "$EVENT_CALLER_OUT" | sed -n 's/^run_count=//p')"
          EVENT_CALLER_ST="$(printf '%s\n' "$EVENT_CALLER_OUT" | sed -n 's/^status=//p')"
          {
            echo "count=$COUNT"
            echo "status=$EVENT_CALLER_ST"
          } >> "$GITHUB_OUTPUT"
          if [ "$COUNT" -eq 0 ]; then
            echo "event_caller_action=none" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          EXISTING="$(node scripts/workflow-failure-notify.mjs select-tracker)"
          BODY="..."
          if [ -n "$EXISTING" ]; then
            echo "event_caller_action=comment" >> "$GITHUB_OUTPUT"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            echo "event_caller_action=issue" >> "$GITHUB_OUTPUT"
            gh label create "workflow-failure" --repo "$REPOSITORY" \
              --description "Automated: a workflow-failure class the alert gates cannot see" \
              --color "d93f0b" 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$SEARCH_TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          # No exit 1 (issue #4360, the #4355 workflow half): a
          # detected window concludes success; the record step
          # carries the verdict and the class tracker the filing.
```

Operational notes:

- The step needs `actions: read` (already granted to the job) for
  the runs query and `issues: write` (already granted) for the
  comment/create; nothing beyond the job's existing permissions.
- The watch table (`EVENT_CALLER_WATCH_TABLE` in
  `scripts/lib/startup-failure-patrol.mjs`) is the membership set;
  the both-directions drift suite
  `scripts/__tests__/event-caller-watch-table-drift.test.mjs` pins
  it to the repository's workflow state: an entry whose file was
  deleted is stale, and a sixth event-triggered infra-delegating
  caller that no other detector covers (not on the alert's
  `workflow_run` watch list, no `schedule:` trigger) fails the suite
  until it is added.
- `EVENT_CALLER_WINDOW_HOURS` (default 26) bounds the window
  server-side in the `created=<since>..<until>` parameter, BOTH
  bounds (the upper bound the walk's own clock floored to the
  second - the console #26048 correction: an open-ended `..*` page
  serves the repository's newest matching runs, so the founding Aug
  window re-read by hand counted zero watched names for a window
  that held 29); a malformed value exits 1 inside the mode before
  any query, and the walk pages on each page's RAW run count with a
  fatal page-cap exhaustion (a truncated window must never read as
  a clean one).
- The dedup title `Workflow failure: event-triggered workflow
  failing at startup` is this step's stable title - a different
  class from the burst, stuck-queued and unvalidated trackers.
- The by-hand form works from any checkout between runs:

```sh
REPOSITORY=kubestellar/console-kb node scripts/startup-failure-patrol.mjs event-caller-failure-count
```

### Spec 19: `scheduled-workflow-failure-issue.yml` alert-issue-summary step (the dispatch layer's own record, from #4296's folded finding)

**Landed** (the script half on `master`, the workflow half applied
from this spec by a workflows-capable lane): the two filing steps in
`.github/workflows/scheduled-workflow-failure-issue.yml` carry
`id:`s and write-ahead `alert_issue_action=` outputs, the
`open-issue` job lifts the action through a job-level output, and
the `summary` job at the end of the workflow emits the
`alert-issue-summary` record on every run, firing or gate-skipped.
The YAML below is the applied wiring, kept as the record of what
runs, the same shape spec 8 keeps. The YAML below is the CORRECTED form (issue #4336,
the homebrew-tap #1124 class): the original draft placed the summary
step INSIDE the `open-issue` job, whose job-level `if:` gate rejects
every green watched completion - and a step-level `if: always()`
cannot override a job-level gate, so the whole job (step included)
skips, and the record would land only on firing runs. The homebrew-tap
sibling landed that shape and measured the result (its #1124: 53
post-merge dispatch runs, 100% `skipped`, every log archive a
22-byte empty zip). This repository's own workflow carries the same
numbers (verified 2026-12-18: 5499 lifetime runs, the newest 100 all
`skipped`, the `open-issue` job itself concluded `skipped` on each),
so the corrected form puts the record in its own `if: always()` job
that `needs` the gated job - the placement the landed
`scorecard.yml`/`stale.yml` summary jobs (spec 17) already use for
the same reason a reusable-caller shape forces: the summary must run
even when the needed job did not.

The tested script half is on `master` (PR #4323):
`scripts/alert-issue-summary.mjs` with its pure helpers in
`scripts/lib/alert-issue-summary.mjs` (the `alert-issue-summary`
record - status, job, action, watched_count, repository - keyed on
the dispatch job's own outcome through `ALERT_ISSUE_JOB_STATUS`,
never on the job's log), pinned by `scripts/__tests__/alert-issue-summary.test.mjs`
and registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`. No
executed line of any workflow invokes the script yet. This spec is
the durable in-repo home for the job YAML.

The gap this step closes: the dispatch workflow is the only automated
detector for a job-level `failure` of every workflow in this
runbook's Scope table and the only filer of every
`Workflow failure:` tracker, but its own runs leave nothing
machine-readable behind. Verified live 2026-12-18 on firing run
49734672045 (concluded `success` after commenting on tracker #4278):
zero `SUMMARY` record matches in the whole log. The skipped majority
produces no log at all (5499 lifetime runs, the newest 100 all
`skipped`), so "the alert saw a green run and correctly did nothing"
and "the alert's gate drifted so far it never admits anything" read
identically from the Actions tab. This is the class both siblings
closed for the same workflow (homebrew-tap #1113/PR #1115,
console-marketplace #1428/PR #1430).

The wiring has three parts. First, the two filing arms re-publish their
action write-ahead of the `gh` call they precede (the #4269 shape, so
a `gh` failure under `set -e` can no longer lose the write while the
filing may have landed server-side). In `Comment on existing issue`,
before the `gh issue comment` call:

```yaml
          echo "alert_issue_action=comment" >> "$GITHUB_OUTPUT"
```

In `Open new issue`, before the `gh issue create` call:

```yaml
          echo "alert_issue_action=issue" >> "$GITHUB_OUTPUT"
```

Second, lift the filing action out of the job through a job-level
output (a sibling job cannot read another job's step outputs), added
to the `open-issue` job:

```yaml
    outputs:
      alert_issue_action: ${{ steps.comment-on-existing-issue.outputs.alert_issue_action || steps.open-new-issue.outputs.alert_issue_action || 'unknown' }}
```

Third, one summary JOB at the end of the workflow (NOT a step inside
the `open-issue` job - a step-level `if: always()` cannot override
the job-level `if:` gate, which is the #4336 finding; the shape is
the landed `scorecard.yml`/`stale.yml` summary job's, spec 17):

```yaml
  summary:
    name: Emit CI-observability summary
    needs: open-issue
    if: always()
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Emit CI-observability summary
        env:
          ALERT_ISSUE_JOB_STATUS: ${{ needs.open-issue.result }}
          ALERT_ISSUE_ACTION: ${{ needs.open-issue.outputs.alert_issue_action || 'unknown' }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/alert-issue-summary.mjs
```

The two filing steps need `id:` values for the job output's
fall-through binding to read (`id: comment-on-existing-issue` and
`id: open-new-issue`; the two steps are gated on opposite
`steps.check.outputs.exists` values so at most one writes an output,
and the chain's order between them is therefore moot - unlike the
canary record's CANARY_ACTION chain, whose last-run-first rule
exists because multiple pass arms there always write `none`).

Operational notes:

- `needs: [open-issue]` + `if: always()` is load-bearing twice over:
  it makes the summary job run on the failed path (a dead dedup query
  or a failed `gh` filing call otherwise leaves the run's only
  observables in free text) AND on the gate-skipped majority - a
  needed job's `result` is `skipped` when its gate rejected the run,
  which is the only mechanism GitHub offers that reaches the ~99%
  run class this record was filed to cover. The homebrew-tap
  sibling's first landing put the step inside the gated job and the
  record never landed on a single skipped run (its #1124); the
  corrected shape is the one this spec carries.
- `ALERT_ISSUE_JOB_STATUS` reads `needs.open-issue.result`, never
  the summary job's own `job.status`: inside the summary job,
  `job.status` reports the summary job's own outcome (`success` on
  every healthy run), turning every record into `status: "pass"` -
  the crossed-binding class the coherence guards exist for. Only the
  needed job's result names what the dispatch job did.
- `skipped` maps to `skip` at info level and exit 0 - the dispatch
  job's correct, by-design state for a green source run (the
  polarity the homebrew-tap sibling's landed
  `alert_issue_summary.sh` established for this workflow, and the
  deliberate difference from the lint/scan records, whose `skipped`
  is `fail` because a skipped check is no window at all; here the
  skip IS the healthy gate outcome). A wired summary job therefore
  never reddens every by-design skip, while `failure`/`cancelled`
  stay `fail` and exit 1 after emitting (emit-before-exit) - the
  summary job going red on a failed dispatch run is what carries the
  failure to the workflow conclusion.
- The `action` leg defaults to the literal `unknown` - never `none` -
  so a gated-out run and a measured did-nothing stay
  distinguishable, and the coherence guard in the script refuses a
  skipped status carrying a filing action before any emission (a
  gate-skipped run can never claim a filing it never reached).
- The summary job needs no `npm ci`: `scripts/alert-issue-summary.mjs`'s
  import chain (`lib/logger.mjs`, `lib/step-summary-table.mjs`,
  `lib/alert-issue-summary.mjs`) is node-builtin-only, the same
  property the landed scan-summary summary jobs rely on (they invoke
  `scripts/scan-summary.mjs` with a bare `node` after checkout).
- `watched_count` is derived at run time from the workflow's own
  `on.workflow_run.workflows:` watch list (the script reads the file
  in the checkout); no count is pasted into the step (the tap #810
  lesson).
- The by-hand form works from any checkout between runs:

```sh
ALERT_ISSUE_JOB_STATUS=success ALERT_ISSUE_ACTION=comment \
REPOSITORY=kubestellar/console-kb node scripts/alert-issue-summary.mjs
```

- When this lands, flip the recorded-broken-state constant in the
  wiring doc-drift suite added with this spec (see below) in the same
  change, exactly as spec 15's landing flips its
  `SUMMARY_STEP_INVOKE`, and extend the `SPLIT_HALVES` enumeration in
  `scripts/__tests__/workflow-half-tracker-drift.test.mjs` with this
  spec's entry. The placement pins the suite added with the #4336
  correction flip with it: the landed workflow must invoke the
  script from a `summary:`-level job reading
  `needs.open-issue.result`, never from inside the gated
  `open-issue` job.

### Spec 20: `build-index.yml` slo.md prose refresh (the auto-index commit's doc half, from #4363)

**Landed 2026-12-20** (the script half by PR #4366, the workflow half
applied from this spec by a workflows-capable lane): `build-index.yml`'s
`Commit and push index` step runs the tested
`scripts/slo-prose-refresh.mjs` CLI after `node scripts/build-index.mjs`
and before the commit, and `git add` carries `docs/slo.md` beside
`fixes/index.json`, so the one prose number `docs/slo.md` quotes from
the index can never lag the index past one auto-commit. The YAML block
below is the applied step, kept as the record of what runs, the same
shape spec 15 keeps.

The race this closes: the index is refreshed by automation
(`build-index.yml` re-commits after every mission merge;
`platform-install-gen.yml` regenerates 4x daily) while the prose count
in `docs/slo.md`'s adoption-signals section is refreshed by hand, and
the drift pin
(`scripts/__tests__/slo-ga4-adoption-signals-drift.test.mjs`) enforces
the two agree on `pull_request` CI only. Between an auto-ingest merge
and the next hand refresh, every mission-adding PR inherits the lag as
a red pin (measured Dec 19-20 2026: prose 1,712, index 1,713, reddening
#4361 and #4362's Scripts Tests and Fuzzing runs), and the PR author
cannot fix it from their own branch without being stranded by the next
auto-ingest (documented on PR #4095's branch: a doc refresh to the new
number was reverted by the next update-branch merge).

The tested script half is on `master` (PR #4366):
`scripts/slo-prose-refresh.mjs` with its pure helpers in
`scripts/lib/slo-prose-refresh.mjs` (count the generated missions an
index carries with the same author-default rule the drift pin applies,
format en-US thousands separators, splice the ONE `<N> generated ones`
site), pinned by `scripts/__tests__/slo-prose-refresh.test.mjs` and
registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`
(`slo-prose-refresh-summary`, its rows in
`SLO_PROSE_REFRESH_ROWS`). The script is idempotent and fail-safe on
every path: `current` (prose already matches - writes nothing),
`absent` (the anchor sentence is missing or duplicated - writes
nothing, never inserts prose the doc does not carry; that class is the
drift pin's to catch), `updated` (rewrites the one number), and
`input_error` (unreadable or unparseable input - exits 1 after
emitting the record). The workflow half landed from this spec: the
step YAML below is the applied text, kept as the record of what runs.

The step's YAML, the exact replacement for `build-index.yml`'s
`Commit and push index` step (the two `slo-prose-refresh.mjs` lines
and the widened `git add` are the change; the retry loop, the
concurrency-guard comment and the `generatedAt` no-op check stay as
they are):

```yaml
      - name: Commit and push index
        if: steps.changes.outputs.changed == 'true'
        run: |
          set -euo pipefail
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"

          # The concurrency guard above serializes runs of this workflow,
          # but master can still move between this run's checkout and its
          # push: actions/checkout pins the triggering SHA, so a run queued
          # behind another one starts from a tree that predates the earlier
          # run's auto-index commit, and any other push to master (human or
          # bot) has the same effect. fixes/index.json is a generated file,
          # so rebasing our copy onto a master that also changed it produces
          # a content conflict (#3914). On a "fetch first" rejection, reset
          # to the latest master and regenerate the index from that tree
          # instead, then retry with a short backoff (#3189).
          attempt=1
          max_attempts=5
          while :; do
            # Refresh the docs/slo.md generated-count prose from the index
            # this run just rebuilt (issue #4363): idempotent, no-op when
            # the prose already quotes the index's count, no-op when the
            # anchor sentence is absent. Without this the prose lags every
            # auto-ingest and the drift pin reddens the next mission-adding
            # PR on a number no PR carried.
            node scripts/slo-prose-refresh.mjs
            git add fixes/index.json docs/slo.md
            git commit -s -m "🌱 Auto-update mission index"
            if git push; then
              break
            fi
            if [ "$attempt" -ge "$max_attempts" ]; then
              echo "::error::git push failed after ${max_attempts} attempts"
              exit 1
            fi
            echo "Push rejected (attempt ${attempt}/${max_attempts}); regenerating index on latest master and retrying..."
            attempt=$((attempt + 1))
            sleep $((attempt * 3))
            git fetch origin master
            git reset --hard origin/master
            node scripts/build-index.mjs
            # generatedAt changes on every build; ignore it so a run whose
            # missions are already indexed on master does not push a
            # timestamp-only commit.
            if git diff --quiet -I '"generatedAt":' fixes/index.json; then
              echo "fixes/index.json on latest master already indexes every mission; nothing to push."
              break
            fi
          done
```

Operational notes:

- The refresh runs INSIDE the retry loop, after every
  `node scripts/build-index.mjs` rebuild: a rejected push resets to
  latest master and rebuilds the index there, so the prose refresh
  must run again against the rebuilt index or the retry path would
  commit a prose number computed from the pre-reset tree.
- `git add fixes/index.json docs/slo.md` (not `git add -A`): the
  commit stays scoped to the two files this workflow owns. The slo.md
  diff is exactly one number on one line (the splice contract
  `scripts/lib/slo-prose-refresh.mjs` pins), so a human-authored
  slo.md edit that rides the same push is never clobbered: the
  checkout's copy is the tree the PR merged, and the refresh only
  rewrites the generated-count number in it.
- `platform-install-gen.yml`'s `Create PR` step carries the same
  invocation (`node scripts/slo-prose-refresh.mjs` after its
  `Rebuild index` step, and `docs/slo.md` added to its
  `git add fixes/platform-install/ fixes/index.json docs/slo.md`
  line), landed in the same change: that
  workflow lands its missions through a PR rather than a direct push,
  so its prose refresh rides the PR and the drift pin sees a
  consistent tree on the PR's own runs.
- The script needs no `npm ci`: `scripts/slo-prose-refresh.mjs`'s
  import chain (`lib/logger.mjs`, `lib/slo-prose-refresh.mjs`) is
  node-builtin-only, the same property the sibling summary CLIs rely
  on (`build-index.yml` already runs `node scripts/build-index.mjs`
  after its own `npm ci` in `scripts/`, and this script adds no
  dependency).
- The by-hand form works from any checkout between runs:

```sh
node scripts/slo-prose-refresh.mjs
```

- The landing flipped the recorded-broken-state constant
  (`REFRESH_STEP_INVOKE`) in the wiring doc-drift suite added with
  this spec (see below) in the same change, exactly as spec 15's
  landing flips its `SUMMARY_STEP_INVOKE`; the `SPLIT_HALVES`
  enumeration in `scripts/__tests__/workflow-half-tracker-drift.test.mjs`
  already carried this spec's entry.

**Third index-committing workflow, recorded state (from the #4347 folded
finding, 2026-12-21; the invocation landed the same day)**:
`cncf-install-gen.yml` is the third workflow
that rebuilds and directly commits a regenerated `fixes/index.json` (its
`collect` job's "Review: Rebuild index" step runs
`node scripts/build-index.mjs`; its `auto-review` job's "Create PR" step
stages `git add fixes/cncf-install/ fixes/index.json docs/slo.md`), and
it now carries the same `slo-prose-refresh` invocation the two
workflows above carry — `node scripts/slo-prose-refresh.mjs` before the
staging, landed 2026-12-21 by a workflows-capable lane, flipping the
wiring suite's `CNCF_INSTALL_GEN_REFRESH_INVOKE` constant and the
`docs/slo.md` third-workflow paragraph in the same change. This spec's
enumeration above (`build-index.yml`, `platform-install-gen.yml`)
never claimed it, so the recorded state below is the audit trail for
the window it was uncovered. Its last full-path run without the
refresh was 2026-10-21 (run 39555180644, whose PR #3864 committed a
regenerated index with no `docs/slo.md`); every scheduled run since
stops at `plan` with the LLM proxy secrets unset, and `dry_run`
defaults to `false`, so one secret restore re-arms the path with the
refresh in place. Before the landing, the gap was not a surviving
master-side divergence: a PR that moved the generated count
necessarily carried new `fixes/cncf-install/**` mission files, its
merge push matched `build-index.yml`'s `paths:` filter, and the
wired refresh healed `master` in the auto-commit that follows — while
the steady-state `generatedAt`-only PR shape (like #3864) moves no
count. What the omission cost was the PR's own tree (green only
through the drift pin's warn-and-pass race escape, whose rebase
justification is false for an automation-authored branch) and the
audit trail (no gate named the workflow either way until
`slo-prose-refresh-wiring-doc-drift.test.mjs` was extended to pin its
state in the same change as this note). The script's import chain is
node-builtin-only, so the auto-review job that invokes it needs no
`npm ci`, the same property the build-index invocation relies on.

### Spec 21: `scripts-tests.yml` workflow-inline-drift summary step (the gate family's last job with no structured record, from #4432)

**Landed 2026-12-24** (both halves: the script half by PR #4442, the
workflow half applied from this spec by a workflows-capable lane):
the `workflow-inline-drift` job of `scripts-tests.yml` now carries
the `Write inline-drift outcome record` step (`if: always()`, reading
`GATE_JOB_STATUS: ${{ job.status }}`, `DRIFTED_PAIRS: ${{
steps.gate.outputs.pair_count || '' }}`, `REPOSITORY: ${{
github.repository }}`, invoking `node scripts/inline-drift-summary.mjs`),
and the gate step carries `id: gate` with
`check_workflow_inline_drift.py` publishing its measured pair count
to `$GITHUB_OUTPUT` before its exit paths. The prose and YAML that
follow describe the pre-landing spec and are kept as the record of
what this spec closed and why the step is shaped the way it is; the
operational notes below it remain the triage guidance.

The tested script half is on `master` (PR #4442):
`scripts/inline-drift-summary.mjs` with its pure helpers in
`scripts/lib/inline-drift-summary.mjs`, emitting the bounded
`inline-drift-summary` record (status `pass`/`warn`/`fail`/`unknown`,
job, workflow_count, run_block_count, pair_count, warning_only,
repository) through `lib/logger.mjs`'s `summary()` helper plus the
`$GITHUB_STEP_SUMMARY` table via the shared
`lib/step-summary-table.mjs`, keyed on the gate job's own outcome
through `GATE_JOB_STATUS` - never on the job's log, because the log
is exactly what the gap leaves empty - with `workflow_count` and
`run_block_count` derived at run time from the same
`.github/workflows/` directory the gate scans (never a pasted
constant, the homebrew-tap #810 lesson) and `pair_count` reading the
gate's own published count with the literal-`unknown`
absent-measurement default. Pinned by
`scripts/__tests__/inline-drift-summary.test.mjs` (in-process, per
the CLI entry coverage floor), registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS` (its rows in
`INLINE_DRIFT_SUMMARY_ROWS`), and rendered by the render suite
(`render-ci-step-summary-untested-events.test.mjs`). The event's
result arm keeps the gate's polarity: `warn` is the gate DETECTING
drifted copies its warning-only ceiling (`WARNING_ONLY`, the
#1200 one-release ruling shape) held green - info level, exit 0, the
same distinction `patrol-summary` draws for `burst`; `fail` covers
failure/cancelled/skipped job outcomes alike (a skipped check is no
window at all); `unknown` must never read as a pass.

The gap: the `workflow-inline-drift` job of
`.github/workflows/scripts-tests.yml` runs
`python3 scripts/__tests__/check-workflow-inline-drift.test.py` and
`python3 scripts/check_workflow_inline_drift.py`, and its runs leave
no `*_SUMMARY:` line in the step log, no `$GITHUB_STEP_SUMMARY`
entry, no scanned counts (verified live on run 51490387124,
2026-12-24: zero `{"event":"...-summary"}` matches in the downloaded
job log, while the same run's three sibling jobs - the test job, the
duplication ratchet, the exec-site ledger - each emit theirs). It is
the last job in that workflow without one, and the one gate in the
file whose exit contract is warning-only, so a drifted-copy tree, a
clean tree and a silently no-op tree all read identically green from
the Summary tab. This is the #4023 gate-summaries class's fourth
instance; the job landed 2026-12-17 (with the #4156 rewiring), one
week after that finding closed the class for its two sibling ratchet
jobs. This section is the durable in-repo home for the step YAML the
workflow half needs (the #4065 closing-keyword convention; tracked as
#4432).

The job's `run:` block currently ends at the gate invocation. The
replacement appends the summary step invocation and publishes the
gate's pair count first (the whole `run:` block, the gate's two lines
unchanged at the top):

```yaml
      - name: Check inline workflow-logic copies for drift
        # Gate for #4156 ... (the existing comment block stays)
        id: gate
        run: |
          python3 scripts/__tests__/check-workflow-inline-drift.test.py
          python3 scripts/check_workflow_inline_drift.py
      - name: Write inline-drift outcome record
        # Spec 21: the gate job's own record, so a green run leaves a
        # grep-able line naming the input universe it scanned (28
        # workflows / 86 run blocks at the landing) and the drifted
        # pairs it measured, and a warning-only window reads warn,
        # never pass. Keyed on the JOB's outcome through
        # GATE_JOB_STATUS, never on the log (the log is what the gap
        # leaves empty); the counts are derived at run time from the
        # same directory the gate scans.
        if: always()
        env:
          GATE_JOB_STATUS: ${{ job.status }}
          DRIFTED_PAIRS: ${{ steps.gate.outputs.pair_count || '' }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/inline-drift-summary.mjs
```

The gate script itself needs one small addition for the
`DRIFTED_PAIRS` binding to read a measured count: publish the pair
count to `$GITHUB_OUTPUT` before its exit paths
(`echo "pair_count=<N>" >> "$GITHUB_OUTPUT"` inside
`check_workflow_inline_drift.py`'s `main()`, ahead of the warning-only
exit 0 and the enforcement exit 1), and give the gate step an
`id: gate`. An `if: always()` summary STEP (not a job) is correct
here because the job has no job-level gate: the two python lines run
unconditionally, so the step fires on every path a summary JOB would,
unlike the spec 19 shape whose job-level `if:` gate forced the
summary into its own `needs`-chained job (issue #4336).

Operational notes:

- The step needs no `npm ci`: `scripts/inline-drift-summary.mjs`'s
  import chain (`lib/logger.mjs`, `lib/step-summary-table.mjs`,
  `lib/inline-drift-summary.mjs`) is node-builtin-only, the same
  property spec 20's `slo-prose-refresh.mjs` invocation relies on.
- `GATE_JOB_STATUS` must read `job.status` (not a step outcome):
  the gate's exit-1-by-design arm under enforcement and its
  warning-only green arm both need the job-level verdict, and a
  cancelled job must read `fail` - a skipped check is no window.
- The by-hand form works from any checkout between runs:

```sh
GATE_JOB_STATUS=success DRIFTED_PAIRS=0 \
  REPOSITORY=kubestellar/console-kb node scripts/inline-drift-summary.mjs
```

- Landed-with-this-change: the recorded-broken-state constant
  (`SUMMARY_STEP_INVOKE`) in the wiring doc-drift suite added with
  this spec flips to `true` in the same change and the
  not-yet-landed wording above is replaced by the landed-note shape
  specs 1, 5, 6 and 20 carry; the `SPLIT_HALVES` enumeration in
  `scripts/__tests__/workflow-half-tracker-drift.test.mjs` carries
  this spec's entry from the moment this section exists (the suite
  derives its list from the runbook's own spec headings, so the
  enumeration test needs no separate refresh).

### Spec 22: `pr-verifier.yml` pr-verifier-summary job (the event-triggered caller family's last watch-listed member with no structured record)

**Landed** (both halves: the script half by PR #4467, the workflow
half applied from this spec by a workflows-capable lane; tracked as
[#4466](https://github.com/kubestellar/console-kb/issues/4466)).
The YAML below is the applied wiring, kept as the record of what
runs, the same shape spec 19 keeps.

The gap this spec closed: `pr-verifier.yml` ("PR Verifier") is on the
alert's `workflow_run` watch list (its `startup_failure` arm) and in
this runbook's event-triggered caller section, but on a healthy run
its own green conclusion leaves nothing machine-readable behind - no
`{"event":"...-summary"}` record line, no `$GITHUB_STEP_SUMMARY`
entry beyond one free-text sentence, no counts. Verified live on run
51784591630 (the newest `PR Verifier` run on master, 2026-12-25):
zero structured record matches in the downloaded job log, the only
step-summary write being `echo "PR title and body are present." >>
"$GITHUB_STEP_SUMMARY"`. Every repo-local check that runs a repo
script already emits one; this workflow runs none, so the record has
to come from a caller-side job keyed on the verify job's own outcome
expression. The skipped minority is the worst case: a `skipped` run
(the job-level `if:` gate rejecting a fork PR, 3 of the newest 100
runs, each producing a job with zero steps) reads identically to a
gate that drifted so far it never admits anything - the exact
polarity the alert-issue-summary record (spec 19) was built for, and
the reason a summary JOB (not a step inside the gated job) is the
shape below. This is the class the homebrew-tap sibling closed for
the same check (`scripts/verify_pr_title.sh`, its
`VERIFY_PR_TITLE_SUMMARY` record) and this repository's spec-19
landing closed for the alert dispatch layer.

The tested script half is on `master` (PR #4467):
`scripts/pr-verifier-summary.mjs` with its pure helpers in
`scripts/lib/pr-verifier-summary.mjs`, emitting the bounded
`pr-verifier-summary` record (status `pass`/`skip`/`fail`/`unknown`,
job, checked `both`/`fail`/`none`/`unknown`, repository) through
`lib/logger.mjs`'s `summary()` helper plus the
`$GITHUB_STEP_SUMMARY` table via the shared
`lib/step-summary-table.mjs`, keyed on the verify job's own outcome
through `PR_VERIFIER_JOB_STATUS` - never on the job's log, because
the log is exactly what the gap leaves empty - with the `checked`
leg reading the check step's write-ahead output with the
literal-`unknown` absent-measurement default (never a coerced
`none`, so a gated-out run and a measured no-check stay
distinguishable), and a status/checked coherence guard that refuses
the pairs a wired run can never produce (a `skip` never reached its
check step; a `pass` never measured a failing check). Pinned by
`scripts/__tests__/pr-verifier-summary.test.mjs` (in-process, per
the CLI entry coverage floor, whose table carries the script's
entry), registered in `render-ci-step-summary.mjs`'s `KNOWN_EVENTS`
(its rows in `PR_VERIFIER_SUMMARY_ROWS`), and rendered by the render
suite (`render-ci-step-summary-untested-events.test.mjs`). The
event's result arm keeps the gate's polarity: `skip` is the fork-PR
gate working as designed - info level, exit 0, the same distinction
the alert-issue-summary record draws for its gate-skipped majority;
`fail` covers failure/cancelled job outcomes alike (both leave the
PR's verify duty unperformed); `unknown` must never read as a pass.

The applied workflow half. The `verify` job's check step
publishes its measured outcome to `$GITHUB_OUTPUT` before its exit
paths (the write-ahead `#4269` shape, so a `set -e` exit can no
longer lose the write), the job lifts it to a job-level output, and
one `if: always()` summary JOB that `needs` the gated `verify` job
emits the record reading `needs.verify.result` (never the summary
job's own `job.status`, which reads success on every healthy run).

The check step's `run:` block, whole (the two exit paths each gain
their write-ahead line; nothing else changes):

```yaml
        run: |
          set -euo pipefail
          if [ -z "${PR_TITLE// /}" ]; then
            echo "checked=fail" >> "$GITHUB_OUTPUT"
            echo "::error::PR title must not be empty."
            exit 1
          fi
          if [ -z "${PR_BODY// /}" ]; then
            echo "checked=fail" >> "$GITHUB_OUTPUT"
            echo "::error::PR description must not be empty. Please describe the change and, if applicable, link the issue it fixes."
            exit 1
          fi
          echo "checked=both" >> "$GITHUB_OUTPUT"
          echo "PR title and body are present." >> "$GITHUB_STEP_SUMMARY"
```

The `verify` job's `outputs:` block (added beside its `steps:`, the
spec 19 output-lift shape, so the summary job can read the check
step's write-ahead publication):

```yaml
    outputs:
      pr_checked: ${{ steps.check.outputs.checked || 'unknown' }}
```

(The check step needs `id: check` added for that binding to read.)

The summary job, whole (appended after the `verify` job, the spec 19
shape one landing later):

```yaml
  summary:
    name: Emit CI-observability summary
    needs: verify
    if: always()
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - name: Checkout
        uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Emit CI-observability summary
        env:
          PR_VERIFIER_JOB_STATUS: ${{ needs.verify.result }}
          PR_VERIFIER_CHECKED: ${{ needs.verify.outputs.pr_checked || 'unknown' }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/pr-verifier-summary.mjs
```

Operational notes:

- The summary is a JOB, never a step inside the gated `verify` job:
  a step-level `if: always()` cannot override the job-level `if:`
  gate, so the record would never land on the fork-PR skip majority
  (issue #4336, the homebrew-tap #1124 class - the same reason the
  spec 19 summary job sits outside the gated `open-issue` job).
- `PR_VERIFIER_JOB_STATUS` reads `needs.verify.result`, never the
  summary job's own `job.status` (which reports success on every
  healthy run); `skipped` maps to `skip` at info level and exit 0 -
  the gate correctly rejecting a fork PR - while `failure` and
  `cancelled` stay `fail` and exit 1 after emitting
  (emit-before-exit), so a failed verify run reddens the workflow
  conclusion through this job without ever washing one green.
- The job needs no `npm ci`: `scripts/pr-verifier-summary.mjs`'s
  import chain (`lib/logger.mjs`, `lib/step-summary-table.mjs`,
  `lib/pr-verifier-summary.mjs`) is node-builtin-only, the same
  property the spec 19 summary job relies on.
- The write-ahead `checked=` publication sits BEFORE each exit path
  (the `#4269` shape): under `set -euo pipefail` the step's exit
  would otherwise lose the measurement the record exists to carry.
- The by-hand form works from any checkout between runs:

```sh
PR_VERIFIER_JOB_STATUS=success PR_VERIFIER_CHECKED=both \
  REPOSITORY=kubestellar/console-kb node scripts/pr-verifier-summary.mjs
```

- Landed-with-this-change: the recorded-broken-state constant
  (`SUMMARY_STEP_INVOKE`) in the wiring doc-drift suite added with
  this spec flips to `true` in the same change, the "Not yet landed"
  wording above is replaced by the landed-note shape specs 19, 20 and
  21 carry, and the runbook index's spec-count row moves to 1-22 in
  the same change (the `runbook-spec-count-drift.test.mjs` suite
  enforces the bump); the `SPLIT_HALVES` enumeration in
  `scripts/__tests__/workflow-half-tracker-drift.test.mjs` carries
  this spec's entry from the moment this section exists (the suite
  derives its list from the runbook's own spec headings, so the
  enumeration test needs no separate refresh).


### Spec 23: `startup-failure-patrol.yml` stuck-inprogress step (the finished-jobs residue class)

**Landed** (both halves: the script half by PR #4518, the workflow
half applied from issue
[#4528](https://github.com/kubestellar/console-kb/issues/4528) by the
workflows-capable lane, and the `stuck_inprogress_*` record-leg
adoption from issue
[#4532](https://github.com/kubestellar/console-kb/issues/4532)):
`.github/workflows/startup-failure-patrol.yml`
carries the `Check for stuck in-progress runs` step - the
stuck-queued step's twin - inserted after the `Check for stuck queued
runs` step and before the `Check for merged-without-validation runs`
step. The step YAML below is the wiring that landed, kept here as the
record of what runs; the contract it holds is pinned in both
directions by
`scripts/__tests__/stuck-inprogress-wiring-doc-drift.test.mjs` (the
landed arm asserts the invoking workflow carries the alarm branch's
filing writes and that the not-yet wording is gone from `docs/slo.md` and
the detection section, in the same PR that landed the step - the
condition this landing satisfied; the branch's `exit 1` is dropped
in issue #4360, the #4355 workflow half).

```yaml
      - name: Check for stuck in-progress runs
        # The finished-jobs residue class (the #4457 folded
        # finding's workflow half, PR #4518's script half one change
        # earlier):
        # a run whose jobs ran and completed while the run-level
        # record never closed sits `in_progress`,
        # `conclusion=null`, forever - no conclusion for any
        # conclusion-reading arm to see (the alert's workflow_run
        # arms fire on completed events, list-runs queries
        # startup_failure, the unvalidated and event-caller windows
        # filter concluded runs), and a live-looking age every
        # liveness read treats as activity, so a workflow whose
        # every run sticks reads as perfectly alive. The
        # stuck-queued step above queries status=queued, which this
        # class is outside by definition. The class is org-proven:
        # console's Label Helper run 30165202220 sat five months
        # in_progress behind a green job while console's own hourly
        # patrol printed "No stuck workflow runs found" (console
        # #26612). This repository held zero at the script half's
        # landing, so the step is preventive coverage, the same
        # reading the stuck-queued step's landing carried. The
        # count comes from the regression-tested
        # stuck-inprogress-count mode of
        # scripts/startup-failure-patrol.mjs: the server-side
        # created=*.. window (STUCK_INPROGRESS_THRESHOLD_HOURS,
        # default 6, far above any legitimate job duration here)
        # excludes legitimately-executing young runs, and the exit
        # contract mirrors the stuck-queued twin - 0 on a
        # successful query whether the count is zero or non-zero
        # (the alarm branch belongs to this step), 1 on a failed
        # or unparsable query or a malformed threshold, which reds
        # the patrol job instead of reading as a clean window.
        # The mode prints run_count= and status= back to back; the
        # one-pass capture below reads both lines from a single
        # invocation (a second invocation would re-query the
        # Actions API and could disagree with the first) and the
        # sed splits keep the two-line output out of the -eq
        # guard. The #4188 shape: this step sits BEFORE the "Write
        # patrol outcome record" step (the record step is
        # if: always() and reads steps.stuck-inprogress.outputs,
        # so this step must have completed - succeeded, failed or
        # skipped - first), carries id: stuck-inprogress, and
        # publishes count=/status= to $GITHUB_OUTPUT before any
        # alarm branch so a detected or dead state still reaches
        # the record if legs are adopted later.
        if: always() && steps.list.outcome == 'success'
        id: stuck-inprogress
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          REPOSITORY: ${{ github.repository }}
          PATROL_RUN_URL: ${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}
          # select-tracker reads SEARCH_TITLE through requireEnv:
          # the value must sit in this step's env: map, never only in
          # an inline export the run block could drop. This step's
          # stable title is the stuck-inprogress tracker's own, not
          # the stuck-queued or burst tracker's - a different class,
          # a different issue.
          SEARCH_TITLE: "Workflow failure: run stuck in_progress after its jobs completed"
        run: |
          set -euo pipefail
          STUCK_INPROGRESS_OUT="$(node scripts/startup-failure-patrol.mjs stuck-inprogress-count)"
          COUNT="$(printf '%s\n' "$STUCK_INPROGRESS_OUT" | sed -n 's/^run_count=//p')"
          STUCK_INPROGRESS_ST="$(printf '%s\n' "$STUCK_INPROGRESS_OUT" | sed -n 's/^status=//p')"
          echo "Runs stuck in_progress older than the threshold: $COUNT"
          {
            echo "count=$COUNT"
            echo "status=$STUCK_INPROGRESS_ST"
          } >> "$GITHUB_OUTPUT"
          if [ "$COUNT" -eq 0 ]; then
            # A MEASURED clean window: the stuck-inprogress arm did
            # nothing because there was nothing to do (never the
            # absent measurement, which stays 'unknown').
            echo "stuck_inprogress_action=none" >> "$GITHUB_OUTPUT"
            exit 0
          fi
          # Dedup onto one stable title so a multi-week residue
          # comments one issue instead of filing one per day. The
          # selection uses the tested select-tracker mode with the
          # default workflow-failure label, the same label the
          # else-branch below creates.
          EXISTING=$(node scripts/workflow-failure-notify.mjs select-tracker)
          BODY="A workflow run has been \`in_progress\` with completed jobs for longer than the stuck-inprogress threshold (${COUNT} run(s) currently match). A run whose jobs completed but whose run-level record never closed has no conclusion, so no failure-based alert can see it, and it keeps updating the newest-run age, so every liveness read treats it as alive; on a PR-gating workflow this silently blocks the merge behind a pending check with green jobs. Find the cancel contract and the full triage record in runbooks/incident-response-scheduled-workflow-failure/detection-and-response.md, 'A run whose jobs finished but whose run-level record never closed'. Patrol run: ${PATROL_RUN_URL}."
          if [ -n "$EXISTING" ]; then
            echo "stuck_inprogress_action=comment" >> "$GITHUB_OUTPUT"
            gh issue comment "$EXISTING" --repo "$REPOSITORY" --body "$BODY"
          else
            echo "stuck_inprogress_action=issue" >> "$GITHUB_OUTPUT"
            gh label create "workflow-failure" --repo "$REPOSITORY" \
              --description "Automated: a workflow-failure class the alert gates cannot see" \
              --color "d93f0b" 2>/dev/null || true
            gh issue create --repo "$REPOSITORY" --title "$SEARCH_TITLE" \
              --label "workflow-failure,kind/bug,lifecycle/frozen" --body "$BODY"
          fi
          # No exit 1 (issue #4360, the #4355 workflow half): a
          # detected window concludes success; the record step
          # carries the verdict and the class tracker the filing.
```

Why the step is owed: a run whose jobs ran and completed while the
run-level record never closed sits `in_progress`, `conclusion=null`,
forever - no conclusion for any conclusion-reading arm to see (the
alert's `workflow_run` arms fire on completed events, list-runs
queries `startup_failure`, the unvalidated and event-caller windows
filter concluded runs), and a live-looking age every liveness read
treats as activity, so a workflow whose every run sticks reads as
perfectly alive while it silently wedges. The stuck-queued step
(spec 13) queries `status=queued`, which this class is outside by
definition. The class is org-proven: console's Label Helper run
30165202220 sat five months `in_progress` behind a green job
(console #26612); this repository held zero at the script half's
landing, so the step is preventive coverage, the same reading the
stuck-queued step's landing carried.

The `stuck_inprogress_*` patrol-summary record legs are **landed**
(issue [#4532](https://github.com/kubestellar/console-kb/issues/4532)):
the leg-set derivation gate
(`scripts/__tests__/patrol-leg-set-derivation.test.mjs`) held the
adoption to every lockstep site in the same change (the builder
parameter and key, the `PATROL_SUMMARY_ROWS` row, the
`log.summary` emission key, the usage-header enumeration, the
env-contract entry and the workflow env binding). The step's
`count=`/`status=`/`stuck_inprogress_action=` `$GITHUB_OUTPUT`
writes, published on every non-error exit path precisely so the leg
adoption would find its bindings already measured, are now bound in
the `Write patrol outcome record` step's env map - the extension
this step existed to carry.

### Spec 24: `scan-missions.yml` / `validate-schema.yml` / `kb-quality-enforcement.yml` pr-gate-skip summary steps (the PR-mode zero-scan skip arm's record, from #4574)

Not yet landed (the workflow half; the tested script half landed with
issue [#4574](https://github.com/kubestellar/console-kb/issues/4574)).
This lane's token cannot push workflow files, so applying this spec
needs a human or a workflows-capable lane.

The gap this spec closes: the three count-gated PR-mode mission gates
skip their scan step whenever the PR's diff resolves the gate's
pathspec to empty - the runbooks/docs `.md` majority class of PRs to
this repository - and the run then leaves zero structured records
anywhere, while every gate's script already implements its own
zero-scan record on the empty-input path (`scan-pr.mjs` zero-argv
emits `mission-scan-summary total:0` and exits 0;
`validate-schema.mjs` emits `schema-validation-summary total:0`;
`test-kb-quality-ci.mjs` emits `kb-quality-ci-summary total:0`).
Live on the newest runs (verified 2027-01-02): scan-missions PR runs
53251761189 (PR #4567), 53208042371 (PR #4562) and 52894991653 (PR
#4545) each show the PR-mode scan step `skipped` and zero records;
validate-schema run 53253976192 the same. The polarity at stake is
the #4508 window's: a pathspec regression that silently selects
nothing reads green-with-zero-evidence, indistinguishable from a
measured clean empty window, and the record is what makes the two
grep-able apart (`scan_status=skip` + `changed_count=0` is the
MEASURED zero-scan window; `unknown` is the drift guard).

**The recommended form (a), the smaller diff**: drop the count gate
on the scan step, because the script's own zero-scan arm already
carries the record. For `scan-missions.yml`:

```yaml
      - name: Scan missions (PR — changed files only)
        # The count gate is dropped (#4574, Prevention spec 24 form a):
        # scan-pr.mjs already emits its mission-scan-summary record
        # with total:0 and exits 0 on an empty file list, so a
        # runbooks/docs .md-only PR leaves a MEASURED zero-scan
        # record instead of zero records anywhere (the #4508 window's
        # green-with-zero-evidence shape).
        if: github.event_name == 'pull_request'
        run: |
          mapfile -d '' -t FILES < changed_files.txt
          node scripts/scan-pr.mjs "${FILES[@]}"
```

The same one-line change for `validate-schema.yml`'s
"Validate schema (PR — changed files only)" step (drop
`&& steps.changed.outputs.count != '0'`; `validate-schema.mjs` emits
`schema-validation-summary total:0` and exits 0 on empty input, and
the "Write schema validation summary" step's log guard already
renders whatever the script printed). For
`kb-quality-enforcement.yml`'s "Run Quality Scorer" step, drop the
`if: steps.detect-files.outputs.files_changed == 'true'` line
entirely (an empty `changed_files.txt` makes `mapfile` produce an
empty `FILES_ARR`, and `test-kb-quality-ci.mjs` emits
`kb-quality-ci-summary total:0` and exits 0) - but note the detect
step writes `changed_files.txt` only in its files-changed arm, so the
scorer step must tolerate its absence: touch it in the detect step's
empty arm (`: > changed_files.txt`) so the mapfile never reads a
missing file.

**The alternative form (b)**, keeping the count gate and adding a
summary step keyed on the count output (the spec-22 shape, one step
per gate; use this when the scan step's cost matters more than the
diff size):

```yaml
      - name: Emit CI-observability summary
        if: always() && github.event_name == 'pull_request'
        env:
          GATE: scan-missions
          GATE_JOB_STATUS: ${{ job.status }}
          GATE_CHANGED_COUNT: ${{ steps.changed.outputs.count || '' }}
          REPOSITORY: ${{ github.repository }}
        run: node scripts/pr-gate-skip-summary.mjs
```

(The `steps.changed.outputs.count || ''` binding maps the push arm's
absent count to the record's literal `unknown`, never a coerced
zero; the step needs no `npm ci` because
`scripts/pr-gate-skip-summary.mjs`'s import chain
(`lib/logger.mjs`, `lib/step-summary-table.mjs`,
`lib/pr-gate-skip-summary.mjs`) is node-builtin-only, the same
property the spec 22 summary job relies on.)

Polarity rules either form must keep:

- A zero-scan skip is the count gate working as designed on the
  md-only PR class - info level, exit 0, never a red run (the same
  polarity the pr-verifier-summary record carries for the fork-PR
  gate skip).
- An unbound count must read `unknown`, never a coerced zero: a
  gated-out run and a measured zero-scan window stay distinguishable.
- The scan-status leg must be DERIVED from the count (the script's
  `scanStatusForCount`), never caller-supplied, so the crossed pairs
  a wired run can never produce (a skip over a positive count, a
  scan over a zero) cannot enter through the env.
- Form (a) rides the script's own record, so the step must not add a
  second emission; form (b) is the only emission on the skip arm.

The by-hand form works from any checkout between runs:

```sh
GATE=scan-missions GATE_JOB_STATUS=success GATE_CHANGED_COUNT=0 \
  REPOSITORY=kubestellar/console-kb node scripts/pr-gate-skip-summary.mjs
```

Landed-with-this-change checklist (the same discipline the spec 22
landing carried): the recorded-broken-state constant
(`SUMMARY_STEP_INVOKE`) in
`scripts/__tests__/pr-gate-skip-summary-wiring-doc-drift.test.mjs`
flips to `true` in the same change that lands the workflow half, the
not-yet wording above is replaced by the landed-note shape specs 22
and 23 carry, the runbook index's spec-count row moves to 1-24 (the
`runbook-spec-count-drift.test.mjs` suite enforces the bump), and the
`SPLIT_HALVES` enumeration in
`scripts/__tests__/workflow-half-tracker-drift.test.mjs` carries this
spec's entry from the moment this section exists (the suite derives
its list from the runbook's own spec headings, so the enumeration
test needs no separate refresh).

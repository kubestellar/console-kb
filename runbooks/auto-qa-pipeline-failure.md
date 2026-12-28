# Auto-QA Pipeline Failure Runbook

**Repository:** `kubestellar/console-marketplace`
**Applies to:** `.github/workflows/marketplace-auto-qa.yml`, `scripts/validate_marketplace.py`

---

## Scope Note

This runbook covers failures of the **detection pipeline itself** (the nightly scan
crashing before producing results). It is distinct from
[`registry-incident-response.md`](./registry-incident-response.md), which covers
**content incidents** (a bad `registry.json`/preset/dashboard/theme change reaching
`main` and breaking the Console Marketplace UI). If the nightly scan ran successfully
and filed a legitimate `[Auto-QA]` finding, use `registry-incident-response.md` instead.

---

## Table of Contents

1. [Current Status](#current-status)
2. [When to Use This Runbook](#when-to-use-this-runbook)
3. [Why This Can Happen Silently](#why-this-can-happen-silently)
4. [Detecting a Pipeline Failure](#detecting-a-pipeline-failure)
5. [Triage](#triage)
6. [Recovery](#recovery)
7. [Verifying Recovery](#verifying-recovery)
8. [The filing-arm record (AUTO_QA_FILING_SUMMARY)](#the-filing-arm-record-auto_qa_filing_summary)
9. [The category maps and the raw-slug fallback](#the-category-maps-and-the-raw-slug-fallback)

---

## Current Status

> **The `Alert on scan pipeline failure` workflow step described below has landed** in
> `marketplace-auto-qa.yml` (see [tracking issue
> #545](https://github.com/kubestellar/console-marketplace/issues/545)). It runs
> `if: always() && steps.scan.outcome == 'failure'` immediately after `Run full
> quality scan` and files/updates a `[Auto-QA] Nightly scan pipeline failed —
> detection degraded` issue labeled `auto-qa:pipeline-failure` whenever the scan step
> itself fails, so a crash is no longer silent. The "Missing findings pattern" signal
> below remains a useful secondary check but is no longer the only detection method.

## When to Use This Runbook

- An issue titled `[Auto-QA] Nightly scan pipeline failed — detection degraded`
  (label `auto-qa:pipeline-failure`) is opened or updated by
  `marketplace-auto-qa.yml`.
- You notice several consecutive nights with no `[Auto-QA]` findings at all, which is
  unusual given the repo's typical finding rate, and want to rule out a silent
  detection failure rather than assume the marketplace is simply clean.

## Why This Can Happen Silently

The `Run full quality scan` step in `marketplace-auto-qa.yml` is declared with
`continue-on-error: true` so that a transient crash in `validate_marketplace.py` (or
the inline result-parsing script that computes `error_count`/`warn_count`) doesn't
fail the whole scheduled run. Without an explicit check for that failure, a crash
before valid JSON is produced means:

- The workflow run shows green.
- Zero `[Auto-QA]` finding issues are created.
- This is visually indistinguishable, from the Issues tab, from a clean scan that
  found no problems.

The `Alert on scan pipeline failure` step (added directly after the scan step) closes
this gap: it runs `if: always() && steps.scan.outcome == 'failure'` and files/updates
a dedicated issue labeled `auto-qa:pipeline-failure` whenever the scan step itself
fails, so a crash is no longer silent. See [Current Status](#current-status) above.

## Detecting a Pipeline Failure

| Signal | Where to look | Status |
|---|---|---|
| Dedicated alert issue | Issues labeled `auto-qa:pipeline-failure` | Available — see [Current Status](#current-status) |
| `AUTO_QA_SUMMARY:` record | The failed run's `Run full quality scan` step log (grep for `AUTO_QA_SUMMARY:`) | Available - see [What the record contains](#what-the-record-contains); **a missing line on a green run is itself a signal** that the script crashed mid-step |
| Workflow run log | Actions → `Marketplace Auto-QA` → the failed run's `Run full quality scan` step | Works today |
| Missing findings pattern | No `[Auto-QA]` issues for several nights despite known outstanding registry drift | Secondary signal |

## What the record contains

Every run of the "Run full quality scan" step prints one bounded,
machine-readable line (emitted by
[`scripts/auto_qa_report.py`](../scripts/auto_qa_report.py), which the step
calls unconditionally inside its `continue-on-error` body):

```
AUTO_QA_SUMMARY: {...}
```

(for example `AUTO_QA_SUMMARY: {"error_count": 0, "warn_count": 0, "category_count": 0, "findings_total": 0, "overall_status": "pass"}`)

| Key | Meaning |
|---|---|
| `error_count` | Scan errors found (same value as the step's `error_count` output) |
| `warn_count` | Scan warnings found (same value as the step's `warn_count` output) |
| `category_count` | Distinct categories with at least one finding |
| `findings_total` | `error_count + warn_count` |
| `overall_status` | `fail` (any errors), `warn` (warnings only), `pass` (clean); matches the scanner's own exit-code enum (1 errors / 2 warnings / 0 clean) |

Fixed keys only: no message text, no per-finding data, so the line stays
the same size regardless of registry size or failure volume (the same
bounding contract `MARKETPLACE_QUALITY_SUMMARY` documents). Grep it from
the log to get the nightly verdict without reading the Summary tab's
free-text markdown or the raw `ERROR`/`WARN` lines:

```bash
gh run view --job <job-id> --log | grep 'AUTO_QA_SUMMARY:'
```

This is the same CI-observability contract every other workflow in this
repo already has (`MARKETPLACE_QUALITY_SUMMARY:` (the family's first
record, PR
[#612](https://github.com/kubestellar/console-marketplace/pull/612);
indexed on the SLO table and the README runbooks table as SLO 28, issue
[#1425](https://github.com/kubestellar/console-marketplace/issues/1425),
whose runbook documented the nightly-path stderr hole this scan's own
`--json` invocation left until issue
[#1496](https://github.com/kubestellar/console-marketplace/issues/1496)
landed the scan-log echo in this workflow's own scan step), `FUZZ_SUMMARY:`,
`VALIDATE_JSON_SUMMARY:`, `PYTHON_UNIT_TESTS_SUMMARY:` /
`TS_UNIT_TESTS_SUMMARY:`, `NODE_UNIT_TESTS_SUMMARY:` (SLO 9's node arm:
the script half parses the node-test step's own TAP counts, and its
invoking summary step is wired since issue
[#1495](https://github.com/kubestellar/console-marketplace/issues/1495),
per
[`python-ts-unit-tests-ci-summary-gap.md`](./python-ts-unit-tests-ci-summary-gap.md)),
`SHELL_UNIT_TESTS_SUMMARY:` (SLO 9's shell arm, issue #1487: the
script parses each shell suite runner's own verdict line and the
emission rides the runners' tails - the conftest.py shape applied to
shell, no workflow edit needed),
`RENDER_SMOKE_SUMMARY:`, plus
`CARD_TEST_COVERAGE_SUMMARY:` from `scripts/check-card-test-coverage.sh`
(live since 2026-09-06, PR #600; indexed on the SLO table and the README
runbooks table as SLO 27, issue
[#1419](https://github.com/kubestellar/console-marketplace/issues/1419)),
and
`REGISTRY_DRIFT_SUMMARY:` which is wired since 2026-12-07 (the
`console-registry-drift.yml` step calls `scripts/registry_drift_summary.py`;
its tracker chain #1089 → #1112 → #1110 → #1158 each closed on a different
pushable half while the wiring stayed parked, until a workflows-permission
lane landed it); the lint pair's `LINT_SUMMARY:` (SLO 24, both
`actionlint.yml` and `shellcheck.yml` carry the summary step), the scan
trio's `SCAN_SUMMARY:` (SLO 25, codeql/scorecard/stale), the failure
monitor pair's `MONITOR_SUMMARY:` (SLO 29, wired: both
`workflow-failure-issue.yml` and `workflow-failure-watcher.yml` carry
the summary step, per
[`monitor-ci-summary-gap.md`](./monitor-ci-summary-gap.md)), and the
patrol workflow's own four records: `STARTUP_FAILURE_PATROL_SUMMARY:`
(the patrol job's outcome record, SLO 12),
`BURST_TRACKER_CLOSE_AUDIT_SUMMARY:` (its audit step),
`AUTO_QA_FILING_SUMMARY:` (this runbook's own filing-arm record, the
script half of issue
[#1542](https://github.com/kubestellar/console-marketplace/issues/1542);
its workflow half is not yet wired - see the filing-arm record section
below - so the script emits nothing on live runs until a
workflows-capable lane lands the invoking step),
`SCHEDULED_LIVENESS_SUMMARY:` (its liveness job, SLO 18) and
`FUNNEL_SUMMARY:` (its funnel job, SLO 26), plus `BADGE_RATCHET_SUMMARY:`
from its badge-ratchet step; `marketplace-auto-qa.yml` was
the last one without it (tracked as issue [#1110](https://github.com/kubestellar/console-marketplace/issues/1110)'s folded
telemetry variant at the time, landed with its script half; no workflow edit was
needed because the scan step already calls the script). The contract is
pinned by [`tests/auto-qa-summary-drift.test.mjs`](../tests/auto-qa-summary-drift.test.mjs),
and the enumeration above is held to the tree's actual record inventory
(both directions) by
[`tests/record-family-enumeration-drift.test.mjs`](../tests/record-family-enumeration-drift.test.mjs)
(issue
[#1439](https://github.com/kubestellar/console-marketplace/issues/1439),
the #1419 omission class closed at the family level: a record that lands
without a line here reddens the causing PR).

## The filing-arm record (AUTO_QA_FILING_SUMMARY)

The scan record above describes what the scan **found**. The filing arm's
record describes what the scan's delivery step **did** - the actions that
are SLO 1's detection leg landing ("time to a *filed* `[Auto-QA]`
finding"): issues created, open duplicates updated, duplicates skipped,
ruled-stub replays suppressed, findings dropped past `MAX_ISSUES_PER_RUN`,
and Copilot assignments that failed. Before this record, every one of
those actions was readable only from the filing step's free-text
`core.info` / `core.warning` lines (verified live on green scheduled run
[52067528815](https://github.com/kubestellar/console-marketplace/actions/runs/52067528815),
2026-12-27: three issues created, one finding silently dropped past the
per-run cap, three Copilot-assignment 403s - all prose, zero record
lines; and on clean-scan run
[51907846252](https://github.com/kubestellar/console-marketplace/actions/runs/51907846252)
both filing steps were gated out with no evidence the arm was evaluated
at all - the #1428 skipped-class shape). Tracked as issue
[#1542](https://github.com/kubestellar/console-marketplace/issues/1542).

### What the filing-arm record contains

A single-line `AUTO_QA_FILING_SUMMARY: {...}` JSON record with fixed keys
only, emitted by
[`scripts/auto_qa_filing_summary.py`](../scripts/auto_qa_filing_summary.py):

| Key | Meaning |
|---|---|
| `job` | `create-issues` - the filing step the record describes |
| `status` | The filing step's outcome: `pass` / `fail` / `unknown` (from `--status` / `AUTO_QA_FILING_STATUS`; absent or typo'd values never map to `pass`) |
| `action` | What the arm did: `file` (at least one issue created) / `update` (only open duplicates updated) / `none` (ran, nothing to do) / `unknown` (from `--action` / `AUTO_QA_FILING_ACTION`; the absent word is `unknown`, never `none` - a gated-out step is not a measured did-nothing, the #1428 skipped-class rule) |
| `created_count` | Issues the arm created (from `--created` / `AUTO_QA_FILING_CREATED`; absent maps to `unknown`, never `0`) |
| `updated_count` | Open duplicate issues the arm updated with fresh findings (`--updated` / `AUTO_QA_FILING_UPDATED`; same polarity) |
| `duplicate_count` | Findings skipped as matching an open or recently-closed issue (`--duplicates` / `AUTO_QA_FILING_DUPLICATES`; same polarity) |
| `ruled_stub_count` | Findings suppressed as ruled-stub replays (issue #1297's arm; `--ruled-stubs` / `AUTO_QA_FILING_RULED_STUBS`; same polarity) |
| `cap_dropped_count` | Findings silently dropped past `MAX_ISSUES_PER_RUN` - the finding-loss event with no other observable (`--cap-dropped` / `AUTO_QA_FILING_CAP_DROPPED`; same polarity) |
| `assign_failed_count` | Copilot assignments that failed (the standing 403 condition, issue #1109; `--assign-failed` / `AUTO_QA_FILING_ASSIGN_FAILED`; same polarity) |
| `overall_status` | Mirrors `status`: the one-word verdict for log readers |

Every count leg is an integer or the literal `unknown`, never a
fabricated zero (the absent-measurement rule, issue #1529's checked_count
class applied to every count at once). No per-issue numbers, no titles,
no free-text findings: the counts name how many actions of each kind ran,
never which issues (the issue numbers stay in the step log's free text
for a reader who needs them). The record is emitted before the exit
status carries the verdict (emit-before-exit), so a red or gated-out
filing step still leaves the grep-able line. The script is unit-tested at
100% line and branch coverage in
[`tests/test_auto_qa_filing_summary.py`](../tests/test_auto_qa_filing_summary.py)
(33 tests), and the contract is pinned in both directions by
[`tests/auto-qa-filing-summary-drift.test.mjs`](../tests/auto-qa-filing-summary-drift.test.mjs).

### The filing-arm record's workflow half (pending, issue #1542)

The `Create issues for findings` step is an `actions/github-script` step
that computes its counts inline, and the invoking summary step lives in
`.github/workflows/marketplace-auto-qa.yml` - a file this repository's
agent lanes cannot push without the workflows permission, so the script
half lands first (nothing invokes it yet) and the workflow half waits
for a workflows-capable lane. Until it lands, a live run emits no
`AUTO_QA_FILING_SUMMARY` line; the run by hand from any checkout is:

```bash
python3 scripts/auto_qa_filing_summary.py --job create-issues \
    --status pass --action file --created 3 --updated 0 \
    --duplicates 0 --ruled-stubs 0 --cap-dropped 1 --assign-failed 3
```

**The exact replacement a workflows-permission lane applies**, after the
`Create issues for findings` step (which gains `id: file-findings` and
the counter outputs below):

```yaml
      - name: Auto-QA filing observability summary
        if: always()
        env:
          AUTO_QA_FILING_STATUS: ${{ steps.file-findings.outcome == 'success' && 'pass' || steps.file-findings.outcome == 'skipped' && 'unknown' || 'fail' }}
          AUTO_QA_FILING_ACTION: ${{ steps.file-findings.outputs.action || 'unknown' }}
          AUTO_QA_FILING_CREATED: ${{ steps.file-findings.outputs.created_count }}
          AUTO_QA_FILING_UPDATED: ${{ steps.file-findings.outputs.updated_count }}
          AUTO_QA_FILING_DUPLICATES: ${{ steps.file-findings.outputs.duplicate_count }}
          AUTO_QA_FILING_RULED_STUBS: ${{ steps.file-findings.outputs.ruled_stub_count }}
          AUTO_QA_FILING_CAP_DROPPED: ${{ steps.file-findings.outputs.cap_dropped_count }}
          AUTO_QA_FILING_ASSIGN_FAILED: ${{ steps.file-findings.outputs.assign_failed_count }}
          JOB: create-issues
        run: python3 scripts/auto_qa_filing_summary.py --job create-issues
```

with the counters added to the filing step's own script (each
incremented in the branch that measures it, then written through
`core.setOutput`):

```javascript
            let createdCount = 0, updatedCount = 0, duplicateCount = 0;
            let ruledStubCount = 0, capDroppedCount = 0, assignFailedCount = 0;
            // created++ -> createdCount++; the duplicate-continue ->
            // duplicateCount++ (and its update branch -> updatedCount++);
            // the ruled-stub continue -> ruledStubCount++; the assignment
            // catch -> assignFailedCount++. The cap drops are the
            // remainder the dispositions leave behind, evaluated at the
            // cap break or after the loop (checks.length - createdCount
            // alone would count duplicates and ruled stubs as drops):
            // capDroppedCount = checks.length - createdCount
            //   - duplicateCount - ruledStubCount; then:
            core.setOutput('created_count', String(createdCount));
            core.setOutput('updated_count', String(updatedCount));
            core.setOutput('duplicate_count', String(duplicateCount));
            core.setOutput('ruled_stub_count', String(ruledStubCount));
            core.setOutput('cap_dropped_count', String(capDroppedCount));
            core.setOutput('assign_failed_count', String(assignFailedCount));
            core.setOutput('action',
              createdCount > 0 ? 'file' : updatedCount > 0 ? 'update' : 'none');
```

The counters' `core.setOutput` block must also run on the arm's
"ran, nothing to do" path: the filing script returns early at
`if (checks.length === 0) { core.info('All checks passed. No issues to create.'); return; }`
before the counters' natural home at the end of the script, so that
early return must emit the same outputs (action `none`, every count a
measured `0`) before returning - otherwise the "ran and did nothing"
class records `unknown` on every leg, the exact conflation the record's
polarity doctrine keeps apart (a gated-out step is `unknown`, a
measured did-nothing is `none` with zeros).

The `drift-pinned` surfaces flip in the same change the workflow half
lands (the both-directions rule `tests/auto-qa-filing-summary-drift.test.mjs`
side 3 enforces): this section's pending paragraph, the SLO 31 row's
not-met state, and the README row's gap-open wording.

## The category maps and the raw-slug fallback

The issue-creation step routes every finding category through three
hand-maintained maps defined in its own source
(`categoryLabels`, `categoryNames`, `categoryFixes` in
`.github/workflows/marketplace-auto-qa.yml`): the label the finding issue
carries, the human-readable name in its `[Auto-QA]` title, and the
category-specific "How to Fix" guidance. An **unmapped** category does not
break the scan - the step's fallback files it anyway - but degraded:

- the label falls back to the generic `auto-qa`, so the issue is invisible
  to anyone filtering by a category label;
- the title carries the **raw category slug** instead of a human name;
- the "How to Fix" section is the generic one-liner
  ("Review the findings and fix accordingly").

The maps were copied from the console auto-qa at mirror time and were never
extended as this repository's own validator grew gates after them, so the
eight gates that landed after the copy (`registry-sha256`, `preset-metadata`,
`duplication`, `unified-controls`, `workflow-concurrency`, `pinned-content`,
`pinned-ref-reachability`, `installability`) filed through the fallback.
Their map rows landed with the workflow half of
[#1352](https://github.com/kubestellar/console-marketplace/issues/1352)
(2026-12-13), so every category the validator emits today maps in all three
maps - the fallback still exists for a category whose rows have not landed
yet, and the guard below is what catches that. The landed instance of the
shape is [#1343](https://github.com/kubestellar/console-marketplace/issues/1343)
(filed 2026-12-13 06:19: the raw slug `pinned-ref-reachability` in the
title, the generic guidance, no category label; that finding's *trigger*
was the fetch-depth skip [#1344](https://github.com/kubestellar/console-marketplace/pull/1344)
fixed - the map gap that shaped the issue closed with #1352). The gap is
tracked as [#1352](https://github.com/kubestellar/console-marketplace/issues/1352).

**How to recognize the shape:** a `[Auto-QA]` issue whose title contains a
lowercase-hyphen slug (`[Auto-QA] pinned-ref-reachability: 0 error(s), 1
warning(s)`) instead of a human name (`[Auto-QA] Registry Consistency:
...`) is an unmapped category filing through the fallback. The finding
itself is real - triage it by the run log's category output, not the
generic "How to Fix" - and the category needs its three map rows.

**The guard:** [`tests/auto-qa-category-map-drift.test.mjs`](../tests/auto-qa-category-map-drift.test.mjs)
derives the emitted-category set from the validator's own source (every
`results.<level>("category", ...)` call site across
`scripts/validate_marketplace_lib/`) and checks both directions: a
category the validator emits with no map row, and a map row naming a
category the validator stopped emitting. It is **enforced** since
2026-12-13 (the #1200 convention ran its course: warning-first while the
eight map rows landed, then `WARNING_ONLY` flipped to `false` in the same
change that landed them) - a mismatch fails the causing PR's test run.
Every mismatch is a real finding to fix in the same PR, **not a note to ignore**;
the maps cover every emitted category since the workflow half
of [#1352](https://github.com/kubestellar/console-marketplace/issues/1352)
landed, and the drift suite is what keeps them that way as the validator
grows.

## Triage

1. Open the linked workflow run from the alert issue and inspect the `Run full
   quality scan` step's logs for the Python traceback.
2. Reproduce locally:
   ```bash
   git clone https://github.com/kubestellar/console-marketplace
   git clone --depth 1 https://github.com/kubestellar/console ../console
   cd console-marketplace
   python3 scripts/validate_marketplace.py --mode full --console-path ../console --json
   ```
3. Common causes:
   - A schema/format change in `registry.json` or a card preset that the scanner
     doesn't handle (unhandled exception rather than a reported finding).
   - The sparse checkout of `kubestellar/console` (`web/src/components/cards/**`,
     `web/src/hooks/**`, `web/src/locales/en/cards.json`) no longer matching a path
     the script expects, e.g. after an upstream console refactor.
   - A malformed `/tmp/scan-results.json` (script exited before writing valid JSON),
     which breaks the `error_count`/`warn_count` extraction even if the scan itself
     partially ran.

## Recovery

1. Fix `scripts/validate_marketplace.py` (or the affected registry/preset/dashboard/
   theme file) so the scan completes and produces valid JSON output.
2. Re-run the workflow manually via `workflow_dispatch` (with
   `skip_issue_creation: true` first, if you want to confirm the scan completes
   without filing findings) to confirm the pipeline is healthy again.
3. Close the `auto-qa:pipeline-failure` issue once a scan run completes
   successfully — the workflow will not auto-close it.

## Verifying Recovery

- Confirm the next scheduled run (or a manual `workflow_dispatch` run) completes the
  `Run full quality scan` step without failing, and that `error_count`/`warn_count`
  outputs are set.
- Confirm no new `auto-qa:pipeline-failure` issue/comment is created on that run.

## Recording the Incident

Use the [Incident Report issue template](../.github/ISSUE_TEMPLATE/incident-report.md) (applies
`lifecycle/frozen` so the stale-bot in `.github/workflows/stale.yml` never auto-closes an open
incident tracking issue — see #559) to capture the timeline, impact, root cause, and follow-up
actions once the pipeline is confirmed healthy again. The template's front matter also names an
`incident` label, but that label does not exist in this repository, so GitHub silently drops it
when the issue is created; add it by hand if a maintainer has since created it (see #691).

**When a postmortem is also required:** if the nightly `marketplace-auto-qa.yml` scan
pipeline itself (not a content finding) has been failing/silent for **more than 7 days,
or across 3 or more consecutive nightly runs**, file a postmortem using
[`postmortem-template.md`](./postmortem-template.md) (saved to
`runbooks/postmortems/YYYY-MM-DD-<short-title>.md`, linked from the closing comment of
the Incident Report), in addition to the Incident Report above. This mirrors the
content-incident threshold already defined in
[`registry-incident-response.md#postmortem-template`](./registry-incident-response.md#postmortem-template)
("user-visible for more than a few hours"), scaled to this pipeline's nightly cadence,
and the equivalent threshold added for scheduled-scan incidents in
[`scheduled-scan-alert-gap.md`](./scheduled-scan-alert-gap/maintenance.md#recording-the-incident).

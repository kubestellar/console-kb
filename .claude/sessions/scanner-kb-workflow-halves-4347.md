# Session: console-kb workflow halves - specs 6/12/15/16/19 landed from #4347's pending rows

Date: 2026-12-19 (~16:30Z). Branch `scanner/kb-workflow-halves-4347`,
tracked from the #4350 triage path (the issue's own comments route to
#4347's "Pending workflow halves" table, which rows the five halves
needing a workflows-capable lane; spec 6's deadline is Monday
2026-12-21 07:30 UTC - the mission-freshness-audit filing step would
file a broken-titled duplicate tracker on the first scheduled run).

## What landed

- spec 6 (mission-freshness-audit.yml): title line corrected to the
  three action tiers with `// 0` defaults, dedup capture exits 1 on a
  dead query (the exact two lines PR #4292's runbook correction
  specifies).
- spec 12 (alert-canary.yml): the two magnitude bindings
  (PATROL_RUN_COUNT, LATE_COUNT) in the record step's env plus the
  `Write scheduled-staleness outcome record` step, exactly per the
  step-update block the spec12 drift suite holds.
- spec 16 (alert-canary.yml): the `Check the alert workflow's recent
  runs succeeded` step after the liveness step, with its
  canary_action writer inserted in the CANARY_ACTION chain at its
  REVERSE RUN ORDER position (between patrol-liveness and
  alert-liveness), per the spec's operational note.
- spec 15 (actionlint.yml): the `Emit CI-observability summary` step
  invoking scripts/lint-summary.mjs with if: always().
- spec 19 (scheduled-workflow-failure-issue.yml): the two filing
  steps' write-ahead alert_issue_action outputs + ids, the
  job-level output lift, and the summary JOB (never a step inside
  the gated job) reading needs.open-issue.result.

## Docs and suites flipped in the same change

- The three recorded-broken-state constants flipped to true
  (HEALTH_STEP_INVOKE, two SUMMARY_STEP_INVOKEs).
- docs/slo.md: the eighth/ninth/eleventh-gap and spec-12 magnitude
  paragraphs moved to the landed voice; all "No workflow step
  invokes" and "waiting for a workflows-capable lane" phrases
  dropped from those slices.
- prevention-specs.md: **Landed** banners on specs 15/16/19; spec 6's
  correction note and spec 12's step-update sentence moved to the
  applied voice; the CANARY_ACTION chain prose/blocks updated to the
  four-writer form.

## Verification (static, pre-push)

Every drift-suite assertion simulated against the edited tree
(all pass): spec12-step-update, alert-health-wiring,
lint-summary-wiring, alert-issue-summary-wiring (incl. the
placement pin), canary-summary-wiring, tier-body-doc-drift,
workflow-half-tracker (wired branches), patrol-canary-doc-drift,
alert-canary-doc-drift, spec-home-drift. YAML parses for all four
workflows (pyyaml); every run block passes `bash -n`;
`check_workflow_inline_drift.py` OK; `check-exec-sites-ledger.mjs`
OK; `jscpd-ratchet.mjs` 5 clones at baseline 5. No local test suite
runs (CI is the verdict per house rules).

## CI round 1 repair (same head lineage)

The first push's CI failed three tests pinning counts/lines my edits
move; all three fixed in the amended head 7589254797:

- check-workflow-inline-drift.test.py: alert-canary.yml's
  select-tracker census 3 -> 4 (the alert-health leg's dedup).
- canary-summary-wiring-doc-drift.test.mjs: the CANARY_ACTION chain
  pin updated to the four-writer form with alert-health between
  patrol-liveness and alert-liveness.
- check-issue-labels.test.mjs: the workflow-failure-issue site pin
  183 -> 199 (the spec-19 job-output lift + ids shifted the
  gh issue create call down 16 lines).
- tracker-select-doc-drift.test.mjs: the nine-invocation census ->
  ten.
- spec12-step-update-drift.test.mjs: the promise regex updated from
  "waiting for a workflows-capable lane" to "applied to ... by a
  workflows-capable lane" (the promise is now fulfilled).

Full vitest suite (excluding CLI subprocess tests): 3741 passed,
1 expected fail, 1 failed - that one failure
(check-issue-labels "every label site is allowlisted") reproduces
identically on pristine master in this worktree: it reads this
checkout's origin remote (console, not console-kb) and so resolves
the workflow sites to kubestellar/console. With
ISSUE_LABELS_DEFAULT_REPO=kubestellar/console-kb the suite is
28/28 on my head. CI checks out console-kb as origin, so it
resolves correctly there.

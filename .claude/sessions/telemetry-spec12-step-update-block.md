# Session note: telemetry/spec12-step-update-block (console-kb)

Rotation: console-kb was this lane's least-recently-covered repo this
session (last telemetry work was PR #4304, merged Dec 17 03:06 UTC;
the other five repos all had telemetry coverage Dec 16).

## What this session found and did

The spec-12 "step-update below" promise had no body: PR #4304's
runbook edit says the magnitude-half workflow wiring "is the
step-update below, waiting for a workflows-capable lane", but the
commit carried no such block - spec 12's only yaml fence was the
original landed record step, which binds neither PATROL_RUN_COUNT
nor LATE_COUNT and invokes no scheduled-staleness-summary step. A
workflows lane reading the spec "as the runbook has it" would find
nothing to apply (the #3992 durable-home class, one half later: the
promise had no body behind it).

Delivered (PR branch telemetry/spec12-step-update-block):

1. The step-update block itself, in spec 12 after the by-hand form:
   the record step's env with the two magnitude bindings (both
   `|| 'unknown'`, the absent-measurement polarity) plus the
   second `if: always()` step invoking scheduled-staleness-summary.
   Applier notes cover the shared LATE_COUNT env name (deliberate:
   both records bind the same published output), the unbound WATCHED
   (mode defaults it to the lib-pinned table length), and the
   by-hand form for the new mode.
2. STALENESS_STATUS derivation keyed on the PUBLISHED COUNT, not the
   step outcome: the detected arm exits 1 with late_count=<N> set, so
   an outcome-keyed mapping reads that run as query_error and the
   mode's own cross-check (query_error requires the literal unknown)
   refuses the record of the run that detected the class - the #4263
   refusal shape, one window over. Verified all three write paths
   through the live mode: pass+0 exit 0, late+3 exit 0, query_error+
   unknown exit 1 after emitting.
3. Spec 16 corrected to the post-#4269/#4287 shape: the draft wrote
   CANARY_ACTION to $GITHUB_ENV after the gh calls; every action
   write in the landed canary is now a canary_action= output written
   AHEAD of the gh call, and no GITHUB_ENV write remains anywhere in
   the file. Added the clean-arm canary_action=none write, the
   corrected-form banner (spec 6's shape), and the fourth-writer
   chain rule: the chain lists writers in REVERSE RUN ORDER, so
   alert-health (runs 2nd of 4) sits between patrol-liveness and
   alert-liveness, never at the front - prepending it would let its
   pass arm's truthy none short-circuit the chain and hide a
   scheduled-staleness filing (the #4287 invisible-filing shape; the
   landed file's own PREPEND comment holds only for a writer that
   runs LAST among writers).
4. New suite scripts/__tests__/spec12-step-update-drift.test.mjs (9
   tests): pins the promise-to-body relation, both bindings
   byte-identical, the summary step's if: always() and env, the
   unwired state (live workflow binds neither leg, no step invokes
   the mode), and the wired state's flip arms (both bindings land
   together; STALENESS_STATUS keeps the count-keyed derivation).
   Red-first verified: 3/9 fail on pristine master, 9/9 pass with
   the runbook change, and the suite's yamlBlock helper searches the
   closing fence past the opening fence's own backticks.
5. slo.md's step-update pointer now names the suite that holds it.

Verified: full battery 247 files / 3613 tests green; coverage
95.21/90.61/94.38/96.08 above thresholds; exec-sites ledger 14/14;
jscpd 5 clones at baseline 5; inline-drift gate OK; the new YAML
block parses (2 steps, env bindings and runs as written) and the
by-hand forms of both modes emit the expected records.

Spec 15 needed no correction: its step is `if: always()` +
`LINT_JOB_STATUS: ${{ job.status }}` with no action writes, and the
lint-summary drift suite holds it in both directions already.

## The tracker issue (filed separately)

The consolidated workflow-half tracker for specs 6, 15, 16 (the
dedupe checklist #4296's "one tracker covering all three would
satisfy both re-file asks by reference") plus spec 12's step-update
now that it has a body: filed as a [telemetry] issue with
--needs-decision parking (only a workflows-capable lane or the owner
can land .github/workflows/ changes; this lane's token cannot push
workflow files). Spec 6 has a deadline: Monday 2026-12-21 07:30 UTC,
the first scheduled mission-freshness-audit run - without its two
corrected lines the dead-query guard is absent and a failed
gh issue list reads as no-open-issue, filing a duplicate tracker.

Branch telemetry/spec12-step-update-block, one commit, Refs the
tracker (no closing keyword: the workflow halves remain).

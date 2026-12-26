# Session: console-kb spec 22 workflow half - the pr-verifier-summary job lands

Date: 2026-12-26 (~06:05Z). Branch `scanner/fix-4466`, issue #4466,
the workflow half Prevention spec 22 specifies. This is the same
two-half landing shape `scanner-kb-workflow-halves-4347.md` used for
specs 6/12/15/16/19: the script half (PR #4467) is already on
`master`, this change applies the workflow YAML the spec carries and
flips every doc/constant the wiring doc-drift suites pin.

## What landed

- `.github/workflows/pr-verifier.yml`: the check step gains
  `id: check` and the two write-ahead `checked=fail`/`checked=both`
  `$GITHUB_OUTPUT` publications before each exit path (the #4269
  shape); the `verify` job lifts `pr_checked` through a job-level
  output; and the `summary` job (needs: verify, if: always(),
  node-builtin-only import chain, checkout pin
  3d3c42e5aac5ba805825da76410c181273ba90b1 v7.0.1, contents: read)
  emits the record through `node scripts/pr-verifier-summary.mjs`
  reading `needs.verify.result`, exactly the spec 22 YAML. The
  invocation sits in the summary JOB, never inside the gated verify
  job (issue #4336, the homebrew-tap #1124 class - a step-level
  `if: always()` cannot override the job-level fork-PR gate).
- `scripts/__tests__/pr-verifier-summary-wiring-doc-drift.test.mjs`:
  `SUMMARY_STEP_INVOKE` flipped to `true` (the recorded-broken-state
  convention; the same PR lands both halves or the suite fails).

## Docs flipped in the same change

- `docs/slo.md` fourteenth-gap entry: "No workflow step invokes the
  script yet" replaced by the wired voice (both halves landed), the
  workflows-capable-lane hand-off wording dropped from the entry's
  own slice.
- `runbooks/.../prevention-specs.md` spec 22: `**Landed**` banner
  (both halves: script by PR #4467, workflow applied from this
  spec); "The workflow half's exact replacement" re-voiced as the
  applied wiring; the when-this-lands bullet re-voiced as
  landed-with-this-change, the same shape spec 21's bullet carries.
- The runbook index row already said "specs 1-22" and the spec count
  is 22, so no index bump was owed (the count suite verifies 1-22).

## Verification

All wiring doc-drift assertions were simulated against the changed
tree locally (spec arms, placement arms, the constant/tree
agreement, the slo.md slice regexes both directions) - green. CI is
the sole verdict for the suites themselves; no local test run.

The tracker #4466 keeps its third acceptance box (a green run, a
fork-PR skip and a failed run each leaving a distinguishable record)
for the live runs to satisfy; this PR closes the workflow-half box.

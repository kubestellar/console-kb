# Session note: telemetry/inline-drift-summary-record-4432

The workflow-inline-drift gate job's structured record, the last job
in `scripts-tests.yml` without one (issue #4432, the #4023
gate-summaries class's fourth instance; verified live on run
51490387124 - the job's downloaded log carries zero
`{"event":"...-summary"}` matches while its three sibling jobs in the
same run each emit theirs):

- `scripts/lib/inline-drift-summary.mjs`: pure helpers -
  `inlineDriftStatus` (pass/warn/fail/unknown: a green job with
  measured pairs reads `warn`, never `pass` - the warning-only
  ceiling held the job green, the record must not inherit that
  greenness as a clean window), `inlineDriftLevel` (warn at info -
  the gate DETECTING its class, the same polarity `stale` carries in
  the canary record), `countWorkflowsAndRunBlocks` (the derived input
  universe: the same `*.yml`-glob minus `*.lock.yml` the gate scans,
  and a run-line regex that is the EXACT mirror of the gate python's
  `_RUN_LINE_RE` - quirk included: the gate's regex matches fuzz.yml's
  `defaults: run:` key as an empty-bodied run block, so a
  `run: |`-only walker under-counts by one and names a universe the
  gate did not walk; the behavior suite pins the mirroring by
  extracting the gate's regex source at run time and re-deriving the
  count with it, so a one-sided change to either fails CI),
  `buildInlineDriftSummaryRecord` (bounded: level, status, job,
  workflow_count, run_block_count, pair_count with the
  literal-`unknown` absent-measurement default, warning_only,
  repository) and `INLINE_DRIFT_SUMMARY_ROWS` (the shared row spec).
- `scripts/inline-drift-summary.mjs`: thin CLI, the lint-summary
  shape - `GATE_JOB_STATUS` required and vocabulary-validated
  (fail-fast, nothing emitted), `DRIFTED_PAIRS` absent-or-empty reads
  `unknown` (never a coerced zero; the `|| ''` workflow default is the
  absent measurement), non-numeric fails fast, counts derived at run
  time, record emitted through `lib/logger.mjs`'s `summary()` plus the
  `appendStepSummaryTable` mirror, exit 0 on pass AND warn, 1 on
  fail/unknown AFTER emitting (emit-before-exit).
- `scripts/render-ci-step-summary.mjs`: `inline-drift-summary`
  registered in KNOWN_EVENTS with `INLINE_DRIFT_SUMMARY_ROWS`
  imported from the lib (rows and record cannot drift), result arm
  pass/warn/fail/unknown.
- Tests: `inline-drift-summary.test.mjs` (35 tests, in-process per
  the CLI entry coverage floor; `{ timeout: 30000 }` on the
  slow-shaped describes per the #4328 gate) and
  `inline-drift-summary-wiring-doc-drift.test.mjs` (8 tests,
  recorded-broken-state constant `SUMMARY_STEP_INVOKE = false`).
  `render-ci-step-summary-untested-events.test.mjs` gained the
  four-arm render test; `workflow-half-tracker-drift.test.mjs`
  gained spec 21's SPLIT_HALVES entry;
  `lib/ci-test-summary.mjs`'s CLI_ENTRY_FLOORS gained the new
  script's entry (94.87, measured 96.87 - only the argv[1] CLI-entry
  guard line un-instrumented, the same shape lint-summary's and
  scan-summary's floors record).
- Docs: slo.md thirteenth-gap entry (the not-yet-wired wording
  anchored to the script name for the #4096 collision-class rule);
  runbook prevention-specs.md spec 21 carries the exact step YAML for
  a workflows-capable lane - the `workflow-inline-drift` job's
  `Check inline workflow-logic copies for drift` step gains
  `id: gate` plus one `if: always()` summary step - plus the
  operational note that the gate python needs one small addition for
  the DRIFTED_PAIRS binding to read a measured count (publish
  `pair_count` to `$GITHUB_OUTPUT` ahead of the exit paths).
- Working state: all 43 new/extended suite tests green, the 10
  touched-area guard suites green (154 tests), exec-sites ledger
  14/0/0, jscpd ratchet at baseline 5, the gate python suite green,
  and the by-hand form verified end to end:
  `GATE_JOB_STATUS=success DRIFTED_PAIRS=0 REPOSITORY=... node
  scripts/inline-drift-summary.mjs` emits the 28/86/0 pass record.

The workflow half (the step YAML in spec 21) needs a workflows-capable
lane; this lane's token cannot push workflow files.

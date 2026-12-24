# Session note: telemetry/search-state-merge-summary-4421 (the #4421 folded finding)

The merge CLI's structured record, the last workflow-invoked script
without one (folded into dedupe checklist #4421 as the docs/slo.md
component tracker; verified live on run 51261580870 - the collect
job's merge step emitted only `Merged search state: 264 projects`):

- `scripts/lib/search-state-merge.mjs`: `buildMergeSummaryRecord`
  (status pass/self_heal/guard_tripped, base_projects,
  batch_files, batch_parse_failures, merged_projects; guard_tripped
  reads error, self_heal info - the #3568 wedge fix firing is
  detection, not failure) plus `SEARCH_STATE_MERGE_ROWS`, both
  beside the merge algorithm and the #4176 `corruptBaseDecision`
  the status leg reports on.
- `scripts/merge-search-state.mjs`: tracks baseProjects (the
  salvaged count on a corrupt base - the number the guard decided
  on) and batchParseFailures (the per-batch log.warn count that
  never had an aggregate), emits
  `log.summary('search-state-merge-summary', ...)` on every path -
  emit-before-exit on the guard-tripped exit 1 - and mirrors the
  table through `appendStepSummaryTable` with the appendFile
  injection the shared helper's callers pass.
- `scripts/render-ci-step-summary.mjs`: the event registered in
  KNOWN_EVENTS with `SEARCH_STATE_MERGE_ROWS` imported from the lib
  (rows and record cannot drift), result arm pass/self_heal/
  guard_tripped.
- Tests: `merge-search-state-cli.test.mjs` gained a stdout-write spy
  in runIn (the shared logger's summary() writes to process.stdout,
  not console.log - #3599) and five record tests (healthy path,
  parse-failure aggregation, self_heal level, guard_tripped
  emit-before-exit, step-summary table); the "valid base writes no
  job summary" test now asserts the record table IS the summary's
  whole content; `search-state-merge.test.mjs` gained four builder/
  rows tests; `render-ci-step-summary-untested-events.test.mjs`
  gained the three-arm render test; new
  `search-state-merge-summary-wiring-doc-drift.test.mjs` (5 tests)
  holds the workflow invocation, the emit site, the registry entry,
  the slo.md twelfth-gap slice and the runbook claim.
- Docs: slo.md twelfth-gap entry (past tense - the gap is closed;
  the wiring needed NO workflow edit, unlike the eighth/tenth/
  eleventh gaps, because the step already ran the script);
  incident-response-search-state-corruption.md's Prevention section
  now names the record and its triage-first position.

Gates verified: exec-sites ledger 14/14 clean (no new exec site -
pure file I/O plus the logger), jscpd ratchet 5/5 at baseline,
check_workflow_inline_drift.py clean, all 237 suites run in batches
- green (two load-timeout flakes in burst-tracker suites when
  batched, passing individually; pre-existing behaviour).
Per-file floor: merge-search-state.mjs measures 97.53 statements
(floor 94.42, unchanged - the record's lines are all covered
in-process; lib/search-state-merge.mjs is not a floor-table file).

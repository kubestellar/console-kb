# Session note: telemetry/canary-window-counts-4299 (issue #4299)

Script half of the canary-record magnitude finding:

- `scripts/lib/alert-canary.mjs`: `buildCanarySummaryRecord` gained
  `patrol_run_count` and `late_count` legs (literal-`unknown`
  absent-measurement defaults), `CANARY_SUMMARY_ROWS` gained the two
  rows beside their status legs.
- `scripts/workflow-failure-notify.mjs`: `canary-summary` gained the
  `PATROL_RUN_COUNT` / `LATE_COUNT` env bindings with polarity-only
  cross-checks (bound count must be a non-negative integer; a count
  under an `unknown` status leg is a broken binding). Deliberately
  NOT count-classifying: the status legs are STEP OUTCOMES, and a
  filing-arm failure can set `failure` while the count write never
  landed, so a positive-count requirement would refuse the wired
  run's own record (the #4263 widening shape). New
  `scheduled-staleness-summary` mode emits the record
  `SCHEDULED_STALENESS_ROWS` always described.
- `scripts/render-ci-step-summary.mjs`: registered
  `scheduled-staleness-summary` in KNOWN_EVENTS.
- `.github/exec-sites.txt`: renumbered the notify file's five
  entries (the new case shifted lines by 38).
- Coverage floors bumped: `workflow-failure-notify.mjs` 82.25 ->
  87.86 (measured 89.86), `render-ci-step-summary.mjs` 92.73 ->
  92.8 (measured 94.8).
- Docs: spec 12's record shape and slo.md's fourth-blind-spot record
  paragraph now name the magnitude legs and the new mode.

Workflow half NOT done (needs a workflows-capable lane): bind
`steps.patrol-liveness.outputs.run_count` and
`steps.scheduled-staleness.outputs.late_count` into the canary
record step's env, and add the `if: always()` step invoking
`scheduled-staleness-summary`. The runbook spec 12 update carries
it. PR uses Refs #4299, not Closes (CONTRIBUTING's split-PR rule).

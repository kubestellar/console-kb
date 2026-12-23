# Session note: telemetry/alert-health-magnitude-4421 (the #4421 folded finding)

Script half of the fourth window's magnitude finding (the #4299
class one window later; folded into dedupe checklist #4421 as the
docs/slo.md component tracker):

- `scripts/lib/alert-canary.mjs`: `buildCanarySummaryRecord` gained
  `alert_failure_count` and `alert_total_runs` legs
  (literal-`unknown` absent-measurement defaults),
  `CANARY_SUMMARY_ROWS` gained the two rows beside `alert_health`.
- `scripts/workflow-failure-notify.mjs`: `canary-summary` gained the
  `ALERT_FAILURE_COUNT` / `ALERT_TOTAL_RUNS` env bindings with
  polarity-only cross-checks against `ALERT_HEALTH` (bound count
  must be a non-negative integer; a count under an `unknown`
  outcome leg is a broken binding). Deliberately NOT
  count-classifying, the same PATROL_RUN_COUNT/LATE_COUNT rule: the
  outcome leg is a STEP OUTCOME, and a filing-arm failure can set
  `failure` while the count write never landed.
- New drift suite
  `scripts/__tests__/alert-health-magnitude-wiring-doc-drift.test.mjs`
  (7 tests, describe-level `{ timeout: 30_000 }` per the slow-shaped
  gate - it re-imports the CLI in-process): holds the workflow
  bindings in both directions, the `MAGNITUDE_BINDING_LANDED =
  false` recorded-broken-state constant, the spec slice, and the
  forward-compatibility arm (the wired healthy env with the legs
  unbound emits the honest `unknown` pair, exit 0).
- `scripts/__tests__/alert-health-leg-wiring-doc-drift.test.mjs`:
  `spec16Slice` end anchor narrowed to the new magnitude step-update
  heading - my subsection sits inside the old spec-16-to-spec-17
  slice and its own "Not yet landed" banner tripped the outcome
  leg's flip arm (the #4096 collision class, one level down). The
  slice contract says update the anchors when headings move.
- `.github/exec-sites.txt`: renumbered the notify file's five
  entries (the mode-doc additions shifted lines by 16).
- Docs: spec 16 gained the `alert_failure_count`/`alert_total_runs`
  step-update subsection (exact replacement text, Not-yet-landed
  banner, applier notes); slo.md's canary-record paragraph now names
  the two legs and the pending workflow half.

Coverage floors NOT bumped: `workflow-failure-notify.mjs` measured
89.79 statements against its 87.86 floor (the new case-block arms
are held in-process; the floor keeps its slack). Full suite 264
files green (one pre-existing timing flake in
burst-tracker-close-audit.test.mjs reproduced on the clean tree at
master ab087d3, not caused by this change). Red-first verified:
reverting only the two source files reddens 11 tests across three
suites.

Workflow half NOT done (needs a workflows-capable lane): bind
`steps.alert-health.outputs.failure_count` / `.total` into the
canary record step's env after the `ALERT_HEALTH:` line. The
runbook spec 16 step-update carries it; the drift suite pins the
flip (`MAGNITUDE_BINDING_LANDED` -> `true`, banner dropped, same
change). PR uses Refs #4421 (the folded carrier), not Closes
(CONTRIBUTING's split-PR rule).

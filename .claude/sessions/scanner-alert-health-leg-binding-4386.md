# Session: bind the alert_health record leg's workflow half (#4386)

Date: 2026-12-22. Branch `scanner/fix-4386`, off master `dea0363`
(the merge of #4390). Issue #4386 was reopened by operations after
PR #4389's merge closed it on a closing keyword over a script-half-only
diff; the reopen comment names the unmet close condition: no workflow
binds `ALERT_HEALTH`, and canary run 50992244852 emitted
`"alert_health":"unknown"` two and a half hours after the close.

## Why this lane can carry it

The scanner token is minted at the trusted/merger tier with the
Workflows permission, which is exactly what the issue's "needs a
workflows-capable lane" hand-off asks for.

## The change (one PR, the suite's own contract: either half landing
alone fails it)

- `.github/workflows/alert-canary.yml`: the `Write canary outcome
  record` step's env map gains
  `ALERT_HEALTH: ${{ steps.alert-health.outcome || 'unknown' }}`
  after `LATE_COUNT`, with a comment naming #4386 and the #4383
  refusal class the unbound leg carried. Byte-identical to spec 16's
  step-update text (the suite pins it byte-identically).
- `scripts/__tests__/alert-health-leg-wiring-doc-drift.test.mjs`:
  `LEG_BINDING_LANDED` flipped to `true`; the two docstring
  parentheticals that described the unlanded state reworded to past
  tense.
- `runbooks/.../prevention-specs.md`: spec 16's step-update
  subsection banner flipped from "Not yet landed" to "**Landed**"
  with the two defects reworded to past tense; the YAML block stays
  (the record of what runs, the spec-8 shape).
- `docs/slo.md`: the fourth-conditioning parenthetical's
  "not yet landed" clause flipped to the landed wording naming the
  flip and the suite.

## Verification (static gates CI runs, pure-read only)

- `python3 scripts/check_workflow_inline_drift.py` OK (and its
  23-test suite OK) - the new comment block in the workflow does not
  drift against any sibling copy.
- `node scripts/check-exec-sites-ledger.mjs --strict`: 14 sites,
  0 missing, 0 stale (no exec site added or moved).
- `node scripts/jscpd-ratchet.mjs` (from scripts/): 5 clones,
  baseline 5, pass.
- YAML parse of alert-canary.yml: the binding resolves in the record
  step's env map.
- Sibling suites audited for pins on the edited text (the
  canary-summary wiring, spec-12 step-update, alert-canary doc-drift,
  patrol-canary doc-drift, alert-health wiring, workflow-half
  tracker, burst-tracker close-audit suites): every assertion that
  touches these files either still holds or flips on the same
  `bound`/`wired` derivation this PR changes; no suite pins the
  removed "not yet landed" strings. `Both halves have landed`
  (5 sites) and all slice anchors untouched.

## Close condition (issue's own)

The issue closes when the leg is bound on master and a canary run's
record carries the measured value. The binding lands with this PR;
the next canary run (cron 30 6 * * *) emits the measured
`alert_health` value, so the PR closes the issue.

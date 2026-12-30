# Session: the #4123 staleness ceiling's third firing - re-baseline 96/96/94/91

Date: 2026-12-30 (~20:00-21:00Z). Branch
`quality/rebaseline-coverage-thresholds-4539`, issue #4539. Session
note for THIS PR only, per the shared-notes-avoidance rule.

## The finding

Audit rotation picked console-kb as least-recently-covered (quality
beads there dated 2026-12-29, the oldest of the six repos at session
start). Focus area 4 from the clock (lint and dead code / exclusions),
executed as a coverage-evidence pass: cloned master 26d8f271,
`npm ci`, `npm run test:coverage` (full v8 json-summary + lcov), then
read the per-file floors gate (`CLI_ENTRY_FLOORS`) and the #4123
ceiling ratchet against the measured totals.

The aggregate numbers, not a per-file gap, were the finding: measured
97.04 S / 92.11 B / 95.75 F / 97.91 L against thresholds 94/89/94/95,
slack 3.04/3.11/1.75/2.91 on statements/branches/functions/lines.
`staleThresholdMetrics` returns lines+statements+branches past the
2-point tolerance. Confirmed against the live CI record (master run
52789045175, job 163397189358): the `scripts-test-summary` line
carries `coverage_stale_enforced:false` with the same three-metric
slack - the warning has fired on every green run since the 2026-12-22
re-baseline (71a094fb / PR #4401), with 48 test commits under
scripts/__tests__/ in between. The runbook's own cause-B section
prescribes the action: "A `ratchet stale` marker means the bump, not a
code fix."

Per-file work dismissed: the floor table's 37 entries are each at
measured-minus-2 with documented provenance; the two 0/0-measurement
files (scanner.mjs, sources/llm-synthesizer.mjs) are documented
re-export shims; generate-cncf-outreach-issues.mjs at 85.71% sits
above its 83.71 floor. The one sub-floor branch candidate I found
(score-and-merge-mission-prs.mjs line 59, the `err.stdout` fallback
when `gh pr checks` exits non-zero) is covered by contract through
`requiredChecksPassed`'s not-json arm and does not breach its 91.1
floor - not a finding.

## The threshold arithmetic (the part worth recording)

The 2026-12-22 precedent left slacks 1.46/1.82/1.01/1.34 - all
strictly under 2. The naive `floor(measured - 2)` I first computed
(lines 95, statements 95, branches 90) leaves slack 2.90/2.01/2.05,
which `staleThresholdMetrics` (strict `> 2`) STILL names as stale:
2.01 > 2. The correct discipline is `ceil(measured - 2)`, the
smallest integer threshold whose slack is strictly within tolerance.
Final: lines 96, statements 96, functions 94 (unchanged - 95.75 - 2
floors below the current 94, and the ratchet never moves down),
branches 91. Verified both against the CI record (97.9/97.01/95.75/
92.05) and the local measurement (97.91/97.04/95.75/92.11): no metric
stale, no metric below floor.

## Companion edits moved together

Every site that pins or quotes the thresholds, per PR #4401's
precedent: vitest.config.mjs (thresholds + baseline comment with new
provenance), coverage-thresholds-floor.test.mjs (pins 96/96/94/91),
coverage-thresholds-ceiling.test.mjs (MEASURED_2026_12_30 constant
replacing 12-22 in the live-pairing tests; the 12-22 values stay as
the prior-firing fixture; a new red-first test pins that the
12-30 measurements against the pre-bump floors reproduce exactly the
lines+statements+branches list the record carried),
ci-test-summary-coverage-record.test.mjs (readCoverageThresholds
exact pin), ci-test-summary-main.test.mjs (green-run fixture 96/95/
95/91 -> 98/97/96/92: the old fixture's statements 95 sat below the
new 96 floor), and the runbook's three cause-B quotes (89% -> 91%,
the doc-drift test pairs them to the config's branches threshold
dynamically).

## Verification

- Red-first: 7 tests fail with the old config (floor pin, ceiling
  contract x5, exact-equality pin), pass with the bump
- Full battery `GITHUB_ACTIONS=true node ci-test-summary.mjs`:
  4251/4251 passed, exit 0, measured 97.04/92.11/95.75/97.91, and the
  record carries NO coverage_stale field - the warning is cleared
- jscpd ratchet 5 = baseline (pass), exec-site ledger 14/0/0 (pass)
- The one-test delta (4250 -> 4251) is the new red-first ceiling case

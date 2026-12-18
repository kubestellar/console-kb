# Session: console-kb #4336 - spec 19 summary-job placement correction

Date: 2026-12-18 (~20:10-20:35Z). Branch
`telemetry/spec19-summary-job-placement-4335`, issue #4336
(filed this session, 20:12Z), PR on the same branch.

## Repo rotation

console-kb was telemetry's least-recently-covered repo (last
telemetry merge there #4323 Dec 18 12:28Z - script half only - while
docs #8082 Dec 18, mcp #1725 Dec 18, tap #1118-family Dec 18,
marketplace Dec 18, console #26063-26072 Dec 18 all landed later;
kb's five workflow halves sat parked). The actionable queue held no
unclaimed telemetry-shaped work in any other repo (tap #1124 and
docs #8087 claimed by other lanes; console's open items are
auto-qa/outreach/strategist lanes). Fresh clone at /tmp/kb-telemetry
(HEAD cb6d6b6a, = master @ #4334).

## The finding (#4336)

Spec 19 (landed with my own #4323) prescribed the parked
alert-issue-summary workflow half as a step INSIDE the gated
`open-issue` job. A step-level `if: always()` cannot override a
job-level `if:` gate, so the record would land only on firing runs.
The homebrew-tap sibling landed that exact shape for the same
workflow family and measured the failure (#1124: 53 post-merge
dispatch runs, 100% skipped, 22-byte empty log zips). Console-kb's
own dispatch workflow: 5499 lifetime runs, 59 success, 0 failure,
newest 100 100% skipped, `open-issue` job concluded `skipped` on
each, log archive = 22-byte empty zip (verified live on runs
50372972332/50372969857), last firing run 49734672045 (Dec 16).
Script half needs no change: `ALERT_ISSUE_JOB_STATUS=skipped` ->
status skip / action unknown / info / exit 0, and the coherence
guard refuses skip+action (verified by hand).

## What shipped (script/spec/doc/test half; no workflow files)

1. Spec 19 rewritten to the corrected form (spec 16's corrected-form
   banner shape): the three-part wiring = the two write-ahead
   filing outputs (unchanged), the job-level `outputs:` lift (a
   sibling job cannot read another job's step outputs), and a
   `summary:` job with `needs: open-issue` + `if: always()` reading
   `needs.open-issue.result` - never `job.status` (inside the
   summary job that reads success on every healthy run, the
   crossed-binding class). Precedents named: this repo's own landed
   scorecard.yml/stale.yml summary jobs (spec 17), tap #1124.
   Operational notes extended: no `npm ci` needed (import chain is
   node-builtin-only), needs+always reaches the ~99% skipped class,
   the skip polarity unchanged, emit-before-exit unchanged.
2. docs/slo.md eleventh-gap entry: hand-off wording names the
   summary JOB + output-lift + needs binding, cites #4336 and the
   tap #1124 class; lifetime count refreshed 5351 -> 5499.
3. Wiring doc-drift suite (8 -> 11 tests): the spec assertion flips
   from `job.status` to `needs.open-issue.result`; NEW placement
   pin - the spec must NEVER carry `ALERT_ISSUE_JOB_STATUS: ${
   { job.status }}` and must carry the summary-job block (needs,
   always, needs-read binding, output lift, the #4336 banner); NEW
   unwired-state grep arm (no invocation anywhere while unwired);
   NEW wired-state placement arm - the invocation must sit in a
   `  summary:` job (structurally: file split at the summary key,
   invocation only in the tail, never in the open-issue block),
   with failure messages naming the #1124 class and spec 19.
4. Behavior suite +1 arm (43 -> 44): the needs-result skip arm -
   `skipped` with unbound action emits skip/unknown/info exit 0,
   and the coherence guard still refuses skipped+comment. Documents
   the summary-job contract against the unchanged script.

## Red-first verification

- Placement pins vs pristine master spec/slo (harness, not
  committed): 5/5 FAIL on master, 5/5 pass on the corrected tree.
- Wired-state placement arm vs simulated landings (harness): accepts
  the summary-job shape, rejects the gated-job step shape (fails at
  the missing-summary-job assert with a message naming #4336/#1124).
- Behavior arm: pins unchanged script behavior (the arm documents
  the summary-job contract; the script half needed no change).
- Full battery on the branch: vitest 254 files / 3758 passed + 1
  expected fail (alert-issue-summary 43 -> 44,
  alert-issue-summary-wiring-doc-drift 8 -> 11); jscpd 5 = baseline
  5; exec-sites ledger 14/0/0; cli-entry-coverage-floor and
  coverage-threshold gates green; doc-cited-paths + spec12 +
  workflow-half-tracker drift suites green.

## Hand-off

The workflow half (3 edits to scheduled-workflow-failure-issue.yml)
stays parked on the issue for a workflows-capable lane: this lane's
token cannot push `.github/workflows/**`. Spec 19 as corrected is
the mechanical spec; the drift suite flips SUMMARY_STEP_INVOKE and
the slo.md not-yet wording in the same change that lands it.

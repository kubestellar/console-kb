# `marketplace-quality.yml` / `marketplace-auto-qa.yml` CI-Observability Summary Gap

**Repository:** `kubestellar/console-marketplace`
**Applies to:** `.github/workflows/marketplace-quality.yml`,
`.github/workflows/marketplace-auto-qa.yml`,
`scripts/validate_marketplace.py` (the CLI shim),
`scripts/validate_marketplace_lib/results.py` (the record's builder)

---

## Scope Note

This runbook covers the same gap class as
[`card-test-coverage-ci-summary-gap.md`](./card-test-coverage-ci-summary-gap.md)
(SLO 27, the inverted shape: a record that predates its documentation) - but
for the repository's **first** summary record: `MARKETPLACE_QUALITY_SUMMARY`
landed with [PR #612](https://github.com/kubestellar/console-marketplace/pull/612)
(2026-09-08, closing issue #611; the stderr leg for `--json` mode followed
with [PR #595](https://github.com/kubestellar/console-marketplace/pull/595),
2026-09-11), two days after `CARD_TEST_COVERAGE_SUMMARY` (PR #600). Every
later record in the family cites it as its pattern: the auto-qa runbook's
"same CI-observability contract every other workflow in this repo already
has" enumeration names it first, and #1419's own status note says "this
repo's second summary record after `MARKETPLACE_QUALITY_SUMMARY`" - without
either surface asking where the FIRST record's row was. Until this runbook,
SLO row 28 and the README row landed (issue
[#1425](https://github.com/kubestellar/console-marketplace/issues/1425),
2026-12-17), **no documentation surface named the record as its own row**:
no runbook, no SLO row, no README Operational Runbooks row, no drift pin,
while every sibling record (SLOs 7, 8, 9, 15, 16, 17, 24, 25, 27) was
indexed on at least the SLO table and the README table with a drift suite
holding it there. The #1376 filing's own peer table listed this record first
("pre-#1110") without noticing it had no docs.

What this record observes that its siblings do not: it is the only record
that reports whether the **validator itself** completed a run, not what the
run found. `AUTO_QA_SUMMARY` (SLO 16) reports counts from the scan-results
JSON, and its `overall_status` leg is derived from those counts; a scan step
that crashed before producing results emits neither. This record's
`exit_code`, `pass_count` and `mode` legs distinguish a clean run from a
degraded one and name the mode the invocation actually used (`static`,
`cross-repo`, `pr` or `full`) - the auto-qa runbook's "a missing line on a green
run is itself a signal" rule applies to it the same way it applies to
`AUTO_QA_SUMMARY`.

## Current Status

> **Landed 2026-09-08** ([PR #612](https://github.com/kubestellar/console-marketplace/pull/612),
> closing issue #611): `scripts/validate_marketplace_lib/results.py`'s
> `Results.summary_line()` builds the record and the CLI prints it once per
> run (issue #1132 pinned the single-record contract when
> `print_summary()` briefly carried a second, mode-less copy). Verified
> live on run
> [49930965864](https://github.com/kubestellar/console-marketplace/actions/runs/49930965864)
> (2026-12-16T23:23Z): the `static-validation` job's `Run static checks`
> step log carries `MARKETPLACE_QUALITY_SUMMARY: {"error_count": 0, ...,
> "mode": "static", "pass_count": 102, ...}` on stdout, and the
> `card-quality-gate` job's step log carries the `mode: cross-repo` line
> (the job's invocation moved to `--mode pr` with the #1510 PR-gate
> adoption, so runs after that change record `mode: pr`).
> The documentation half - this runbook, SLO row 28, the README
> Operational Runbooks row and the
> [`tests/marketplace-quality-summary-drift.test.mjs`](../tests/marketplace-quality-summary-drift.test.mjs)
> drift suite - landed 2026-12-17 with issue
> [#1425](https://github.com/kubestellar/console-marketplace/issues/1425),
> four months after the record itself.

> **The nightly path's stderr leg is surfaced (the workflow half landed
> 2026-12-23, issue
> [#1496](https://github.com/kubestellar/console-marketplace/issues/1496)).**
> The nightly scan (SLO 1's entire detection mechanism) runs the CLI as
> `--json > /tmp/scan-results.json 2>/tmp/scan-log.txt`, and since PR #595
> the `--json` mode prints the record to **stderr** - so the record lands
> in `/tmp/scan-log.txt`. Until issue #1496 landed, that file was one the
> workflow never echoed, uploaded or named anywhere: verified live on run
> [49990474998](https://github.com/kubestellar/console-marketplace/actions/runs/49990474998)
> (2026-12-17T06:16Z): **zero** `MARKETPLACE_QUALITY_SUMMARY` matches in
> the job log while the same job's `AUTO_QA_SUMMARY:` line was present.
> The scan step now echoes `/tmp/scan-log.txt` after the
> `auto_qa_report.py` call (the runbook's chosen shape: keep `--json` so
> stdout stays clean JSON, surface the stderr leg), so a nightly run's
> log again carries the validator's own completion evidence; see the
> [Nightly path](#the-nightly-path-the-stderr-leg-landed-workflow-half)
> section. The `AUTO_QA_SUMMARY` record remains the findings-derived
> verdict beside it.

## When to Use This Runbook

- You want a past quality-gate run's verdict (how many checks passed, how
  many errors/warnings, which mode ran) without opening the free-text
  `ERROR`/`WARN`/`OK` step log: grep the record line.
- You are auditing PR-time validation history - which PRs' check runs
  actually completed the validator, and in which mode - and need a
  machine-readable answer per run.
- You are triaging a nightly Auto-QA run and need the validator's own
  completion evidence: read the [Nightly path](#the-nightly-path-the-stderr-leg-landed-workflow-half)
  section first - the record reaches the nightly run's log via the
  echoed scan log.
- You are changing `validate_marketplace.py`'s output contract and need to
  know which surfaces pin it (the CLI's both-modes single-record tests and
  this runbook's drift suite).

## What the record contains

A single-line `MARKETPLACE_QUALITY_SUMMARY: {...}` JSON record with fixed
keys only (built by `Results._counts()` plus the `mode` key the CLI adds;
`tests/test_validate_marketplace_core.py`'s
`test_summary_line_emits_grep_friendly_json_record_with_mode` pins the exact
key set and values):

| Key | Meaning |
|---|---|
| `mode` | The invocation's mode: `static`, `cross-repo`, `pr` or `full` (added by the CLI's `summary_line()` call, not by `Results`; issue #1132; `pr` added by the #1510 PR-gate adoption) |
| `error_count` | Checks that errored (each entry in `Results.errors`) |
| `warning_count` | Checks that warned |
| `info_count` | Informational notes recorded during the run |
| `pass_count` | Checks that passed |
| `total_duration_seconds` | Sum of the run's section timings |
| `exit_code` | The aggregated verdict enum: `1` any errors, `2` warnings only, `0` clean |

Counts are bounded by the check set (never per-finding free text), so the
line stays constant-size regardless of registry size or failure volume. No
per-finding data, no exporter, no external data flow: stdout or stderr only.

Polarity rules the record carries (the convention every sibling record in
this repo encodes - an absent measurement must never read as a clean
window):

- Exactly one record per run, in both output modes: human mode prints it
  to stdout after the free-text summary; `--json` mode prints it to
  stderr so stdout stays clean JSON (issue #1132's single-record ruling;
  `test_print_summary_emits_no_json_record`,
  `test_static_mode_stdout_has_exactly_one_record_with_mode` and
  `test_json_mode_record_goes_to_stderr_only` pin both legs).
- A green run with a missing record line is itself a signal: the CLI
  crashed before the output stage. On the PR-gated path the step reddens
  in that case, so a green run without the line means the workflow
  stopped calling the validator - the drift suite's workflow-invocation
  arms fail first.
- `exit_code` is the only verdict leg: `0` means every check passed, and a
  clean-looking `0` with a `pass_count` of `0` would itself be suspicious
  (the static mode alone records 100+ passing checks; the drift suite
  does not pin the count because it grows with the check set, but a run
  reporting near-zero passes is a validator that did not finish).

## Where the record lands, per path

| Path | Invocation | Record lands | Grep-able in run log |
|---|---|---|---|
| `marketplace-quality.yml` `static-validation` job | no `--json` | stdout of the `Run static checks` step | yes (`mode: static`) |
| `marketplace-quality.yml` `card-quality-gate` job | no `--json` | stdout of the `Run cross-repo quality checks` step | yes (`mode: pr` since the #1510 adoption; `mode: cross-repo` before it) |
| `marketplace-auto-qa.yml` nightly scan | `--json ... 2>/tmp/scan-log.txt`, then `cat /tmp/scan-log.txt` (issue #1496) | **stderr, echoed into the step log after the report call** | **yes** (the scan step's echoed log) |
| By hand | no `--json` | stdout | n/a |

Read it from a past PR-gated run's log:

```bash
gh run view RUN_ID --repo kubestellar/console-marketplace --log | grep 'MARKETPLACE_QUALITY_SUMMARY:'
```

Re-derive it by hand from any checkout (the record prints to stdout in
human mode, stderr in `--json` mode):

```bash
python3 scripts/validate_marketplace.py --mode static
python3 scripts/validate_marketplace.py --mode cross-repo --console-path <path-to-console>
python3 scripts/validate_marketplace.py --mode pr --console-path <path-to-console>   # the PR-gate invocation, #1510
```

## The nightly path: the stderr leg (landed workflow half)

The one-line change that surfaces the record on the nightly path is in
`.github/workflows/marketplace-auto-qa.yml`'s `Run full quality scan` step;
it landed 2026-12-23 (issue
[#1496](https://github.com/kubestellar/console-marketplace/issues/1496)),
verbatim in the shape this section specced while it was parked for a
workflows-permission lane: after the
`auto_qa_report.py` call, echo the log file so the record (and the
validator's progress logs) reach the step log:

```yaml
          python3 scripts/auto_qa_report.py /tmp/scan-results.json /tmp

          # Surface the validator's own stderr (its progress logs and the
          # MARKETPLACE_QUALITY_SUMMARY record) that the --json redirect
          # above sent into /tmp/scan-log.txt; without this the nightly
          # run's log carries no validator-completion evidence.
          echo "--- validator stderr (scan-log.txt) ---"
          cat /tmp/scan-log.txt
```

Applying that step makes every run of the nightly scan emit the record into
the job log, closing the hole this runbook's Current Status paragraph
described while the change was parked. It has landed (issue #1496), and the
drift suite's nightly-path arm holds this runbook to whichever state the
workflow is in (the `--json` invocation stays, so the arm keys on the echo
of the scan log).

## Applying the Fix (documentation half - landed)

The record, its builder, its unit tests and both workflow invocations
predate this runbook (the record since PR #612, the stderr leg since
#595, the `TestSingleSummaryRecordPerRun` class since #1132). What this
gap's fix carried - the documentation-and-pin half, issue #1425 - was:

- this runbook (the `card-test-coverage-ci-summary-gap.md` shape, plus the
  nightly-path section its siblings never needed);
- SLO row 28 in `runbooks/SLO.md` (the SLO 27 form);
- one row in the README's Operational Runbooks table plus its
  Repository Structure tree line;
- the drift suite `tests/marketplace-quality-summary-drift.test.mjs`
  holding all four surfaces together in both directions;
- the record's name annotated in
  `runbooks/auto-qa-pipeline-failure.md`'s What-the-record-contains
  enumeration ("indexed as SLO 28"), whose "every other workflow in this
  repo already has" completeness claim had cited the record without
  noting it was the family's unindexed member.

No workflow file changes. If `marketplace-quality.yml` ever stops invoking
`scripts/validate_marketplace.py`, the drift suite's workflow arms fail
while this runbook says the record is wired - restore the invocation or
flip this Current Status back in the same change.

## Verification

- Local run against a checkout: `python3 scripts/validate_marketplace.py
  --mode static` prints the free-text summary followed by the
  `MARKETPLACE_QUALITY_SUMMARY:` record on stdout; adding `--json` moves
  the record to stderr with stdout remaining clean JSON.
- Live runs: every run of `marketplace-quality.yml` since 2026-09-08
  carries the line in both job step logs (newest verified at this
  runbook's filing: run
  [49930965864](https://github.com/kubestellar/console-marketplace/actions/runs/49930965864),
  2026-12-16T23:23Z, both jobs); every run of `marketplace-auto-qa.yml`
  from 2026-09-11 until issue #1496 landed 2026-12-23 did NOT (the
  pre-landing evidence:
  [49990474998](https://github.com/kubestellar/console-marketplace/actions/runs/49990474998),
  2026-12-17T06:16Z, zero matches, the then-parked nightly-path hole);
  since the #1496 landing the nightly scan echoes the scan log and the
  record is greppable there.
- Unit tests: `tests/test_validate_marketplace_core.py` (75 tests) and
  `tests/test_validate_marketplace_main.py` (14 tests) - 89 tests total,
  both files carrying tests in unittest-style classes, part of the repo's
  `--fail-under=100` gate; the record's own shape is asserted by
  `test_summary_line_emits_grep_friendly_json_record_with_mode` (key set
  and values) and `test_print_summary_emits_no_json_record` (the
  single-record contract's print_summary half), and the both-modes arms
  by `TestSingleSummaryRecordPerRun`'s
  `test_static_mode_stdout_has_exactly_one_record_with_mode` and
  `test_json_mode_record_goes_to_stderr_only`.
- Drift pins: `tests/marketplace-quality-summary-drift.test.mjs` holds the
  script, this runbook, SLO row 28, the README row, the two workflow
  invocations and the auto-qa enumeration together in both directions.

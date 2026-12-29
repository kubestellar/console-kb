# `console-render-smoke.yml` CI-Observability Summary Gap

**Repository:** `kubestellar/console-marketplace`
**Applies to:** `.github/workflows/console-render-smoke.yml`, `scripts/render_smoke_summary.py`

---

## Scope Note

This runbook covers the same gap class as
[`fuzz-yml-ci-summary-gap.md`](./fuzz-yml-ci-summary-gap.md) (SLI/SLO 7) and
[`validate-json-ci-summary-gap.md`](./validate-json-ci-summary-gap.md) (SLI/SLO 8),
applied to the render-smoke workflow: `console-render-smoke.yml`'s "Run render
smoke-test" step prints Playwright's free-text output and a final
`39 passed (1.3m)`-style line, but no step writes to `$GITHUB_STEP_SUMMARY` and there
is no single-line, bounded, machine-readable record of what the run exercised. The
Playwright report artifact uploads only `if: failure()`, so a green run (the common
case — all 39 sample entries have passed on every run since the sample grew to its
current size) leaves no artifact at all: which sample entries rendered, how much of
`registry.json` the sample covers, and the pass/fail verdict each have to be read out
of the raw step log by hand. Confirmed on today's scheduled run
[47294791324](https://github.com/kubestellar/console-marketplace/actions/runs/47294791324)
(daily 08:00 UTC leg, 39 passed): zero artifacts, empty Summary tab.

This matters more than the sibling gaps in one respect: `console-render-smoke.yml` is
the **only** automated check that a `registry.json` entry actually renders in Console
(see the [daily-cross-repo-checks
section](./scheduled-scan-alert-gap/incident-class.md#daily-cross-repo-checks-console-render-smoke-and-console-registry-drift)
and SLO 13), and its sample is data-driven (`e2e/console-render-smoke/smoke-sample.json`),
so "what did the last run actually cover" is a live question whenever someone adds or
removes sample ids. The sibling gaps (#597, #621, #636, #1089) are all closed; this
was the last workflow in the repo with neither a summary record nor a summary-capable
script behind it.

## Current Status

> **Landed 2026-12-05** (workflow wiring pushed by a workflows-permission lane).
> [`scripts/render_smoke_summary.py`](../scripts/render_smoke_summary.py) computes the
> record (see below), is unit-tested in
> [`tests/test_render_smoke_summary.py`](../tests/test_render_smoke_summary.py), and is
> now called by `console-render-smoke.yml`'s "Render smoke observability summary"
> step (`if: always()`, after "Run render smoke-test"), so every run — green or red —
> writes the summary table and the `RENDER_SMOKE_SUMMARY:` record line. The exact
> step text applied is preserved under "Applying the Fix" below. The script can still
> be run by hand:
>
> ```bash
> python3 scripts/render_smoke_summary.py \
>   --results-json console-pinned/web/test-results/results.json
> ```

## When to Use This Runbook

- You want to know what the last render-smoke run actually covered (sample size per
  type, share of `registry.json` entries exercised) without opening the raw step log.
- You are watching the sample grow over time and want the registry-coverage number
  (`registry_coverage_pct`) the sample currently buys, to decide whether to add ids.
- You are a maintainer reviewing the landed step below and want the exact text as
  it was applied.

## What the record contains

A single-line `RENDER_SMOKE_SUMMARY: {...}` JSON record with fixed keys only:

| Key | Meaning |
|---|---|
| `sample_dashboards` / `sample_card_presets` / `sample_themes` | Counts from the committed `e2e/console-render-smoke/smoke-sample.json`, per type |
| `sample_total` | Sum of the three (the number of Playwright tests a run generates) |
| `registry_entries_total` | Entries in `registry.json` (`items` + `presets`) |
| `registry_coverage_pct` | `sample_total / registry_entries_total`, one decimal |
| `tests_passed` / `tests_failed` / `tests_flaky` / `tests_skipped` | Playwright counts, folded from the JSON report console's own CI reporter config writes (`console-pinned/web/test-results/results.json`) when present; all zero and `test_status` from `--test-status` when not. `tests_flaky` is a first-attempt failure the CI retry erased (Playwright's `retries: 1`), so the run stays green: a non-zero value is normal single-run noise, but a STREAK of non-zero values is the [masked-flaky class](./scheduled-scan-alert-gap/detector-classes.md#a-green-run-whose-first-attempt-failure-the-retry-erased-masked-flaky-class) with its own detector (`scripts/startup_failure_patrol.sh flaky-render-smoke-count`, issue #1555) - the recorded instance ran 26 consecutive green runs each `tests_flaky: 1` |
| `test_status` | `pass` / `fail` / `unknown` |
| `overall_status` | `fail` when any sample id fails to resolve against `registry.json` or the run failed; else `pass` |

Counts are bounded by the committed sample file and Playwright's fixed outcome set —
never by unbounded input. No per-test names, no exporter, no external data flow:
stdout / `$GITHUB_STEP_SUMMARY` only.

## Applying the Fix (workflow wiring — applied 2026-12-05)

Add one step to the `render-smoke` job in `.github/workflows/console-render-smoke.yml`,
after "Run render smoke-test" and before the failure-only steps (order keeps the
record next to the results it describes; `if: always()` so a red run still gets it).
This edit needed the `workflows` permission and was applied by a
workflows-permission lane on 2026-12-05; the text below is the step as it landed:

```yaml
      - name: Render smoke observability summary
        if: always()
        working-directory: console-pinned/web
        run: |
          python3 "$MARKETPLACE_ROOT/scripts/render_smoke_summary.py" \
            --repo-root "$MARKETPLACE_ROOT" \
            --results-json test-results/results.json \
            --test-status "${{ steps.smoke.outcome == 'success' && 'pass' || 'fail' }}"
        env:
          MARKETPLACE_ROOT: ${{ github.workspace }}
```

This needs `id: smoke` on the existing "Run render smoke-test" step (so its outcome
can feed `--test-status` when the JSON report was not written, e.g. on a build
failure), and `actions/setup-python` before it (the job otherwise installs only
Node). All three landed together. The script exits non-zero exactly when the run
failed or a sample id does not resolve, so a red run keeps failing the job while a
green run adds the record with no behavior change.

## Verification

- Local run against `main`: `sample_total` 39 (3 dashboards, 34 card-presets, 2
  themes) matches the `Running 39 tests` line of run 47294791324; `registry_entries_total`
  77, `registry_coverage_pct` 50.6.
- Playwright-report fixtures shaped like the real `results.json` (nested suites,
  per-test retry arrays): clean pass → `tests_passed`, failed-then-passed →
  `tests_flaky`, final failure → `tests_failed` + exit 1, unrecognized status →
  counted as neither.
- Unit tests: `tests/test_render_smoke_summary.py` (37 tests), part of the repo's
  `--fail-under=100` coverage gate.

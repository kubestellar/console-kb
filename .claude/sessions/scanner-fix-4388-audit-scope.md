# Session: freshness audit covers fixes/platform-install (#4388)

Date: 2026-12-22. Branch `scanner/fix-4388`, off master 5ce92a9.
Claimed issue #4388 (architect-filed coverage gap: the weekly Mission
Freshness Audit's invocation scope covered only `fixes/cncf-install`,
leaving the catalog's second install-mission directory,
`fixes/platform-install` (65 missions, 6 broken pins), outside every
freshness detector).

## The change (both halves in one PR; token tier carries workflows)

- `scripts/mission-freshness-audit.mjs`: `--fixes-dir` is now
  repeatable and comma-separated (`argValues` helper, dedup,
  first-seen order); `DEFAULT_FIXES_DIRS` =
  `[fixes/cncf-install, fixes/platform-install]` is exported; new
  `auditCatalogs(fixesDirs, ...)` merges directories into ONE report
  (summed counts, `fixesDirs` scope record, first-run clock/auth);
  every result row now carries `dir` (the two install dirs share
  filename collisions: README.md and install-openeverest.json);
  `renderTierBody` renders an "Audited directories" line and
  dir-qualifies mission cells (old reports without `dir` render
  exactly as before); the summary event carries `fixesDirs`
  (comma-joined).
- `.github/workflows/mission-freshness-audit.yml`: the audit step
  passes `--fixes-dir fixes/cncf-install,fixes/platform-install`; the
  header comment records the widening.
- `scripts/render-ci-step-summary.mjs`: the freshness event's fields
  gain `fixesDirs` ("Fixes dirs"); the legacy `fixesDir` read stays as
  a "Fixes dir (legacy)" row so old artifacts re-render without
  losing the scope record.
- Runbook spec 6 gained a "Scope widening applied" paragraph; the
  Scope-table row in scope-and-incident-classes.md names both
  directories; docs/slo.md's freshness paragraph records the widening
  with the new drift suite citation.
- New `scripts/__tests__/mission-freshness-audit-scope-drift.test.mjs`
  (the slo-prose-refresh-wiring-doc-drift shape): pins the default set
  and the live invocation's coverage of both directories.

## Verification

All freshness suites, renderer suites, slo drift suites, catalog
invariants, python gates (inline-drift behavior suite, gate itself),
exec-sites ledger, label allowlist and jscpd ratchet run green on the
head (vitest via a symlinked node_modules from the main checkout,
removed before commit). One full-suite run hit the documented
loaded-runner flake in burst-tracker-close-audit (36s vs the 30s
timeout the test's own comment records; passes alone on both this
tree and pristine master).

Existing pins that did NOT need touching: spec6-yaml-drift (title and
dedup lines untouched), title-tier-set (tier set unchanged),
tier-body-doc-drift (paragraph anchors intact, no not-yet wording
introduced), spec-home-drift (spec 6 keeps its Landed banner),
workflow-half-tracker (tier-body still wired).

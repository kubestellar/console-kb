# Session: ops/searchstate-runbook-gap2-closed-4538 (issue #4538)

- Finding: runbooks/incident-response-search-state-corruption.md's Prevention section
  listed "An if: failure() alert on the collect job" as an OPEN gap while
  scheduled-workflow-failure-issue.yml's workflow_run watch list has carried
  "Generate CNCF Missions" since #3728 (2026-10-08) - a collect job error fails the
  run and the watcher's scheduled-failure arm files the tracker. The Prevention
  rewrite (2026-12-11) postdates the watch-list addition and kept the gap.
- Scope refinement found while verifying: the genuinely uncovered collect failure
  mode is the push-retry exhaustion path (loop ends exit 0, run green, no alert) -
  prevention spec 3, needs a workflows-capable lane. The fix points at it instead of
  implying the whole collect surface is covered.
- Fix: Prevention flip + new scripts/__tests__/search-state-collect-alert-drift.test.mjs
  (5 checks, both directions, plus the PUSHED-guard retirement arm). Red-first: 3 of
  5 fail on the pristine runbook. Full vitest battery 286 files green; jscpd at
  baseline; sibling runbook pins stay green.
- Landing note: same filed-for-help marker mistake as the mcp session (marker embedded
  in the issue body at create time). Branch 75f6e404 pushed; diff documented in the
  issue comment. LESSON recorded in the mcp session note applies here identically.

# Session: cncf-install-gen.yml prose refresh landing (the #4347 folded finding's workflow half, #4363's class)

Date: 2026-12-21 (~16:20Z). Branch
`scanner/cncf-install-gen-prose-refresh-4363`, tracked from #4363's
reopen path: both halves of its decided fix direction are on master
(#4366 script half, #4369 workflow half for the first two workflows),
verified live (prose 1,713 = index 1,713, `slo-prose-refresh.mjs`
reports `current`). The remaining implementable work in the family is
the #4347 folded finding's workflow half: `cncf-install-gen.yml` is
the third index-committing workflow and carried no refresh invocation
(#4377 landed the pushable half and recorded the unwired state).

## What landed (one-change flip, all four halves together)

- `.github/workflows/cncf-install-gen.yml`: the auto-review job's
  Create PR step gains `node scripts/slo-prose-refresh.mjs` after
  `git checkout -b`, before staging, and the staging widens to
  `git add fixes/cncf-install/ fixes/index.json docs/slo.md` - the
  exact two-line shape the folded finding's spec names.
- `scripts/__tests__/slo-prose-refresh-wiring-doc-drift.test.mjs`:
  `CNCF_INSTALL_GEN_REFRESH_INVOKE` flipped to `true`, doc block in
  the landed voice.
- `docs/slo.md`: the third-workflow paragraph rewritten to the
  covered voice (the suite's wired arm requires the
  "not covered by the refresh" heading gone), and the automation
  paragraph's scope widened from "those two workflows" to all three.
- `runbooks/.../prevention-specs.md`: the spec-20 third-workflow note
  rewritten to the landed voice (wired arm requires the
  "and it carries / no slo-prose-refresh invocation" phrasing gone).

## Verification (static, pre-push; CI is the verdict)

Every wiring-suite assertion simulated against the edited tree and
passes (both constant arms, all four site-name arms, both wired
git-add arms, the spec-note arms, the loop-placement arm, both
paragraph arms). YAML parses (pyyaml); the full Create PR run block
passes `bash -n` with expressions substituted;
`check_workflow_inline_drift.py` OK; `check-exec-sites-ledger.mjs
--strict` OK (14 sites, no workflow-file sites ledgered - the ledger
covers scripts/ only). `slo-prose-refresh.mjs` on the edited tree
reports `current` (anchor count 1,713 untouched, single site). No
local test-suite runs (house rule).

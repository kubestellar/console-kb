# Session: console-kb freshness tracker title tier-set widening (spec 6's
second correction)

Date: 2026-12-19 (~20:30Z). Branch `ops/freshness-title-tier-set`, off
master 8caff1c2. The Monday 07:30 UTC first scheduled filing run was
verified end to end first (see below); the verification surfaced this
finding, which is the repo-side half of it.

## The find

The "File or comment the tier-growth issue" step builds the tracker
title from the same JSON report the body renders, but the TITLE line
names only three of the five action tiers the renderer's TIER_COLUMNS
carries (`stale-chart`, `stale-app`, `unknown`), omitting `broken` and
`behind-prerelease`. The omission is invisible while both omitted
tiers hold zero rows - `auditCatalog` builds `counts` only from the
tiers that occur, so `// 0` folds an absent tier to a zero - but the
first week either recurs, the tracker files a title that reads those
tiers as zero while its own body carries their N-row tables.

Both recurrence vectors are live:

- `broken`: a merged mission whose pinned chart version does not
  resolve against its chart index lands there. The merge-time content
  validation probes the repo URL for reachability, never the pin
  against the index (verified against mission-content-validation.mjs's
  probe loop).
- `behind-prerelease`: a mission pinned below a prerelease latest. The
  catalog carries one mission at a prerelease-latest pin today
  (install-tremor.json, v0.13.0-rc.33, currently classified `current`);
  any upstream release above it moves the row to `behind-prerelease`.

The runbook's spec-6 note claimed the opposite ("The title names
exactly the action tiers the renderer's body tables can carry") over a
three-tier parenthetical - the #4292 correction fixed the `broken=null`
half of the stale title but reproduced the spec's other omission.

## What landed (the pushable half)

- `runbooks/.../prevention-specs.md` spec 6: the YAML block's TITLE
  line widened to the five-tier form (the applying lane's target), the
  exactness sentence's tier list corrected to five, and a
  `Tier-set widening PENDING` banner recording that the live step
  still runs the three-tier line, with both recurrence vectors and the
  applying lane's instruction.
- `scripts/__tests__/mission-freshness-audit-title-tier-set-drift.test.mjs`
  (new, 5 tests): holds three homes to one set - the runbook block's
  TITLE line (must equal the renderer's TIER_COLUMNS-derived
  action-tier set now), the exactness sentence (must name the same
  set), and the live workflow line (pending branch: the banner must
  record the gap; applied branch: the banner must flip in the same
  change). Plus the `// 0` default arm and the dedup-prefix arm.
- `scripts/__tests__/mission-freshness-audit-spec6-yaml-drift.test.mjs`
  (3 tests, updated): the runbook arm now requires the WIDENED line
  and forbids the narrower corrected form in the same block; the
  applied arm accepts either the three-tier or five-tier form in the
  workflow, whichever the runbook records.

## Verification (red-first, both directions)

- New suite on pristine runbook: 2 failed (the two gap arms, naming
  exactly `broken` and `behind-prerelease`), 3 passed; with the fix
  5/5.
- Applied-direction red check: the workflow TITLE line widened in a
  scratch copy without the banner flip -> the pending-banner arm
  fails naming the required flip. Restored; 5/5 again.
- All seven freshness suites together: 81/81.
- All 20 doc-drift suites that read the edited runbook: green.
- Full battery: 257 files, 3776 passed + 1 expected fail; jscpd 5 at
  baseline 5; exec-sites 14/0/0; label gate 34 sites clean; workflow
  inline drift OK.
- The first-run path itself verified green before the finding (live
  authenticated audit re-run, tier-body render, both dedup branches
  and the dead-query guard simulated end to end with a stubbed gh).

## The workflow half (parked)

The live step's TITLE line replacement needs a workflows-capable
lane; the runbook block's widened line is the exact replacement, and
the new suite's pending arm flips the moment it lands.

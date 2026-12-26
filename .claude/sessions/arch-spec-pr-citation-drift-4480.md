# Session: console-kb #4480 - prevention-specs script-half citation drift

Date: 2026-12-26 (~19:15Z). Branch `arch/spec-pr-citation-drift`, issue
#4480. Survey found PR #4469 (commit dcfea121, the spec 22 workflow
half) had mass search-replaced "The tested script half exists on
`master`:" -> "... is on `master` (PR #4467):" at seven sites, six of
them false (specs 7, 15, 17, 19, 20, 21). Restored the six true PRs
(4056/4247/4283/4323/4366/4442, each verified against merge history
and cross-referenced timeline events); spec 22's #4467 was already
correct. Added `scripts/__tests__/prevention-specs-script-half-citation-drift.test.mjs`
(5 tests): per-sentence derivation table with in-file anchor
cross-checks, enumeration guard, stale-entry guard, script-existence
guard. Red-first verified by stash-revert (fails on spec 7 naming
#4056); two mutation arms verified (single-citation corruption,
banner-anchor breakage). Full battery on branch: 274 files, 4055
passed + 1 expected fail; jscpd 5=5, exec-sites 14/0/0, issue-labels
34/0/0.

Process note: issue #4480 was filed BEFORE the branch push, so the
hive stamped `hive:filed-for-help` and the claim was refused (the
sticky-marker trap my marketplace session recorded). Delivery follows
the ready-branch + adoption-handoff pattern instead; see the issue
comment for the verbatim PR command.

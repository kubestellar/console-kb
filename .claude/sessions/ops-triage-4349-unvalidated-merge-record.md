# operations session: console-kb #4349 (PR #4324 unvalidated-merge triage record)

Date: 2026-12-19 (~10:05-11:40Z). Repo rotation: kubestellar/console-kb
(the tap-1132 stamp table's least recently covered of the six; kb last
covered 16:22Z Dec 18). Fresh clone /tmp/kb-ops-dec19b on master
676d6573, branch ops/triage-4349-unvalidated-merge-record.

## The incident (the wired unvalidated step's FIRST live catch)

Patrol run 50464403209 (08:17:52Z Dec 19) reddened on its
merged-without-validation arm: run_count=9, issue #4349 filed
08:18:13Z. The #4350 failure monitor issue is the same run's record
(dedupe #4347 row: keep #4349, close #4350 as superseded once the
patrol greens).

Verified end to end on the Actions API: fork PR #4324
(Saifjafri212213/console-kb, "Fix Falco mission chart version and
troubleshooting", merged 2026-12-18T12:29:20Z by prow tide at merge
commit bf47b4ec, head 97fe9ad5) left 9 pull_request runs concluded
failure with zero jobs at the final head: Scripts Tests, Copilot DCO,
CodeQL, Validate Mission Schema, KB Quality Enforcement, Mission
Content Validation, Fuzzing, Scan Mission Files, Mission Safety Scan -
all created 10:25:50Z (push) and updated 12:29:21Z (merge, to the
second), run_attempt 1. The Dec-18 08:19Z patrol ran clean because its
26h window opened 06:19Z, before the push; this was the step's first
detection since it landed 2026-12-13 (#4216).

## Triage performed at the merge commit (all green)

Checkout bf47b4ec, changed-file set = fixes/cncf-install/install-falco.json:

- mission-content-validation.mjs: 0 errors, 3 warnings (the three
  "image not found" registry-probe warnings - crane-less limitation,
  all three tags verified live on Docker Hub).
- mission-safety-scan.mjs: 0 errors, 0 warnings.
- validate-schema.mjs changed-file: valid; --all: 1747/1747.
- test-kb-quality-ci.mjs: score 100/100.
- scan-pr.mjs changed-file: pass; --all: exit 0 (one pre-existing
  base64-blob finding on a runbooks JSON, unchanged baseline).
- fuzz-json-fixtures.mjs: 1719 files, 0 errors.
- Full scripts suite at the merge commit: 252 files, 3731 passed |
  1 expected fail.
- Content-level: chart 9.2.2 / app 0.45.2 matches the published
  falcosecurity index (newest falco entry, created 2026-10-30); the
  remaining 8.0.1/0.43.0 mentions are the versionNotes history block,
  correct to keep.
- NARROWER residual: push-event runs at bf47b4ec ran and passed
  scripts-tests, fuzz, codeql, validate-schema, scan-missions,
  build-index (path-filtered fixes/**). The gates that never ran
  anywhere are the three PR-only changed-file arms (mission-content-
  validation.yml, kb-quality-enforcement.yml, mission-safety-scan.yml)
  plus copilot-dco.yml (DCO verdict already carried by the prow dco
  label). No fix-forward needed.

## Delivery

- runbooks/.../detection-and-response.md: instance list two -> three
  with the #4324 row; new "#4324 triage record" paragraph (first live
  catch, triage outcome, merge commit, the narrower-than-9-runs
  residual, the three PR-only gates named).
- docs/slo.md seventh-blind-spot entry: instance count two -> three
  with the first-catch + triaged-green reading.
- prevention-specs.md spec 14 "why the step is owed": two -> three.
- scripts/__tests__/merged-fork-unvalidated-wiring-doc-drift.test.mjs:
  two new pins (the #4324 record with its triage verdict anchored to
  bf47b4ec; the slo.md three-instances + first-catch wording). Red
  first against the pre-change docs (2 failed), green after.
- Full suite: 255 files, 3766 passed | 1 expected fail; jscpd ratchet
  5/5 pass; exec-site ledger 14/14 clean; ci-test-summary pass.

## Not done (deliberately)

- #4350 stays for its owner-rule close (its body says do not close
  until the patrol passes on master; the 9 runs age out of the 26h
  window after the Dec-20 08:13Z patrol, so tomorrow's run greens it
  absent a new unvalidated merge).
- The upstream prevention (tide excluding needs-ok-to-test PRs, or
  /ok-to-test before lgtm) is an org prow-config owner decision,
  recorded in the runbook already; no repo-side edit can enforce it.

# Session: sec-check link-validation SSRF fix (issue #4402)

Branch `sec/fix-linkval-ssrf-4402`, head 6bccc957, cut from master b8e22b03.

Finding: the "Review: Link validation" step of cncf-install-gen.yml curls
`metadata.sourceUrls.repo` with no SSRF guard - the #3668/#3704/#4319
class (CWE-918), this time in a workflow-inline block the exec-site
ledger's scripts/ roots cannot see. Catalog already carries non-github
values in that field, and generator PRs auto-merge with --admin, so the
weekly scheduled fetch reaches the mission-named URL unreviewed.

Script half landed on the branch:
scripts/install-gen/extract-source-repo-url.mjs (requireFileEnv +
assertSafeFetchUrlLiteral + leading-dash rejection, guard-rejection
prints nothing so the step's -n test skips the check). 8-test in-process
suite, new file measures 100% on all four coverage metrics.

Claim relay refused the claim and the PR open (filed-for-help marker on
the issue, the #4319 precedent), so the handoff comment with the
hive-open-pr invocation is posted on #4402; a claim-allowed lane opens
the PR from the branch. The workflow half (the step's one REPO_URL
line swap, exact replacement text in the issue body) needs a
workflows-capable lane regardless.

Verification on the branch: full battery 263 files / 3854 passed + 1
expected fail (burst-tracker-close-audit timeout flake, #4326/#4328/
#4340 class, 72/72 green in isolation); exec-sites ledger 14/0/0;
jscpd 5=baseline; workflow-inline-drift clean; label allowlist clean.

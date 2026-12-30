# Incident Response: Corrupted `search-state.json`

## Scope

This runbook covers incidents caused by the `collect` job of the
`CNCF Mission Generation` workflow (`.github/workflows/cncf-mission-gen.yml`),
which merges per-batch search state and pushes `search-state.json`
**directly to `master`** on every scheduled run (daily, `0 6 * * *`) —
with no pull request, no required review, and, unlike `fixes/index.json`,
no gate at all from `mission-content-validation.yml` or
`kb-quality-enforcement.yml` (both trigger only on
`fixes/**/*.json` and `runbooks/**/*.json` paths — `search-state.json`
lives at the repo root and is validated by neither).

`search-state.json` is not cosmetic bookkeeping: it is the **dedup memory**
for CNCF issue/discussion scanning across every configured project. If the
checked-out `search-state.json` fails to parse, `scripts/merge-search-state.mjs`
applies a size-split decision (issue kubestellar/console-kb#4176): a base
carrying fewer than 2 projects self-heals — it treats the base as an empty
`projects: {}` object and proceeds, rather than failing the job (this
replaced an `exit(1)` that used to permanently break the scheduled
workflow — see kubestellar/console-kb#3197) — while a base carrying a
real ledger (2 or more projects) exits 1 so the run stops for triage
instead of erasing it. A corrupted-then-reset state is a **quiet**
incident in the sense that the workflow run still shows green, but as of
this fix it is no longer silent: the merge step logs loudly to stderr, and
when `GITHUB_STEP_SUMMARY` is set (every real run) it appends a `⚠️
search-state.json self-healed from corrupt base` warning to the run's job
summary. The corrupt file is also renamed to a timestamped
`search-state.json.corrupt-<ts>` copy on disk, but that copy is **not**
retrievable after the job — it lives only on the ephemeral runner, is never
uploaded as a workflow artifact, and is gone once the job ends, so treat
the job-summary line (or the stderr log) as the actual detection signal,
not the renamed file.

## Symptoms

- `generation-report.md` (workflow artifact/summary) shows an unusually
  high count of Copilot issues created for `gh:<org>/<repo>#<id>` entries
  that were already flagged in a prior run's report.
- `search-state.json` on `master` fails to parse as JSON, or its
  `projects` object is unexpectedly small/empty compared to the previous
  commit.
- A `🌱 Update CNCF mission search state` commit lands with a diff that
  drops most `processedIds` arrays to empty instead of only appending.

## Detection

Run from a checkout of `master`:

```bash
# 1. Confirm the file is valid JSON
node -e "JSON.parse(require('fs').readFileSync('search-state.json','utf8')); console.log('valid JSON')"

# 2. Compare project/processedIds counts against the prior commit
git show HEAD~1:search-state.json > /tmp/search-state-prev.json
node -e "
  const cur = JSON.parse(require('fs').readFileSync('search-state.json','utf8'));
  const prev = JSON.parse(require('fs').readFileSync('/tmp/search-state-prev.json','utf8'));
  const count = (s) => Object.values(s.projects || {}).reduce((n, srcs) =>
    n + Object.values(srcs).reduce((m, d) => m + (d.processedIds || []).length, 0), 0);
  console.log('prev processedIds:', count(prev), 'current processedIds:', count(cur));
"
```

If step 1 fails, or step 2 shows a large unexpected drop in total
`processedIds` (state reset rather than grown), treat this as a confirmed
corruption incident.

## Immediate mitigation

1. Identify the offending commit:
   ```bash
   git log --oneline -5 -- search-state.json
   ```
   Auto-published commits are authored by `github-actions[bot]` with the
   message `🌱 Update CNCF mission search state (<date>)`.
2. Revert it on `master` (requires an admin/maintainer with push rights,
   since this repository does not currently require PR review for direct
   pushes from CI — see `docs/BRANCH_PROTECTION.md`):
   ```bash
   git revert --no-edit <bad-commit-sha>
   git push origin master
   ```
3. Check the affected CNCF project repos referenced in that run's
   `generation-report.md` for duplicate issues created against
   already-tracked upstream items, and close/dedupe as needed — this
   state corruption's user-facing impact is external (upstream CNCF repo
   noise), not a KubeStellar Console outage.

## Root cause (verified from the Dec-7 and Dec-11 wipes, #4176)

The corrupt base is not a rebase-stash artifact: it is a torn concurrent
write on the collect runner. Every `generate` batch job loads the committed
`search-state.json`, adds its batch's IDs, and saves it back to the same
filename; the `Upload artifacts` step packed that one file into every
`report-batch-<N>` artifact, and the collect job's `download-artifact`
with `merge-multiple: true` extracts every batch artifact **concurrently onto
the same `search-state.json` path**. The torn result is two JSON documents
concatenated (the Dec-11 parse error fired at position 58807, just inside
that run's batch-0 artifact whose first document ends at 58810; the Dec-7
error position sits the same way inside its run's batch-0 artifact). The
merge script's batch arm globs `search-state-<N>.json` — a name no file
ever carried — so the dedup memory lived only in the committed base, and
the self-heal above then turned the torn read into a committed empty
ledger. Fixed in two halves:

- **Script half (#4177)**: the self-heal refuses to erase a salvageable
  ledger — a corrupt base whose first complete JSON document holds a real
  project set exits 1 for triage instead of writing the empty state.
- **Workflow half (this repo, the `Stage batch-numbered search state`
  step in `cncf-mission-gen.yml`)**: each batch uploads its ledger as
  `search-state-<N>.json`, so `merge-multiple: true` extracts without
  collision and the merge's existing `search-state-<N>.json` glob finally
  deep-merges every batch's IDs as designed. The batch files merge into
  the checked-out base; no single writer ever touches the base file.

## Root-cause follow-up

1. Re-run the detection commands above against the reverted state to
   confirm `processedIds` counts are restored.
2. Inspect the `collect` job logs for the run that produced the bad
   commit — the merge step logs `Error merging <file>: <message>` on a
   per-batch parse failure (non-fatal, but a signal). Note that the
   retry-loop `git rebase` steps were the pre-#4176 working theory for
   the malformed working-tree file; the verified cause is the torn
   concurrent artifact extraction described in "Root cause" above.
3. File a postmortem using
   [`runbooks/POSTMORTEM_TEMPLATE.md`](./POSTMORTEM_TEMPLATE.md).

## Prevention (partly landed; the remaining gaps are tracked)

The `merge-search-state.mjs` job-summary warning (see above) covers
detection for the corrupt-base case, and the #4176 fix closed the cause
itself: the `Stage batch-numbered search state` step in
`cncf-mission-gen.yml` uploads each batch's ledger under its batch-numbered
name, so the concurrent `merge-multiple: true` extraction no longer writes
every batch's file onto one path, and the merge's `search-state-<N>.json` glob
finally matches. One glob detail carries the whole fix: the upload path
must read `search-state-*.json` (hyphenated). The staging step's `cp`
leaves the flat `search-state.json` behind in each generate job's working
directory, and the hyphenless `search-state*.json` glob #4178 first landed
still matches that flat file - so every batch artifact kept carrying it
and the concurrent extraction kept tearing the one path; only the
hyphenated glob excludes the flat file. The #4177 script half additionally
refuses to erase a salvageable ledger on a corrupt base.

The merge step now also leaves a bounded structured record on every path,
not only the corrupt ones: `scripts/merge-search-state.mjs` emits one
`search-state-merge-summary` JSON line per run (status
`pass`/`self_heal`/`guard_tripped`, `base_projects`,
`batch_files`, `batch_parse_failures`, `merged_projects`) through the
shared `scripts/lib/logger.mjs` `summary()` helper and mirrors it into
`$GITHUB_STEP_SUMMARY` as a table, registered in
`render-ci-step-summary.mjs`'s `KNOWN_EVENTS` - the convention every
sibling workflow-invoked script already carried. The record rides the
guard-tripped exit-1 path too (emit-before-exit), so the salvaged ledger
size the #4176 guard decided on - the number a triage reads first - is
grep-able instead of reconstructible only by re-running the salvage by
hand; and `batch_parse_failures` aggregates the per-batch parse failures
that previously died as individual `log.warn` lines. When triaging this
runbook's detection steps, read the run's `search-state-merge-summary`
line before anything else: it names which of the three merge paths the
run took and what the ledger held on each side of it.

One gap remains, and it requires editing `.github/workflows/*.yml`, tracked in the same
follow-up as
[`runbooks/incident-response-index-publish-failure.md`](./incident-response-index-publish-failure.md#prevention-tracked-not-implemented-by-this-runbook)
and the open `[operations]` issue on scheduled-workflow failure alerts:

1. A `pull_request`-triggered JSON-validity check for `search-state.json`
   (matching the existing `fixes/**/*.json` / `runbooks/**/*.json` gates) —
   `search-state.json` is pushed directly to `master` with no PR gate at all.

The collect-job alert this section once listed as a second gap is closed,
and has been since #3728 (2026-10-08) put "Generate CNCF Missions" on
`scheduled-workflow-failure-issue.yml`'s `workflow_run` watch list: a
`collect` job that errors out — including the error-before-the-merge-step
class this section named as the example — fails the run, and the watcher's
scheduled-failure arm (`conclusion == 'failure' && event == 'schedule'`)
files the frozen `Workflow failure: Generate CNCF Missions` tracker. No
in-run `if: failure()` step is needed for that class. The one `collect`
failure mode that still produces no alert is a different shape entirely —
the "Commit search state" step's 3-attempt retry loop ends with exit 0 on
exhaustion, so the run reports success and the watcher's failure arm never
sees it (the silent-success class, specced with its exact replacement as
[spec 3](./incident-response-scheduled-workflow-failure/prevention-specs.md#spec-3-search-statejson-push-retry-exhaustion-guard-from-3785)
in the scheduled-workflow-failure runbook's prevention specs; applying it
needs a workflows-capable lane).

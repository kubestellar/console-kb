# Scheduled Scan Alert Gap Runbook — detector classes

> Split from the former single-file `runbooks/scheduled-scan-alert-gap.md` (issue #1286).
> Sections live where [the index](./README.md) maps them; this page carries the two
> patrol-detected classes. Every heading anchor is preserved verbatim.

## Marketplace Contribute funnel: stale tracker links (help-wanted class)

A distinct detection class carried by the same patrol script (issue #1202): a
registry entry whose `status: "help-wanted"` carries an `issueUrl` pointing at
a closed issue. Every "Contribute" button the console's Marketplace UI renders
opens `item.issueUrl` directly (`MarketplaceCard.tsx:171`,
`MarketplaceRow.tsx:78`), so a stale link dead-ends the contributor funnel at
a months-old completed tracker. The class has been hand-fixed twice (#1121:
30 entries at issues closed April-June 2026; #1194: the remaining four
repointed at fresh trackers #1195-#1198), and the `check-issue-urls` mode is
the guard holding those fixes.

**Status:** both halves have landed. The script half (mode + 21-assertion
regression section in `scripts/test_startup_failure_patrol.sh`) landed with
PR #1209 under #1202, whose closing keyword left the wiring unlanded until
[#1287](https://github.com/kubestellar/console-marketplace/issues/1287)
re-filed it; the `funnel` job now runs in `startup-failure-patrol.yml`
riding the patrol's daily 08:13 UTC cron (check, dedup via `select-tracker`,
comment/open steps, and the outcome record). The manual check below remains
the fallback between nightly runs, not the only detector - the funnel-wiring
drift pins (`tests/funnel-guard-wiring-drift.test.mjs`) hold this paragraph
to the wired state in both directions, so the job cannot silently disappear
without this paragraph flipping back.

**Current state: the funnel was re-seeded on 2026-12-29 (#1494, option
A: the catalog keeps growing through the funnel rather than retiring
it) with a fourth help-wanted generation - three absent CNCF projects
(`cncf-kubeedge` #1551, `cncf-argo-rollouts` #1552, `cncf-argo-events`
#1553), each an open outreach tracker carrying the console-side
implementation path and a registry entry flagged per the #1108
placeholder pattern - so the window measures a live selection again
(`checked_count=3`), and the 2026-12-13 through 2026-12-29 empty
selection below is history, not the current state. The four
re-pointed 2026-12-12 entries graduated to `available` when their
console-side cards landed (2026-12-12), and the window is clean.** The history this resolved: the #1194 fix's replacement
trackers #1195-#1198 were closed by the owner on 2026-12-08 (19:16-19:19Z)
with the ruling "Intentional CNCF community card stub, not a defect.
Closing to keep the queue honest; the stub remains in registry.json" (PR
#1253 then applied the #1108 option-A placeholder pattern to a fifth entry,
`kubeflow-monitoring`, whose `issueUrl` also pointed at the closed #1195),
which left the manual check printing one stale-tracker line per
help-wanted entry on every run - the accepted state under the ruling, not
a re-opening of the #1121/#1194 gap. That state ended 2026-12-12: four
fresh console-side outreach trackers (#1321 Kubeflow, #1322 Metal3,
#1323 Notary, #1324 Operator Framework, filed 08:37 UTC) carried the
working implementation path the ruled stubs never had, and the five
registry `issueUrl`s were re-pointed at them (`kubeflow-monitoring` and
`cncf-kubeflow` at #1321, `cncf-metal3` at #1322, `cncf-notary` at #1323,
`cncf-operator-framework` at #1324) - the "new open trackers" resolution
the note below recorded as one of the three options. The completion
followed the same day: console PR
[#25759](https://github.com/kubestellar/console/pull/25759) shipped the
`kubeflow_status`, `metal3_status`, and `notary_status` cards and the
outreach trackers #1321-#1323 closed COMPLETED (13:19Z), which would have
left four help-wanted entries promising completed work - the exact state
the funnel check exists to catch (the by-hand check printed four
stale-tracker lines on the re-pointed main the same afternoon). The four
completed entries therefore graduated: the console pin was bumped to
682d7e6a8 (the snapshot regeneration the pin-consistency test requires),
the four presets' `_placeholder`/`_help_wanted` blocks were dropped and
their registry entries flipped to `status: "available"` with the
`help-wanted` tag removed, their `issueUrl`s staying as documented
history exactly like the 33 available entries below (the #1121 scope
note), and the four presets joined the render-smoke sample (the
console-registered non-placeholder completeness rule). The
placeholder-pairing invariant
(`tests/test_placeholder_registry_status_pairing_invariants.py`) still
holds in both directions: `cncf-operator-framework` graduated the same
way on 2026-12-13 (console PR
[#25758](https://github.com/kubestellar/console/pull/25758) merged at
04:08:42Z and outreach tracker #1324 closed COMPLETED, so the fifth entry
dropped the #1108 pair: `_placeholder`/`_help_wanted` blocks removed,
`status: "available"` with the `help-wanted` tag removed, sha256
recomputed, and the console pin bumped to `d363e2a8` - the same
lifecycle the four above followed), and the implemented-not-placeholder
invariant
(`tests/test_preset_implemented_not_placeholder_invariants.py`) now
guards the graduated state in the reverse direction: a preset whose
card_type resolves in the bumped snapshot may not re-flag as placeholder.
The nightly funnel job reads a clean window (`FUNNEL_SUMMARY:
{"status":"pass",...}`) once the fifth entry graduated (#1320 and its
re-point were the last filings; #1345 was the stale-tracker alarm the
2026-12-13 08:25 UTC run filed when #1324 closed before the graduation
landed) - and since the graduation the window has measured an EMPTY
selection (zero `help-wanted` entries in the registry), which is why
the record's `checked_count` leg (issue
[#1529](https://github.com/kubestellar/console-marketplace/issues/1529))
names the scope: the `stale_count:"0"` pass alone cannot distinguish
healthy-and-quiet from empty-and-blind, and the scope leg is the
measured zero that says which. The dedupe
checklist #1325's open question about whether the four replacement
trackers superseded the owner's ruling is answered by the graduation
reading the ruling at its word: the owner closed the four 2026-12-08
trackers to keep the queue honest, not to abolish the funnel; work that
completes graduates its entry out of the help-wanted lane rather than
re-pointing at a closed tracker. If the community disagrees, reverting
the four entries to the #1108 pair restores the accepted-stub state and
the manual check's four expected lines return.

**The Auto-QA twin of this state cannot re-file it: the ruled-stub replay
arm landed (issue #1297, option (b), PR
[#1298](https://github.com/kubestellar/console-marketplace/pull/1298)).**
The nightly scan's duplicate suppression only skips findings whose matching
issue closed within the last seven days, so the installability finding over
these same five entries (its finding issue,
[#1251](https://github.com/kubestellar/console-marketplace/issues/1251),
closed 2026-12-09T07:21:37Z with the placeholder classification) had a
predictable re-file clock: the window expired 2026-12-16T07:21:37Z and the
next nightly scan after it (2026-12-17 06:22 UTC) would have re-filed
`[Auto-QA] installability: 0 error(s), 5 warning(s)` as a fresh issue
carrying the `ai-fix-requested` label that restarts the #1109
Copilot-assignment loop. The arm closes that clock within its bounded
closed-set window: a category
whose findings are entirely the validator's ruled placeholder warning (the
"recognized placeholder/local-component pattern" branch of
check_installability, keyed on the payload's own `_placeholder: true`
marker) is skipped whenever any closed Auto-QA issue carries the same title
pattern among the 100 most recently created closed Auto-QA issues (the arm's
closed-set fetch is bounded at per_page: 100 sorted by created, so a settled
disposition cannot age out until 100 newer closed Auto-QA issues exist; the
expiry instant is bounded by that 100-issue window rather than open-ended).
Any finding the placeholder branch does not produce (a parse error, a
non-placeholder unknown card_type, a fetch failure) still files, so a
genuine regression is never swallowed. From 2026-12-11 the expected run-log
shape is the skip line `Skipping ruled-stub replay: "..." matches closed
#<n> (owner-ruled placeholder state; issue #1297)` in the nightly scan
log; a fresh installability issue after that date is either a non-placeholder
finding or the arm failing - investigate before re-litigating the stub
ruling. The pin on this record in
`tests/funnel-guard-wiring-drift.test.mjs` holds the flipped state in both
directions; the recorded open remainder is still option (c), the funnel
ruling's data fix (whether a ruled stub should keep rendering a Contribute
button to a closed tracker).

**Scope note:** the 37 `status: "available"` entries that still carry closed
`issueUrls` are deliberately out of scope - that is #1121's documented
history decision (the links record where each card's implementation was
tracked; the four 2026-12-12 graduates joined them when their cards
landed), and the mode's status filter encodes the ruling: only help-wanted
entries promise live work.

### Detecting it manually

The `funnel` job runs this check nightly (the same mode, the same output);
this block is the between-runs fallback and the triage path for the job's
filed tracker.

```bash
REPOSITORY=kubestellar/console-marketplace   GH=gh scripts/startup_failure_patrol.sh check-issue-urls
```

Stale entries print one line each (`- registry entry `id` points at <url>,
which is **closed** - the Contribute button for this entry dead-ends at a
closed tracker`), under a header naming the repository and detection
timestamp; a clean window prints nothing. Since the 2026-12-29 re-seed
(#1494) the expected output on `main` is `checked_count=3` with no
stale lines - the three fourth-generation entries
(`cncf-kubeedge`/#1551, `cncf-argo-rollouts`/#1552,
`cncf-argo-events`/#1553) point at open trackers; before the re-seed,
from 2026-12-13 on, the expected output was nothing - all five CNCF
entries had graduated to `available`, their closed trackers kept as
documented history (the Current
state note
above records the 2026-12-09 through 2026-12-12 windows when the five
owner-ruled lines, then the four completed-card lines, printed; see that
note for the history before treating a returning line as a regression or
a ruled-stub replay). The mode
exits 0 in both cases - closed trackers are the output, not a failure - and
exits 1 only when the registry cannot be parsed, an `issueUrl` is off the
pinned shape, or the API query itself fails, so a dead check never reports a
false all-clear.

### The funnel job's outcome record

The funnel job is the only scheduled detector for the closed-tracker
class, so its runs must leave a grep-able record on every exit path - the
same contract the patrol job's `STARTUP_FAILURE_PATROL_SUMMARY` and the
liveness job's `SCHEDULED_LIVENESS_SUMMARY` records hold for their
classes. `scripts/startup_failure_patrol.sh funnel-summary`
(issue #1287's script half, the `liveness-summary` shape) emits the
record, keyed on `FUNNEL_STATUS` (`pass`/`stale`/`query_error`) rather
than the stale count alone, because the count cannot distinguish a clean
window from a dead query:

```text
FUNNEL_SUMMARY: {"level":"info","status":"stale","stale_count":"5","checked_count":"5","action":"issue","repository":"kubestellar/console-marketplace"}
```

| Key | Meaning |
|---|---|
| `level` | `info` on pass/stale, `error` on query_error |
| `status` | `pass` (clean window), `stale` (one or more help-wanted entries point at closed trackers - the detected state, not a job failure), `query_error` (the check step's query failed) |
| `stale_count` | the check step's `stale_count` output, or the literal `unknown` after a failed query so the record can never be read as a clean zero |
| `checked_count` | the check step's `checked_count` output (the number of help-wanted entries the window actually queried - the selection's own size), or the literal `unknown` when the binding is absent. The scope leg issue [#1529](https://github.com/kubestellar/console-marketplace/issues/1529) added: since 2026-12-13 the registry has held zero `help-wanted` entries, so the record's `stale_count:"0"` pass was byte-identical to a measured-clean window over live trackers and to a silently-broken selection (the check mode's exact-match selection would read an empty-but-valid selection as `pass` forever). The workflow half that exports the binding landed (issue [#1538](https://github.com/kubestellar/console-marketplace/issues/1538), the #1484-class successor tracker after #1531's closing keyword shut #1529 with the half unlanded), so a live run records the measured count and the absent word `unknown` appears only when the check step itself died before its export - never as a clean zero (see the wiring-state note below) |
| `action` | what the workflow did (`none`/`issue`/`comment`); `unknown` when unset. Vocabulary-guarded and status-cohered since the fold on [#1375](https://github.com/kubestellar/console-marketplace/issues/1375) (the kb [#4238](https://github.com/kubestellar/console-kb/issues/4238) class port): a bound value outside `FUNNEL_ACTION_VOCABULARY` reads `query_error` at error level and exits 1 after the record is emitted; a `stale` window refuses `none` (the arm that measured a stale window always files); a `query_error` window refuses a measured action (the dead query cannot have filed); an `unknown` action keeps every status. |

The mode exits 0 on pass and stale, 1 on query_error and any unexpected
value (the record is emitted first, so the failure stays grep-able), and
appends the bounded Summary-tab table through the shared
`write_step_summary` rule when `GITHUB_STEP_SUMMARY` is set. The `funnel`
job in `startup-failure-patrol.yml` (issue #1287's workflow half, landed)
invokes the mode on its "Write funnel outcome record" step, `if:
always()`, so every funnel run ends on the `FUNNEL_SUMMARY:` line above;
the drift pins below hold the subsection to the wired state in both
directions, so the job cannot silently disappear without this subsection
flipping back to the unwired caveat.

**Workflow half (landed).** The "Write funnel outcome record" step in the
`funnel` job (issue #1287's spec; the step below is the landed reference,
copied from the workflow):

```yaml
      - name: Write funnel outcome record
        # The outcome record (the liveness job's #1281 shape): the funnel job
        # is the only scheduled detector for its class, so its run must leave
        # a grep-able record on every exit path.
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          FUNNEL_STATUS: ${{ steps.funnel.outcome == 'success' && (steps.funnel.outputs.stale == 'true' && 'stale' || 'pass') || 'query_error' }}
          STALE_COUNT: ${{ steps.funnel.outputs.stale_count || 'unknown' }}
          FUNNEL_ACTION: ${{ env.FUNNEL_ACTION || 'unknown' }}
        run: scripts/startup_failure_patrol.sh funnel-summary
```

The `env.FUNNEL_ACTION` shape follows the patrol job's `PATROL_ACTION`
pattern: the comment step sets `FUNNEL_ACTION=comment`, the open step
`FUNNEL_ACTION=issue`, and the quiet path writes `FUNNEL_ACTION=none`
(issue #1380's one-line landing, the liveness job's own clean-branch
write verbatim - the same #1281/#1335 polarity the other two clean
branches carry), so every measured window records what the job did on
that leg. `tests/outcome-record-action-legs-drift.test.mjs` holds this
paragraph and the workflow's real state together in both directions.

**The `checked_count` leg's workflow half (landed, issue
[#1538](https://github.com/kubestellar/console-marketplace/issues/1538),
the successor tracker for the half #1529 lost to #1531's closing
keyword).** The scope leg's script half (the `checked_count=<n>` output
line in `check-issue-urls`, the `FUNNEL_CHECKED_COUNT` read in
`funnel-summary`, the record leg and table row) landed with #1529; the
two-line workflow half - the check step's export and the summary step's
binding - now lives in `startup-failure-patrol.yml` as landed code (the
exact two lines the pending paragraph carried):

```yaml
        # inside the "Check help-wanted tracker liveness" step's run
        # block, after the stale_count write:
          printf 'FUNNEL_CHECKED_COUNT=%s\n' "$(printf '%s\n' "$OUTPUT" | sed -n 's/^checked_count=//p')" >> "$GITHUB_ENV"
```

```yaml
        # inside the "Write funnel outcome record" step's env block:
          FUNNEL_CHECKED_COUNT: ${{ env.FUNNEL_CHECKED_COUNT || 'unknown' }}
```

A live run now records the measured count (an empty-but-valid
selection reads `checked_count:"0"` - the measured zero that
distinguishes healthy-and-quiet from empty-and-blind), and the absent
word `unknown` appears only when the check step itself died before its
export - a dead check exits 1 before the export line, so the summary
step's `|| 'unknown'` fallback is what carries it, never a clean zero
the run did not measure. The by-hand `check-issue-urls` run still
prints its own `checked_count=<n>` line, unchanged.

## Scheduled workflow liveness (never-started class)

Every alerting layer this repository has is event-driven:
`workflow-failure-issue.yml` and `workflow-failure-watcher.yml` fire on
`workflow_run` `completed` events, and the patrol fires on its own cron. A
scheduled workflow that **stops running entirely** - GitHub's 60-day
repository-inactivity auto-disable, a `schedule:` block dropped in a refactor
(the file stays valid, so actionlint and every drift test pass), or a manual
disable in the Actions UI - produces no event at all, so none of those layers
can see it. This is the never-started class, whose tracker
[issue #1169](https://github.com/kubestellar/console-marketplace/issues/1169)
closed when both halves landed (2026-12-07);
the sibling repositories filed the same class for their canaries
(kubestellar/kubestellar-mcp#1432, kubestellar/homebrew-tap#837).

**Status:** both halves have landed. `scripts/startup_failure_patrol.sh
check-liveness` compares each of the eight scheduled workflows' newest-run age
against its cron period plus grace (24h + 36h for the dailies, 168h + 36h for
the weeklies, the constants the landed kubestellar-mcp staleness leg uses), so
a single missed or delayed run does not page while a stopped workflow pages
within two periods at most. The workflow wiring - the `liveness` job in
`startup-failure-patrol.yml`, riding the patrol's daily 08:13 UTC cron and
filing/commenting the `workflow-failure`-labeled liveness issue from that
output - landed 2026-12-07 (issue #1169's workflow half). The manual check
below remains the final fallback: the patrol's own watch-table row is the belt
to the liveness job's braces, and if the workflow stops running entirely BOTH
go silent together, which only the manual invocation can see.

**First scheduled run (2026-12-08, the tracker's close condition):** the
liveness job's first cron slot ran green and completed the class's landing.
Run [48018976257](https://github.com/kubestellar/console-marketplace/actions/runs/48018976257)
(the patrol workflow's Dec-8 08:22:35Z schedule run, head `09d7e2e6`) ran both
jobs: `patrol` succeeded 08:22:37-08:22:45Z and `liveness` succeeded
08:22:37-08:22:44Z, its "Check scheduled workflows are within cadence" step
printing `all scheduled workflows within cadence` and setting
`late_count=0`/`late=false` - the empty-window clean-run contract the issue's
spec set for the first firing, verified in the job log (job 147314993361).
Because the window was clean, no liveness issue was filed or commented: the
`late == 'true'` guards on the dedup/comment/open steps correctly skipped all
three, which is the intended quiet path for this class (the burst leg's
comment-on-existing path is the one that stays chatty during an outage). The
tracker's close condition - "the liveness leg is live on `main` and its first
scheduled run has completed green" - is therefore met as of 2026-12-08T08:22Z;
the manual fallback below remains the final backstop for the window where the
workflow itself stops running entirely.

### The liveness job's outcome record

The liveness job is the only detector for this class, so its run must leave a
grep-able record on every exit path. Until issue
[#1281](https://github.com/kubestellar/console-marketplace/issues/1281)'s
record step landed, the Dec-10 2026-08:28 UTC run
([48504908823](https://github.com/kubestellar/console-marketplace/actions/runs/48504908823),
job log verified) ended its "Check scheduled workflows are within cadence"
step on the single prose line `all scheduled workflows within cadence` - zero
`*_SUMMARY:` matches in the whole job log, no Summary-tab table - while the
patrol job in the same workflow file carried two records
(`STARTUP_FAILURE_PATROL_SUMMARY`, `BURST_TRACKER_CLOSE_AUDIT_SUMMARY`) and
every other detector workflow in this repo carried one (the SLO
7/8/9/15/16/17 class). The record step has since landed; every liveness run
now ends on the `SCHEDULED_LIVENESS_SUMMARY:` line below.

**Script half:** `scripts/startup_failure_patrol.sh liveness-summary`
(issue #1281's script half) emits the record the job calls:

```text
SCHEDULED_LIVENESS_SUMMARY: {"level":"info","status":"pass","late_count":"0","action":"none","repository":"kubestellar/console-marketplace"}
```

| Key | Meaning |
|---|---|
| `level` | `info` on pass/late, `error` on query_error |
| `status` | `pass` (clean window), `late` (one or more late workflows - the detected state, not a job failure), `query_error` (the check step's query failed) |
| `late_count` | the check step's `late_count` output, or the literal `unknown` after a failed query so the record can never be read as a clean zero |
| `action` | what the workflow did (`none`/`issue`/`comment`); `unknown` when unset. Vocabulary-guarded and status-cohered since the fold on [#1375](https://github.com/kubestellar/console-marketplace/issues/1375) (the kb [#4238](https://github.com/kubestellar/console-kb/issues/4238) class port): a bound value outside `LIVENESS_ACTION_VOCABULARY` reads `query_error` at error level and exits 1 after the record is emitted; a `pass` window refuses the filing actions (the clean branch writes `LIVENESS_ACTION=none`); a `late` window refuses `none` (the arm that measured a late workflow always files); a `query_error` window refuses a measured action; an `unknown` action keeps every status. |

Fixed keys only, the same bounding contract every other `*_SUMMARY` record in
this repo documents. The mode exits 0 on pass and late, 1 on query_error and
any unexpected value (the record is emitted first, so the failure stays
grep-able), and appends the bounded Summary-tab table through the shared
`write_step_summary` rule when `GITHUB_STEP_SUMMARY` is set.

**Workflow half (landed).** The "Write liveness outcome record" step in the
`liveness` job, placed after the open-issue step, `if: always()`, following
the patrol job's own outcome-record step's shape (issue #1281's spec; the step
below is the landed reference, copied from the workflow):

```yaml
      - name: Write liveness outcome record
        # The structured outcome record for the liveness job (issue
        # #1281; the patrol job's own outcome-record step is the
        # shape): the liveness job is the only detector for the
        # never-started class, so its run must leave a grep-able
        # record on every exit path. LIVENESS_STATUS keys on the check
        # step's *outcome*, not its late_count: the count cannot
        # distinguish a clean window from a dead query, and keying on
        # the count is exactly how a failed query reads as clean.
        if: always()
        env:
          REPOSITORY: ${{ github.repository }}
          LIVENESS_STATUS: ${{ steps.liveness.outcome == 'success' && (steps.liveness.outputs.late == 'true' && 'late' || 'pass') || 'query_error' }}
          LATE_COUNT: ${{ steps.liveness.outputs.late_count || 'unknown' }}
          LIVENESS_ACTION: ${{ env.LIVENESS_ACTION || 'unknown' }}
        run: scripts/startup_failure_patrol.sh liveness-summary
```

The `env.LIVENESS_ACTION` shape follows the patrol job's `PATROL_ACTION`
pattern: the comment step sets `LIVENESS_ACTION=comment`, the open step
`LIVENESS_ACTION=issue`, and the quiet path `LIVENESS_ACTION=none`; the record
defaults to `unknown`.

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh check-liveness
```

Late workflows print one line each (`- `Workflow Name` (`file.yml`): newest
run <ts> is <N>h old (limit ...)`); a clean window prints nothing. The mode
exits 0 in both cases - late workflows are the output, not a failure - and
exits 1 only when the API query itself fails, so a dead check never reports a
false all-clear. To eyeball the raw data the mode reads:

```bash
for f in stale marketplace-auto-qa console-registry-drift \
         console-render-smoke startup-failure-patrol fuzz codeql scorecard; do
  gh api "repos/kubestellar/console-marketplace/actions/workflows/$f.yml/runs?per_page=1" \
    --jq '(.workflow_runs[0].created_at // "never ran")' | sed "s/^/$f: /"
done
```

### Triage

1. Check the workflow's Actions tab first: a manually disabled workflow shows
   a "This scheduled workflow is disabled because..." banner with a re-enable
   button (the 60-day inactivity case names the pusher).
2. If the file still exists and the `schedule:` block is gone or mistyped,
   that is a refactor regression: restore the block from the last commit that
   touched the file.
3. A workflow that is late in **every** `kubestellar/*` repository at once is
   a GitHub-side scheduled-runs incident, not repo-local: corroborate before
   changing anything, same as the burst class.

### Recovery

Re-enable the workflow (Actions tab button or `gh workflow enable`), then
trigger one run via `workflow_dispatch` to confirm it starts, then verify the
next scheduled slot actually fires - the liveness signal only clears once a
run lands inside the period-plus-grace window.


## A run that starts but never leaves `queued` (stuck-queued class)

The never-started class above is a scheduled workflow that stops
triggering entirely. Its shadow is a run that **is created but never
starts**: it sits in `queued` forever with zero jobs ever created
(`GET .../runs/<id>/jobs` returns `total_count: 0`), no conclusion and
no events. The distinction matters because the liveness leg above is
blind to this class in a particularly cruel way: `check-liveness`
compares each watched workflow's **newest run's `created_at`** against
its cron period, and a zombie `queued` run **updates that timestamp** -
so a workflow whose every run sticks `queued` reads as perfectly alive
to the liveness leg (the same blind spot kubestellar/console's runbook
names for its own liveness patrol, `docs/runbooks/pr-target-startup-failure.md`).
The monitor and watcher fire on `workflow_run` **completed** events (a
run that never starts never completes), and `list-runs` queries runs
that **concluded** `startup_failure` (a zombie never concludes). The
worst case is a PR-gating workflow stuck this way: the check sits
`queued` on the PR forever with no failure to alert on, silently
blocking the merge - the org's 2026-12-07 19:28Z event hit exactly the
PR-gating workflows in the docs sibling.

The sibling evidence (Actions API, 2026-12-11): 35 stuck runs in
`kubestellar/console` (oldest 2026-03-05), 27 in `kubestellar/docs`
(oldest 2026-05-12), 1 in `kubestellar/kubestellar-mcp` - every one
found by an agent querying the Actions API by hand, none by a
detector. The landed sibling detectors: console (#25720, #25722,
#25734, script mode + wired patrol step), docs (PR #7905),
kubestellar-mcp (PR #1552, wiring tracked by #1567), homebrew-tap (PR
#973). This repository held zero stuck runs at the mode's landing
(verified 2026-12-11: `gh api "repos/kubestellar/console-marketplace/actions/runs?status=queued"`
returns `total_count: 0`), so the mode is preventive coverage: land it
before the class's next burst, not during one.

**Script half (landed).** `scripts/startup_failure_patrol.sh
stuck-queued-count` (issue #1308, the port of homebrew-tap PR #973 and
kubestellar-mcp PR #1552): counts runs still `queued` older than
`STUCK_THRESHOLD_HOURS` (default 6h; this repository's queue latency is
~0s on every run that starts) over a server-side `created=*..<before>`
window, reading the Actions API's server-computed `total_count`
(`per_page=1`, so a queue larger than any client page still counts
exactly - the #846 page-ceiling class, closed by construction), prints
one `run_count=<N>` line with gh's stderr kept out of the count, exits
0 whether the count is zero or non-zero (a non-zero count is the
detected state; the alarm branch belongs to the caller) and exits 1 on
a failed or unparsable query or a non-numeric threshold - a dead query
can never read as a clean queue.

**Workflow half (landed).** The mode is invoked by the patrol job's
`Check for stuck queued runs` step in `startup-failure-patrol.yml`
(wired with the script half's tracker successor, #1312's folded
telemetry variant): it runs the mode on every daily patrol run, and on
a non-zero count deduplicates its alarm onto the stable
`Workflow failure: run stuck in queued and never started` title
through the tested `select-tracker` mode, then exits 0 - the outcome
record's `stuck_status`/`stuck_action` legs carry the detected window and
the tracker the step files is the alert (issue #1471's fix retired the
exit-1-by-design contract, so a red job means only a broken patrol).
The step carries the console guard shape (issue #1330):
`if: always() && steps.list.outcome == 'success'`, so a failure in any
step above it (a dead list query, a burst-step failure like an
Open-new-issue that cannot file) no longer skips the stuck measurement
- the step is this repository's only detector for the class, and the
mcp sibling's identical wiring fired the suppression live
(kubestellar-mcp#1590). On a dead list query the stuck step is still
skipped (its record legs then read `unknown`, never `clean` - the
honest reading when the API path the stuck query shares is known
dead), matching console's patrol on the same step.
`tests/stuck-queued-wiring-drift.test.mjs` holds this paragraph to
the wired state in both directions, the same shape it held the
unwired state with.

**The run-wide `action` leg carries the same guards (the fold on
[#1375](https://github.com/kubestellar/console-marketplace/issues/1375)).**
`PATROL_ACTION` is vocabulary-guarded (`PATROL_ACTION_VOCABULARY`:
`none`/`comment`/`issue`/`clean_window` plus `unknown` - a typo'd
workflow binding reads `query_error` at error level and exits 1 after
the record is emitted) and status-cohered against the burst arm's own
step gating: a `pass` window pairs `none`/`clean_window`/`unknown`
(only the two clean-window branches), a `burst` window pairs the
filings (never `none` - the arm that measured a burst always files,
the same invisible-filing refusal the stuck pairs carry), and a
`query_error` window never carries a measured action. An unknown
action keeps every status, so a by-hand run that binds nothing is
never refused. The `liveness` and `funnel` jobs' records carry the
same two guards for their own action legs (see their sections); the
`tests/outcome-record-action-legs-drift.test.mjs` suite - the #1335
class gate - holds all of them to the script in both directions.

**The outcome record carries both legs (issue #1317).** The patrol's
`STARTUP_FAILURE_PATROL_SUMMARY` line now describes both windows a run
measures, not just the burst one: `stuck_status`
(`clean`/`stuck`/`query_error`) and `stuck_run_count` sit beside the
burst window's `status`/`run_count`. Read `status: pass` with
`stuck_status: stuck` as a detected zombie window, never as an
all-clear; read `unknown` on either stuck leg as "not measured", never
as `clean`/`0`; and read `stuck_status: query_error` as the dead-query
state that exits the summary step non-zero. The workflow publishes these
legs from the stuck step's `count=`/`status=` outputs before its alarm
branch, so a detected zombie is recorded on the record even though the
step itself exits 0 on it (issue #1471's fix retired the exit-1-by-design
contract; a dead query still exits non-zero through the mode).

**The stuck arm's action has its own leg (issue #1335, the console
#25766 class).** The `action` leg names what the *burst* arm's steps
did (`PATROL_ACTION`); the stuck arm's steps - the comment-on and
create-tracker branches of the `Check for stuck queued runs` step -
write no action, so before this leg a run that detected a zombie and
filed the stuck tracker recorded `action: "none"` one second after
doing it, its own filing invisible in the one grep-able outcome line.
`stuck_action` (`none` - measured clean, filed nothing;
`issue`/`comment` - the stuck tracker's two filings; `unknown` when
unset, never `none`) names what the stuck arm's own branch did, the
same leg console landed as `stuck_action` (issue
kubestellar/console#25766, merged through
kubestellar/console#25765). Read `stuck_status: stuck` together with
`stuck_action`: a stuck window with `stuck_action: unknown` means the
action binding is missing from the workflow's summary step (a wiring
gap, not a did-nothing), while `stuck_action: comment`/`issue` is the
filing itself recorded. The workflow half is wired: the stuck step's
clean branch writes `action=none`, the comment and issue branches
write `action=comment`/`action=issue` ahead of the exit each precedes,
and the `Write patrol outcome record` step binds `STUCK_ACTION` from
the stuck step's output (a step that failed before publishing maps to
`query_error`, a skipped step stays `unknown`, so no path reads a
measured window as `none` by absence). The summary step also refuses
incoherent pairs (the option-A gate, the kubestellar-mcp #1595 shape):
a `clean` window must carry `stuck_action: none`, a `stuck` window
must carry a filing action (never `none` - the arm that measured a
zombie always files), and a `query_error` window never carries a
measured action, because the dead query cannot have filed. The
refusal fires after the record line is emitted, so the rejected pair
stays grep-able while the step reds.

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh stuck-queued-count
```

A non-zero count is the alarm. To eyeball the raw data the mode reads:

```bash
gh api "repos/kubestellar/console-marketplace/actions/runs?status=queued&per_page=100" \
  --jq '.workflow_runs[] | [.id, .name, .created_at] | @tsv'
```

### Triage

1. A stuck run produces no jobs and no logs, so there is nothing to
   read in the run itself: the failure is in the runner fleet or the
   queue, not in any workflow file this repository owns.
2. Cancel the run (Actions UI, or `gh api -X POST
   repos/kubestellar/console-marketplace/actions/runs/<run-id>/cancel`
   - a maintainer step; agent tokens are denied the Actions write
   endpoints), then re-run or re-push to regenerate whatever the run
   was gating.
3. Several repositories of the org stuck in the same window is a
   GitHub-side queue incident, not repo-local: corroborate before
   changing anything, same as the burst class. The 2026-12-07 19:28Z
   event left zombies in three repositories at once.

## A run whose jobs finished but which never left `in_progress` (stuck-inprogress class)

The stuck-queued class above is a run that never started. Its shadow
is a run that **started, its jobs ran and completed, and only the
run-level record never closed**: it sits `in_progress` forever with
`conclusion: null` while the job history behind it is green. The
distinction matters twice over. First, detection: every layer this
repository runs is blind to the class in the same way it is blind to
the queued zombie - the monitor and watcher fire on `workflow_run`
**completed** events (a run stuck in_progress never completes),
`list-runs` queries runs that **concluded** `startup_failure` (a
zombie never concludes), `check-liveness` reads each watched
workflow's newest run's `created_at` - and a stuck in_progress run
**updates that timestamp**, so a workflow whose runs stick reads as
perfectly alive - and `stuck-queued-count` scopes to `status=queued`,
which a run stuck in_progress is outside by definition. Second,
impact: a stuck in_progress run on a PR-gating workflow sits as a
pending check forever **with green jobs behind it**, silently
blocking the merge with no failure to alert on - strictly worse than
the queued shape, where at least no job pretends to have passed.

The class is proven real in the org, not hypothetical:
kubestellar/console's `Label Helper` run
[30165202220](https://github.com/kubestellar/console/actions/runs/30165202220)
(event `issue_comment`) has sat `status=in_progress`,
`conclusion=null` since **2026-07-25T16:13:43Z** - five months - while
its one and only job completed `success` seven seconds after the run
was created. Console's own hourly stuck-detection patrol stayed green
the entire time because it queries the runs endpoint **without the
`status` filter**, so it only ever inspects the newest 30 runs (the
endpoint's default page, sorted `created_at` desc) and a run stuck
in_progress by definition stops producing newer entries and sinks
below that fold within hours (console issue
[#26612](https://github.com/kubestellar/console/issues/26612)). The
lesson lands on the query shape, not just the class: the filter
belongs **server-side** (`?status=in_progress`), where GitHub's API
returns exactly the in_progress set however old its members are -
which is the shape this repository's mode uses by construction.

This repository held zero in_progress zombies at the mode's landing
(verified 2026-12-28: the same server-side query returns
`total_count: 0` here, in console-kb, kubestellar-mcp and homebrew-tap;
docs held only genuinely-current runs under ten minutes old), so the
coverage is preventive: land the detector before the class's next
org-wide event, the same reasoning the stuck-queued detector (#1308)
and the liveness job (#1169) used.

**Script half (landed).** `scripts/startup_failure_patrol.sh
stuck-inprogress-count` (issue
[#1544](https://github.com/kubestellar/console-marketplace/issues/1544)):
counts runs still `in_progress` older than
`STUCK_INPROGRESS_THRESHOLD_HOURS` (default 6h; every genuine run in
this repository finishes in minutes, so 6h is far above any
legitimate execution) over a server-side `created=*..<before>` window,
reading the Actions API's server-computed `total_count` (`per_page=1`,
so a residue set larger than any client page still counts exactly -
the #846 page-ceiling class, closed by construction), prints one
`run_count=<N>` line plus one `status=clean|detected` line with gh's
stderr kept out of both, exits 0 whether the count is zero or
non-zero (a non-zero count is the detected state; the alarm branch
belongs to the caller) and exits 1 on a failed or unparsable query or
a non-numeric threshold - a dead query can never read as a clean
window. The si1-si9 regression section in
`scripts/patrol-suite/stuck-inprogress-count.test.sh` holds the query
shape (the server-side status filter, the closed window, the
total_count read), the two-line stdout contract, the
dead-query-fatal polarity and the threshold refusal.

**Workflow half (landed).** The mode runs on every scheduled patrol:
`startup-failure-patrol.yml`'s patrol job carries a `Check for stuck
in_progress runs` step (issue #1544's workflow half, landed by the
workflows-capable lane after the script half's contributor-tier
landing) in the exact shape the stuck step holds - it runs the mode,
publishes `count`/`status`/`action` outputs before the alarm branch,
dedups onto the stable title `Workflow failure: run stuck in_progress
after its jobs completed` through the tested `select-tracker` mode,
exits 0 on a detected window (the #1471 contract: a red job means
only a broken patrol, and a detected window is a green run whose
tracker is the incident), and binds the
`STUCK_INPROGRESS_STATUS`/`STUCK_INPROGRESS_RUN_COUNT`/
`STUCK_INPROGRESS_ACTION` legs in the `Write patrol outcome record`
step with the #1317/#1335/#1400 polarity (absent means `unknown`,
never `clean`/`0`/`none`). The patrol's own ordinary failures alert
through `workflow-failure-issue.yml`, which watches `Startup Failure
Patrol` by name. The manual check below remains the between-runs
backstop, and `tests/stuck-inprogress-wiring-drift.test.mjs` holds
this paragraph, the SLO row and the README row to the wired state in
both directions, so neither half can silently drift from the other.

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh stuck-inprogress-count
```

A non-zero count is the alarm. To eyeball the raw data the mode reads:

```bash
gh api "repos/kubestellar/console-marketplace/actions/runs?status=in_progress&per_page=100" \
  --jq '.workflow_runs[] | [.id, .name, .created_at, .updated_at] | @tsv'
```

A run whose `updated_at` is hours behind `created_at` with no
conclusion is the residue shape; the jobs endpoint
(`repos/<repo>/actions/runs/<id>/jobs`) shows the completed jobs
behind it - the discriminator from the stuck-queued class, whose jobs
endpoint reports `total_count: 0`.

### Triage

1. Read the run's jobs first: a stuck in_progress run's jobs completed
   (that is the class), so the job logs are readable and green - the
   failure is in the run-level lifecycle record, not in any workflow
   file this repository owns.
2. Cancel the run (Actions UI, or `gh api -X POST
   repos/kubestellar/console-marketplace/actions/runs/<run-id>/cancel`
   - a maintainer step; agent tokens are denied the Actions write
   endpoints). The cancel endpoint may answer `409 Conflict` for a run
   whose jobs already completed - the terminal-residue refusal the
   queued class's console runbook documents (#25804) applies here the
   same way: the run clears only by GitHub-side expiry or a support
   request, and recording that expectation beats retrying the cancel.
3. On a PR-gating workflow, the stuck run is a pending check silently
   blocking the merge: after cancelling (or while waiting on the 409
   path), re-run or re-push so the gate has a live run to conclude on.
4. Several repositories of the org stuck in the same window is a
   GitHub-side incident, not repo-local: corroborate before changing
   anything, same as the burst and stuck-queued classes.

## A merge no check ever ran for (merged-without-validation class)

The classes above are failures CI reports. This one is a failure CI
**cannot** report: a fork PR merges while its GitHub Actions workflows
were never approved to start, so every `pull_request` workflow at the
PR's head was created but never ran - GitHub flips them to `failure`
with **zero jobs** at exactly the merge timestamp. The runs carry no
jobs, no logs (404), no events, and no `workflow_run` completed event
(the class's defining blind spot: every event-driven alert layer in
this repository - `workflow-failure-issue.yml`,
`workflow-failure-watcher.yml` - fires on completed events a run that
never started never emits). `list-runs` queries
`status=startup_failure` (these are `failure`), `stuck-queued-count`
queries runs still `queued` (these concluded), and `check-liveness`
reads the newest run's age (these runs update it). The zero-job merge
class falls between all of them.

**The landed instance (PR #1305, merged 2026-12-11T19:43:40Z).** A
fork PR (`flaviomartil/kubestellar-console-marketplace`, branch
`fix/issue-1304`) was pushed twice; its owner added `lgtm` + `approved`
labels 72 seconds after the final push (19:43:20Z) and prow's tide
merged at 19:43:40Z. All 8 `pull_request` workflows at its final head
`b8c22b0` fired at 19:42:07-08Z and concluded `failure` with zero jobs
at 19:43:41Z - one second after the merge; the first head `541547a`
left 5 more. Thirteen zero-job failure runs total. Because the PR
touched `.github/workflows/marketplace-auto-qa.yml` from a fork,
GitHub's fork-workflow-change protection held every workflow back -
the same protection that makes the zero-job shape the fork signature.
The content merged unvalidated by most of the PR-gating suite: the
post-merge `push` runs on merge commit `a2cc9e0` covered only CodeQL,
Python Unit Tests and OpenSSF Scorecard (all green); **TypeScript
Unit Tests, Marketplace Quality Gate, JSON Fuzzing, Validate JSON,
Lint Workflows and Card Test Coverage are `pull_request`-only
workflows and never ran on that content anywhere** - there is no
post-merge net for them. Contrast: fork PR #1319 (same author, same
fork, merged 2026-12-12) had every workflow complete green at its
final head - the variable is whether the workflows get to start
before tide merges. The class is not fork-specific in its damage but
fork-specific in its signature: a same-repo branch merged before its
checks complete leaves pending or cancelled checks on the PR, visible
in the merge box; a fork PR held back by GitHub leaves only the
zero-job `failure` runs this section's mode counts.

**The second instance (PR #1367, merged 2026-12-14T14:26:42Z).** The
class landed again while this section's alarm half stayed unwired,
the same shape at a smaller blast radius: a fork PR
(`ayushdwivedi-stack/console-marketplace`, branch
`docs/registry-format-table-1363`) whose `lgtm` and `approved`
labels landed at 14:25:53-54Z and whose merge followed 49 seconds
later, before any `pull_request` workflow could start. All 6
`pull_request` workflows at its final head `dcde9a69` (created
11:14:45Z) flipped to `failure` with zero jobs at 14:26:44Z
(49273402621 CodeQL Analysis, 49273402504 JSON Fuzzing, 49273402701
Validate JSON, 49273402713 Python Unit Tests, 49273402569
Marketplace Quality Gate, 49273403057 Copilot DCO; run_attempt 1,
logs 404). Its head carried workflow-file changes against then-main
(the fork's older dependabot setup-node pins in three workflow
files), the exact shape the fork-workflow-change protection holds
back. The post-merge `push` runs on merge commit `d697638` covered
only CodeQL, Python Unit Tests and OpenSSF Scorecard - the
`pull_request`-only validation workflows never ran on that content
anywhere, the same no-post-merge-net gap. The mode caught it by hand
the same day (detected reading below); nothing on cron ran the mode
then, which was the SLO 22 gap this section's alarm half closed when
it landed 2026-12-15 (issue #1380's half 2, the `Check for merges no
check ever ran for` step: every patrol run since counts the class on
the daily cron).

**The third instance (PR #1448, merged 2026-12-18T08:28:18Z) - the
landed step's first live catch (issue #1469).** A fork PR
(`Kanzlemar/console-marketplace`, branch `fix/issue-1444`) added the
pods-overview dashboard; `lgtm` and `approved` landed 08:26:35Z and
tide merged 103 seconds later, before any `pull_request` workflow
could start. All 7 `pull_request` workflows at its final head
`df23731dfc` (created 08:19:38Z) flipped to `failure` with zero jobs
at 08:28:19Z (Marketplace Quality Gate, Python Unit Tests, Validate
JSON, JSON Fuzzing, Console Render Smoke Test, CodeQL Analysis,
Copilot DCO; run_attempt 1). The Dec-18 08:19:50Z patrol ran clean
because its 26h window opened 06:19Z, ninety-one minutes before the
push - the Dec-19 patrol (50464419182) is the wired step's first
detected window since it landed, and it behaved exactly as specced:
`run_count=7, status=detected` in the record, issue #1469 filed,
patrol reddened. Unlike both earlier instances, this one's unvalidated
content was **broken**: the landed dashboard carried `id`/`width`/
`height` card keys with no `layout`, and its registry entry sat under
a top-level `dashboards` key nothing reads - the push-event Python
Unit Tests run at merge commit `c0e44304` failed 14 tests (run
50257082211). The fix-forward landed the same day (issue #1449, PR
#1450, commit `f3c68b2`: the dashboard rewritten to the
`kc-dashboard-v1` shape and registered under `items`), and the
post-fix main runs are green. Triage re-verified 2026-12-19 at both
ends: the merge-commit tree reproduces the 7 shape/reachability
failures the PR-gating suites would have caught, and current main
passes the full Python suite (1156 passed), the node suite (458
pass), and `validate_marketplace.py` (0 errors, 104 passed) - the
exact outcome the class's triage steps prescribe.

**Script half (landed).** `scripts/startup_failure_patrol.sh
merged-fork-unvalidated-count` (the fold on #1109, the port of
kubestellar/docs#7929 and kubestellar/console-kb#4199, with the
#1361 head comparison): a three-stage query - a candidates page
(`status=failure&event=pull_request`, server-side
`created=<since>..*` window, `UNVALIDATED_WINDOW_HOURS` default 26h,
walked to a partial page with a 10-page cap that fails loudly rather
than report a partial count), then one
`repos/<repo>/actions/runs/<id>/jobs` `total_count` per candidate
(`per_page=1`, the ceiling bypass), then - for each zero-job run -
the PR resolution that compares the run's head to the PR's current
head (issue #1361, the docs #7953 / console-kb #4213 false-positive
fix): `repos/<repo>/commits/<sha>/pulls` first, the
`repos/<repo>/pulls?head=<owner>:<branch>&state=all` fork recovery
when that answers empty or dies (a dead first query's stderr reaches
the log before the retry reuses the scratch file; the
commits-association endpoint returns an
empty array for fork-PR head commits - the documented blind spot;
fork PRs are the entire class this mode targets; the head ref's
owner segment is the fork's OWNER only, verified live: the
full-name form answers empty). A zero-job run at a SUPERSEDED head
(the approved-mid-flight shape: pre-approval pushes leave identical
zero-job records while the merged content ran the full suite green
at its final head) and a run whose PR closed unmerged (content never
landed) do NOT count; a dead or empty PR resolution still counts, so
an unresolved lookup never reads as an exclusion. The mode prints
`run_count=<N>` plus `status=clean|detected` where N is the count of
runs at PR final heads. A non-zero count is the detected state, not
a mode failure: exit 0 (the alarm branch belongs to the caller - the
same polarity stuck-queued-count carries). Exits 1 on a dead or
unparsable query at the first two stages, a capped candidate walk,
or a non-numeric window, so a dead query can never read as a clean
window. The seventeen-case regression section (`u1`-`u17`, `u12`-`u17`
the #1361 classifier cases) in `scripts/test_startup_failure_patrol.sh`
pins every arm: the candidates query shape, the per-run jobs
classification, the detected and clean outputs, the dead-query and
dead-jobs-query refusals, the unparsable-total refusal, the
malformed-window refusal, the missing-env refusal, the window
override, the page-cap refusal, the four head-comparison
verdicts (final-head counts, superseded-head and closed-unmerged do
not, fork recovery resolves, unresolved counts), and the
query-parameter encoding of the recovery's head value (u17: a branch
name carrying `&` cannot inject a second `head=` key - GitHub
applies last-wins to repeated keys - and steer the resolution at
another PR, and a dead first resolution query's stderr reaches the
log rather than being truncated by the retry's redirect). The
recovery's head value is percent-encoded as a QUERY PARAMETER (`%`,
`:`, `/`, `&`, `=`, `;`, `#` and `+` escaped): both segments come
from the Actions API's `head_repository`/`head_branch` columns,
i.e. from the PR author, so neither may be trusted as pre-encoded.

**Workflow half (landed, issue
[#1380](https://github.com/kubestellar/console-marketplace/issues/1380)).**
The mode runs on the patrol's daily cron: a `Check for merges no check
ever ran for` step in the patrol job of
`.github/workflows/startup-failure-patrol.yml`, carrying the console
guard (`if: always() && steps.list.outcome == 'success'`, issue
#1330's shape, so a burst-step failure above it cannot skip the
measurement while a dead list query still skips it honestly), with
`env: GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}` and `REPOSITORY: ${{
github.repository }}`, running
`COUNT_LINES=$(scripts/startup_failure_patrol.sh
merged-fork-unvalidated-count)`, publishing `count=`/`status=` to
`$GITHUB_OUTPUT` before any alarm branch (issue #1317's shape), and on
a non-zero count deduplicating its alarm onto the stable title
`Workflow failure: merge no check ever ran for` through the tested
`select-tracker` mode (`export SEARCH_TITLE="$TITLE"`), then exiting 0
with the record's `unvalidated_status`/`unvalidated_action` legs carrying
the detected window (issue #1471's fix retired the exit-1-by-design
contract, so a red job means only a broken patrol). The step's alarm body
carries the repo, the detected timestamp, the run count, and the
by-hand command below. The manual command below stays the
cross-check; the drift pins hold the wired state documented in both
directions.

**The outcome record carries the third window (issue #1400, the
[#1317](https://github.com/kubestellar/console-marketplace/issues/1317)
stuck-legs shape).** The patrol's `STARTUP_FAILURE_PATROL_SUMMARY` line
describes every window a patrol run measures: `unvalidated_status`
(`clean`/`detected`/`query_error`) and `unvalidated_run_count` sit
after the stuck block, with `unvalidated_action`
(`none` - measured clean, filed nothing; `issue`/`comment` - the
unvalidated tracker's two filings; `unknown` when unset, never `none`)
naming what the unvalidated arm's own branch did, because the burst
arm's `PATROL_ACTION` cannot speak for it (the #1335 class on the
third window). Read `status: pass` with `unvalidated_status: detected`
as a detected unvalidated-merge window, never as an all-clear; read
`unknown` on any unvalidated leg as "not measured", never as
`clean`/`0`/`none`; and read `unvalidated_status: query_error` as the
dead-query state that exits the summary step non-zero. A bound status
outside the `clean`/`detected`/`query_error` vocabulary and a bound
action outside `UNVALIDATED_ACTION_VOCABULARY` both read `query_error`
at error level and exit 1 after the record is emitted, and the
status/action pair must cohere with the arm's step gating (a clean
window pairs `none`/`unknown`, a detected window never pairs `none`, a
`query_error` window never carries a measured action). The script half
is landed: the legs, their vocabulary guard and their coherence
refusals live in `scripts/patrol-modes/patrol-summary.sh`, held by the
regression suite and by `tests/outcome-record-action-legs-drift.test.mjs`.
The workflow half landed too (issue #1400's wiring): the
`Write patrol outcome record` step runs after the
`Check for merges no check ever ran for` step, so the step's own
detected state reaches the record, and it binds
`UNVALIDATED_STATUS`/`UNVALIDATED_RUN_COUNT`/`UNVALIDATED_ACTION` from
the unvalidated step's outputs with the stuck step's outcome mapping
(the unvalidated step's branches write `action=none`/`action=comment`/
`action=issue` before the exit each precedes, the stuck step's #1335
shape) - a clean window reads `clean`/`0`/`none` and a detected one
`detected`, never `unknown`, while a dead query still maps to
`query_error` and a skipped step to `unknown` (not measured).

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh merged-fork-unvalidated-count
```

The default 26h window's reading moves with the residue, so re-read
the mode before trusting any recorded number: the reading recorded
here at 2026-12-14T22:00Z is `run_count=6, status=detected` (PR
#1367's six zero-job runs at its final head, the second instance,
merged inside the window at 14:26:42Z). The earlier instance's
residue reads clean on the default window (PR #1305 merged 2026-12-11,
older than 26h); widen the window to measure both:

```bash
REPOSITORY=kubestellar/console-marketplace \
  UNVALIDATED_WINDOW_HOURS=168 \
  GH=gh scripts/startup_failure_patrol.sh merged-fork-unvalidated-count
# -> run_count=12, status=detected at 2026-12-14T22:00Z (both
#    instances' final-head residue: 6 from PR #1305, 6 from PR #1367;
#    the mode counted 13 for #1305 alone before the #1361 head
#    comparison landed, which also counted the superseded
#    pre-approval head)
```

### Triage

1. A detected window means a merge landed content no check validated.
   Read the merged PR's diff: the push runs that DID complete (CodeQL,
   Python Unit Tests, OpenSSF Scorecard run on `push` to `main`) cover
   part of the suite, so the unvalidated surface is the
   `pull_request`-only workflows' (TypeScript Unit Tests, Marketplace
   Quality Gate, JSON Fuzzing, Validate JSON, Lint Workflows, Card
   Test Coverage).
2. Backfill the validation by hand from a checkout of the merge
   commit: `node --test 'tests/**/*.test.mjs'`,
   `python3 -m pytest tests/`, `python3
   scripts/validate_marketplace.py`, `bash
   scripts/test_startup_failure_patrol.sh` - the same suites the
   PR-gating workflows run.
3. The durable fix is upstream, not repo-local: leave `/ok-to-test`
   or click "Approve and run" on a fork PR **before** `lgtm`/`approved`
   (a maintainer discipline), or make tide's merge query exclude PRs
   whose workflows never started (an org-level prow-config change,
   kubestellar/infra). The docs sibling's #7929 records the same
   owner-decision boundary.

## The registry pin that names no branch commit (squash-merge orphan class)

Every `downloadUrl` in `registry.json` is pinned at a single immutable
commit SHA (the single-SHA invariant,
`tests/test_registry_single_sha_invariant.py`), and that pin - not the
working tree - is what console users download. A pin that names a
**branch** commit is correct while the PR is open, but a squash merge
lands a *different* commit on `main` carrying the same tree: the pinned
SHA is then reachable only through GitHub's undocumented
`refs/pull/<n>/head` retention, which a plain `git clone` cannot fetch
by name and which GitHub does not guarantee. The landed instance is PR
#1333 (issue #1332's graduation): its re-pin step pinned the branch
commit `e6a697c`, the hive's automerge landed the PR as a squash
(`2cb2510`, single parent), and the branch was deleted on merge. The
next content check stayed green for three reasons that each look
correct in isolation - the squash carried a byte-identical tree (so
`check_pinned_content` matched), the raw URLs kept answering through
the hidden ref (so `check_download_urls` saw 200s), and the offline
git-fallback path degrades to a visible skip on any clone that lacks
the orphaned commit (so no gate read the skip as a finding). What was
lost: every fresh shallow clone now warns `offline and pinned commit
e6a697cacfda not in local git - skipped` on all 77 entries, and the
registry's durability rests on a ref no clone, backup, or documented
GitHub contract provides.

**Status: detected and re-pinned (2026-12-13).** The guard is
`check_pinned_ref_reachability` in
`scripts/validate_marketplace_lib/url_safety.py`, wired into static mode
beside `check_pinned_content` (it runs in every mode, so the fast
static job reports it on the PR that introduces an off-main pin). It
reads the local clone - the same evidence CI has: the registry's shared
pin must be an ancestor of the default-branch tip (`git merge-base
--is-ancestor`, with the `origin/<branch>` remote-tracking ref as the
tip when the local branch is absent). Warning-only, matching the
warning-first convention the owner ruled for new detector classes
(#1200): an off-main pin still *serves* (the sibling content check owns
byte equality), so it is a durability hazard, not a broken download.
The remediation is the re-pin CONTRIBUTING.md § Re-pinning the registry
already documents: cut the pin at the landed `main` commit. The
2026-12-13 remediation re-pinned all 77 entries at `2cb2510` (verified
live: all 77 raw URLs at the new pin serve bytes identical to the tree,
all `sha256` digests match).

### Detecting it manually

```bash
python3 scripts/validate_marketplace.py --mode static
```

The `pinned-ref-reachability` line is the verdict:
`OK ... reachable from the default branch tip` (healthy),
`WARNING ... NOT reachable from the default branch tip` (the orphan
class - re-pin), or `WARNING ... skipped` (the local clone cannot
answer: shallow without the pinned commit, or a detached checkout;
never read a skip as an all-clear). The unit suite
`tests/test_url_safety_pinned_ref_reachability.py` pins all three
verdicts and both visible-skip arms, and
`tests/test_validate_marketplace_main.py`'s wiring arm holds the CLI
call itself so the gate cannot silently stop running it.

The verdict is only as good as the clone it reads: the check answers
from LOCAL git, and a `fetch-depth: 1` checkout contains nothing below
the tip, so even a healthy on-main pin reads as `skipped`. The nightly
Auto-QA run's first execution after the check landed (2026-12-13,
issue #1343) hit exactly that - the pin `2cb2510` was on `main`, but
the default shallow checkout never contained it, so the check skipped
and Auto-QA filed the skip as a finding with no defect behind it.
Every validator-carrying job now checks out full history
(`fetch-depth: 0` in `marketplace-auto-qa.yml` and both
`marketplace-quality.yml` jobs, the same shape
`card-test-coverage-check.yml` already used for its own local-history
query), pinned by
`tests/pinned-ref-reachability-checkout-drift.test.mjs`: a `skipped`
verdict from a CI run is now a real signal (network-shallow or a
detached oddity), not the clone shape.

### Triage

1. Confirm the shape before re-pinning: `git cat-file -t <pin>` answers
   locally on a full clone (or `gh api repos/kubestellar/
   console-marketplace/commits/<pin>` anywhere), and
   `git merge-base --is-ancestor <pin> origin/main` exits non-zero for
   the orphan class. If the pin *is* on `main`, the warning is a clone
   artifact (stale remote-tracking ref) - fetch and re-run before
   acting.
2. Re-pin per CONTRIBUTING.md § Re-pinning the registry at the landed
   `main` commit (the single-SHA invariant forces the lockstep rewrite
   of all entries; the snippet refreshes every `sha256` alongside).
   Verify with the static scan and one live fetch of any `downloadUrl`
   at the new pin.
3. The class arrives with the *merge shape*, not the PR: a re-pin
   commit on a branch is only durable if the PR lands as a merge commit
   or rebase that carries the branch commit to `main`. A squash merge
   orphans it. The guard exists precisely because the merger's shape
   choice is not visible to the re-pinner; when this warning fires
   within minutes of a merge, the squash is the cause and the re-pin is
   the whole fix.

## The retired workflow whose badge never cleared (stale-badge ratchet class)

Issue #766 closed on 2026-09-21 with the resolution "the badge will
clear once a maintainer triggers a passing run", naming the exact
dispatch command - and that final step never ran. The retired `Unit
Tests` workflow (id 286081699, the `workflow_dispatch`-only no-op
`.github/workflows/unit-tests.yml` restored by PR #767) has exactly
one recorded run ever: the 2026-05-30 failure (`26688602838`, run of
`fix-159`). GitHub pins a workflow's badge to its **newest run's
conclusion**, so the badge has read `failing` for the entire life of
the restored no-op. All real unit-test coverage lives in
`python-unit-tests.yml` and `ts-unit-tests.yml` (both green), so the
red badge is not a signal about any test suite - it is the residue of
a retired workflow's unrun closing step.

**Why a ratchet and not a fix:** clearing the badge needs one of two
owner-only steps - a dispatch (`gh workflow run unit-tests.yml --repo
kubestellar/console-marketplace`) that records a passing run, or the
disable API call that removes the workflow from the badge surface
altogether - and agent tokens are denied the Actions write scope both
need (re-verified as HTTP 403 `mode_denied` on #1334's filing). What
an agent lane *can* land is the observability around the owner step:
the owner ruled on #1334 (2026-12-13, `/hive decision approve`):
**"approve as a ratchet: record the baseline now, fail only on
increases, warning-only for one release then enforce"**.

**Script half (landed).** `scripts/startup_failure_patrol.sh
badge-ratchet` (issue #1334): counts the retired workflow's runs with
conclusion `failure` over the Actions API's server-computed
`total_count` (`per_page=1`, so a census larger than any client page
still counts exactly - the #846 page-ceiling class, closed by
construction), prints one `red_runs=<N>` line plus a
`BADGE_RATCHET_SUMMARY: {json}` record, and compares the count against
the committed `BADGE_RATCHET_BASELINE` (1 at the landing: the
2026-05-30 failure). At-or-below the baseline is the recorded state
and exits 0 - the red badge itself is carried debt, exactly the shape
`jscpd-baseline.json` carries. An **increase** - a new failing run of
a retired workflow, the one event that could redden the badge after a
maintainer clears it - exits 1, reddening the patrol job (which the
`#1471` exit-0 contract makes mean "broken patrol" and the failure
monitor then files on); during the ruling's one-release grace period
it instead logged a `::warning::` naming the maintainer dispatch and
exited 0 - the `WARNING_ONLY` shape the #1200 gate landed. The grace
period closed 2026-12-22 and `BADGE_RATCHET_WARNING_ONLY`'s default
is now `false` (the enforcement flip, below). A failed or unparsable
query exits 1 so a dead query can never read as an at-baseline pass.
The twelve-case
regression section in `scripts/test_startup_failure_patrol.sh` pins
every arm (at-baseline, below-baseline, the warning-side increase
under the override and the enforced-side increase under both the
override and the flipped default, dead query, unparsable total,
non-numeric baseline, missing env, baseline override, query shape).

**Workflow half (landed).** The mode is invoked by the patrol job's
`Check the retired Unit Tests badge ratchet` step in
`startup-failure-patrol.yml` (the daily 08:13 UTC cron), carrying the
console guard shape (issue #1330): `if: always() &&
steps.list.outcome == 'success'`, so a failure in any burst step above
it cannot skip the ratchet while a dead list query (the shared API
path) still skips it honestly.

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh badge-ratchet
```

`red_runs=1` at the landing baseline is the recorded state. To eyeball
the raw census the mode reads:

```bash
gh api "repos/kubestellar/console-marketplace/actions/workflows/286081699/runs?per_page=5" \
  --jq '{total: .total_count, newest: .workflow_runs[0] | {conclusion, created_at}}'
```

### Triage

1. **An increase (a new failing run):** a retired workflow_dispatch-only
   no-op has no trigger but a manual dispatch, so a failing run means
   someone dispatched it and the no-op itself failed - read the run's
   log; the no-op's single echo step failing is an Actions incident,
   not a repo regression. After the state is understood, a maintainer
   dispatch records a passing run and the badge clears; lower
   `BADGE_RATCHET_BASELINE` in the same change (the ratchet-down move).
2. **The standing red badge (at or below baseline):** the debt the
   ratchet carries. It clears the day a maintainer runs the #766
   closing step - `gh workflow run unit-tests.yml --repo
   kubestellar/console-marketplace` (records a passing run) or the
   disable API call (removes the workflow from the badge surface):
   then lower `BADGE_RATCHET_BASELINE` to 0 in the same change.
3. **The enforcement flip (landed 2026-12-22):** the one-release
   grace period the ruling prescribed is closed, and
   `BADGE_RATCHET_WARNING_ONLY`'s default is `false` in
   `scripts/patrol-modes/patrol_lib.sh` - the same one-line flip the
   #1200 gate's grace period prescribed (that flip landed as PR
   #1299). The flip's evidence, recorded here per the ruling's own
   wording: this repository has no releases or tags, so the
   main-branch carry window is the operative reading of "one green
   release window" (the reading the SLO 19 status note established
   for #1200's flip); the ratchet has been carried by ten
   consecutive green patrol runs since its landing (08:13 UTC cron,
   2026-12-13 through 2026-12-22: 49086939298, 49244570530,
   49497507828, 49752659885, 50009161310, 50255770448, 50464419182,
   50601071307, 50759681177, 51009530402), each emitting the same
   at-baseline record (`red_runs 1, baseline 1`) with the warning arm
   never firing once; nine days elapsed since the landing (the
   #1200 flip rested on two days and 13 green runs); and the live
   census is unchanged at the recorded baseline (verified against
   the Actions API at the flip: `total_count: 1`, the 2026-05-30
   failure 26688602838, the retired workflow's only run of any
   conclusion). The regression cases hold on both sides of the flip
   by construction (b5 warning-side, b6 enforced-side, unmodified).

## An event-triggered workflow failing at startup (event-caller class)

The burst class above scopes to `pull_request_target` workflows; the
liveness class scopes to `schedule:`-bearing files; the stuck-queued
class scopes to runs that never concluded. The hole between all
three: **an event-triggered workflow that delegates its entire job
body to a `kubestellar/infra` reusable and concludes
`startup_failure`** on an `issues`, `issue_comment` or
`pull_request` event. Seven workflows in this repository have exactly
that shape - `add-help-wanted.yml` ("Add Help Wanted Label"),
`ai-fix.yml` ("AI Fix with Copilot"), `assignment-helper.yml`
("Assignment Helper"), `copilot-dco.yml` ("Copilot DCO"),
`feedback.yml` ("Feedback Wanted"), `greetings.yml` ("Greetings")
and `label-helper.yml` ("Label Helper"), all delegating to reusables
at pinned SHA `220beeeb` - and no startup-failure detector this
repository ran could see any of them fail at startup, four layers
deep:

1. **The patrol's burst projection.** `list-runs` queries
   `status=startup_failure` with no `event=` server-side filter and
   selects `.event == "pull_request_target"` inside its `--jq`
   projection, so an `issues`, `issue_comment` or `pull_request`
   run is dropped by the projection before the alarm branch sees
   it. That select is EVENT-scoped, not file-scoped: a workflow that
   also carries a `pull_request_target` trigger (greetings, ai-fix)
   has its non-`pull_request_target` runs dropped exactly like the
   pure event callers - which is why both dual-trigger workflows
   are watch-table members (the mcp #1715 class boundary
   correction; the fold's first cut excluded any file carrying a
   `pull_request_target` trigger and thereby left the class's own
   recorded instance, greetings, outside the detector that was
   built for it).
2. **The scheduled-workflow liveness table.** `WATCHED_SCHED` keys
   on `schedule:`-bearing files only; an event-triggered workflow
   has no cadence to go stale against.
3. **The stuck-queued detector.** `stuck-queued-count` counts runs
   still `queued`; a `startup_failure` run has *concluded*, so it is
   not in that window either.
4. **The alert's `workflow_run` watch list.** A `workflow_run` arm
   can never observe a `startup_failure` source run anyway (GitHub
   never dispatches the downstream run, proven in console-kb#3980
   and cited by this repository's own patrol header), so the watch
   list is not the vehicle for this class at any conclusion.

The class has a confirmed real-world instance in this repository:
**`greetings.yml` sat in continuous `startup_failure` on every
`issues` event for 28.6 hours before a chance agent audit found
it.** From 2026-06-30T17:23:58Z through 2026-07-01T21:59:06Z, five
`issues`-triggered Greetings runs (28463194874, 28470417829,
28470499435, 28476070115, 28550492523) concluded `startup_failure`
with zero jobs - the stale `1a04a3fd` infra pin, the same shape
console #20039 recorded and the same shape the four
`pull_request_target` callers' Dec 2026 burst carried. The finding
issue [#355](https://github.com/kubestellar/console-marketplace/issues/355)
was filed at 21:59:03Z - the exact minute of the *last* failure,
**28.6 hours after the first**, by a ci-maintainer agent pass, not
by any detector; the fix
[#356](https://github.com/kubestellar/console-marketplace/issues/356)
inlined the greeting job (the reusable call was later restored at
the bumped pin `220beeeb` the watched files now share). Greetings'
`pull_request_target`-event failures in that window were the burst
class the patrol exists for; its `issues`-event failures - and
every failure the five pure event callers above can ever produce -
fell between all of the detectors, and still did until this class's
detector landed. Greetings' own `issues`-event runs stayed outside
the detector too until the watch table grew the dual-trigger
correction above, because the fold's first class boundary excluded
the whole file for carrying a `pull_request_target` trigger.

The failure mode is structural, not historical: all five delegate
their entire job body to `kubestellar/infra` reusables at pinned
SHA `220beeeb`, the same shape that produced both recorded incident
classes in this repository. A future infra pin bump, a callee
contract change, or another permissions reshape lands each of these
workflows back in the June 30 shape: green in the Actions tab's
default view (old runs pushed off page one by newer triggers),
silent everywhere else, and the only detection a human or agent
happening to query run conclusions - the #355 filing took 28.6
hours of that luck.

Verified 2026-12-17: the five pure event callers hold zero
`startup_failure` runs ever and their newest runs are
`success`/`skipped` - which is
when the detector should land, before the first instance on these
files, the same reasoning the stuck-queued detector (#1308), the
liveness job (#1169) and the merged-fork-unvalidated detector (the
fold on #1109) used. The two dual-trigger members are the opposite
case: greetings' five `issues`-event runs ARE the class's recorded
instance (#355), and ai-fix's 100 `startup_failure` runs on record
are all `pull_request_target`-event ones the burst projection
counts - the table covers both so the next `issues`-event failure
on either file is detected rather than excluded by trigger shape. This is the console-marketplace port of the
org-wide class filed as console-kb #4311, kubestellar/console
#26039, kubestellar/kubestellar-mcp #1712 and homebrew-tap #1108.

**Script half (landed).** `scripts/startup_failure_patrol.sh
event-caller-failure-count` (the fold on #1426, the port of the
merged kubestellar-mcp #1714 / console-kb #4312 /
console #26050 siblings): counts the window's `startup_failure`
runs whose workflow name is in the script's
`EVENT_CALLER_WATCH_TABLE` (scripts/patrol-modes/patrol_lib.sh; the
seven `file|name` rows - the five pure event callers plus the two
dual-trigger callers whose `issues`-event runs the burst
projection's event-scoped select drops; name column keyed on the
Actions API's reported workflow name), over `EVENT_CALLER_WINDOW_HOURS` (default
26, the one-daily-slot-plus-slack shape) with BOTH window ends
bounded server-side (`created=<since>..<until>` - an open-ended
`..*` page serves the repository's *newest* matching runs, which
with 560 `startup_failure` runs on record would serve December
`pull_request_target` runs on page 1 of a June-window by-hand query
and count zero watched names, the exact false clean the mode exists
to prevent), the name filter riding the `--jq` projection (the same
split the burst class uses; `?workflow_id=` would need one call per
watched workflow), the list-runs page walk (`per_page=100`, a
partial page ends the walk, a cap-exhausted walk is fatal with both
numbers - the #1248/#1515 contract, never a truncated clean),
prints one `run_count=<N>` line plus one `status=clean|detected`
line, exits 0 whether the count is zero or non-zero (a non-zero
count is the detected state - the alarm branch belongs to the
caller) and exits 1 on a failed or unparsable query, a malformed
`EVENT_CALLER_WINDOW_HOURS`/`EVENT_CALLER_MAX_PAGES`, or a
page-cap-exhausted walk - a dead query can never read as a clean
window. The watch table is pinned in both directions by
`tests/event-caller-watch-table-drift.test.mjs`: an entry whose file
or name no longer matches the workflow tree fails, an eighth
event-triggered infra-delegating caller that no other detector
covers lands un-enumerated, and the two dual-trigger members are
held in the table by their own pin (a re-application of the
file-scoped pull_request_target exclusion fails the suite, so the
class's recorded instance cannot be excluded from its own detector
again). The thirteen-case regression section
(`scripts/patrol-suite/event-caller-failure-count.test.sh`, sourced
by the flat suite) pins the query shape, the polarity, both refusal
shapes and both page-cap arms.

**Workflow half (landed).** The mode is invoked by the patrol job's
`Check for event-caller startup failures` step in
`startup-failure-patrol.yml` (between the unvalidated step and the
summary step), carrying the console guard shape (issue #1330):
`if: always() && steps.list.outcome == 'success'`, so a failure in
any burst step above it cannot skip the event-caller measurement
while a dead list query (the shared API path) still skips it
honestly (its record legs then read `unknown`, never `clean`). On a
non-zero count the step deduplicates its alarm onto the stable
`Workflow failure: event-triggered workflow failing at startup`
title through the tested `select-tracker` mode, labels the tracker
`workflow-failure,bug,lifecycle/frozen` so stale.yml cannot
auto-close it, and exits 0 with the record's `event_caller_status`/
`event_caller_action` legs carrying the detected window (issue #1471's
fix retired the exit-1-by-design contract, so a red job means only a
broken patrol).
The outcome record carries the window's verdict in its
`event_caller_status`/`event_caller_run_count` legs and the arm's
filing in its `event_caller_action` leg (the #1317/#1335/#1400
shape one window over: absent means `unknown`, never `clean`/`0`/
`none`; vocabulary-guarded; status/action pair coherence refused
after emission), bound by the `Write patrol outcome record` step
from the step's outputs with the `|| 'unknown'` outcome mapping.
`tests/event-caller-wiring-drift.test.mjs` holds this paragraph,
the SLO row and the README row to the wired state in both
directions, the same shape the stuck-queued wiring pins hold.

**Recovery half (both halves landed, issue
[#1446](https://github.com/kubestellar/console-marketplace/issues/1446)).**
The alarm step above fires only on a detected window, so on a clean
window the open tracker would wait forever for the all-clear its own
close condition names - the exact gap the burst arm's `Comment clean
window on open tracker` step closed for the burst tracker (the #1238
folded finding), reproduced on this arm because the arm landed with
its alarm half only. The patrol's burst all-clear step cannot serve
this class: it is gated on the *burst* window's `run_count`, searches
the *burst* dedup title, and renders the burst `CLEAN_WINDOW_HEADING`
(`## Clean window: pull_request_target startup_failure burst`) - a
maintainer closing this tracker on that comment would close it on
evidence about a different class. The all-clear is now wired: the
`Comment clean event-caller window` step in
`startup-failure-patrol.yml` sits immediately after the alarm step,
gated on the measured clean window
(`steps.event-caller.outputs.count == '0'`, never a bare outcome - the
alarm step exits 0 on both clean and detected windows), reuses the
tested `select-tracker` mode to find the open tracker, and delegates
body rendering to the `event-caller-clean-window-body` mode of
`scripts/startup_failure_patrol.sh`: it renders this class's all-clear
body (the class-specific heading above, the repository, the window -
`EVENT_CALLER_WINDOW_HOURS`, the arm's own constant, never the burst
`LOOKBACK_HOURS`, so the all-clear attests the window the arm
measured - the timestamp, the optional patrol run link, and the
human-closes rule), exits 1 only on a missing `REPOSITORY`, and
deliberately does not close the tracker: ending an incident stays a
human act. Its regression section lives in
`scripts/patrol-suite/event-caller-clean-window-body.test.sh` (the
heading is pinned to never be the burst heading), the mode-registry
derivation gate holds its three lockstep sites, and
`tests/event-caller-clean-window-drift.test.mjs` holds the wired
state of this paragraph and the triage step's note in both
directions: while the workflow step invokes the mode, the by-hand
caveat must stay gone; if the step ever stops invoking it, the same
test forces this paragraph and the triage note back to the by-hand
state (the both-directions shape every wiring pin in this runbook
carries).

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh scripts/startup_failure_patrol.sh event-caller-failure-count
```

A non-zero count is the alarm. To eyeball the raw data the mode
reads:

```bash
gh api "repos/kubestellar/console-marketplace/actions/runs?status=startup_failure&created=<since>..<until>&per_page=100" \
  --jq '.workflow_runs[] | select(.name as $n | ["Add Help Wanted Label","AI Fix with Copilot","Assignment Helper","Copilot DCO","Feedback Wanted","Greetings","Label Helper"] | index($n)) | [.id, .name, .created_at, .html_url] | @tsv'
```

### Triage

1. A `startup_failure` run has no jobs and no logs, so there is
   nothing to read in the run itself: the evidence is the conclusion
   plus the caller's `uses:` line. Read the failing workflow's
   `uses:` pin against `kubestellar/infra`'s tree at that SHA - a
   reusable that no longer exists at the pinned ref is the #567/#877
   nonexistent-callee shape (confirm the reusable exists at the
   pinned SHA before re-pinning).
2. An infra pin bump, a callee contract change, or a repository
   Actions policy change rejecting the event type are the three
   recorded causes. Several kubestellar repositories failing the
   same reusable in the same window is an org-wide infra or policy
   event, not repo-local: corroborate before changing anything, the
   same rule the burst class carries.
3. Fix the caller (bump the pin to a ref where the callee exists,
   or inline the job the way #356 did for greetings), then let the
   next patrol run measure the clean window. The tracker's close
   follows the same all-clear contract the burst trackers carry, now
   wired end to end by [issue
   #1446](https://github.com/kubestellar/console-marketplace/issues/1446)'s
   two halves: **the `Comment clean event-caller window` step posts
   the all-clear on the patrol's cron whenever the measured window is
   clean** (`steps.event-caller.outputs.count == '0'`). The alarm step
   fires only on a detected window, and the burst all-clear step
   (`Comment clean window on open tracker`) is gated on the *burst*
   window's count and renders burst-specific text, so it can neither
   select this tracker nor attest this class's window. Between patrol
   runs, the all-clear can still be posted by hand on the open tracker
   once a patrol run's record reads `event_caller_status: clean` (or
   the mode below reads `run_count=0, status=clean`):

   ```bash
   REPOSITORY=kubestellar/console-marketplace \
     GH=gh scripts/startup_failure_patrol.sh event-caller-clean-window-body
   ```

   renders the comment body (the class-specific heading, the window,
   the human-closes rule); a maintainer closes the tracker with that
   comment as the evidence. The workflow step invokes this same mode
   with `PATROL_RUN_URL` set, and
   `tests/event-caller-clean-window-drift.test.mjs` holds this
   paragraph to whichever state is true.


## A green run whose first-attempt failure the retry erased (masked-flaky class)

Every alerting layer this repository has keys on a run's CONCLUSION:
`workflow-failure-issue.yml` fires on `conclusion == 'failure'`, the
watcher watches the monitor, and the patrol's arms query concluded
failure states. A green `console-render-smoke.yml` run whose Playwright
test failed its FIRST attempt and passed only on the retry
(`retries: 1` in console's pinned `playwright.config.ts`, CI-only) is
recorded as `tests_flaky: 1` in the run's
`RENDER_SMOKE_SUMMARY` record - and nothing reads that leg: the
record's fixed-key contract (SLO 15) has no consumer for the flaky
count, the workflow stays green so no alert fires, and the Summary-tab
table shows the count with no interpretation. A one-run flake is
normal CI noise. A STREAK is a real defect wearing green: the same
test failing its first attempt on every run means the tested surface
has a deterministic or load-dependent bug that the retry happens to
paper over on the second page load, and the only observable that
distinguishes the two - the streak of consecutive flaky-bearing green
runs - was invisible until the mode below landed.

**The recorded instance (measured 2026-12-29, the mode's filing
evidence):** the dashboard `"nodes-overview"` render test
(`e2e/marketplace-smoke/marketplace-render.spec.ts:140`, the test the
smoke sample generates for the `nodes-overview` dashboard entry) has
failed its first attempt with the IDENTICAL error on 26 consecutive
green runs from run [51282757542](https://github.com/kubestellar/console-marketplace/actions/runs/51282757542)
(2026-12-23T08:06Z, the first fully-deterministic day) through run
[52448552310](https://github.com/kubestellar/console-marketplace/actions/runs/52448552310)
(2026-12-29T04:25Z): `Minified React error #311` - "Should have a
queue. You are likely calling Hooks conditionally" - thrown from the
`node_status` unified card's data-hook call chain, caught by the card
error boundary, and logged as
`[DynamicCard:smoke-nodes-overview-0] Render error`. Every one of
those runs concluded `success` with `tests_flaky: 1` in its record.
Two cancelled PR-leg runs interleaved on 2026-12-27
([52075029671](https://github.com/kubestellar/console-marketplace/actions/runs/52075029671),
[52074123036](https://github.com/kubestellar/console-marketplace/actions/runs/52074123036),
the `concurrency` group's `cancel-in-progress` on `pull_request`)
carry `tests_flaky: 0` because they were cancelled before the test
step ran, so the mode's consecutive-streak reading over ALL completed
runs is 13 (broken by the cancels) while the success-only census is
26 - both are true, and the tracker body carries both numbers. The
flake was intermittent before 2026-12-23 (first-attempt failures on
2026-12-18, 20, 23 among clean runs) from the day the dashboard
landed in the sample (2026-12-17, PR #1424's `0f1be34`), turning
deterministic on the 2026-12-23 08:06Z scheduled run with no
repository-side change in the window - the trigger is the pinned
console build's chunk-load timing, not marketplace content.

**Root cause (console-side, outside this repository's tree):** the
`node_status` card type is rendered by the pinned console's
`makeUnifiedEntry('node_status')` adapter
(`web/src/components/cards/cardRegistry.core.ts`), which mounts
`UnifiedCard` DIRECTLY - bypassing `UnifiedCardAdapter`, the only
consumer of `useDataHookRegistryVersion()`'s remount key. `main.tsx`
renders the app first and dynamic-imports
`lib/unified/registerHooks` (~300 KB) in the background, so
`UnifiedCard`'s first render can precede hook registration:
`useHookDataSourceInternal` then returns the loading result WITHOUT
calling the registered hook (fewer React hooks), and when
registration lands mid-instance the next render calls `useNodes()`
whose `useState` calls grow the hook count of a LIVE component
instance - the exact Rules-of-Hooks violation React error #311
reports. The second attempt passes because the page reloads and the
registration has usually completed before the card mounts. The fix
belongs in kubestellar/console (make the `makeUnifiedEntry` adapter
consume the registry-version remount key, or register the resource
hooks synchronously); nothing in this repository can fix it, only
detect it - which is what the mode below does.

**Status:** the script half has landed;
`scripts/startup_failure_patrol.sh flaky-render-smoke-count` walks
the newest `FLAKY_RUNS_TO_READ` (default 26, the measured live
streak; at most 100 - the Actions runs endpoint's `per_page` ceiling,
which the endpoint clamps silently, so an over-100 bound is refused
loudly rather than under-walked) completed `console-render-smoke.yml`
runs, reads each run's job log for its `RENDER_SMOKE_SUMMARY` line,
and counts the consecutive flaky-bearing runs from the newest back (a
run whose log carries no record line, or whose record reads
`tests_flaky: 0`, ends the streak honestly: absent evidence is
neither flaky nor clean - and so does a completed run with NO jobs at
all, the cancelled PR-leg or zero-job-failure shape the
conclusion-less `status=completed` walk meets during PR-heavy
windows, whose empty jobs array the mode discriminates from an
unparsable one so the break is a streak-break, never an exit-1 that
would kill the class's only detector). A failed run-list, job or log
query is fatal (exit 1), so a dead walk can never read as a clean
streak. The mode exits 0 on both windows - a non-zero streak is the
detected state, the alarm branch belongs to the caller. The workflow
half - a `Check for masked-flaky green runs` step in the patrol job
invoking the mode, deduping onto the stable
title "Workflow failure: render-smoke flaky streak behind green runs"
through the tested `select-tracker` mode, exiting 0 on a detected
window, and binding the `FLAKY_RENDER_SMOKE_STATUS` /
`FLAKY_RENDER_SMOKE_STREAK` / `FLAKY_RENDER_SMOKE_ACTION` legs in the
outcome record with the #1317/#1335/#1400 polarity - needs a
workflows-permission lane; the exact step text follows the
stuck-inprogress step's shape verbatim with the mode, title and leg
names above. Until it lands, the manual check below is the class's
only detector.

### Detecting it manually

```bash
REPOSITORY=kubestellar/console-marketplace \
  GH=gh FLAKY_RUNS_TO_READ=26 \
  scripts/startup_failure_patrol.sh flaky-render-smoke-count
```

A detected window prints `flaky_streak=<N>` then `status=detected`;
a clean window prints `flaky_streak=0` then `status=clean`. The mode
exits 0 in both cases - the streak is the output, not a failure - and
exits 1 only when a query fails or a record leg does not parse (a
completed run with no jobs breaks the streak like a record-less log,
it is not a failure), so a
dead check never reports a false all-clear. To eyeball the raw
evidence the walk reads (one run's record line):

```bash
gh api "repos/kubestellar/console-marketplace/actions/runs/<run_id>/jobs" \
  --jq 'if (.jobs | length) == 0 then "no jobs (cancelled or never-started run)" else (.jobs[0].id | tostring) end' | xargs -I{} \
  gh api "repos/kubestellar/console-marketplace/actions/jobs/{}/logs" \
  --allow-escape-sequences | grep RENDER_SMOKE_SUMMARY
```

### Triage

1. Read the failing test's name in the run's flaky block (the
   `1 flaky` line under the Playwright verdict): a streak whose every
   member names the SAME test is a deterministic defect (this class);
   a streak with rotating names is runner noise.
2. Open the oldest run of the streak and read its first-attempt error
   text: it names the component and the error code (the recorded
   instance is React #311 from `node_status`'s unified-card path).
3. If the root cause is console-side (the recorded instance is), file
   it in kubestellar/console naming the pinned SHA this repository's
   render-smoke runs exercise, and keep this repository's tracker
   open until the pin bumps past the fix and the streak reads zero.
4. If the root cause is marketplace-side (a dashboard in the sample
   triggers a console bug only for its card set), the fix is the
   dashboard's or the sample's, and the tracker closes when the
   streak reads zero after the fix lands.

### Recovery

Fix the underlying first-attempt failure (there is no
marketplace-side recovery for a console-side hook-order race beyond
bumping the console pin past the console fix). The streak clears on
the first run whose record reads `tests_flaky: 0`; the tracker's
close follows the all-clear contract - a patrol run's record reading
`flaky_render_smoke_status: clean` (or the mode by hand reading
`flaky_streak=0, status=clean`) is the evidence a maintainer closes
on.

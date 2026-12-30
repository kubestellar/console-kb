/**
 * startup-failure-patrol.mjs (lib half)
 *
 * Pure query-shaping, filtering and rendering helpers for the
 * Actions-API `startup_failure` patrol the runbook's spec 1
 * ("Prevention (specs tracked, not implemented)", from #3980)
 * proposes: the only viable detector for the correlated
 * `pull_request_target` `startup_failure` burst class documented in
 * runbooks/incident-response-scheduled-workflow-failure.md.
 *
 * Why a patrol at all: a `workflow_run`-triggered arm can never observe
 * a source run that concluded `startup_failure` — GitHub does not start
 * the downstream run for such a source (proven in
 * kubestellar/console-kb#3980, re-verified 2026-12-04) — so
 * .github/workflows/scheduled-workflow-failure-issue.yml cannot be
 * extended to cover the burst class. The only working detection shape
 * is a scheduled workflow querying the Actions API over a lookback
 * window; that workflow (spec 1, unlanded) calls this module.
 *
 * This file mirrors the lib-module-plus-thin-CLI convention
 * `workflow-failure-notify.mjs`/`lib/workflow-failure-notify.mjs`
 * established for the alert workflow: the pure functions are
 * unit-testable in-process (issue #3398 class) while the thin CLI in
 * scripts/startup-failure-patrol.mjs holds the process plumbing.
 *
 * No exporter, metrics backend, or off-box data flow: the callers print
 * stdout only. The query helper builds a URL; the caller decides how to
 * fetch it (the CLI uses `gh api`, overridable for tests).
 */

import { runCountStatus } from './run-count-status.mjs'

/** Runs the Actions API will return per page (the API's maximum). */
export const PER_PAGE = 100

/** Sanity cap on pagination so a pathological result set cannot loop a
 * scheduled job forever (tap #846: the 2026-12-04/05 burst put 107
 * in-window runs in one repository alone). */
export const MAX_PAGES = 10

/** Default lookback window in hours: slightly more than a day so a
 * daily patrol never misses a burst that straddles two patrol runs. */
export const DEFAULT_LOOKBACK_HOURS = 26

/** The burst class the patrol scopes to: only `pull_request_target`
 * runs. Ordinary scheduled or push startup failures are the alert
 * workflow's own (live) coverage question, not this patrol's. */
export const PATROL_EVENT = 'pull_request_target'

/** Earliest activation instant recorded for the fleet's enabling policies. */
export const DEFAULT_POLICY_CUTOFF_ISO = '2026-12-09T15:27:20Z'

/**
 * The default stuck-run threshold for `stuck-queued-count`, in hours:
 * how old a run still in `queued` must be before it counts as stuck
 * (the run-that-never-starts class, the port of kubestellar-mcp's
 * stuck-queued-count #1552; console #25722 and docs #7905 are the
 * Node siblings). This repository's queue latency is ~0s on every
 * run that starts (the completed runs' `run_started_at` equals their
 * `created_at`), so 6h is far above any legitimate delay while still
 * catching a same-day zombie. The threshold is deliberately
 * independent of DEFAULT_LOOKBACK_HOURS: the lookback bounds a
 * CONCLUDED run's class, this bounds a never-started run's age, and
 * coupling them would widen one by widening the other.
 */
export const DEFAULT_STUCK_THRESHOLD_HOURS = 6

/**
 * Default lookback window in hours for `merged-fork-unvalidated-count`
 * (the merged-without-validation class, the port of docs' #7929): a
 * fork PR merged by tide while its workflows were never approved
 * leaves every `pull_request` run at its head concluded `failure`
 * with zero jobs, flipped at merge time. The window is a plain
 * lookback over the PR-run history: the class's runs conclude at PR
 * merge time, so a window that spans the daily patrol slot plus
 * schedule-jitter slack (26h, the same value the burst window uses)
 * keeps one unvalidated merge visible to at least one patrol run. It
 * is deliberately independent of the stuck threshold and the lookback
 * window, the same separation every count mode keeps.
 */
export const DEFAULT_UNVALIDATED_WINDOW_HOURS = 26

/**
 * The candidates-page fetch bound for `merged-fork-unvalidated-count`,
 * in hours: how far BACK of the mode's real window the server-side
 * `created=` lower bound sits. The real window ("merged within the
 * window") keys on the run's FLIP time (`updated_at`, the instant the
 * zero-job run concludes `failure` at merge), but GitHub's runs
 * endpoint provides no server-side `updated=` filter (verified live:
 * adding `updated=<range>` to the query is ignored), so the fetch
 * must widen to cover a run CREATED (pushed) earlier that flips
 * inside the window. 96h sits above the longest observed
 * push-to-merge gap on a never-approved fork PR (51.5h, PR #4479)
 * plus two patrol slots of slack; the client-side `updated_at` filter
 * (filterUnvalidatedCandidatesToWindow) then restores the real 26h
 * semantics, so a candidate pushed before the fetch bound but
 * flipping inside the window still counts and one flipping outside
 * it never does. Deliberately independent of
 * DEFAULT_UNVALIDATED_WINDOW_HOURS: the fetch bound widens with
 * observed merge latency while the window itself stays the patrol
 * cadence.
 */
export const DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS = 96

/**
 * The default stuck-run threshold for `stuck-inprogress-count`, in
 * hours: how old a run still in `in_progress` must be before it
 * counts as stuck (the finished-jobs residue class, the sibling of
 * the run-that-never-starts class `DEFAULT_STUCK_THRESHOLD_HOURS`
 * bounds - the console-marketplace #1544/#1545 landed shape, its
 * homebrew-tap sibling #1251). A run stuck `in_progress` has jobs
 * that ran and completed behind it while the run-level record never
 * closed, so the class is invisible to every conclusion-reading arm
 * (a stuck run has no conclusion) and to every age-based liveness
 * read (a stuck run keeps updating the newest-run age, so a workflow
 * whose every run sticks reads as alive - the org-proven instance:
 * console's Label Helper run 30165202220 sat `in_progress` with
 * `conclusion=null` for five months while its only job completed
 * success seven seconds in). 6h is far above any legitimate
 * executing run in this repository (the longest normal patrol job
 * runs minutes) while still catching a same-day zombie. Deliberately
 * independent of DEFAULT_STUCK_THRESHOLD_HOURS: a queued run
 * legitimately waits minutes while an in_progress run legitimately
 * runs for the job's duration, and the two thresholds must be tunable
 * apart - the same separation every count mode keeps.
 */
export const DEFAULT_STUCK_INPROGRESS_THRESHOLD_HOURS = 6

/** Returns the earliest active policy's creation time, or null when none allows the patrol event. */
export function resolvePolicyCutoffMs(policies) {
  let earliest = null
  for (const policy of policies) {
    if (policy?.enforcement !== 'active' || !Array.isArray(policy.rules)) continue
    const allowsEvent = policy.rules.some((rule) => {
      const allowed = rule?.parameters?.allowed_events
      return rule?.type === 'restrict_action_events' && Array.isArray(allowed) && allowed.includes(PATROL_EVENT)
    })
    if (!allowsEvent || typeof policy.created_at !== 'string') continue
    const createdMs = Date.parse(policy.created_at)
    if (Number.isFinite(createdMs) && (earliest === null || createdMs < earliest)) earliest = createdMs
  }
  return earliest
}

/**
 * The server-side `gh api --jq` projection for one runs page (the tap
 * #846 shape, #4049).
 *
 * Why project at all: the raw page for the 2026-12-04/05 burst was
 * 1,085,760 bytes for 74 runs, past `execFileSync`'s 1 MiB default
 * `maxBuffer`, which killed `list-runs` with `spawnSync gh ENOBUFS` on
 * page 1, before any pagination logic ran, on exactly the burst day the
 * patrol exists for. Projecting to the four TSV fields the CLI actually
 * consumes (plus the pagination marker line) keeps the child's stdout
 * in kilobytes regardless of window size.
 *
 * Output contract, one value per line:
 *   - the pagination marker `# page_runs <n>`, where <n> is the page's
 *     RAW run count (all `startup_failure` runs the API returned,
 *     BEFORE the event filter; see hasMorePages);
 *   - one `@tsv` line per `pull_request_target` run:
 *     `id\tname\tcreated_at\thead_branch` (the same four fields
 *     renderRunTsv emits; null names/branches render as empty fields).
 *
 * The burst-class event filter lives HERE, in the same --jq projection,
 * because the projected page above no longer carries the `event` field
 * client-side (the endpoint does also support a server-side `?event=`
 * filter; folding the filter into RUNS_JQ keeps one projection serving
 * both the marker's raw count and the burst-class lines); the lookback
 * window stays client-side (filterRunsToWindow) for the
 * defense-in-depth reasons documented there.
 */
export const RUNS_JQ = `.workflow_runs
  | (. | length | "# page_runs " + tostring),
    (map(select(.event == "${PATROL_EVENT}"))
    | map([(.id | tostring), .name, .created_at, .head_branch // ""] | @tsv)
    | .[])`

/**
 * `maxBuffer` for the `gh api` child call, in bytes (#4049).
 *
 * 16 MiB: the projection keeps a real page in kilobytes, so this bound
 * only matters for the degenerate case (a window so large that even the
 * projected TSV passes the 1 MiB default, tens of thousands of runs),
 * and it must stay well under the runner's memory budget while leaving
 * headroom above the ~1 MB raw-page size that broke the 1 MiB default.
 */
export const MAX_BUFFER_BYTES = 16 * 1024 * 1024

/**
 * Builds the Actions API runs URL for one page of `startup_failure`
 * runs created after `sinceIso`.
 *
 * The window is applied server-side via the API's `created=<since>..*`
 * parameter so a page is bounded by the API rather than by the
 * newest-first ordering a single page happens to have; the event filter
 * rides in the same call's --jq projection (see RUNS_JQ).
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} sinceIso - ISO-8601 instant, e.g. "2026-12-05T09:00:00Z"
 * @param {number} [page] - 1-based page number
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildRunsUrl(repository, sinceIso, page = 1) {
  const pagePart = page > 1 ? `&page=${page}` : ''
  return `repos/${repository}/actions/runs?status=startup_failure&created=${sinceIso}..*&per_page=${PER_PAGE}${pagePart}`
}

/**
 * Builds the Actions API endpoint whose `.total_count` is the
 * repository's count of runs still `queued` older than the threshold
 * (the `stuck-queued-count` mode, the run-that-never-starts class -
 * the port of kubestellar-mcp's stuck-queued-count #1552; console
 * #25722 and docs #7905 are the Node siblings).
 *
 * Why `per_page=1` and a `created=*..<before>` range, not a fetched
 * page count: the count must be the API's own server-computed
 * `total_count` for the window, not a count of the runs a client
 * happens to fetch (a fetched page is capped by whatever limit
 * fetched it, the page-ceiling class buildRunsUrl's MAX_PAGES cap
 * guards the other side of). The window upper bound is stated once,
 * server-side, in the `created` parameter: every run created before
 * it and still `queued` counts, so legitimately-queued young runs are
 * excluded by the API itself, not by a client-side filter that could
 * disagree with the server's boundary.
 *
 * Why no workflow filter (unlike buildRunsUrl, whose burst class is
 * one event): the stuck-run class spans every workflow in the
 * repository - console's 35 live instances cover 24 distinct
 * workflows - and pinning one workflow would read as a clean window
 * while a zombie sat on every other workflow.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} beforeIso - the window's upper bound (now minus the
 *        stuck threshold), an ISO-8601 UTC instant at second precision
 *        (lookbackCutoff's output)
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildStuckQueuedUrl(repository, beforeIso) {
  return `repos/${repository}/actions/runs?status=queued&created=*..${beforeIso}&per_page=1`
}

/**
 * Builds the Actions API endpoint whose `.total_count` is the
 * repository's count of runs still `in_progress` older than the
 * threshold (the `stuck-inprogress-count` mode, the finished-jobs
 * residue class - the console-marketplace #1544/#1545 landed shape,
 * its homebrew-tap sibling #1251).
 *
 * The `buildStuckQueuedUrl` shape one status value over: the count
 * must be the API's own server-computed `total_count` for the window
 * (`per_page=1`, the same exact-total mechanism), and the window
 * upper bound is stated once, server-side, in the `created` parameter
 * so a young run legitimately still executing is excluded by the API
 * itself, not by a client-side filter that could disagree with the
 * server's boundary.
 *
 * Why the class needs its own query and cannot ride the queued one:
 * a run stuck `in_progress` is outside `status=queued` by definition,
 * and it is invisible from both sides every existing detector reads -
 * no conclusion (so no `workflow_run` arm, no `startup_failure`
 * query, no `failure` query can see it) and a live-looking age (so
 * every newest-run liveness read treats it as activity). Only the
 * explicit `status=in_progress` filter over the created window sees
 * it, which is exactly how the org's five-month console instance was
 * finally found by hand (console #26612: that repository's own patrol
 * queried the runs endpoint without the status filter, so it only
 * ever inspected the newest 30 runs and the zombie had sunk below
 * the default page within hours).
 *
 * Why no workflow filter: the same reason the queued twin carries -
 * the class spans every workflow in the repository, and pinning one
 * would read as a clean window while a zombie sat on every other
 * workflow.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} beforeIso - the window's upper bound (now minus the
 *        stuck-inprogress threshold), an ISO-8601 UTC instant at
 *        second precision (lookbackCutoff's output)
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildStuckInprogressUrl(repository, beforeIso) {
  return `repos/${repository}/actions/runs?status=in_progress&created=*..${beforeIso}&per_page=1`
}

/**
 * Builds the Actions API endpoint whose page holds the
 * `pull_request` runs concluded `failure` the
 * `merged-fork-unvalidated-count` mode's first-stage query fetches
 * (the port of docs' #7929, the merged-without-validation class).
 *
 * Why `status=failure` with an `event=pull_request` filter and a
 * server-side `created=` window, at the API's page size rather than
 * `per_page=1`: unlike the liveness and stuck-queued counts, this
 * class needs per-run detail (the jobs count), so the mode fetches
 * the candidate page and classifies each run against its jobs
 * endpoint. The candidates are bounded three ways server-side -
 * conclusion `failure`, event `pull_request`, and the created window
 * - so the page a healthy window returns is small (an ordinary
 * failing PR produces runs WITH jobs, which the classifier discards;
 * the zero-job shape this mode hunts only appears at a fork merge).
 * The pagination cap MAX_PAGES and the projection that extracts only
 * `id\thead_branch\thead_repo\thead_sha\thtml_url\tupdated_at` keep
 * the fetch bounded the same way RUNS_JQ bounds its walk.
 *
 * No `head_repo` filter exists server-side (the runs endpoint does
 * not expose one): the fork restriction is applied by the mode's
 * caller-side classification (a zero-job `pull_request` failure), not
 * by this URL - the same split the burst window's event filter once
 * had before RUNS_JQ moved it into the projection.
 *
 * The fetch bound is WIDER than the mode's real window (issue #4536):
 * the class's `failure` conclusion only arrives at merge time, while
 * `created=` keys on push time, and the endpoint has no server-side
 * `updated=` filter - so a run pushed `MAX_PR_AGE` hours before the
 * window that flips (merges) inside it would otherwise scroll out of
 * every patrol's fetch before its conclusion exists to filter on.
 * The caller passes `fetchSinceIso` (now minus
 * DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS, or
 * `sinceIso` minus the same fetch slack under an
 * `UNVALIDATED_WINDOW_HOURS` override - whichever is earlier) and
 * restores the real window client-side on the row's `updated_at`
 * (filterUnvalidatedCandidatesToWindow).
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} fetchSinceIso - the FETCH window's lower bound (the
 *        real window's bound pushed back by
 *        DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS), an ISO-8601 UTC
 *        instant at second precision (lookbackCutoff's output)
 * @param {number} [page] - 1-based page number
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildUnvalidatedCandidatesUrl(repository, fetchSinceIso, page = 1) {
  const pagePart = page > 1 ? `&page=${page}` : ''
  return `repos/${repository}/actions/runs?status=failure&event=pull_request&created=${fetchSinceIso}..*&per_page=${PER_PAGE}${pagePart}`
}

/**
 * The `--jq` projection for the unvalidated-candidates page: one TSV
 * line per candidate run -
 * `id\thead_branch\thead_repo\thead_sha\thtml_url\tupdated_at` - plus
 * the page's raw run count and the server-computed window total, the
 * same marker convention RUNS_JQ carries. The jobs classification
 * is a separate per-run query (see buildRunJobsCountUrl), so this
 * projection stays small and shape-stable.
 *
 * `head_sha` and `head_repo` are load-bearing for the head
 * comparison (issue #4213, the docs #7953 false-positive class):
 * the class this mode implements is defined on the runs at the PR's
 * head, so the candidate row must carry the sha the run actually ran
 * at before the caller can compare it to the PR's current head; and
 * the fork recovery's `pulls?head=<owner>:<branch>` ref needs the
 * head repository's owner segment, which a branch name alone does
 * not carry. Both fields are already in the candidates page
 * response; before this projection carried them, every zero-job
 * `failure` run at ANY head of ANY PR counted - including the
 * pre-approval heads of a fork PR approved mid-flight, whose merged
 * content ran the full suite green at its final head.
 *
 * `updated_at` is load-bearing for the window re-key (issue #4536):
 * the fetch widens `created=` back past the real window because the
 * class's `failure` conclusion only arrives at merge time, so the
 * caller restores the real window client-side on this column (see
 * filterUnvalidatedCandidatesToWindow). The column rides the same
 * TSV row the mode already parses.
 */
export const UNVALIDATED_CANDIDATES_JQ = `(if .total_count then "# window_total " + (.total_count | tostring) else empty end),
  (.workflow_runs
  | (. | length | "# page_runs " + tostring),
    (map([(.id | tostring), .head_branch // "", .head_repository.full_name // "", .head_sha // "", .html_url // "", .updated_at // ""] | @tsv)
    | .[]))`

/**
 * The candidates page's fetch bound: the real window's lower bound
 * pushed back by DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS, floored at
 * the epoch (a window-hours override larger than the fetch slack
 * needs no push-back at all). This is the value the server-side
 * `created=` filter reads; the real window is restored client-side
 * on each row's `updated_at` by filterUnvalidatedCandidatesToWindow.
 *
 * Issue #4536: the class's runs conclude `failure` at MERGE time
 * while `created=` keys on PUSH time, and GitHub's runs endpoint
 * ignores an `updated=` server-side filter (verified live), so a
 * fork PR waiting more than the window between push and merge is
 * invisible to every patrol without the wider fetch: the patrols
 * that covered its creation ran before the flip, and the patrols
 * after the flip have already scrolled its creation out of the
 * fetch. The observed worst gap is 51.5h (PR #4479).
 *
 * @param {number} windowHours - the mode's real window
 *        (unvalidatedWindowHours's output)
 * @param {Date} now - the mode's clock (envNow's output)
 * @param {number} [fetchWindowHours] - the fetch slack, overridable
 *        for tests; defaults to DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS
 * @returns {string} an ISO-8601 UTC instant at second precision
 */
export function unvalidatedFetchCutoff(windowHours, now, fetchWindowHours = DEFAULT_UNVALIDATED_FETCH_WINDOW_HOURS) {
  const fetchHours = Math.max(windowHours, fetchWindowHours)
  return lookbackCutoff(fetchHours, now)
}

/**
 * Filters parsed unvalidated-candidate rows to the mode's REAL window
 * on the row's `updated_at` (the flip-to-`failure` instant, which for
 * the zero-job class is the merge time to the second).
 *
 * Defense in depth and window re-key in one: the server-side
 * `created=` bound (issue #4536's wider fetch) exists only because
 * the endpoint has no `updated=` filter, so this client-side filter
 * is what restores the mode's own semantics - "merged within the
 * window", not "pushed within the window". A row whose `updated_at`
 * is missing or unparsable is KEPT, not dropped: a row the wider
 * fetch surfaced with no parseable flip time cannot be shown to be
 * in or out of the window, and a dropped row would read as a clean
 * window (the same polarity the class's unresolved-PR-resolution
 * path carries: an unknown never excludes).
 *
 * @param {Array<{id: string, head_branch: string, head_repo: string, head_sha: string, html_url: string, updated_at: string}>} rows
 *        the parsed candidates rows
 * @param {number} windowHours - the mode's real window
 * @param {Date} now - the mode's clock
 * @returns {Array<typeof rows[number]>} the rows whose flip time
 *   falls inside the window (or cannot be shown to fall outside it)
 */
export function filterUnvalidatedCandidatesToWindow(rows, windowHours, now) {
  if (!Array.isArray(rows)) return []
  const cutoffMs = now.getTime() - windowHours * 3600 * 1000
  return rows.filter((row) => {
    if (typeof row?.updated_at !== 'string' || row.updated_at === '') return true
    const updatedMs = Date.parse(row.updated_at)
    if (Number.isNaN(updatedMs)) return true
    return updatedMs >= cutoffMs && updatedMs <= now.getTime()
  })
}

/**
 * Builds the Actions API endpoint whose `.total_count` is one run's
 * job count (the `merged-fork-unvalidated-count` mode's second-stage
 * query). The zero-job signature - `total_count: 0` from this
 * endpoint on a run that concluded `failure` - is the class's
 * defining evidence: a run that never started (never approved on a
 * fork PR, flipped to `failure` when the PR merged) creates no job
 * rows, while an ordinary failing PR's runs carry jobs. Verified on
 * every live instance this repository carries (PR #4161/#4167, 6
 * zero-job red runs each, merged 2026-12-11 while carrying
 * `needs-ok-to-test`).
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string|number} runId - the candidate run's id
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildRunJobsCountUrl(repository, runId) {
  return `repos/${repository}/actions/runs/${runId}/jobs?per_page=1`
}

/**
 * Builds the pulls API endpoint that associates a head sha with its
 * pull request(s) (issue #4213's head comparison, first stage): the
 * PR(s) whose head is exactly this commit, the association the
 * commits endpoint computes server-side. The `--jq` projection
 * (UNVALIDATED_PULL_ASSOCIATION_JQ) keeps one row per associated PR:
 * `number\thead_sha_of_the_pr\thtml_url`, where the middle column is
 * the PR's CURRENT `head.sha` (what the comparison needs - a run at a
 * superseded head of the same PR answers with a different current
 * head, which is the exclusion signal).
 *
 * The endpoint's documented blind spot (verified live by the docs
 * ci-maintainer lane on docs#7954): it returns an EMPTY array for
 * fork-PR head commits - and fork PRs are the entire class this mode
 * targets - so an empty answer is stage one's "not resolved", never
 * "no PR exists": the caller falls through to
 * buildPullsByHeadUrl, the fork-head recovery.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} headSha - the candidate run's head sha (the TSV
 *        projection's third column)
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildCommitPullsUrl(repository, headSha) {
  return `repos/${repository}/commits/${headSha}/pulls?per_page=10`
}

/**
 * The `--jq` projection for the commits-pulls association page: one
 * TSV line per associated PR - `number\thead_sha\tmerged_at` - the
 * PR's CURRENT head sha and merge instant, so the caller compares
 * the run's head to the PR's head and reads the merged/closed
 * distinction without a second query per PR. An empty array
 * projects to zero rows, the fork-PR blind spot the URL's doc names.
 *
 * `merged_at` (not the boolean `merged`, which the commits-pulls and
 * list-pulls shapes do not carry - verified live: `null` on the
 * merged fork PR #4161, absent from the list endpoint entirely) is
 * the merged/closed-unmerged discriminator: non-empty on a PR that
 * merged, the empty string on one that closed unmerged.
 */
export const UNVALIDATED_PULL_ASSOCIATION_JQ = `(map([(.number | tostring), .head.sha // "", (.merged_at // "")] | @tsv) | .[])`

/**
 * Builds the pulls API endpoint that resolves a PR by its head ref
 * (issue #4213's head comparison, second stage - the fork-head
 * recovery): `pulls?head=<owner>:<branch>&state=all` answers with the
 * ONE PR (open or closed, merged or not) whose head is exactly that
 * ref, which is how a fork PR - whose head commits answer the
 * commits-association query with an empty array - is resolved. The
 * candidates projection already carries `head_branch`; the owner
 * segment comes from the run's `head_repository.full_name`, which
 * the projection carries beside it (a same-repo branch needs the
 * repository's own owner).
 *
 * The `head` parameter takes `<owner>:<branch>`, NOT the full
 * `<owner>/<repo>:<branch>` - verified live on this repository's
 * own PR #4161 (issue #4218): the full-name form answers an EMPTY
 * array while the owner-only form answers the PR. Cutting the
 * repository segment is therefore not cosmetic: with the full name,
 * every stage-2 resolution answers nothing, reads `unresolved`, and
 * counts - re-opening the #4213 false positive (superseded heads,
 * closed-unmerged PRs) one stage later, exactly when the
 * commits-association blind spot forces the recovery to run.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} headRepo - the head branch's repository, as
 *        `owner/name` (the run's `head_repository.full_name`, or the
 *        repository itself for a same-repo branch); only its owner
 *        segment is used
 * @param {string} headBranch - the head branch name (the candidates
 *        projection's second column)
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildPullsByHeadUrl(repository, headRepo, headBranch) {
  // The owner segment only: the endpoint matches `<owner>:<branch>`
  // heads, and a same-repo branch's `head_repo` defaults to the
  // repository itself, so the first `/`-delimited segment is the
  // right owner for both fork and same-repo candidates (issue
  // #4218; the docs PR #7954 and console-marketplace #1361 shapes).
  const owner = typeof headRepo === 'string' ? headRepo.split('/')[0] : ''
  // encodeURIComponent, not the space-only replace this builder once
  // carried: the head ref's `:` and `/` are reserved in a query
  // value, and both forms answer on gh's own client but only the
  // percent-encoded one is correct for every caller (verified live:
  // both forms return PR #4161 today, but the raw form is the shape
  // the URI spec reserves against, so a stricter proxy would 400 it).
  const encodedHead = encodeURIComponent(`${owner}:${headBranch}`)
  return `repos/${repository}/pulls?head=${encodedHead}&state=all&per_page=10`
}

/**
 * The `--jq` projection for the pulls-by-head page: the same
 * `number\thead_sha\tmerged_at` shape the commits-association
 * projection carries (one row per matching PR, normally exactly
 * one), so both stages of the resolution feed the same parser.
 */
export const UNVALIDATED_PULLS_BY_HEAD_JQ = `(map([(.number | tostring), .head.sha // "", (.merged_at // "")] | @tsv) | .[])`

/**
 * The head-comparison verdict for one zero-job `failure` candidate
 * (issue #4213's classifier, the docs #7953 fix shape): whether the
 * run counts as the merged-without-validation class.
 *
 * `final_head_zero_jobs` - the true class shape (docs' #7929): the
 * run sits at the PR's current head, so no later head exists and the
 * zero-job failure at this head is the record the merge left. COUNTS.
 * `superseded_head` - the approved-mid-flight shape: the PR's
 * current head differs from the run's head, so a later head exists
 * (the approval and the green runs it produced); the merged content
 * was validated at that head. Does NOT count.
 * `closed_unmerged` - the PR never merged: its content did not land,
 * so nothing landed unvalidated. Does NOT count. (A row at the
 * final head of a closed-unmerged PR is its own verdict, checked
 * before the head comparison so it wins over `final_head_zero_jobs`
 * - the PR that never merged cannot leave unvalidated merged
 * content, whatever head the run sat at.)
 * `unresolved` - neither PR query answered a usable row: the
 * polarity contract keeps the COUNT (a dead lookup must never read
 * as an exclusion - the same rule the mode's exit-1-on-dead-query
 * stages carry).
 *
 * @param {object} args
 * @param {string} args.headSha - the candidate run's head sha
 * @param {Array<{number: string, head_sha: string, merged_at?: string}>} [args.associated]
 *        the commits-association rows for the run's head (may be
 *        empty - the fork-PR blind spot)
 * @param {Array<{number: string, head_sha: string, merged_at?: string}>} [args.byHead]
 *        the pulls-by-head rows for the run's head ref (the fork
 *        recovery; empty means the branch resolves to no PR)
 * @returns {'final_head_zero_jobs'|'superseded_head'|'closed_unmerged'|'unresolved'}
 *         the classification verdict
 */
export function classifyUnvalidatedCandidate({ headSha, associated = [], byHead = [] }) {
  const rows = associated.length > 0 ? associated : byHead
  if (rows.length === 0) return 'unresolved'
  for (const row of rows) {
    // A closed-unmerged PR never counts, at any head: its content
    // did not land. `merged_at` is the discriminator both PR
    // projections carry (non-empty = merged; empty = closed
    // unmerged; absent on a malformed row = not a basis to exclude).
    if (row.merged_at === '') return 'closed_unmerged'
  }
  for (const row of rows) {
    if (!row.head_sha) continue
    if (row.head_sha === headSha) return 'final_head_zero_jobs'
  }
  for (const row of rows) {
    if (row.head_sha && row.head_sha !== headSha) return 'superseded_head'
  }
  return 'unresolved'
}

/**
 * The unvalidated-merge verdict from a measured in-class run count
 * (the `merged-fork-unvalidated-count` mode's classification, the
 * port of docs' #7929).
 *
 * `detected` is the detected state - one or more zero-job
 * `pull_request` `failure` runs in the window, the record a caller
 * exists to file - not a mode failure, so a well-formed non-zero
 * count is a valid output the mode prints (`run_count=N`,
 * `status=detected`, exit 0); the alarm branch (filing the issue,
 * exiting 1) belongs to the caller, the same polarity rule
 * `stuckQueuedStatus` applies to the stuck window. `clean` is the
 * healthy window. `query_error` is a failure of the mode's own query
 * and must never read as either: an empty or non-numeric count is a
 * broken query result, not a zero. The classification rule lives in
 * `lib/run-count-status.mjs`'s shared `runCountStatus` (delegated,
 * not restated: the jscpd ratchet counts a restated copy as a new
 * clone), the same rule `stuckQueuedStatus` and `patrolStatus` apply.
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'clean'|'detected'|'query_error'} the status vocabulary
 */
export function unvalidatedStatus(runCount) {
  return runCountStatus(runCount, 'detected', 'clean')
}

/**
 * The watch table for `event-caller-failure-count` (issue #4311, the
 * five event-triggered reusable-caller class): the workflow files
 * whose startup failures no other detector can see, keyed by the
 * workflow `name` the runs endpoint reports (not the file name: the
 * mode's `--jq` projection filters by `.name`, the same split
 * RUNS_JQ established for the burst class, and `?workflow_id=` would
 * need one call per file).
 *
 * Why a table and not `status=startup_failure` alone: the repository
 * holds 2,500+ startup_failure runs across every event class; the
 * count this mode needs is the five event-triggered callers' share
 * only, and a repository-wide count would false-alarm on the
 * pull_request_target burst class the list-runs mode already owns.
 * The name filter rides in the projection, the same shape
 * SCHEDULED_WATCH_TABLE's file keys and RUNS_JQ's event filter use.
 *
 * Why these five and not the pull_request_target callers: the four
 * `pull_request_target` callers (pr-verifier, greetings, ai-fix,
 * copilot-automation) sit on the alert's `workflow_run.workflows`
 * watch list AND on RUNS_JQ's burst event; these five use plain
 * `pull_request`, `issues` and `issue_comment` events, so both of
 * those layers and SCHEDULED_WATCH_TABLE's `schedule:` keying miss
 * them (issue #4311's three-layer gap analysis; feedback.yml sat in
 * continuous startup_failure 3.4 days in Aug 2026 before a chance
 * audit found it - #3068/#3069/#3071).
 *
 * A both-directions drift suite pins this table to the workflows'
 * presence in `.github/workflows/`: a deleted workflow file leaves a
 * stale entry (a count that can never fire on the deleted callee),
 * and a sixth event-triggered reusable caller lands un-enumerated.
 * The file column is what the drift suite joins on; the name column
 * is what the projection filters on.
 */
export const EVENT_CALLER_WATCH_TABLE = [
  { file: 'add-help-wanted.yml', name: 'Add Help Wanted Label' },
  { file: 'assignment-helper.yml', name: 'Assignment Helper' },
  { file: 'copilot-dco.yml', name: 'Copilot DCO' },
  { file: 'feedback.yml', name: 'Feedback Wanted' },
  { file: 'label-helper.yml', name: 'Label Helper' },
]

/**
 * The watch table's workflow names as a plain array (the JSON literal
 * the mode's `--jq` projection inlines as its membership set). Kept
 * beside the table it derives from so the two cannot drift apart.
 */
export const EVENT_CALLER_WATCH_NAMES = EVENT_CALLER_WATCH_TABLE.map((e) => e.name)

/**
 * The default window for `event-caller-failure-count`, in hours.
 * 26h mirrors LOOKBACK_HOURS's slightly-more-than-a-day shape so a
 * daily patrol never misses a straddling window, and stays
 * independent of the stuck threshold (6h) and the unvalidated
 * window (26h by a different default, kept separate so either can
 * move without dragging the other).
 */
export const DEFAULT_EVENT_CALLER_WINDOW_HOURS = 26

/**
 * The page-walk bound for `event-caller-failure-count`: how many
 * pages of PER_PAGE raw runs the count walk may fetch before the cap
 * exhaustion is fatal. A 26h window holds at most a few hundred
 * `startup_failure` runs on the worst day this repository has
 * recorded (the 2026-12-04/05 burst put 107 in-window runs in this
 * repository alone, and the repository holds 735 startup_failure
 * runs after 2026-08-27 in total), so MAX_PAGES x PER_PAGE covers
 * any real window with headroom; beyond it the mode fails loudly
 * (never reports a truncated window as a clean one - the same
 * contract list-runs and queryUnvalidatedCandidates carry). A
 * separate constant from MAX_PAGES so the burst walk's bound and
 * this walk's bound can move independently.
 */
export const EVENT_CALLER_MAX_PAGES = MAX_PAGES

/**
 * Builds the Actions API endpoint whose `--jq` projection counts the
 * watch table's `startup_failure` runs in the window (the
 * `event-caller-failure-count` mode, issue #4311's script half).
 *
 * Why the repository-wide runs endpoint with the name filter in the
 * projection, not `?workflow_id=` per file: the runs endpoint does
 * not expose a server-side name filter, and one call per workflow
 * would need five queries (plus one per future table entry) where
 * one query plus a projection serves. The window lower bound is
 * server-side in `created=<since>..*` (the same bound
 * buildRunsUrl applies); the status filter is server-side too, so
 * the projection walks only the window's startup_failure runs. The
 * projection itself is built by the CLI from
 * EVENT_CALLER_WATCH_NAMES (buildEventCallerPageJq).
 *
 * Why BOTH window bounds server-side (the console #26048 shape, the
 * burst walk's fetchPage bound): an open-ended `created=<since>..*`
 * page serves the repository's NEWEST matching runs, not the
 * window's - the repository holds 735 `startup_failure` runs created
 * after 2026-08-27, so a historical by-hand query (NOW set to a past
 * instant, the re-read the runbook's by-hand section teaches) serves
 * every newer run on page 1 and never reaches its own window at all
 * (measured live on the Aug 26-29 founding window: the open-ended
 * query served Dec runs on page 1 and counted zero watched names for
 * a window that held 29 watched `feedback.yml` runs). The upper
 * bound is the walk's own NOW floored to the second, so a historical
 * by-hand run counts exactly its window and a patrol run counts
 * nothing created after its own clock.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} sinceIso - the window's lower bound (now minus the
 *        window hours), an ISO-88601 UTC instant at second precision
 *        (lookbackCutoff's output)
 * @param {number} [page] - 1-based page number
 * @param {string} [untilIso] - the window's upper bound (the walk's
 *        NOW floored to the second); defaults to open-ended `*`,
 *        which only a caller with no clock may use (tests that pin
 *        the lower bound alone)
 * @returns {string} the `gh api` path (no leading slash)
 */
export function buildEventCallerFailureUrl(repository, sinceIso, page = 1, untilIso = null) {
  const pagePart = page > 1 ? `&page=${page}` : ''
  const createdRange = untilIso === null ? `${sinceIso}..*` : `${sinceIso}..${untilIso}`
  return `repos/${repository}/actions/runs?status=startup_failure&created=${createdRange}&per_page=${PER_PAGE}${pagePart}`
}

/**
 * The `--jq` projection for one page of the
 * `event-caller-failure-count` walk: the same marker-plus-select
 * split RUNS_JQ established for the burst class, one filter over.
 * The watch table's workflow NAMES ride the projection
 * (`.name == "..."` membership) because the projected page no longer
 * carries `name` client-side and the runs endpoint exposes no
 * server-side name filter. The page's RAW run count marker
 * (`# page_runs <n>`, BEFORE the name filter) is what pagination
 * keys on: during a watched-name incident the page is full of OTHER
 * workflows' startup_failure runs too, so a name-filtered count
 * compared against PER_PAGE would read any full mixed page as
 * partial and stop pagination early - the exact early-stop
 * truncation hasMorePages exists to forbid.
 *
 * Deliberately NO `# window_total` marker (unlike RUNS_JQ): the
 * response's server-computed total_count is the repository-wide
 * startup_failure total for the window, ALL workflow names, watched
 * or not - emitting it as a "window total" would invite reading the
 * wrong number as the mode's count. The mode's count is the sum of
 * the projected id lines.
 *
 * Output contract, one value per line:
 *   - the pagination marker `# page_runs <n>` (the page's raw run
 *     count, before the name filter; pageRunCount reads it);
 *   - one line per watched-name run: the run id (`(.id | tostring)`).
 *
 * @param {string[]} names - the watch table's workflow names, as the
 *        Actions API serves them
 * @returns {string} the jq program for `gh api --jq`
 */
export function buildEventCallerPageJq(names) {
  const membership = names.map((name) => `.name == ${JSON.stringify(name)}`).join(' or ')
  return `(.workflow_runs
  | (. | length | "# page_runs " + tostring),
    (map(select(${membership}))
    | .[] | (.id | tostring)))`
}

/**
 * The event-caller verdict from a measured run count (the
 * `event-caller-failure-count` mode's classification, issue #4311's
 * event-triggered reusable-caller class).
 *
 * `detected` is the detected state - one or more of the watched
 * callers failed to start in the window, the alarm a caller exists
 * to file - not a mode failure, so a well-formed non-zero count is a
 * valid output the mode prints (`run_count=N`, `status=detected`,
 * exit 0); the alarm branch (filing the issue, exiting 1) belongs to
 * the caller, the same polarity `unvalidatedStatus` applies to its
 * window. `clean` is the healthy window. `query_error` is a failure
 * of the mode's own query and must never read as either - the
 * classification rule lives in `lib/run-count-status.mjs`'s shared
 * `runCountStatus` (delegated, not restated), the same rule the
 * other three windows apply.
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'clean'|'detected'|'query_error'} the status vocabulary
 */
export function eventCallerStatus(runCount) {
  return runCountStatus(runCount, 'detected', 'clean')
}

/**
 * The stuck-queued verdict from a measured stuck-run count (the
 * `stuck-queued-count` mode's classification, the run-that-never-starts
 * class).
 *
 * `stuck` is the detected state - one or more runs still `queued` older
 * than the threshold, the alarm a caller exists to file - not a mode
 * failure, so a well-formed non-zero count is a valid output the mode
 * prints (`run_count=N`, `status=stuck`, exit 0); the alarm branch
 * (filing the issue, exiting 1) belongs to the caller, the same
 * polarity `patrolStatus` gives a burst. `clean` is the healthy
 * window. `query_error` is a failure of the mode's own query and must
 * never read as either: an empty or non-numeric count is a broken
 * query result, not a zero - the classification rule lives in
 * `lib/run-count-status.mjs`'s shared `runCountStatus` (delegated,
 * not restated: the jscpd ratchet counts a restated copy as a new
 * clone), the same rule `patrolStatus` applies to the burst window
 * (a dead query must never report a false all-clear, and never a
 * false alarm either: both directions cost an operator trust in the
 * one detector the class has).
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'clean'|'stuck'|'query_error'} the status vocabulary
 */
export function stuckQueuedStatus(runCount) {
  return runCountStatus(runCount, 'stuck', 'clean')
}

/**
 * The stuck-inprogress verdict from a measured stuck-run count (the
 * `stuck-inprogress-count` mode's classification, the finished-jobs
 * residue class - the console-marketplace #1544/#1545 landed shape,
 * its homebrew-tap sibling #1251).
 *
 * `stuck` is the detected state - one or more runs still
 * `in_progress` older than the threshold, the alarm a caller exists
 * to file - not a mode failure, so a well-formed non-zero count is a
 * valid output the mode prints (`run_count=N`, `status=stuck`,
 * exit 0); the alarm branch (filing the issue, exiting 1) belongs to
 * the caller, the same polarity `stuckQueuedStatus` gives the queued
 * window. `clean` is the healthy window. `query_error` is a failure
 * of the mode's own query and must never read as either: an empty or
 * non-numeric count is a broken query result, not a zero - the
 * classification rule lives in `lib/run-count-status.mjs`'s shared
 * `runCountStatus` (delegated, not restated: the jscpd ratchet
 * counts a restated copy as a new clone), the same rule
 * `stuckQueuedStatus` applies to the queued window.
 *
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'clean'|'stuck'|'query_error'} the status vocabulary
 */
export function stuckInprogressStatus(runCount) {
  return runCountStatus(runCount, 'stuck', 'clean')
}

/**
 * The lookback cutoff for `LOOKBACK_HOURS` hours before `now`,
 * as an ISO-8601 instant with a trailing Z.
 * @param {number} lookbackHours
 * @param {Date} [now] - overridable for unit tests
 * @returns {string}
 */
export function lookbackCutoff(lookbackHours, now = new Date()) {
  return new Date(now.getTime() - lookbackHours * 3600 * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
}

/**
 * Filters TSV run lines to the lookback window.
 *
 * Defense in depth: the server-side `created=` window already bounds the
 * pages this sees, but the client-side window re-filter keeps
 * LOOKBACK_HOURS overridable by tests and tolerates clock skew between
 * the runner and the API's created timestamps. Malformed created_at
 * values are skipped, not fatal (a run with no parseable timestamp
 * cannot be shown to be in or out of the window).
 *
 * Takes and returns TSV lines (the RUNS_JQ projection's run lines, or
 * renderRunTsv output): the burst-class event filter moved server-side
 * into RUNS_JQ (#4049), so the client-side half of the old filterRuns
 * is the window check alone. The pagination marker lines a page carries
 * (`# page_runs <n>`) are passed through untouched so the CLI can strip
 * them from the stream while this filters the run lines around them.
 * @param {string} tsv - run lines (and optionally marker lines)
 * @param {number} lookbackHours
 * @param {Date} [now] - overridable for unit tests
 * @param {number} [policyCutoffMs] - earliest qualifying run timestamp in epoch milliseconds
 * @returns {string} the surviving lines, newline-terminated when
 *   non-empty; the empty string when no run is in the window
 */
export function filterRunsToWindow(tsv, lookbackHours, now = new Date(), policyCutoffMs = -Infinity) {
  if (typeof tsv !== 'string' || tsv === '') return ''
  const cutoffMs = Math.max(now.getTime() - lookbackHours * 3600 * 1000, policyCutoffMs)
  const kept = []
  for (const line of tsv.split('\n')) {
    if (line === '') continue
    if (line.startsWith(PAGE_RUNS_PREFIX)) {
      kept.push(line)
      continue
    }
    const created_at = line.split('\t')[2] ?? ''
    const createdMs = Date.parse(created_at)
    // A run with no parseable timestamp cannot be shown to be in or out
    // of the window; skipping it is the conservative non-fatal read.
    if (Number.isFinite(createdMs) && createdMs >= cutoffMs) kept.push(line)
  }
  return kept.length === 0 ? '' : kept.join('\n') + '\n'
}

/**
 * Renders one TSV line per run: `id\tworkflow-name\tcreated_at\thead_branch`.
 *
 * `head_branch` for a `pull_request_target` run is the source branch of
 * the PR that triggered it; empty is rendered as an empty field (the API
 * omits the key for deleted branches) and the tab-separated shape keeps
 * the patrol-body renderer and any consumer line-oriented (the same
 * contract the tap's patrol script uses).
 * @param {Array<object>} runs
 * @returns {string} lines joined by \n, with a trailing newline when
 * non-empty; the empty string for an empty window (a clean window).
 */
export function renderRunTsv(runs) {
  if (!Array.isArray(runs) || runs.length === 0) return ''
  return runs
    .map((run) =>
      [
        String(run.id),
        typeof run.name === 'string' ? run.name : '',
        typeof run.created_at === 'string' ? run.created_at : '',
        typeof run.head_branch === 'string' ? run.head_branch : '',
      ].join('\t'),
    )
    .join('\n') + '\n'
}

/**
 * Parses the TSV `renderRunTsv` produces (round-trip helper for the
 * body renderer; the CLI pipes list-runs output into patrol-body).
 * @param {string} tsv
 * @returns {Array<{id: string, name: string, created_at: string, head_branch: string}>}
 */
export function parseRunTsv(tsv) {
  if (typeof tsv !== 'string' || tsv === '') return []
  const runs = []
  for (const line of tsv.split('\n')) {
    if (line === '') continue
    const [id, name, created_at, head_branch] = line.split('\t')
    if (id === undefined) continue
    runs.push({
      id,
      name: name ?? '',
      created_at: created_at ?? '',
      head_branch: head_branch ?? '',
    })
  }
  return runs
}

/**
 * Escapes a value for interpolation into a markdown table cell
 * (tap #836's hardening, mirrored here).
 *
 * `head_branch` for a `pull_request_target` run is the attacker-chosen
 * source branch of any outside PR — Git ref-name rules still allow
 * backticks, pipes, brackets, `<`, `>` and `&` — and the workflow name
 * is repo-maintained but untrusted input all the same. Unescaped, a
 * branch name like `` ev`il|[b](https://evil.example/x) `` breaks out of
 * the inline-code span, splits the table row and plants a live link in
 * an auto-filed issue an on-call maintainer reads mid-incident.
 *
 * Escapes `& < > ` [ ]` as HTML entities (they render as literal
 * characters on GitHub, so the reader still sees the original branch
 * name) and `|` as `\|` so a cell cannot break the table layout.
 * @param {string} value
 * @returns {string}
 */
export function mdEscapeField(value) {
  if (typeof value !== 'string') return ''
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('`', '&#96;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll('|', '\\|')
}

/** The runbook section the patrol body links an operator to. */
export const RUNBOOK_INCIDENT_URL =
  'https://github.com/kubestellar/console-kb/blob/master/runbooks/incident-response-scheduled-workflow-failure/scope-and-incident-classes.md#incident-class-correlated-startup_failure-bursts-across-all-four-pull_request_target-workflows'

/**
 * Renders the markdown body for the burst issue/comment from the TSV
 * list-runs produced (tap's patrol-body mode, Node-shaped).
 *
 * Used for both the new-issue and the comment-on-existing paths, like
 * `workflow-failure-notify.mjs`'s comment-body/issue-body pair.
 * @param {object} options
 * @param {string} options.repository - e.g. "kubestellar/console-kb"
 * @param {string} options.tsv - the list-runs output
 * @param {number} [options.lookbackHours]
 * @param {string} [options.now] - timestamp line, overridable by tests
 * @param {string} [options.patrolRunUrl] - link to the patrol run,
 *   appended when set (the workflow passes $GITHUB_SERVER_URL/...)
 * @returns {string}
 */
export function renderPatrolBody({
  repository,
  tsv,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  now = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
  patrolRunUrl = '',
} = {}) {
  const runs = parseRunTsv(tsv)
  const lines = [
    '## pull_request_target startup_failure burst',
    '',
    `The scheduled Actions-API patrol found \`pull_request_target\` workflow runs that concluded \`startup_failure\` in the last ${lookbackHours} hours.`,
    '',
    '| Detail | Value |',
    '|--------|-------|',
    `| **Repository** | \`${mdEscapeField(repository)}\` |`,
    `| **Detected** | ${now} |`,
  ]
  if (patrolRunUrl) {
    lines.push(`| **Patrol run** | ${patrolRunUrl} |`)
  }
  lines.push('')
  if (runs.length > 0) {
    lines.push('| Run | Workflow | Created | Branch |')
    lines.push('|-----|----------|---------|--------|')
    for (const run of runs) {
      // Workflow name and branch are escaped (#836 shape): both can
      // carry markdown metacharacters, and branch is attacker-chosen
      // via a PR source branch. run_id and created_at come from the
      // API and are inert.
      lines.push(
        `| [${run.id}](https://github.com/${repository}/actions/runs/${run.id}) | ${mdEscapeField(run.name)} | ${run.created_at} | \`${mdEscapeField(run.head_branch)}\` |`,
      )
    }
    const branches = new Set(runs.map((run) => run.head_branch))
    lines.push('', `**${runs.length} run(s) across ${branches.size} branch(es).**`, '')
  }
  lines.push(
    `Follow the [incident-class section of the Scheduled Workflow Failure runbook](${RUNBOOK_INCIDENT_URL}): verify the burst signature, corroborate against sibling repositories before assuming a repo-local cause, and do not change any \`.github/workflows/\` file in response to a sibling-correlated burst.`,
    '',
    '---',
    '*This issue was automatically created by the startup-failure patrol workflow.*',
  )
  return `${lines.join('\n')}\n`
}

/**
 * The patrol run's outcome vocabulary for the `patrol-summary` record.
 *
 * Mirrors `lib/alert-canary.mjs`'s `canaryStatus` contract, with the
 * vocabulary swapped for the patrol's own semantics:
 *   - `pass` - the query succeeded and the window is clean (zero
 *     in-class runs): the patrol's healthy quiet state;
 *   - `burst` - the query succeeded and the window holds one or more
 *     in-class runs: the patrol detected its class. The record's
 *     result icon marks the incident, not a patrol failure;
 *   - `query_error` - the list step's query failed; `runCount` is
 *     `unknown`, never zero. A dead query must never read as a clean
 *     window.
 *
 * `PATROL_STATUS` (the env the workflow's summary step reads) must be
 * derived from the list step's *outcome*, not from its count: the
 * count output and the query state are different facts, and keying
 * the status on the count alone is exactly how a failed query reads
 * as a clean window.
 *
 * The classification rule lives in `lib/run-count-status.mjs`'s
 * `runCountStatus` (shared with the canary's `canaryStatus`, whose
 * detected state `stale` is what a zero maps to): an empty or
 * non-numeric count is a broken query result, not a zero - only a
 * well-formed 0 may read as `pass` (the clean window).
 * @param {number|string} runCount - the measured count, or the literal
 *        string "unknown" when the query failed
 * @returns {'pass'|'burst'|'query_error'} the status vocabulary
 */
export function patrolStatus(runCount) {
  return runCountStatus(runCount, 'burst', 'pass')
}

/**
 * The closed vocabulary of the record's `stuck_action` leg (issue
 * #4197): what the stuck arm did about the window it measured.
 * Mirrors the burst arm's action semantics word for word where the
 * arms behave identically (`none` is a MEASURED clean window, never
 * an absent measurement - that is `unknown`), and adds the one
 * outcome the stuck arm alone can produce once a self-heal sweep
 * ever lands here (`cancel_clean`: a sweep cleared every zombie it
 * measured, so the alarm branch never ran - reserved vocabulary, the
 * console sibling's #25765/#25768 shape). Kept as a constant so the
 * CLI's validation and the tests' vocabulary assertions cannot drift
 * apart.
 */
export const STUCK_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'cancel_clean', 'unknown']

/**
 * The closed vocabulary of the record's `unvalidated_action` leg
 * (issue #4234): what the unvalidated arm did about the window it
 * measured - the #4197 `stuck_action` shape applied to the third
 * window (the workflow step already writes `unvalidated_action`
 * outputs on its three non-error exit paths; nothing read them).
 * The same five words the stuck arm carries, for the same reasons:
 * `none` is a MEASURED clean window, never an absent measurement
 * (that is `unknown`), `issue`/`comment` name the alarm branch's two
 * filings, and `cancel_clean` is reserved vocabulary (a re-run sweep
 * that validated every detected merge, so the alarm branch never
 * ran - nothing is wired here yet). Kept as a constant beside the
 * stuck arm's so the CLI's validation and the tests' vocabulary
 * assertions cannot drift apart.
 */
export const UNVALIDATED_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'cancel_clean', 'unknown']

/**
 * The closed vocabulary of the record's `event_caller_action` leg
 * (issue #4311): what the event-caller arm did about the window it
 * measured - the #4197 `stuck_action` shape applied to the fourth
 * window. The same five words the other arm legs carry, for the same
 * reasons: `none` is a MEASURED clean window, never an absent
 * measurement (that is `unknown`), `issue`/`comment` name the alarm
 * branch's two filings, and `cancel_clean` is reserved vocabulary (a
 * re-run that started every failed caller cleanly, so the alarm
 * branch never ran - nothing is wired here yet). Kept as a constant
 * beside the other arm vocabularies so the CLI's validation and the
 * tests' vocabulary assertions cannot drift apart.
 */
export const EVENT_CALLER_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'cancel_clean', 'unknown']

/**
 * The closed vocabulary of the record's `stuck_inprogress_action`
 * leg (issue #4532): what the stuck-inprogress arm did about the
 * window it measured - the #4197 `stuck_action` shape applied to
 * the fifth window (the finished-jobs residue class the #4529
 * workflow half landed the step for; the step already writes
 * `stuck_inprogress_action` outputs on its non-error exit paths;
 * nothing read them until this leg). The same five words the other
 * arm legs carry, for the same reasons: `none` is a MEASURED clean
 * window, never an absent measurement (that is `unknown`),
 * `issue`/`comment` name the alarm branch's two filings, and
 * `cancel_clean` is reserved vocabulary (a sweep that cancelled
 * every stuck run it measured, so the alarm branch never ran -
 * nothing is wired here yet). Kept as a constant beside the other
 * arm vocabularies so the CLI's validation and the tests'
 * vocabulary assertions cannot drift apart.
 */
export const STUCK_INPROGRESS_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'cancel_clean', 'unknown']

/**
 * The closed vocabulary of the record's run-wide `action` leg (issue
 * #4238, the burst arm's filings - the tap sibling's #1028 class,
 * wired here): what the burst arm did about the window it measured.
 * One member wider than the arm vocabularies because the burst arm
 * has its own resolution half: `clean_window` is the clean-window
 * step's all-clear comment (the tracker's close condition, the
 * `clean-window-body` mode), and `skipped` names the
 * alarm-steps-skipped-after-a-dead-list-query state the mode's
 * contract has documented since spec 8 - a word inherited from the
 * tap sibling's vocabulary, whose #855 wiring writes it on the
 * dead-query arm; this repository's workflow writes nothing there
 * (the binding's `|| 'unknown'` arm carries the record), so the word
 * stays reserved for a wiring that ever adopts the tap shape. The
 * other words carry the same polarity the arm legs carry: `none` is
 * a MEASURED clean window that had no open tracker to resolve (the
 * clean-window step's else branch), never an absent measurement
 * (that is `unknown`), and `issue`/`comment` name the burst steps'
 * two filings. Kept as a constant beside the arm vocabularies so the
 * CLI's validation and the tests' vocabulary assertions cannot drift
 * apart - this is the one leg the workflow already binds
 * (`PATROL_ACTION` in the summary step's env map), so its guard is
 * the whole fix, not half of one (issue #4238).
 */
export const PATROL_ACTION_VOCABULARY = ['none', 'issue', 'comment', 'clean_window', 'skipped', 'unknown']

/**
 * The `patrol-summary` mode's structured outcome record: the bounded
 * field set the CLI emits via `lib/logger.mjs`'s `summary()` and the
 * step-summary table renders. `run_count` stays a string so the
 * literal `unknown` (a failed query) can never be parsed as a clean
 * `0` by anything reading the record numerically.
 *
 * A patrol run measures FIVE windows (issue #4188, the console #25737
 * landed shape; the third leg is the port of docs' #7929, the fifth
 * the finished-jobs residue window issue #4532 adopted): the
 * `pull_request_target` `startup_failure` burst window (`list-runs`,
 * the `status`/`run_count` legs), the run-that-never-starts window
 * (`stuck-queued-count`, the `stuck_status`/`stuck_run_count` legs),
 * the finished-jobs residue window (`stuck-inprogress-count`, the
 * `stuck_inprogress_status`/`stuck_inprogress_run_count` legs), and
 * the merged-without-validation window
 * (`merged-fork-unvalidated-count`, the
 * `unvalidated_status`/`unvalidated_run_count` legs). The stuck,
 * stuck-inprogress and
 * unvalidated legs default to the literal `"unknown"` - never
 * `"clean"`/`"0"` - so an absent measurement reads as unmeasured,
 * never as measured-clean (a future workflow edit that drops the env
 * bindings must surface as `unknown`, not silently convert every
 * patrol run into an all-clear for those classes). The record's level
 * goes `error` when ANY window's status is `query_error`: a dead
 * query on one window must not ride a record the other windows'
 * health renders `info`.
 *
 * The stuck arm's ACTION has its own leg beside its measurements
 * (issue #4197, the console #25766 class): the burst arm's `action`
 * leg names only what the burst steps did, so without `stuck_action`
 * a run whose stuck arm filed or commented on the stuck tracker
 * records `action: "none"` - a filing reads as an idle run in the one
 * grep-able line. The leg defaults to the literal `"unknown"` -
 * never `"none"` - so an absent binding reads as unmeasured, not as
 * the measured did-nothing (the same absent-measurement polarity the
 * measurement legs carry).
 *
 * The unvalidated arm's ACTION carries the same shape on its own
 * window (issue #4234, the #4197 class re-landed one leg later): the
 * unvalidated step's alarm branch files or comments on its own
 * tracker, and without an `unvalidated_action` leg a run whose
 * unvalidated arm filed records `action: "none"` in the one
 * grep-able line - the exact silent-filing shape the stuck arm's leg
 * closed. The leg defaults to the literal `"unknown"` - never
 * `"none"` - with the same absent-measurement polarity, and the
 * workflow half (the summary step's `UNVALIDATED_ACTION` binding) is
 * specced for a workflows-capable lane; until it lands every record
 * carries the honest `unvalidated_action: "unknown"`.
 *
 * The stuck-inprogress arm's ACTION carries the same shape on its
 * own window (issue #4532, the #4197 class re-landed on the fifth
 * window): the stuck-inprogress step's alarm branch files or
 * comments on its own tracker, and without a
 * `stuck_inprogress_action` leg a run whose stuck-inprogress arm
 * filed records `action: "none"` in the one grep-able line - the
 * exact silent-filing shape the stuck arm's leg closed. The leg
 * defaults to the literal `"unknown"` - never `"none"` - with the
 * same absent-measurement polarity.
 *
 * @param {object} options
 * @param {'pass'|'burst'|'query_error'} options.status - from
 *        {@link patrolStatus}
 * @param {string} options.runCount - the list step's count output, or
 *        the literal "unknown" after a failed query
 * @param {number} [options.lookbackHours]
 * @param {string} [options.action] - what the workflow did about the
 *        window ("none", "issue", "comment", "clean_window",
 *        "skipped"); defaults to "unknown"
 * @param {'clean'|'stuck'|'query_error'|'unknown'} [options.stuckStatus] -
 *        from {@link stuckQueuedStatus} (the stuck step's own
 *        vocabulary) or the literal "unknown" when the stuck window
 *        was not measured in this run's wiring; defaults to "unknown"
 * @param {string} [options.stuckRunCount] - the stuck window's
 *        `run_count` output, or the literal "unknown" after a failed
 *        query; defaults to "unknown"
 * @param {'none'|'issue'|'comment'|'cancel_clean'|'unknown'} [options.stuckAction] -
 *        what the stuck arm's alarm branch did about the window it
 *        measured, from {@link STUCK_ACTION_VOCABULARY}; defaults to
 *        "unknown" (an absent binding must not read as the measured
 *        did-nothing "none", issue #4197)
 * @param {'clean'|'stuck'|'query_error'|'unknown'} [options.stuckInprogressStatus] -
 *        from {@link stuckInprogressStatus} (the stuck-inprogress
 *        step's own vocabulary) or the literal "unknown" when the
 *        finished-jobs residue window was not measured in this run's
 *        wiring; defaults to "unknown" (issue #4532, the fifth
 *        window)
 * @param {string} [options.stuckInprogressRunCount] - the
 *        stuck-inprogress window's `run_count` output, or the
 *        literal "unknown" after a failed query; defaults to
 *        "unknown"
 * @param {'none'|'issue'|'comment'|'cancel_clean'|'unknown'} [options.stuckInprogressAction] -
 *        what the stuck-inprogress arm's alarm branch did about the
 *        window it measured, from
 *        {@link STUCK_INPROGRESS_ACTION_VOCABULARY}; defaults to
 *        "unknown" (an absent binding must not read as the measured
 *        did-nothing "none", issue #4532 - the #4197 shape applied
 *        to the fifth window)
 * @param {'clean'|'detected'|'query_error'|'unknown'} [options.unvalidatedStatus] -
 *        from {@link unvalidatedStatus} (the unvalidated step's own
 *        vocabulary) or the literal "unknown" when the
 *        merged-without-validation window was not measured in this
 *        run's wiring; defaults to "unknown"
 * @param {string} [options.unvalidatedRunCount] - the unvalidated
 *        window's `run_count` output, or the literal "unknown" after
 *        a failed query; defaults to "unknown"
 * @param {'none'|'issue'|'comment'|'cancel_clean'|'unknown'} [options.unvalidatedAction] -
 *        what the unvalidated arm's alarm branch did about the window
 *        it measured, from {@link UNVALIDATED_ACTION_VOCABULARY};
 *        defaults to "unknown" (an absent binding must not read as
 *        the measured did-nothing "none", issue #4234 - the #4197
 *        shape applied to the third window)
 * @param {'clean'|'detected'|'query_error'|'unknown'} [options.eventCallerStatus] -
 *        from {@link eventCallerStatus} (the event-caller step's own
 *        vocabulary) or the literal "unknown" when the
 *        event-triggered-caller window was not measured in this
 *        run's wiring; defaults to "unknown"
 * @param {string} [options.eventCallerRunCount] - the event-caller
 *        window's `run_count` output, or the literal "unknown" after
 *        a failed query; defaults to "unknown"
 * @param {'none'|'issue'|'comment'|'cancel_clean'|'unknown'} [options.eventCallerAction] -
 *        what the event-caller arm's alarm branch did about the
 *        window it measured, from
 *        {@link EVENT_CALLER_ACTION_VOCABULARY}; defaults to
 *        "unknown" (an absent binding must not read as the measured
 *        did-nothing "none", issue #4311 - the #4197 shape applied
 *        to the fourth window)
 * @returns {Record<string, string|number>} the bounded record
 */
export function buildPatrolSummaryRecord({
  status,
  runCount,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  action = 'unknown',
  stuckStatus = 'unknown',
  stuckRunCount = 'unknown',
  stuckAction = 'unknown',
  stuckInprogressStatus = 'unknown',
  stuckInprogressRunCount = 'unknown',
  stuckInprogressAction = 'unknown',
  unvalidatedStatus = 'unknown',
  unvalidatedRunCount = 'unknown',
  unvalidatedAction = 'unknown',
  eventCallerStatus = 'unknown',
  eventCallerRunCount = 'unknown',
  eventCallerAction = 'unknown',
} = {}) {
  return {
    level:
      status === 'query_error' || stuckStatus === 'query_error' || stuckInprogressStatus === 'query_error' || unvalidatedStatus === 'query_error' || eventCallerStatus === 'query_error'
        ? 'error'
        : 'info',
    status,
    run_count: String(runCount),
    stuck_status: String(stuckStatus),
    stuck_run_count: String(stuckRunCount),
    stuck_action: String(stuckAction),
    stuck_inprogress_status: String(stuckInprogressStatus),
    stuck_inprogress_run_count: String(stuckInprogressRunCount),
    stuck_inprogress_action: String(stuckInprogressAction),
    unvalidated_status: String(unvalidatedStatus),
    unvalidated_run_count: String(unvalidatedRunCount),
    unvalidated_action: String(unvalidatedAction),
    event_caller_status: String(eventCallerStatus),
    event_caller_run_count: String(eventCallerRunCount),
    event_caller_action: String(eventCallerAction),
    lookback_hours: lookbackHours,
    action,
  }
}

/**
 * The (label, record key) pairs the patrol's step-summary table and
 * the `startup-failure-patrol-summary` KNOWN_EVENTS entry render, in
 * table order. Lives beside the record builder (the
 * `lib/generation-run-summary.mjs` convention) so the in-process
 * table the CLI appends and the registry-driven table
 * `render-ci-step-summary.mjs` posts from a tee'd log cannot drift
 * apart. The stuck legs follow the burst legs they shadow (the burst
 * window first, the stuck window second - the same order the
 * workflow's steps measure them in). The stuck action row sits beside
 * the stuck measurements it names (issue #4197): a record field
 * without a row is invisible in the one surface a green run leaves
 * behind. The unvalidated legs follow the stuck ones, matching their
 * step's position after the stuck step (the port of docs' #7929), and
 * the unvalidated action row sits beside the unvalidated measurements
 * it names (issue #4234, the #4197 convention one window later): a
 * record field without a row is invisible in the summary tab. The
 * stuck-inprogress legs follow the stuck ones, matching their step's
 * position after the stuck step (issue #4532, the finished-jobs
 * residue window), and the stuck-inprogress action row sits beside
 * the stuck-inprogress measurements it names (the same convention
 * one window later). The event-caller legs follow the unvalidated
 * ones, matching their step's position after the unvalidated step
 * (issue #4311), and the event-caller action row sits beside the
 * event-caller measurements it names (the same convention one
 * window later again).
 */
export const PATROL_SUMMARY_ROWS = [
  ['status', 'Status'],
  ['run_count', 'Runs in window'],
  ['stuck_status', 'Stuck-queued status'],
  ['stuck_run_count', 'Runs stuck queued'],
  ['stuck_action', 'Stuck arm action'],
  ['stuck_inprogress_status', 'Stuck-inprogress status'],
  ['stuck_inprogress_run_count', 'Runs stuck in_progress'],
  ['stuck_inprogress_action', 'Stuck-inprogress arm action'],
  ['unvalidated_status', 'Unvalidated-merge status'],
  ['unvalidated_run_count', 'Runs merged unvalidated'],
  ['unvalidated_action', 'Unvalidated arm action'],
  ['event_caller_status', 'Event-caller status'],
  ['event_caller_run_count', 'Event-caller startup failures'],
  ['event_caller_action', 'Event-caller arm action'],
  ['lookback_hours', 'Lookback (h)'],
  ['action', 'Action'],
]

/**
 * Renders the resolution-comment body a clean window posts on the
 * still-open burst-tracking issue (the `clean-window-body` mode, the
 * tap #879 shape).
 *
 * The tracker's close condition - "the burst clears **and** a patrol
 * window reports a clean pass" - had no detector for its second half:
 * every post-list step of the patrol workflow is gated on
 * `run_count != '0'`, so on a clean window the patrol goes green and
 * silent exactly when the tracker needs its all-clear. This renderer
 * is that all-clear. It does NOT close the issue: ending an incident
 * stays a human act, so a maintainer closes the tracker with this
 * comment as the evidence.
 * @param {object} options
 * @param {string} options.repository - e.g. "kubestellar/console-kb"
 * @param {number} [options.lookbackHours]
 * @param {string} [options.now] - timestamp line, overridable by tests
 * @param {string} [options.patrolRunUrl] - link to the patrol run,
 *   appended when set
 * @returns {string}
 */
export function renderCleanWindowBody({
  repository,
  lookbackHours = DEFAULT_LOOKBACK_HOURS,
  now = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
  patrolRunUrl = '',
} = {}) {
  const lines = [
    '## Clean window: pull_request_target startup_failure burst',
    '',
    `The scheduled Actions-API patrol found **zero** \`pull_request_target\` workflow runs that concluded \`startup_failure\` in the last ${lookbackHours} hours.`,
    '',
    '| Detail | Value |',
    '|--------|-------|',
    `| **Repository** | \`${mdEscapeField(repository)}\` |`,
    `| **Clean window reported** | ${now} |`,
  ]
  if (patrolRunUrl) {
    lines.push(`| **Patrol run** | ${patrolRunUrl} |`)
  }
  lines.push(
    '',
    `This is the close condition this issue was waiting on: the tracker stays open until the burst clears **and** a patrol window reports a clean pass, and this run's ${lookbackHours}-hour lookback found no in-class run. Both halves now hold.`,
    '',
    `A maintainer can close this issue with this comment as the evidence (the patrol deliberately does not close it itself, so ending an incident stays a human act). If the burst recurs, the patrol files or comments on this issue again within its next ${lookbackHours}-hour window.`,
    '',
    `Follow the [incident-class section of the Scheduled Workflow Failure runbook](${RUNBOOK_INCIDENT_URL}) for the full close discipline.`,
    '',
    '---',
    '*This comment was automatically created by the startup-failure patrol workflow.*',
  )
  return `${lines.join('\n')}\n`
}

/** Prefix of the pagination marker line RUNS_JQ emits first per page. */
export const PAGE_RUNS_PREFIX = '# page_runs '

/**
 * Decides whether pagination should continue after a page.
 *
 * The page's raw run count (all `startup_failure` runs the API returned,
 * BEFORE the event filter) is compared against PER_PAGE so a
 * mixed-event full page (startup_failure runs triggered by
 * schedule/push alongside the pull_request_target ones — the expected
 * case during a burst) still pages on; filtering first and comparing
 * against PER_PAGE would read any such full page as partial and stop
 * pagination early, silently re-truncating the window oldest-runs-first
 * (tap #846's lesson).
 * @param {number} pageRawCount - total runs in the page
 * @returns {boolean} true when another page should be fetched
 */
export function hasMorePages(pageRawCount) {
  return pageRawCount >= PER_PAGE
}

/**
 * Extracts the raw run count from one page's projected output, whose
 * first line is RUNS_JQ's `# page_runs <n>` marker (#4049: the page is
 * no longer a JSON body the CLI parses, so the count travels as the
 * marker line, the tap #846 contract).
 * @param {string} pageTsv - the projected page (marker + run lines)
 * @returns {number} 0 when no marker line is present (a malformed page
 *   reads as partial, so pagination stops rather than loops)
 */
export function pageRunCount(pageTsv) {
  if (typeof pageTsv !== 'string') return 0
  const firstLine = pageTsv.split('\n')[0] ?? ''
  if (!firstLine.startsWith(PAGE_RUNS_PREFIX)) return 0
  const n = Number(firstLine.slice(PAGE_RUNS_PREFIX.length))
  return Number.isFinite(n) ? n : 0
}

/**
 * Strips the pagination marker lines from projected page output,
 * leaving only the run TSV lines (#4049: markers are pagination
 * bookkeeping between fetchPage and the window filter, never part of
 * the list-runs contract or the patrol-body pipe).
 *
 * Line-oriented like renderRunTsv: non-empty output keeps its trailing
 * newline, so the list-runs contract (one newline-terminated TSV line
 * per run) holds when every marker is stripped from a page whose only
 * runs are gone.
 * @param {string} pageTsv
 * @returns {string}
 */
export function stripPageMarkers(pageTsv) {
  if (typeof pageTsv !== 'string' || pageTsv === '') return ''
  const kept = pageTsv
    .split('\n')
    .filter((line) => line !== '' && !line.startsWith(PAGE_RUNS_PREFIX))
  return kept.length === 0 ? '' : kept.join('\n') + '\n'
}

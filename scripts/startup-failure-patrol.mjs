#!/usr/bin/env node
/**
 * CLI entry point for the Actions-API `startup_failure` patrol the
 * runbook's spec 1 proposes (runbooks/incident-response-scheduled-
 * workflow-failure.md, "Prevention (specs tracked, not implemented)",
 * from #3980). The pure half lives in
 * scripts/lib/startup-failure-patrol.mjs; this file holds the process
 * plumbing, mirroring scripts/workflow-failure-notify.mjs's shape for
 * the alert workflow.
 *
 * Modes:
 *   node scripts/startup-failure-patrol.mjs list-runs
 *     Queries the Actions API for runs concluded `startup_failure`,
 *     filters to the burst class (event `pull_request_target`, applied
 *     server-side by the --jq projection) and the last LOOKBACK_HOURS
 *     hours (default 26) at or after the enabling Actions policy's
 *     activation, and prints one TSV line per run:
 *     <run-id>\t<workflow-name>\t<created-at>\t<branch>.
 *     Prints nothing (exit 0) when the window is clean. Exits 1 on a
 *     failed query so a dead patrol never reports a false all-clear.
 *   node scripts/startup-failure-patrol.mjs patrol-body
 *     Renders the markdown body for the burst issue/comment from the
 *     TSV on stdin (the output of list-runs).
 *   node scripts/startup-failure-patrol.mjs clean-window-body
 *     Renders the resolution-comment body a clean window (run_count 0)
 *     posts on the still-open burst-tracking issue: the tracker's
 *     close condition ("the burst clears and a patrol window reports
 *     a clean pass") has no detector for its second half while every
 *     post-list workflow step is gated on run_count != '0'. Does NOT
 *     close the issue - ending an incident stays a human act.
 *   node scripts/startup-failure-patrol.mjs patrol-summary
 *     Emits the single-line structured outcome record
 *     `startup-failure-patrol-summary` (status, run_count,
 *     lookback_hours, action) via lib/logger.mjs's summary() helper,
 *     plus the $GITHUB_STEP_SUMMARY table when that variable is set.
 *     Meant for the workflow's final `if: always()` step so the
 *     record appears on every exit path: the patrol is the only
 *     detector for its class, so its own outcome record is the one
 *     place a silently skipped or failing patrol would otherwise
 *     leave nothing grep-able behind.
 *   node scripts/startup-failure-patrol.mjs stuck-queued-count
 *     The stuck-run observer (the run-that-never-starts class, the
 *     port of kubestellar-mcp's stuck-queued-count #1552; console
 *     #25722 and docs #7905 are the Node siblings): counts the
 *     repository's workflow runs that are STILL `queued` older than
 *     a threshold. No existing detector can see this class - the
 *     canary steps count the alert's and the patrol's own runs,
 *     list-runs queries runs that CONCLUDED `startup_failure`, and
 *     every notify-style alert fires on a failure conclusion - a run
 *     that never starts has no conclusion, no jobs and no events, so
 *     it sits invisible in the Actions tab forever while a
 *     PR-gating workflow stuck this way would block its merge with a
 *     pending check no gate can red. The sibling evidence: console
 *     35 live instances (oldest 2026-03-05), docs 27 (oldest
 *     2026-05-12), mcp 1; this repository 0 today, which is when the
 *     detector should land. Queries
 *     `repos/<repo>/actions/runs?status=queued&created=*..<before>`
 *     (the server-side window excludes legitimately-queued young
 *     runs: this repository's queue latency is ~0s, so
 *     STUCK_THRESHOLD_HOURS defaults to 6, far above any legitimate
 *     delay) and prints `run_count=<N>` where N is the API's
 *     server-computed total_count (per_page=1, the same exact-total
 *     mechanism the canary count modes use), plus the status
 *     vocabulary line. A non-zero count is the DETECTED state and
 *     still exits 0: the alarm branch (filing the stuck-run issue)
 *     belongs to the caller. A failed or unparsable query exits 1
 *     with no count line, so a dead query can never read as a clean
 *     window.
 *   node scripts/startup-failure-patrol.mjs merged-fork-unvalidated-count
 *     The merged-without-validation observer (the port of docs'
 *     #7929): counts the repository's `pull_request` runs that
 *     concluded `failure` with ZERO jobs - the record a fork PR
 *     leaves when prow's tide merges it while its GitHub Actions
 *     workflows were never approved (the runs never start; GitHub
 *     flips them to `failure` at merge time with total_count: 0 from
 *     the jobs endpoint and 404 logs). No existing detector can see
 *     this class: list-runs queries `startup_failure` (these are
 *     `failure`), stuck-queued-count queries runs still `queued`
 *     (these concluded), and a `workflow_run`-triggered arm can never
 *     observe a run that never started. The live instances (this
 *     repository's PR #4161/#4167: 6 zero-job red runs each, merged
 *     2026-12-11 while carrying `needs-ok-to-test`; docs #7909/#7917
 *     and the marketplace/tap siblings carry more). Queries
 *     `repos/<repo>/actions/runs?status=failure&event=pull_request&created=<since>..*`
 *     page-wise, then one `repos/<repo>/actions/runs/<id>/jobs`
 *     total_count per candidate, then - for each zero-job candidate
 *     only - `repos/<repo>/commits/<head_sha>/pulls` to check the run
 *     sits at its PR's final head (issue #4213, the docs#7953 fix
 *     shape): a zero-job failure at a superseded pre-approval head,
 *     or on a PR that closed unmerged, does not count, while a
 *     failed, unparsable, or ambiguous pulls lookup counts the run (a
 *     dead lookup never reads as excluded). An empty commits-pulls
 *     answer - the fork-PR head shape, where that endpoint returns
 *     `[]` - falls back to
 *     `repos/<repo>/pulls?head=<owner>:<branch>&state=all` built from
 *     the candidate's projected `head_repository`/`head_branch`, and
 *     the same single-PR classification applies to its answer. Prints
 *     `run_count=<N>` plus `status=clean|detected|query_error`. A
 *     non-zero count is the DETECTED state and still exits 0: the
 *     alarm branch (filing the unvalidated-merge issue) belongs to
 *     the caller. A failed or unparsable candidates or jobs query
 *     exits 1 with no count line, so a dead query can never read as
 *     a clean window (a dead pulls lookup in the third,
 *     head-comparison stage instead counts that run).
 *
 * Required env vars (mirroring the alert workflow's context):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 *   PATROL_STATUS   - patrol-summary only: "pass" (query succeeded,
 *                     zero runs - a clean window), "burst" (query
 *                     succeeded, one or more runs - the patrol
 *                     detected its class; the record marks the
 *                     incident, not a patrol failure), or
 *                     "query_error" (the list step's query failed)
 *   RUN_COUNT       - patrol-summary only: the list step's run_count
 *                     output, or the literal "unknown" after a failed
 *                     query so the record can never be read as a
 *                     clean zero
 * Optional:
 *   LOOKBACK_HOURS  - lookback window (default 26)
 *   POLICY_CUTOFF   - list-runs fallback cutoff when no qualifying
 *                     policy is readable, as an ISO-8601 instant
 *   NOW             - override the clock for the window and the
 *                     timestamp line (used by tests)
 *   PATROL_RUN_URL  - link to the patrol run, appended to the body
 *   PATROL_ACTION   - patrol-summary only: what the workflow did
 *                     about the window ("none", "issue", "comment",
 *                     "clean_window", "skipped"); defaults to
 *                     "unknown"
 *   STUCK_STATUS    - patrol-summary only: the "Check for stuck
 *                     queued runs" step's stuck-window verdict
 *                     ("clean", "stuck", or "query_error"). Optional:
 *                     unset means no stuck measurement was bound in
 *                     this run's wiring, and the record carries
 *                     "unknown" - never "clean" - for both stuck
 *                     legs (issue #4188). A set value is validated
 *                     against the stuckQueuedStatus vocabulary; a
 *                     typo exits 1 instead of emitting a record
 *                     nothing can interpret.
 *   STUCK_RUN_COUNT - patrol-summary only: the stuck window's
 *                     run_count output, or the literal "unknown"
 *                     after a failed query or for an unmeasured
 *                     window. Must agree with STUCK_STATUS (0 pairs
 *                     with clean, a digit-only positive integer with
 *                     stuck - a fractional or negative value is a
 *                     broken capture, not a measurement, since
 *                     queryRunCount emits digit-only counts - and
 *                     "unknown" with query_error and with the
 *                     unbound/unmeasured "unknown" status); a
 *                     disagreeing pair exits 1, including an
 *                     unknown status riding a numeric count - a
 *                     pair the stuck step itself can never produce,
 *                     since a successful query prints clean|stuck
 *                     and a dead query exits before any output.
 *   STUCK_ACTION    - patrol-summary only: what the stuck arm's
 *                     alarm branch did about the window the stuck
 *                     legs measured ("none" a MEASURED clean window,
 *                     "issue"/"comment" the alarm branch's filing,
 *                     "cancel_clean" reserved for a self-heal sweep,
 *                     "unknown" no stuck action bound - never
 *                     "none" - in this run's wiring; issue #4197).
 *                     A set value outside the vocabulary exits 1
 *                     before any emission, the same fail-fast
 *                     contract STUCK_STATUS carries.
 *   STUCK_THRESHOLD_HOURS - stuck-queued-count only: how old a run
 *                     still in `queued` must be before it counts as
 *                     stuck (default 6; this repository's queue
 *                     latency is ~0s, so 6h is far above any
 *                     legitimate delay while still catching a
 *                     same-day zombie). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract LOOKBACK_HOURS
 *                     carries)
 *   UNVALIDATED_STATUS - patrol-summary only: the merged-without-
 *                     validation window's verdict from the patrol's
 *                     "Check for merged-without-validation runs"
 *                     step (the docs #7929 port): "clean" /
 *                     "detected" / "query_error". Optional - an
 *                     unbound or empty value reads as the literal
 *                     "unknown", never "clean", so an absent
 *                     measurement cannot read as a measured clean
 *                     window. A bound value outside the vocabulary
 *                     exits 1 before any emission.
 *   UNVALIDATED_RUN_COUNT - patrol-summary only: the unvalidated
 *                     window's run_count output, cross-checked
 *                     against UNVALIDATED_STATUS (clean pairs with
 *                     0, detected with a positive integer,
 *                     query_error with the literal "unknown");
 *                     defaults to "unknown"
 *   UNVALIDATED_WINDOW_HOURS - merged-fork-unvalidated-count only:
 *                     the lookback window over the PR-run history
 *                     (default 26, one daily patrol slot plus
 *                     schedule-jitter slack, the same value the
 *                     burst window uses). A malformed value exits 1
 *                     rather than silently widening or narrowing the
 *                     window (the same contract every window env
 *                     carries)
 *   GH              - override the gh binary (used by tests)
 *
 * Exit status: list-runs 0 on a successful query (an empty window is a
 * clean window, not a failure) and 1 on a failed query; patrol-body
 * and clean-window-body 0 on success, 1 on a missing env var;
 * patrol-summary 0 when PATROL_STATUS is "pass" or "burst" and 1 on
 * "query_error" or any other value, so a step wired with
 * `if: always()` still surfaces the query failure through the job
 * conclusion - the stuck legs carry the same rule into that exit: a
 * bound STUCK_STATUS of "query_error" returns 1 (the summary step
 * runs if: always() and must not wash the stuck step's own red out)
 * while "stuck" is the detected state and returns 0 (the alarm exit
 * belongs to the stuck step that filed the tracker). A STUCK pair
 * that disagrees (either direction, including the unknown/numeric
 * mix) exits 1 before any emission; the unvalidated legs carry the
 * identical rule (a bound UNVALIDATED_STATUS of "query_error"
 * returns 1 after emitting, "detected" stays info-level and returns
 * 0, and a disagreeing pair exits 1 before any emission);
 * stuck-queued-count 0 on a successful query whether the
 * count is zero or non-zero (a non-zero count is the detected state,
 * the alarm branch is the caller's) and 1 on a failed or unparsable
 * query or a malformed STUCK_THRESHOLD_HOURS, so a dead query can
 * never read as a clean window; merged-fork-unvalidated-count 0 on a
 * successful query whether the count is zero or non-zero (a non-zero
 * count is the detected state, the alarm branch is the caller's) and
 * 1 on a failed or unparsable candidates or jobs query, a capped
 * candidate walk, or a malformed UNVALIDATED_WINDOW_HOURS, so a dead
 * query can never read as a clean window (a dead pulls lookup in the
 * third, head-comparison stage instead counts that run).
 *
 * Stdout-only structured output: no exporter, metrics backend, or
 * off-box data flow is added. The query uses `gh api` with the
 * workflow's own token, projected server-side by a --jq expression so
 * the child's stdout stays in kilobytes (#4049: the raw 2026-12-04/05
 * burst page was 1,085,760 bytes and exceeded execFileSync's 1 MiB
 * default maxBuffer on page 1, before pagination ran).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, appendFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'
import {
  buildRunsUrl,
  buildStuckQueuedUrl,
  buildUnvalidatedCandidatesUrl,
  buildRunJobsCountUrl,
  buildPullsByHeadUrl,
  lookbackCutoff,
  filterRunsToWindow,
  resolvePolicyCutoffMs,
  stripPageMarkers,
  renderPatrolBody,
  renderCleanWindowBody,
  buildPatrolSummaryRecord,
  PATROL_SUMMARY_ROWS,
  STUCK_ACTION_VOCABULARY,
  hasMorePages,
  pageRunCount,
  stuckQueuedStatus,
  unvalidatedStatus,
  UNVALIDATED_CANDIDATES_JQ,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_POLICY_CUTOFF_ISO,
  DEFAULT_STUCK_THRESHOLD_HOURS,
  DEFAULT_UNVALIDATED_WINDOW_HOURS,
  MAX_PAGES,
  PER_PAGE,
  PATROL_EVENT,
} from './lib/startup-failure-patrol.mjs'

const log = createLogger('startup-failure-patrol')

function requireEnv(name, env) {
  const value = env[name]
  if (!value) {
    process.stderr.write(`startup-failure-patrol.mjs: missing required env var ${name}\n`)
    process.exit(1)
  }
  return value
}

function lookbackHours(env) {
  const raw = env.LOOKBACK_HOURS
  if (raw === undefined || raw === '') return DEFAULT_LOOKBACK_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    // A malformed window must fail the patrol, not widen it: a NaN or
    // negative cutoff read as "everything" or "nothing" would either
    // page to MAX_PAGES pointlessly or report a false all-clear.
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid LOOKBACK_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The stuck-run threshold for `stuck-queued-count`, from
 * STUCK_THRESHOLD_HOURS. Malformed input fails loudly rather than
 * silently widening or narrowing the window — the same contract
 * lookbackHours carries: a NaN threshold read as "everything" would
 * count legitimately-queued young runs as stuck; read as "nothing",
 * it would never fire on any zombie.
 * @param {object} env
 * @returns {number}
 */
function stuckThresholdHours(env) {
  const raw = env.STUCK_THRESHOLD_HOURS
  if (raw === undefined || raw === '') return DEFAULT_STUCK_THRESHOLD_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid STUCK_THRESHOLD_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The unvalidated-merge window for merged-fork-unvalidated-count, from
 * UNVALIDATED_WINDOW_HOURS. Malformed input fails loudly rather than
 * silently widening or narrowing the window - the same contract
 * lookbackHours and stuckThresholdHours carry: a NaN window read as
 * "everything" would page the whole run history; read as "nothing", it
 * would false-alarm on nothing at all.
 * @param {object} env
 * @returns {number}
 */
function unvalidatedWindowHours(env) {
  const raw = env.UNVALIDATED_WINDOW_HOURS
  if (raw === undefined || raw === '') return DEFAULT_UNVALIDATED_WINDOW_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid UNVALIDATED_WINDOW_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

/**
 * The count query behind `stuck-queued-count`: runs
 * `gh api <url> --jq .total_count` and returns the server-computed
 * integer. The count is the Actions API's own server-computed
 * `total_count` for the window (`per_page=1` keeps one run body on
 * the wire while the total stays exact no matter how many runs the
 * window holds — the same exact-total mechanism the canary count
 * modes use); the `--jq` projection keeps stdout to the single
 * integer.
 *
 * A dead query must fail the mode, never read as a clean window: this
 * helper exits 1 with a mode-scoped diagnostic and no count line is
 * printed by the caller (a false all-clear AND a false alarm are both
 * failures of the one detector the class has). An unparsable response
 * takes the same path — `total_count` is a JSON number, so anything
 * non-numeric is a corrupt or stub-drifted result, not a zero.
 *
 * Reuses fetchActions (the one ledgered exec site) so the argv stays
 * behind the same named validators: the URL is env-bounded
 * (REPOSITORY plus the lib half's builder) and the projection is a
 * constant.
 *
 * @param {object} args
 * @param {string} args.ghBin - the gh binary (env.GH override or 'gh')
 * @param {string} args.url - the gh api path+query
 * @param {string} args.mode - the mode name, for the diagnostic
 * @param {string} args.context - the query's identifying context, for
 *   the diagnostic
 * @returns {string} the count as a string of digits
 */
function queryRunCount({ ghBin, url, mode, context }) {
  let count
  try {
    count = fetchActions(ghBin, url, MAX_BUFFER_BYTES, '.total_count').trim()
    if (!/^\d+$/.test(count)) {
      throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(count)})`)
    }
  } catch (err) {
    process.stderr.write(
      `startup-failure-patrol.mjs: ${mode}: gh api failed for ${context}: ${err.message}\n`,
    )
    process.exit(1)
  }
  return count
}

/**
 * Fetches the window's candidate runs for the
 * `merged-fork-unvalidated-count` mode (the port of docs' #7929):
 * `pull_request` runs concluded `failure` created inside the window,
 * projected server-side to `id\thead_sha\thead_branch\thead_repository\thtml_url`
 * TSV lines (plus the page/window marker lines, stripped here).
 * Paginates under MAX_PAGES; a capped walk is fatal, never silently
 * truncated (the same rule list-runs carries). A dead query exits 1:
 * the mode must never read as a clean window.
 *
 * Reuses fetchActions (the one ledgered exec site) so the argv stays
 * behind the same named validators: the URL is env-bounded
 * (REPOSITORY plus the lib half's builder) and the projection is a
 * constant.
 * @param {object} args
 * @param {string} args.ghBin
 * @param {string} args.repository
 * @param {string} args.sinceIso - the window's lower bound
 * @param {object} args.env - the caller's env (unused now; kept for
 *   symmetry with the CLI's other query helpers' future overrides)
 * @returns {Array<{id: string, head_sha: string, head_branch: string, head_repository: string, html_url: string}>}
 */
function queryUnvalidatedCandidates({ ghBin, repository, sinceIso, env }) {
  const rows = []
  for (let page = 1; page <= MAX_PAGES; page++) {
    const url = buildUnvalidatedCandidatesUrl(repository, sinceIso, page)
    let text
    try {
      text = fetchActions(ghBin, url, MAX_BUFFER_BYTES, UNVALIDATED_CANDIDATES_JQ)
    } catch (err) {
      process.stderr.write(
        `startup-failure-patrol.mjs: merged-fork-unvalidated-count: gh api failed for repo=${repository} status=failure event=pull_request window=${sinceIso}..* (page ${page}): ${err.message}\n`,
      )
      process.exit(1)
    }
    let pageRows = 0
    for (const line of text.split('\n')) {
      if (line === '' || line.startsWith('#')) continue
      const [id, head_sha, head_branch, head_repository, html_url] = line.split('\t')
      if (id === undefined) continue
      rows.push({
        id,
        head_sha: head_sha ?? '',
        head_branch: head_branch ?? '',
        head_repository: head_repository ?? '',
        html_url: html_url ?? '',
      })
      pageRows++
    }
    if (pageRows < PER_PAGE) return rows
  }
  // Capped walk: the window holds more candidate rows than MAX_PAGES
  // pages. Never silently truncate (a partial count could read as a
  // smaller detection or, worse, as clean): fail the mode loudly.
  process.stderr.write(
    `startup-failure-patrol.mjs: merged-fork-unvalidated-count: page cap (${MAX_PAGES}) exhausted for repo=${repository} window=${sinceIso}..* - refusing to report a partial count\n`,
  )
  process.exit(1)
}

/**
 * Fetches one pulls-endpoint answer as parsed JSON, or `undefined` on
 * any failure (a dead `gh api` call or an unparsable body) - the
 * caller reads `undefined` as "no evidence", never as an exclusion.
 * Deliberately not routed through fetchActions (which has no
 * JSON-parsing contract and whose projections are TSV constants):
 * this stage consumes the pulls endpoints' JSON arrays directly.
 * @param {string} ghBin
 * @param {string} url
 * @returns {unknown} the parsed body, or undefined when unavailable
 */
function fetchPullsJson(ghBin, url) {
  let body
  try {
    body = execFileSync(ghBin, ['api', url], {
      encoding: 'utf8',
      maxBuffer: MAX_BUFFER_BYTES,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  } catch {
    return undefined
  }
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

/**
 * The single-PR classification shared by both pulls stages: whether a
 * run at `runHeadSha` counts when its PR is `pull`. Exclusion needs
 * positive evidence - a PR that closed unmerged (its content never
 * landed), or a PR whose current `head.sha` differs from the run's (a
 * superseded pre-approval head; the approved-mid-flight shape whose
 * final head ran green); anything else counts.
 *
 * Unmerged evidence comes in both API shapes: the list-shaped pulls
 * endpoints carry no `merged` boolean (verified live on the docs
 * sibling, PR #7954: `merged` is null there) and report `merged_at`
 * instead - a timestamp for a merged PR, null for a closed-unmerged
 * one - while a `merged` boolean, when present, is honoured. A closed
 * PR with neither signal is not excluded on unmerged grounds and
 * falls through to the head comparison.
 * @param {object} pull - one element of a pulls answer
 * @param {string} runHeadSha - the candidate run's projected head_sha
 * @returns {boolean} true when the zero-job run counts
 */
function singlePullCounts(pull, runHeadSha) {
  const mergedAt = pull?.merged_at
  const isMerged = pull?.merged === true || (typeof mergedAt === 'string' && mergedAt !== '')
  const hasUnmergedEvidence = pull?.merged === false || mergedAt === null
  if (pull?.state === 'closed' && !isMerged && hasUnmergedEvidence) return false
  const pullHeadSha = pull?.head?.sha
  if (typeof pullHeadSha !== 'string' || pullHeadSha === '') return true
  return pullHeadSha === runHeadSha
}

/**
 * Whether a zero-job candidate counts toward the merged-without-
 * validation class, by the run's position on its PR (issue #4213,
 * the docs#7953 fix shape): the class signature is a zero-job
 * failure at the PR's FINAL head, so the run counts only when its
 * `head_sha` is still its PR's head.
 *
 * Polarity (the issue's contract, kept unchanged from the mode's
 * dead-query family): exclusion needs positive evidence - a single
 * PR that closed unmerged, or a single PR whose current `head.sha`
 * differs from the run's (see singlePullCounts). Every other outcome
 * counts the run: a failed or unparsable pulls lookup, a non-array
 * answer, an ambiguous multi-PR answer, or a missing head sha - a
 * dead PR lookup counts the run, it never reads as excluded, exactly
 * as a dead measurement never reads as a measured-clean window
 * elsewhere in this mode family.
 *
 * Fork heads are the exception that needs the fallback: verified
 * live on the docs sibling, `commits/<sha>/pulls` returns an empty
 * array for a fork-PR head commit (HTTP 200, `[]`) while it answers
 * for same-repo heads, so without a fallback no fork run could ever
 * be excluded - and fork PRs are the entire class this mode targets.
 * An empty commits answer therefore falls back to
 * `pulls?head=<owner>:<branch>` from the candidate's projected
 * `head_repository`/`head_branch` (see buildPullsByHeadUrl), and the
 * same single-PR classification applies to that answer; a missing
 * head identity, or a non-single fallback answer, counts the run as
 * any other unresolved lookup does.
 * @param {string} ghBin
 * @param {string} repository
 * @param {{head_sha?: string, head_branch?: string, head_repository?: string}} run
 *   - the candidate run's projected fields
 * @returns {boolean} true when the zero-job run counts
 */
function zeroJobRunCounts(ghBin, repository, run) {
  const runHeadSha = run?.head_sha ?? ''
  // A missing head sha (the projection writes '' when the API reports
  // none) has no lookup to make: there is no commits/<sha>/pulls to
  // query - building one would 404 on commits//pulls - and the fork
  // fallback cannot classify either, since only a head branch is
  // known, with no sha to compare against the PR's head. This is the
  // dead-lookup polarity above: the run counts, never excluded.
  if (runHeadSha === '') return true
  const url = `repos/${repository}/commits/${runHeadSha}/pulls`
  const prs = fetchPullsJson(ghBin, url)
  if (prs === undefined || !Array.isArray(prs)) return true
  if (prs.length === 0) {
    const fallbackUrl = buildPullsByHeadUrl(repository, run?.head_repository, run?.head_branch)
    if (fallbackUrl === null) return true
    const fallbackPrs = fetchPullsJson(ghBin, fallbackUrl)
    if (!Array.isArray(fallbackPrs) || fallbackPrs.length !== 1) return true
    return singlePullCounts(fallbackPrs[0], runHeadSha)
  }
  if (prs.length !== 1) return true
  return singlePullCounts(prs[0], runHeadSha)
}

/**
 * Classifies each candidate run by its jobs count and returns the
 * number of zero-job `failure` runs at their PR's final head - the
 * merged-without-validation signature (issue #4213's head filter).
 * One jobs query per candidate (per_page=1, total_count projection):
 * the candidate page is bounded by the window's failure count, and a
 * healthy window's candidates are few. A dead or unparsable jobs
 * query on ANY candidate exits 1: one corrupt row must never
 * silently undercount the class (a partial count reads as a smaller
 * detection; a zero read as clean). The pulls lookup for a zero-job
 * candidate is the exception by contract: see zeroJobRunCounts (a
 * dead lookup there counts the run).
 * @param {object} args
 * @param {string} args.ghBin
 * @param {string} args.repository
 * @param {Array<{id: string, head_sha?: string, head_branch?: string, head_repository?: string}>} args.candidates
 * @param {object} args.env
 * @returns {string} the in-class count as a string of digits
 */
function countZeroJobRuns({ ghBin, repository, candidates, env }) {
  let count = 0
  for (const run of candidates) {
    const url = buildRunJobsCountUrl(repository, run.id)
    let jobs
    try {
      jobs = fetchActions(ghBin, url, MAX_BUFFER_BYTES, '.total_count').trim()
      if (!/^\d+$/.test(jobs)) {
        throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(jobs)})`)
      }
    } catch (err) {
      process.stderr.write(
        `startup-failure-patrol.mjs: merged-fork-unvalidated-count: gh api failed for repo=${repository} run=${run.id} jobs count: ${err.message}\n`,
      )
      process.exit(1)
    }
    if (jobs === '0' && zeroJobRunCounts(ghBin, repository, run)) count++
  }
  return String(count)
}

/**
 * The clock `list-runs` computes its window from. `NOW` is a test
 * override only (the workflow never sets it); absent it, the real
 * clock. Reading it here — not just in patrol-body — keeps the two
 * modes on one clock in tests and stops the CLI tests aging out as
 * the fixture timestamps drift behind the wall clock: with the real
 * clock, filterRunsToWindow drops every fixture line once `now`
 * passes the newest `created_at` + LOOKBACK_HOURS.
 * @param {object} env
 * @returns {Date}
 */
function envNow(env) {
  const raw = env.NOW
  if (raw === undefined || raw === '') return new Date()
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) {
    // Same contract as LOOKBACK_HOURS: a malformed override fails the
    // patrol loudly rather than silently falling back to the real
    // clock (which would widen or narrow the window unnoticed).
    process.stderr.write(
      `startup-failure-patrol.mjs: invalid NOW '${raw}' (expected an ISO-8601 instant)\n`,
    )
    process.exit(1)
  }
  return parsed
}

function fetchActions(ghBin, url, maxBuffer, projection) {
  const args = ['api', url]
  if (projection !== undefined) args.push('--jq', projection)
  return execFileSync(ghBin, args, {
    encoding: 'utf8',
    maxBuffer,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

function validatePolicyId(id) {
  if ((typeof id !== 'number' && typeof id !== 'string') || !/^\d+$/.test(String(id))) {
    throw new Error('policy response has an invalid ID')
  }
  return String(id)
}

function policyCutoffMs(ghBin, repository, env) {
  const url = `repos/${repository}/actions/policies`
  const policyBufferBytes = 1024 * 1024
  let fallbackReason = `no active policy allows ${PATROL_EVENT}`
  try {
    const { policies } = JSON.parse(fetchActions(ghBin, url, policyBufferBytes))
    if (!Array.isArray(policies)) throw new Error('policy response is missing the list')
    const details = policies.map((policy) => {
      const id = validatePolicyId(policy?.id)
      return JSON.parse(fetchActions(ghBin, `${url}/${id}`, policyBufferBytes))
    })
    const cutoff = resolvePolicyCutoffMs(details)
    if (cutoff !== null) return cutoff
  } catch {
    fallbackReason = 'policy lookup failed'
  }

  const fallback = env.POLICY_CUTOFF || DEFAULT_POLICY_CUTOFF_ISO
  const cutoff = Date.parse(fallback)
  if (!Number.isFinite(cutoff)) {
    process.stderr.write(`startup-failure-patrol.mjs: invalid POLICY_CUTOFF '${fallback}' (expected an ISO-8601 instant)\n`)
    process.exit(1)
  }
  const source = env.POLICY_CUTOFF ? 'POLICY_CUTOFF' : 'recorded activation instant'
  process.stderr.write(`startup-failure-patrol.mjs: list-runs: ${fallbackReason} for repo=${repository}. Using ${source} ${fallback}.\n`)
  return cutoff
}

function fetchPage(ghBin, repository, sinceIso, page) {
  // Server-side --jq projection (#4049): the raw runs page for the
  // 2026-12-04/05 burst was 1,085,760 bytes, past execFileSync's 1 MiB
  // default maxBuffer, which killed list-runs with ENOBUFS on page 1 on
  // exactly the burst day the patrol exists for. RUNS_JQ projects to
  // the four TSV fields plus the page_runs marker so the child's stdout
  // stays in kilobytes regardless of window size (tap #846 shape); the
  // maxBuffer bound covers the degenerate projected case.
  return fetchActions(ghBin, buildRunsUrl(repository, sinceIso, page), MAX_BUFFER_BYTES, RUNS_JQ)
}

export function main(mode, env = process.env, stdout = process.stdout) {
  switch (mode) {
    case 'list-runs': {
      const repository = requireEnv('REPOSITORY', env)
      const ghBin = env.GH || 'gh'
      const hours = lookbackHours(env)
      const now = envNow(env)
      const sinceIso = lookbackCutoff(hours, now)
      const cutoffMs = policyCutoffMs(ghBin, repository, env)
      const pageLines = []
      // Pages are fetched until one returns fewer than PER_PAGE raw
      // runs (that partial page is the last), with the MAX_PAGES
      // sanity cap so a pathological result set cannot loop a
      // scheduled job forever. Each page arrives pre-projected by the
      // server (--jq, #4049): a `# page_runs <n>` marker line followed
      // by one TSV line per pull_request_target run.
      for (let page = 1; page <= MAX_PAGES; page += 1) {
        let pageTsv
        try {
          pageTsv = fetchPage(ghBin, repository, sinceIso, page)
        } catch (err) {
          log.error('gh api failed', {
            repository,
            page,
            error: err instanceof Error ? err.message : String(err),
          })
          process.exit(1)
        }
        const raw = pageRunCount(pageTsv)
        pageLines.push(pageTsv)
        if (!hasMorePages(raw)) break
      }
      const inWindow = filterRunsToWindow(pageLines.join('\n'), hours, now, cutoffMs)
      stdout.write(stripPageMarkers(inWindow))
      return 0
    }
    case 'patrol-body': {
      const repository = requireEnv('REPOSITORY', env)
      const tsv = stdinText()
      const body = renderPatrolBody({
        repository,
        tsv,
        lookbackHours: lookbackHours(env),
        now: env.NOW || undefined,
        patrolRunUrl: env.PATROL_RUN_URL || '',
      })
      stdout.write(body)
      return 0
    }
    case 'clean-window-body': {
      // The resolution half of the burst-tracking issue's close
      // condition: the burst half was always covered (the burst steps
      // the workflow gates on run_count != '0'), but "and a patrol
      // window reports a clean pass" had no detector - on a clean
      // window every one of those steps is skipped, so the tracker
      // waits forever for an all-clear the patrol never delivers. The
      // body names the clean window and the close condition; the
      // patrol deliberately does not close the issue itself, keeping
      // a person in the loop on ending an incident.
      const repository = requireEnv('REPOSITORY', env)
      stdout.write(
        renderCleanWindowBody({
          repository,
          lookbackHours: lookbackHours(env),
          now: env.NOW || undefined,
          patrolRunUrl: env.PATROL_RUN_URL || '',
        }),
      )
      return 0
    }
    case 'patrol-summary': {
      const repository = requireEnv('REPOSITORY', env)
      const status = requireEnv('PATROL_STATUS', env)
      const runCount = requireEnv('RUN_COUNT', env)
      // The stuck-queued legs (issue #4188, the console #25737 landed
      // shape): STUCK_STATUS and STUCK_RUN_COUNT come from the "Check
      // for stuck queued runs" step's outputs. Both are optional so a
      // caller that measures no stuck window (a sibling port, a
      // by-hand run, the mode's own existing tests) still gets a
      // record - with unknown legs, never clean ones. A bound
      // STUCK_STATUS is validated against stuckQueuedStatus's
      // vocabulary for the same reason PATROL_STATUS is: a typo in the
      // env wiring fails the step instead of emitting a record
      // nothing can interpret.
      const stuckStatus = env.STUCK_STATUS === undefined || env.STUCK_STATUS === '' ? 'unknown' : env.STUCK_STATUS
      const stuckRunCount = env.STUCK_RUN_COUNT === undefined || env.STUCK_RUN_COUNT === '' ? 'unknown' : env.STUCK_RUN_COUNT
      if (stuckStatus === 'unknown') {
        // The unmeasured window: only the fallback pair unknown/unknown
        // reads as an absent measurement (the workflow binding's own
        // `|| 'unknown'` arms, when the stuck step was skipped or its
        // query died before publishing). An unknown status riding a
        // count is the one pair the mode itself can never produce - a
        // successful stuck query prints status=clean|stuck and a dead
        // query exits before any output - so it is a broken binding,
        // and the count cross-check below must not be skipped for it:
        // a record mixing an unmeasured status with a numeric count is
        // a mixed verdict a log pipeline can misread as a stuck count
        // (the header contract's "a disagreeing pair exits 1").
        if (stuckRunCount !== 'unknown') {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_RUN_COUNT '${stuckRunCount}' does not match STUCK_STATUS 'unknown' (expected unknown)\n`,
          )
          process.exit(1)
        }
      } else {
        const normalizedStuck = stuckQueuedStatus(stuckStatus === 'clean' ? 0 : stuckStatus === 'stuck' ? 1 : 'unknown')
        if (normalizedStuck !== stuckStatus) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid STUCK_STATUS '${stuckStatus}' (expected clean|stuck|query_error)\n`,
          )
          process.exit(1)
        }
        // A bound status carries a count bound to the same vocabulary:
        // clean pairs with 0, stuck with a positive integer, and
        // query_error with the literal unknown - anything else is a
        // broken binding, not a measurement. The digit-only shape is
        // what queryRunCount emits (a fractional or negative value is
        // a broken capture, not a measurement the stuck window made),
        // so the stuck arm checks it directly instead of delegating to
        // runCountStatus, which accepts any positive finite number
        // while the diagnostic here promises an integer.
        const normalizedCount = stuckQueuedStatus(stuckRunCount)
        const stuckCountIsInteger = /^\d+$/.test(stuckRunCount)
        if (normalizedCount !== stuckStatus || (stuckStatus === 'stuck' && !stuckCountIsInteger)) {
          process.stderr.write(
            `startup-failure-patrol.mjs: STUCK_RUN_COUNT '${stuckRunCount}' does not match STUCK_STATUS '${stuckStatus}' (expected ${stuckStatus === 'clean' ? '0' : stuckStatus === 'stuck' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      // The stuck arm's action leg (issue #4197, the console #25766
      // class): what the stuck step's alarm branch did about the
      // window the stuck legs measured. Optional like they are - unset
      // means no stuck action was bound, and the record carries
      // "unknown", never "none" (an absent binding must not read as a
      // measured did-nothing; "none" is the measured clean window's
      // word). A bound value is validated against the
      // STUCK_ACTION_VOCABULARY for the same reason PATROL_STATUS and
      // STUCK_STATUS are: a typo in the workflow's env wiring fails
      // the step instead of emitting a record nothing can interpret.
      const stuckAction = env.STUCK_ACTION === undefined || env.STUCK_ACTION === '' ? 'unknown' : env.STUCK_ACTION
      if (!STUCK_ACTION_VOCABULARY.includes(stuckAction)) {
        process.stderr.write(
          `startup-failure-patrol.mjs: invalid STUCK_ACTION '${stuckAction}' (expected ${STUCK_ACTION_VOCABULARY.join('|')})\n`,
        )
        process.exit(1)
      }
      // The unvalidated legs (the port of docs' #7929, the same shape
      // the stuck legs carry): UNVALIDATED_STATUS and
      // UNVALIDATED_RUN_COUNT come from the patrol's "Check for
      // merged-without-validation runs" step. Both are optional so a
      // caller that measures no unvalidated window still gets a
      // record - with unknown legs, never clean ones. A bound status
      // is validated against unvalidatedStatus's vocabulary and
      // cross-checked against its count for the same reasons the
      // stuck legs are.
      const unvalidatedStatusLeg = env.UNVALIDATED_STATUS === undefined || env.UNVALIDATED_STATUS === '' ? 'unknown' : env.UNVALIDATED_STATUS
      const unvalidatedRunCount = env.UNVALIDATED_RUN_COUNT === undefined || env.UNVALIDATED_RUN_COUNT === '' ? 'unknown' : env.UNVALIDATED_RUN_COUNT
      if (unvalidatedStatusLeg !== 'unknown') {
        const normalizedUnvalidated = unvalidatedStatus(unvalidatedStatusLeg === 'clean' ? 0 : unvalidatedStatusLeg === 'detected' ? 1 : 'unknown')
        if (normalizedUnvalidated !== unvalidatedStatusLeg) {
          process.stderr.write(
            `startup-failure-patrol.mjs: invalid UNVALIDATED_STATUS '${unvalidatedStatusLeg}' (expected clean|detected|query_error)\n`,
          )
          process.exit(1)
        }
        // clean pairs with 0, detected with a positive integer, and
        // query_error with the literal unknown - anything else is a
        // broken binding, not a measurement.
        const normalizedUnvalidatedCount = unvalidatedStatus(unvalidatedRunCount)
        if (normalizedUnvalidatedCount !== unvalidatedStatusLeg) {
          process.stderr.write(
            `startup-failure-patrol.mjs: UNVALIDATED_RUN_COUNT '${unvalidatedRunCount}' does not match UNVALIDATED_STATUS '${unvalidatedStatusLeg}' (expected ${unvalidatedStatusLeg === 'clean' ? '0' : unvalidatedStatusLeg === 'detected' ? 'a positive integer' : 'unknown'})\n`,
          )
          process.exit(1)
        }
      }
      const record = buildPatrolSummaryRecord({
        status,
        runCount,
        lookbackHours: lookbackHours(env),
        action: env.PATROL_ACTION || 'unknown',
        stuckStatus,
        stuckRunCount,
        stuckAction,
        unvalidatedStatus: unvalidatedStatusLeg,
        unvalidatedRunCount,
      })
      // The event name stays a literal so the registry-drift scanner
      // (__tests__/render-ci-step-summary-registry-drift.test.mjs)
      // keeps finding this emission site (the check-exec-sites-ledger
      // convention for summary() calls).
      log.summary('startup-failure-patrol-summary', {
        level: record.level,
        status: record.status,
        run_count: record.run_count,
        stuck_status: record.stuck_status,
        stuck_run_count: record.stuck_run_count,
        stuck_action: record.stuck_action,
        unvalidated_status: record.unvalidated_status,
        unvalidated_run_count: record.unvalidated_run_count,
        lookback_hours: record.lookback_hours,
        action: record.action,
      })
      appendStepSummaryTable(
        'Startup Failure Patrol',
        PATROL_SUMMARY_ROWS.map(([key, label]) => [label, record[key]]),
        { env, appendFile: appendFileSync },
      )
      // A query_error (or an unexpected status value) must not read as
      // a passing patrol: the record is emitted first (so the failure
      // is still grep-able), then the exit status carries it to the
      // job conclusion for an if: always() step. process.exit, not a
      // returned code: this CLI's entrypoint calls main() without
      // propagating its return value (the file's existing failure
      // paths - requireEnv, the failed query - all exit directly).
      // The stuck legs carry the same rule into that exit: a stuck
      // query_error reds this step even though the stuck step that
      // measured it already red it (the summary step runs if:
      // always(), so it is the step that can wash the red out), while
      // a stuck detection (the patrol detecting its class) is an
      // incident marker, not a patrol failure - the alarm exit
      // belongs to the stuck step that filed the tracker.
      if (record.status !== 'pass' && record.status !== 'burst') process.exit(1)
      if (stuckStatus === 'query_error') process.exit(1)
      // The unvalidated legs carry the identical rule: a dead
      // unvalidated query re-reds this if: always() step (it can wash
      // a red out), while a detected window stays an info-level
      // incident marker whose alarm exit belongs to the step that
      // filed the tracker.
      if (unvalidatedStatusLeg === 'query_error') process.exit(1)
      return 0
    }
    case 'stuck-queued-count': {
      // The stuck-run observer (the run-that-never-starts class, the
      // port of kubestellar-mcp's stuck-queued-count #1552; console
      // #25722 and docs #7905 are the Node siblings): counts this
      // repository's workflow runs that are STILL `queued` older than
      // STUCK_THRESHOLD_HOURS. A run that never starts has no
      // conclusion, no jobs and no events, so no other mode or
      // workflow in this repository can observe it (the canary steps
      // count the alert's and the patrol's own runs; list-runs
      // queries concluded startup_failure runs). The window is stated
      // once, server-side, in the created=*..<before> parameter, so
      // legitimately-queued young runs are excluded by the API, not
      // by a client-side filter that could disagree with it.
      const repository = requireEnv('REPOSITORY', env)
      const thresholdHours = stuckThresholdHours(env)
      const now = envNow(env)
      const beforeIso = lookbackCutoff(thresholdHours, now)
      const url = buildStuckQueuedUrl(repository, beforeIso)
      const count = queryRunCount({
        ghBin: env.GH || 'gh',
        url,
        mode: 'stuck-queued-count',
        context: `repo=${repository} status=queued window=*..${beforeIso}`,
      })
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the stuck-run issue, exiting 1 to red the
      // caller) belongs to the caller, not this mode - the same
      // polarity list-runs carries for its burst window.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${stuckQueuedStatus(count)}\n`)
      return 0
    }
    case 'merged-fork-unvalidated-count': {
      // The merged-without-validation observer (the port of docs'
      // #7929; the final-head filter is issue #4213): counts this
      // repository's `pull_request` runs concluded `failure` whose
      // jobs endpoint reports zero jobs at the PR's final head - the
      // record a fork PR leaves when prow's tide merges it while its
      // GitHub Actions workflows were never approved (never started,
      // flipped to `failure` at merge time). A zero-job failure at a
      // superseded pre-approval head, or on a PR that closed
      // unmerged, does not count (see zeroJobRunCounts). No other
      // mode or workflow in this repository can observe the class
      // (list-runs queries `startup_failure`, stuck-queued-count
      // queries runs still `queued`, and the canary steps count the
      // alert's and the patrol's own runs), and a
      // `workflow_run`-triggered arm can never see a run that never
      // started - the same argument that forced the patrol shape.
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = unvalidatedWindowHours(env)
      const now = envNow(env)
      const sinceIso = lookbackCutoff(windowHours, now)
      const ghBin = env.GH || 'gh'
      const candidates = queryUnvalidatedCandidates({
        ghBin,
        repository,
        sinceIso,
        env,
      })
      const count = countZeroJobRuns({
        ghBin,
        repository,
        candidates,
        env,
      })
      // A non-zero count is the DETECTED state and still exits 0: the
      // alarm branch (filing the unvalidated-merge issue, exiting 1
      // to red the caller) belongs to the caller, not this mode - the
      // same polarity stuck-queued-count carries for its window.
      stdout.write(`run_count=${count}\n`)
      stdout.write(`status=${unvalidatedStatus(count)}\n`)
      return 0
    }
    default:
      process.stderr.write(
        `startup-failure-patrol.mjs: unknown mode '${mode}' (expected list-runs|patrol-body|clean-window-body|patrol-summary|stuck-queued-count|merged-fork-unvalidated-count)\n`,
      )
      process.exit(1)
  }
}

// Reads the piped list-runs TSV from stdin (fd 0). A missing or closed
// stdin renders the clean-window body, never a crash: the patrol-body
// mode is also invoked with no stdin in unit tests.
function stdinText() {
  try {
    return readFileSync(0, 'utf8')
  } catch {
    return ''
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv[2])
}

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
 *   GH              - override the gh binary (used by tests)
 *
 * Exit status: list-runs 0 on a successful query (an empty window is a
 * clean window, not a failure) and 1 on a failed query; patrol-body
 * and clean-window-body 0 on success, 1 on a missing env var;
 * patrol-summary 0 when PATROL_STATUS is "pass" or "burst" and 1 on
 * "query_error" or any other value, so a step wired with
 * `if: always()` still surfaces the query failure through the job
 * conclusion.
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
  lookbackCutoff,
  filterRunsToWindow,
  resolvePolicyCutoffMs,
  stripPageMarkers,
  renderPatrolBody,
  renderCleanWindowBody,
  buildPatrolSummaryRecord,
  PATROL_SUMMARY_ROWS,
  hasMorePages,
  pageRunCount,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  DEFAULT_LOOKBACK_HOURS,
  DEFAULT_POLICY_CUTOFF_ISO,
  MAX_PAGES,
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
      const record = buildPatrolSummaryRecord({
        status,
        runCount,
        lookbackHours: lookbackHours(env),
        action: env.PATROL_ACTION || 'unknown',
      })
      // The event name stays a literal so the registry-drift scanner
      // (__tests__/render-ci-step-summary-registry-drift.test.mjs)
      // keeps finding this emission site (the check-exec-sites-ledger
      // convention for summary() calls).
      log.summary('startup-failure-patrol-summary', {
        level: record.level,
        status: record.status,
        run_count: record.run_count,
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
      if (record.status !== 'pass' && record.status !== 'burst') process.exit(1)
      return 0
    }
    default:
      process.stderr.write(
        `startup-failure-patrol.mjs: unknown mode '${mode}' (expected list-runs|patrol-body|clean-window-body|patrol-summary)\n`,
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

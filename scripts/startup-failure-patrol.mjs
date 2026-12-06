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
 *     hours (default 26), and prints one TSV line per run:
 *     <run-id>\t<workflow-name>\t<created-at>\t<branch>.
 *     Prints nothing (exit 0) when the window is clean. Exits 1 on a
 *     failed query so a dead patrol never reports a false all-clear.
 *   node scripts/startup-failure-patrol.mjs patrol-body
 *     Renders the markdown body for the burst issue/comment from the
 *     TSV on stdin (the output of list-runs).
 *
 * Required env vars (mirroring the alert workflow's context):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 * Optional:
 *   LOOKBACK_HOURS  - lookback window (default 26)
 *   NOW             - override the clock for the window and the
 *                     timestamp line (used by tests)
 *   PATROL_RUN_URL  - link to the patrol run, appended to the body
 *   GH              - override the gh binary (used by tests)
 *
 * Exit status: list-runs 0 on a successful query (an empty window is a
 * clean window, not a failure) and 1 on a failed query; patrol-body 0
 * on success, 1 on a missing env var.
 *
 * Stdout-only structured output: no exporter, metrics backend, or
 * off-box data flow is added. The query uses `gh api` with the
 * workflow's own token, projected server-side by a --jq expression so
 * the child's stdout stays in kilobytes (#4049: the raw 2026-12-04/05
 * burst page was 1,085,760 bytes and exceeded execFileSync's 1 MiB
 * default maxBuffer on page 1, before pagination ran).
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import {
  buildRunsUrl,
  lookbackCutoff,
  filterRunsToWindow,
  stripPageMarkers,
  renderPatrolBody,
  hasMorePages,
  pageRunCount,
  RUNS_JQ,
  MAX_BUFFER_BYTES,
  DEFAULT_LOOKBACK_HOURS,
  MAX_PAGES,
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

function fetchPage(ghBin, repository, sinceIso, page) {
  const url = buildRunsUrl(repository, sinceIso, page)
  // Server-side --jq projection (#4049): the raw runs page for the
  // 2026-12-04/05 burst was 1,085,760 bytes, past execFileSync's 1 MiB
  // default maxBuffer, which killed list-runs with ENOBUFS on page 1 on
  // exactly the burst day the patrol exists for. RUNS_JQ projects to
  // the four TSV fields plus the page_runs marker so the child's stdout
  // stays in kilobytes regardless of window size (tap #846 shape); the
  // maxBuffer bound covers the degenerate projected case.
  return execFileSync(ghBin, ['api', url, '--jq', RUNS_JQ], {
    encoding: 'utf8',
    maxBuffer: MAX_BUFFER_BYTES,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
}

export function main(mode, env = process.env, stdout = process.stdout) {
  switch (mode) {
    case 'list-runs': {
      const repository = requireEnv('REPOSITORY', env)
      const ghBin = env.GH || 'gh'
      const hours = lookbackHours(env)
      const now = envNow(env)
      const sinceIso = lookbackCutoff(hours, now)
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
      const inWindow = filterRunsToWindow(pageLines.join('\n'), hours, now)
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
    default:
      process.stderr.write(
        `startup-failure-patrol.mjs: unknown mode '${mode}' (expected list-runs|patrol-body)\n`,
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

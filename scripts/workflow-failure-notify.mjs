#!/usr/bin/env node
/**
 * CLI entry point rendering the comment/issue bodies for a proposed "Open
 * Issue on Scheduled Workflow Failure" workflow (see
 * scripts/lib/workflow-failure-notify.mjs for the full gap description and
 * docs/slo.md's "Follow-up not covered by this document" section).
 *
 * Mirrors kubestellar/homebrew-tap's scripts/workflow_failure_notify.sh
 * modes, applied there via .github/workflows/scheduled-workflow-failure-issue.yml:
 *
 *   node scripts/workflow-failure-notify.mjs comment-body
 *   node scripts/workflow-failure-notify.mjs issue-body
 *   node scripts/workflow-failure-notify.mjs failed-jobs
 *   node scripts/workflow-failure-notify.mjs canary-run-count
 *   node scripts/workflow-failure-notify.mjs canary-body
 *
 * Required env vars (mirroring the workflow_run event context):
 *   WORKFLOW_NAME   - e.g. "CodeQL Analysis"
 *   RUN_ID          - e.g. "123456789"
 *   RUN_URL         - e.g. "https://github.com/.../actions/runs/123456789"
 * issue-body also requires:
 *   WORKFLOW_FILE   - e.g. ".github/workflows/codeql.yml"
 * Optional for comment-body / issue-body:
 *   FAILED_JOBS     - comma-joined failed job names; omitted row/line if unset/empty.
 *   NOW             - override the timestamp line (used by tests); defaults
 *                     to the current UTC time.
 * failed-jobs mode uses:
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 *   RUN_ID          - e.g. "123456789"
 * failed-jobs prints the comma-joined names of jobs whose conclusion is
 * "failure" for that run, or the empty string if `gh run view` errors
 * (swallow-on-error, so a calling workflow step is never blocked).
 * canary-run-count and canary-body modes use (to be called from the
 * liveness canary of scheduled-workflow-failure-issue.yml; see
 * scripts/lib/alert-canary.mjs for the gap and the window math):
 *   REPOSITORY      - e.g. "kubestellar/console-kb"
 * canary-run-count optional:
 *   GH              - override the gh binary (used by tests)
 *   WINDOW_HOURS    - lookback window in hours (default 24)
 * canary-run-count prints one `run_count=<N>` line (any run of the
 * alert workflow in the window counts, whatever its conclusion: the
 * alert's runs are overwhelmingly `skipped`, so a conclusion filter
 * cannot answer "did it run") and exits 1 on a failed query, never
 * printing a zero or empty count, so a dead query reds the canary step
 * instead of reading as a clean or stale window.
 * canary-body also requires:
 *   GITHUB_SERVER_URL - e.g. "https://github.com"
 *   GITHUB_RUN_ID     - the canary's own run id
 * canary-body prints the single-line issue/comment body used when the
 * alert workflow itself has not run in the window.
 *
 * Exit status: 0 on success (including failed-jobs' swallow-on-error
 * case), 1 on an unknown mode, a missing required env var, or a failed
 * canary-run-count query.
 */
import { execFileSync } from 'node:child_process'
import { createLogger } from './lib/logger.mjs'
import {
  renderCommentBody,
  renderIssueBody,
  joinFailedJobNames,
} from './lib/workflow-failure-notify.mjs'
import {
  buildCountArgv,
  renderCanaryBody,
  windowCutoffIso,
  DEFAULT_WINDOW_HOURS,
} from './lib/alert-canary.mjs'

const log = createLogger('workflow-failure-notify')

function requireEnv(name, env) {
  const value = env[name]
  if (!value) {
    process.stderr.write(`workflow-failure-notify.mjs: missing required env var ${name}\n`)
    process.exit(1)
  }
  return value
}

function nowUtc(env) {
  if (env.NOW) return env.NOW
  return new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')
}

/**
 * The liveness window in hours, from WINDOW_HOURS. Malformed input
 * fails loudly rather than silently widening or narrowing the window
 * (the same contract the patrol's LOOKBACK_HOURS carries: a NaN window
 * read as "everything" would always pass; read as "nothing", always
 * alarm).
 */
function canaryWindowHours(env) {
  const raw = env.WINDOW_HOURS
  if (raw === undefined || raw === '') return DEFAULT_WINDOW_HOURS
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    process.stderr.write(
      `workflow-failure-notify.mjs: invalid WINDOW_HOURS '${raw}' (expected a positive number)\n`,
    )
    process.exit(1)
  }
  return parsed
}

export function main(mode, env = process.env) {
  switch (mode) {
    case 'comment-body': {
      const workflowName = requireEnv('WORKFLOW_NAME', env)
      const runId = requireEnv('RUN_ID', env)
      const runUrl = requireEnv('RUN_URL', env)
      process.stdout.write(
        renderCommentBody({
          workflowName,
          runId,
          runUrl,
          failedJobs: env.FAILED_JOBS || '',
          now: nowUtc(env),
        }),
      )
      return 0
    }
    case 'issue-body': {
      const workflowName = requireEnv('WORKFLOW_NAME', env)
      const runId = requireEnv('RUN_ID', env)
      const runUrl = requireEnv('RUN_URL', env)
      const workflowFile = requireEnv('WORKFLOW_FILE', env)
      process.stdout.write(
        renderIssueBody({
          workflowName,
          runId,
          runUrl,
          workflowFile,
          failedJobs: env.FAILED_JOBS || '',
          now: nowUtc(env),
        }),
      )
      return 0
    }
    case 'failed-jobs': {
      const repository = requireEnv('REPOSITORY', env)
      const runId = requireEnv('RUN_ID', env)
      try {
        const jobsJson = execFileSync(
          'gh',
          ['run', 'view', runId, '--repo', repository, '--json', 'jobs'],
          { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
        )
        const { jobs } = JSON.parse(jobsJson)
        process.stdout.write(`${joinFailedJobNames(jobs)}\n`)
      } catch (err) {
        // Log the error with structured fields, then swallow-on-error to preserve stdout.
        log.warn('gh run view failed', {
          repository,
          runId,
          error: err instanceof Error ? err.message : String(err),
        })
        process.stdout.write('\n')
      }
      return 0
    }
    case 'canary-run-count': {
      const repository = requireEnv('REPOSITORY', env)
      const windowHours = canaryWindowHours(env)
      const ghBin = env.GH || 'gh'
      // The boundary instant is computed here so the run count and any
      // diagnostics share one clock, and is baked into the --jq
      // projection by the lib half (buildCountArgv → countJq): a run
      // older than the cutoff does not count, so the count can actually
      // reach 0 when the alert workflow is dead (#4077: without the
      // window comparison, gh's newest-100 page counts 100 historical
      // runs forever and the canary reads pass while the alert is
      // offline).
      const sinceIso = windowCutoffIso(windowHours)
      let count
      try {
        // stdio pipes stderr through to the caller's log (rate-limit and
        // deprecation warnings must not be swallowed), while stdout stays
        // the single `run_count=<N>` line contract the alarm branch
        // consumes. argv is env-bounded (REPOSITORY plus a constant
        // projection) and is ledgered at this line in
        // .github/exec-sites.txt.
        const argv = buildCountArgv(repository, sinceIso)
        const [, ...ghArgs] = argv
        count = execFileSync(ghBin, ghArgs, { encoding: 'utf8' }).trim()
        if (!/^\d+$/.test(count)) {
          throw new Error(`unexpected gh output (expected a count, got ${JSON.stringify(count)})`)
        }
      } catch (err) {
        // A dead query must fail the canary, never read as a clean or a
        // stale window: exit 1 with a diagnostic, no count line (the
        // mirror of the patrol's list-runs contract, and of the sibling
        // repos' canary-run-count: a false all-clear is the failure mode
        // this canary exists to prevent).
        log.error('gh run list failed', {
          repository,
          workflow: 'scheduled-workflow-failure-issue.yml',
          windowHours,
          sinceIso,
          error: err instanceof Error ? err.message : String(err),
        })
        process.exit(1)
      }
      process.stdout.write(`run_count=${count}\n`)
      return 0
    }
    case 'canary-body': {
      const repository = requireEnv('REPOSITORY', env)
      const githubServerUrl = requireEnv('GITHUB_SERVER_URL', env)
      const canaryRunId = requireEnv('GITHUB_RUN_ID', env)
      process.stdout.write(
        renderCanaryBody({
          repository,
          githubServerUrl,
          canaryRunId,
          windowHours: String(canaryWindowHours(env)),
        }),
      )
      return 0
    }
    default:
      process.stderr.write(
        `workflow-failure-notify.mjs: unknown mode '${mode}' (expected comment-body|issue-body|failed-jobs|canary-run-count|canary-body)\n`,
      )
      process.exit(1)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv[2])
}

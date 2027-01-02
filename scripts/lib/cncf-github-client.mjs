/**
 * GitHub API client and issue-mining helpers for the CNCF mission generator.
 *
 * Extracted from generate-cncf-missions.mjs (console-kb#3133 / #3332) so the
 * rate-limited GitHub REST client and high-engagement issue search can be
 * unit-tested independently of the mission-synthesis concerns that remain
 * in the main script.
 *
 * This module reads its own configuration from environment variables and
 * defaults so it does not import from its callers (breaking the previous
 * reverse dependency on generate-cncf-missions.mjs — see the "Impact"
 * section of the architect finding for details).
 */
import { createLogger } from './logger.mjs'
const log = createLogger('cncf-github-client')

// Config: tuning constants read from env at module load; GITHUB_TOKEN is read
// per-call inside githubApi() so tests (and callers) can mutate process.env
// after import. The three engagement knobs (MIN_REACTIONS,
// MIN_COMMENTS, MAX_ISSUES_PER_PROJECT) are the FALLBACKS for a
// caller that passes no options; the live path reads them from
// knowledge-sources.yaml's github-issues block (see findHighEngagementIssues'
// options parameter, console-kb#4575: the yaml is the file's stated
// tuning surface, and before the wiring only `enabled` was read on
// the builtin path).
const MIN_REACTIONS = parseInt(process.env.MIN_REACTIONS || '10', 10)
const MIN_COMMENTS = 10
const MAX_ISSUES_PER_PROJECT = 20
const MAX_RETRIES = 3
const BASE_BACKOFF_MS = 2000
const REQUEST_TIMEOUT_MS = 30000

/**
 * Resolve the github-issues source's engagement knobs from one options
 * object, env-var first then module default (the GEN_QUALITY_THRESHOLD /
 * legacy-QUALITY_THRESHOLD precedence shape quality-thresholds.mjs
 * established: the operator-settable surface wins, the hard-coded value
 * is only the floor nobody configured).
 *
 * `options` is the caller's resolved threshold set - on the live path,
 * runGeneration passes knowledge-sources.yaml's github-issues block
 * through, so the yaml is the tuning surface its header claims to be
 * (console-kb#4575: previously the block's minReactions / minComments /
 * maxPerProject were dead configuration, the real values being env and
 * literals in this file). The env var keeps its historical precedence
 * over the yaml for minReactions because the cncf-mission-gen.yml
 * workflow's `min_reactions` input arrives as MIN_REACTIONS env (the
 * dispatch form must keep overriding the checked-in yaml).
 */
function resolveEngagementOptions(options = {}) {
  const yamlMinReactions = parseInt(options.minReactions, 10)
  return {
    minReactions:
      Number.isFinite(process.env.MIN_REACTIONS ? parseInt(process.env.MIN_REACTIONS, 10) : NaN)
        ? parseInt(process.env.MIN_REACTIONS, 10)
        : Number.isFinite(yamlMinReactions) ? yamlMinReactions : MIN_REACTIONS,
    minComments: Number.isFinite(parseInt(options.minComments, 10))
      ? parseInt(options.minComments, 10)
      : MIN_COMMENTS,
    maxPerProject: Number.isFinite(parseInt(options.maxPerProject, 10))
      ? parseInt(options.maxPerProject, 10)
      : MAX_ISSUES_PER_PROJECT,
    searchWindow: typeof options.searchWindow === 'string' && /^\d+d$/.test(options.searchWindow.trim())
      ? options.searchWindow.trim()
      : null,
  }
}

// GitHub REST media type + API version pin. The older `.v3+json` media type
// is deprecated; every caller now goes through this one definition so a
// future GitHub default-version change is a one-line fix
// (kubestellar/console-kb#3551).
export const GITHUB_ACCEPT_HEADER = 'application/vnd.github+json'
export const GITHUB_API_VERSION = '2022-11-28'
const USER_AGENT = 'cncf-mission-generator/1.0'

let rateLimitRemaining = 5000
let rateLimitReset = 0

/**
 * Base request headers for api.github.com: Accept, API-version pin,
 * User-Agent, and `Authorization` when a token is available. `token`
 * defaults to GITHUB_TOKEN (read per call so tests/callers can mutate
 * process.env after import); pass an explicit token to use a different
 * credential (e.g. ISSUE_TOKEN for PR creation).
 *
 * githubApi() uses this internally; it is exported for the few call sites
 * that must issue non-idempotent mutations (POST/PUT) with raw fetch and
 * therefore cannot go through the retrying client, so at least the header
 * policy stays in one place.
 */
export function githubHeaders(token = process.env.GITHUB_TOKEN) {
  const headers = {
    Accept: GITHUB_ACCEPT_HEADER,
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': USER_AGENT,
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`
  }
  return headers
}

export function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export async function waitForRateLimit() {
  if (rateLimitRemaining < 10) {
    const waitMs = Math.max(0, (rateLimitReset * 1000) - Date.now()) + 1000
    console.log(`  Rate limit low (${rateLimitRemaining} remaining), waiting ${Math.round(waitMs / 1000)}s...`)
    await sleep(waitMs)
  }
}

/**
 * Shared retry scaffolding for both the REST (`githubApiResponse`) and
 * GraphQL (`githubGraphql`) call paths — the two used to hand-roll
 * identical copies of this loop (rate-limit bookkeeping, 403-exhausted
 * wait, 5xx exponential backoff, network/timeout retry), which left them
 * free to drift the way the lib's callers themselves used to before
 * kubestellar/console-kb#3551/#3604 consolidated *those* into this file.
 *
 * `executeFetch()` issues one attempt and returns the raw `Response`.
 * `handleResponse(response)` runs only once a response has cleared the
 * 403/5xx retry checks; it decides the final return value (e.g. the raw
 * Response for REST, or parsed+validated JSON for GraphQL) and is awaited
 * inside the same try/catch as the fetch, so a parse failure there still
 * triggers a retry rather than an unhandled rejection. Returns `undefined`
 * (never a value a `handleResponse` could legitimately produce, including
 * `null`) once MAX_RETRIES is exhausted, so callers can tell "ran out of
 * retries" apart from "succeeded with a null/falsy result".
 */
async function githubRequestWithRetry(executeFetch, { serverErrorLabel, requestErrorLabel, handleResponse }) {
  await waitForRateLimit()

  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    try {
      const response = await executeFetch()

      // Track rate limits from response headers
      const remaining = response.headers?.get?.('x-ratelimit-remaining')
      const reset = response.headers?.get?.('x-ratelimit-reset')
      if (remaining != null) rateLimitRemaining = parseInt(remaining, 10)
      if (reset != null) rateLimitReset = parseInt(reset, 10)

      if (response.status === 403 && rateLimitRemaining === 0) {
        const waitMs = Math.max(0, (rateLimitReset * 1000) - Date.now()) + 1000
        log.warn(`  Rate limited. Waiting ${Math.round(waitMs / 1000)}s before retry...`)
        await sleep(waitMs)
        continue
      }

      if (response.status >= 500) {
        const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt)
        log.warn(`  ${serverErrorLabel} ${response.status}, retrying in ${backoff}ms...`)
        await sleep(backoff)
        continue
      }

      return handleResponse ? await handleResponse(response) : response
    } catch (err) {
      const backoff = BASE_BACKOFF_MS * Math.pow(2, attempt)
      log.warn(`  ${requestErrorLabel} (attempt ${attempt + 1}/${MAX_RETRIES}): ${err.message}`)
      if (attempt < MAX_RETRIES - 1) await sleep(backoff)
    }
  }

  // Exhausted: fall through with an implicit `undefined`, distinct from
  // any value a successful `handleResponse` could legitimately return.
}

/**
 * Low-level GitHub REST call that returns the raw `Response` (or `null`).
 *
 * Owns the shared rate-limit bookkeeping, per-request timeout, and retry
 * policy: 403-with-exhausted-quota waits for the reset window, 5xx and
 * network/timeout errors back off exponentially, and any other status is
 * handed back to the caller unchanged so it can inspect `res.ok`,
 * `res.headers`, `res.text()`, etc. Returns `null` only once MAX_RETRIES is
 * exhausted — callers must treat a `null` result as "skip this resource".
 *
 * `githubApi()` below layers JSON parsing and 4xx-to-null handling on top of
 * this; generate-cncf-install-missions.mjs uses this directly because its
 * fetch helpers need the Response object (kubestellar/console-kb#3536).
 */
export async function githubApiResponse(url, options = {}) {
  const headers = githubHeaders()

  const response = await githubRequestWithRetry(
    () => fetch(url, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }),
    { serverErrorLabel: 'Server error', requestErrorLabel: 'GitHub API request error' },
  )

  if (response === undefined) {
    log.warn(`  GitHub API failed after ${MAX_RETRIES} retries: ${url}`)
    return null
  }
  return response
}

/**
 * GitHub REST call returning the parsed JSON body, or `null` when the
 * resource should be skipped (422, any other non-ok status, or retries
 * exhausted in githubApiResponse()).
 */
export async function githubApi(url, options = {}) {
  const response = await githubApiResponse(url, options)
  if (!response) return null

  if (response.status === 422) {
    log.warn(`  GitHub API returned 422 for ${url}, skipping.`)
    return null
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '')
    log.warn(`  GitHub API ${response.status}: ${url} - ${body.slice(0, 200)}`)
    return null
  }

  return response.json()
}

export const GRAPHQL_URL = 'https://api.github.com/graphql'

/**
 * GitHub GraphQL call sharing the same rate-limit counter, retry policy,
 * timeout, and header set as the REST client (kubestellar/console-kb#3604).
 *
 * REST and GraphQL draw from the same 5000 req/hour secondary-rate budget
 * on the token, so both call paths update the same `rateLimitRemaining` /
 * `rateLimitReset` bookkeeping via `x-ratelimit-*` response headers and
 * both wait on `waitForRateLimit()` before issuing a request. That makes
 * back-pressure decisions consistent across the two families.
 *
 * Returns the parsed `data` object on success, or `null` when the request
 * should be skipped (non-ok status, `errors` array in the response, or
 * MAX_RETRIES exhausted). Callers pass a GraphQL query string plus a
 * variables object; `options.headers` extends the default header set.
 */
export async function githubGraphql(query, variables = {}, options = {}) {
  const headers = githubHeaders()
  const body = JSON.stringify({ query, variables })

  const NOT_OK = Symbol('graphql-not-ok')

  const result = await githubRequestWithRetry(
    () => fetch(GRAPHQL_URL, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json', ...options.headers },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
    {
      serverErrorLabel: 'GraphQL server error',
      requestErrorLabel: 'GraphQL request error',
      handleResponse: async response => {
        if (!response.ok) {
          const errText = await response.text().catch(() => '')
          log.warn(`  GraphQL ${response.status}: ${errText.slice(0, 200)}`)
          return NOT_OK
        }

        const json = await response.json()
        if (json.errors) {
          log.warn(`  GraphQL errors: ${json.errors[0]?.message}`)
          return NOT_OK
        }
        return json.data ?? null
      },
    },
  )

  if (result === NOT_OK) return null
  if (result === undefined) {
    log.warn(`  GraphQL failed after ${MAX_RETRIES} retries`)
    return null
  }
  return result
}

async function findHighEngagementIssues(project, options = {}) {
  const [owner, repo] = project.repo.split('/')
  // The engagement knobs, resolved from `options` (the live path passes
  // knowledge-sources.yaml's github-issues block through - console-kb#4575)
  // with env/module fallbacks; see resolveEngagementOptions.
  const engagement = resolveEngagementOptions(options)

  /**
   * Filter out issues that are not user-facing and produce garbage missions.
   * These are internal dev tasks, proposals, discussions, meeting scheduling, etc.
   */
  function isNonUserFacingIssue(issue) {
    const title = (issue.title || '').toLowerCase()
    const labels = (issue.labels || []).map(l => (typeof l === 'string' ? l : l.name || '').toLowerCase())

    // Proposals, RFCs, design discussions — no actionable user steps
    if (/\b(proposal|rfc|design doc|discussion)\b/.test(title)) return true

    // Meeting scheduling, SIG organization
    if (/\b(meeting time|meeting schedule|sig\b.*\bproposal|community meeting)\b/.test(title)) return true

    // Internal dev tasks: linting, e2e tests, CI, code quality, refactoring
    if (/\b(golangci|lint|revive|e2e test|unit test|test coverage|testing coverage|code quality)\b/.test(title)) return true

    // LFX mentorship tasks — dev mentoring, not user features
    if (/\blfx.mentorship\b/.test(title)) return true

    // Umbrella/tracking issues — meta-issues with no single fix
    if (/\[umbrella\]/.test(title)) return true

    // Label-based filtering
    const nonUserLabels = ['kind/cleanup', 'kind/testing', 'kind/ci', 'kind/refactor',
      'area/testing', 'area/ci', 'sig/', 'lifecycle/stale', 'priority/awaiting-more-evidence']
    if (labels.some(l => nonUserLabels.some(nl => l.includes(nl)))) return true

    return false
  }

  // Maturity-weighted thresholds: graduated projects have more content,
  // so we can be less selective. Sandbox projects need higher bar.
  const maturityMultiplier = {
    graduated: 0.5,    // minReactions * 0.5 (lower threshold = more content)
    incubating: 1.0,   // default threshold
    sandbox: 2.0,      // higher threshold = only the best
  }
  const effectiveMinReactions = Math.max(3, Math.round(
    engagement.minReactions * (maturityMultiplier[project.maturity] || 1.0)
  ))

  // The search-window qualifier (console-kb#4575): the yaml's
  // searchWindow documents a window the query historically never had -
  // the search covered all of history while the yaml said 90d. A
  // "<Nd>" window now bounds the query server-side with the same
  // GitHub date-qualifier syntax the external sources' computeSinceDate
  // window expresses; a missing or unparseable window keeps the
  // historical unbounded search (an explicit null is "all of history",
  // not a silent default).
  const windowQualifier = engagement.searchWindow
    ? (() => {
        const days = parseInt(engagement.searchWindow, 10)
        // UTC arithmetic (not setDate, which shifts in the runner's local
        // timezone: a UTC-midnight "today" run in a UTC-5 runner reads one
        // day early): a whole number of days back from the UTC day.
        const since = new Date(Date.UTC(
          new Date().getUTCFullYear(),
          new Date().getUTCMonth(),
          new Date().getUTCDate() - days,
        ))
        return ` updated:>=${since.toISOString().slice(0, 10)}`
      })()
    : ''

  const query = encodeURIComponent(
    `repo:${project.repo} is:issue is:closed linked:pr sort:reactions-+1${windowQualifier}`
  )
  const url = `https://api.github.com/search/issues?q=${query}&sort=reactions&order=desc&per_page=${engagement.maxPerProject}`

  const data = await githubApi(url)
  if (!data || !data.items) return []

  return data.items.filter(issue => {
    const reactions = issue.reactions?.total_count || 0
    const comments = issue.comments || 0
    if (reactions < effectiveMinReactions && comments < engagement.minComments) return false
    // Filter out non-user-facing issues that produce garbage missions
    if (isNonUserFacingIssue(issue)) return false
    return true
  })
}

async function getIssueDetails(owner, repo, issueNumber) {
  const issueUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${issueNumber}`
  const commentsUrl = `${issueUrl}/comments?per_page=30&sort=created&direction=desc`
  const eventsUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${issueNumber}/timeline?per_page=50`

  const [issue, comments] = await Promise.all([
    githubApi(issueUrl),
    githubApi(commentsUrl),
  ])

  if (!issue) return null

  // Try to find linked PR from timeline events
  // Only accept PRs from the SAME repo — forks/other projects produce wrong resolutions
  let linkedPR = null
  try {
    const events = await githubApi(eventsUrl)
    if (events && Array.isArray(events)) {
      const crossRef = events.find(
        e => e.event === 'cross-referenced' && e.source?.issue?.pull_request
      )
      if (crossRef) {
        const prUrl = crossRef.source.issue.pull_request.url
        // Verify the PR is from the same repo (not a fork or different project)
        const expectedPrefix = `https://api.github.com/repos/${owner}/${repo}/pulls/`
        if (prUrl.startsWith(expectedPrefix)) {
          linkedPR = await githubApi(prUrl)
        } else {
          console.log(`    [SKIP PR] Cross-repo PR ignored: ${prUrl} (expected ${owner}/${repo})`)
        }
      }
    }
  } catch {
    // Timeline API may not be available; proceed without linked PR
  }

  // Verify linked PR was actually merged — closed-without-merging PRs
  // should not be used as resolution sources
  if (linkedPR && !linkedPR.merged) {
    console.log(`    [SKIP PR] Linked PR #${linkedPR.number} was closed without merging — skipping as resolution source`)
    linkedPR = null
  }

  return { issue, comments: comments || [], linkedPR }
}

/**
 * Fetch a summary of PR changes (file names + key diff lines).
 * Returns a compact string suitable for LLM context.
 */
async function fetchPRDiffSummary(owner, repo, prNumber) {
  try {
    const filesUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=10`
    const files = await githubApi(filesUrl)
    if (!files || !Array.isArray(files)) return null

    const lines = files.map(f => {
      let summary = `${f.status}: ${f.filename} (+${f.additions}/-${f.deletions})`
      // Include a snippet of the patch for key files
      if (f.patch && (f.filename.endsWith('.yaml') || f.filename.endsWith('.yml') ||
          f.filename.endsWith('.go') || f.filename.endsWith('.py') ||
          f.filename.endsWith('.ts') || f.filename.endsWith('.js'))) {
        const patchLines = f.patch.split('\n').filter(l => l.startsWith('+')).slice(0, 10)
        if (patchLines.length > 0) {
          summary += '\n' + patchLines.join('\n')
        }
      }
      return summary
    })

    return lines.join('\n\n')
  } catch {
    return null
  }
}

export { findHighEngagementIssues, getIssueDetails, fetchPRDiffSummary }

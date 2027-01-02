#!/usr/bin/env node
/**
 * Crawls CNCF project repos for high-engagement issues and creates
 * GitHub issues for Copilot coding agent to synthesize into kc-mission-v1 missions.
 *
 * Flow: discover CNCF issues → create console-kb issues → Copilot generates mission PRs.
 *
 * Supports multiple knowledge sources (GitHub issues, Reddit, Stack Overflow,
 * GitHub Discussions) configured via knowledge-sources.yaml.
 * Tracks processed items in search-state.json for incremental runs.
 */
import { writeFileSync, readFileSync, mkdirSync, existsSync, readdirSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { parse as parseYaml } from 'yaml'
// CATEGORY_TO_DIR is deliberately NOT imported: the map's last production
// consumer was removed in cdce12a1 (the kc-mission-v1 template alignment,
// which moved generated missions to per-project fixes/cncf-generated/<name>/
// directories and dropped the per-category publish category), so it has had
// zero consumers in this module since 2026-03-02. The map stays exported by
// scripts/catalogs/cncf-projects.mjs for the invariant suites that pin it
// (catalog-helpers, catalog-invariants, cross-catalog-invariants) and the
// landscape regenerator that writes it.
import { CNCF_PROJECTS } from './catalogs/cncf-projects.mjs'
import { OTHER_PROJECTS } from './catalogs/other-projects.mjs'
import { loadSearchState, saveSearchState, getSourceState, updateSourceState } from './sources/search-state.mjs'
import { RedditSource } from './sources/reddit.mjs'
import { StackOverflowSource } from './sources/stackoverflow.mjs'
import { GitHubDiscussionsSource } from './sources/github-discussions.mjs'
import { validateMissionExport } from './scanner.mjs'
import { scoreMission } from './quality-scorer.mjs'

import { truncateAtWordBoundary, slugify } from './lib/text-utils.mjs'
import { sleep, githubApi, githubHeaders, findHighEngagementIssues, getIssueDetails, fetchPRDiffSummary } from './lib/cncf-github-client.mjs'
import { extractResolutionFromIssue } from './lib/cncf-resolution.mjs'
import {
  isKubernetesNative,
  getProjectVersionCmd,
  getProjectStatusCmd,
  generatePrerequisites,
  K8S_NATIVE_CATEGORIES,
  NON_K8S_PROJECTS,
  PROJECT_CLI_MAP,
} from './lib/cncf-project-metadata.mjs'
import {
  passesQualityGate,
  detectMissionType,
  extractLabels,
  extractResourceKinds,
  estimateDifficulty,
} from './lib/cncf-mission-quality.mjs'
import {
  buildDescription,
  buildMissionJson,
  generateMission,
  buildResolutionSummary,
  buildPRBody,
} from './lib/cncf-mission-builder.mjs'
import {
  appendGenerationSummaryTable,
  CNCF_MISSION_GENERATION_SUMMARY_ROWS,
} from './lib/generation-run-summary.mjs'
const __dirname = dirname(fileURLToPath(import.meta.url))

const GITHUB_TOKEN = process.env.GITHUB_TOKEN
// PAT for issue creation — events from PATs trigger workflows (GITHUB_TOKEN events don't)
const ISSUE_TOKEN = process.env.ISSUE_TOKEN || process.env.GITHUB_TOKEN
// Per-request timeout for the raw (non-retrying) Copilot-dispatch mutations.
const DISPATCH_REQUEST_TIMEOUT_MS = 30000
const MIN_REACTIONS = parseInt(process.env.MIN_REACTIONS || '10', 10)
const TARGET_PROJECTS = process.env.TARGET_PROJECTS
  ? process.env.TARGET_PROJECTS.split(',').map(s => s.trim()).filter(Boolean)
  : null
// Only DRY_RUN comes from the read-once batch-env constants: createCopilotIssue()
// below reads it at call time. BATCH_INDEX/BATCH_SIZE are parsed inline in
// runGeneration() on the injected `env` object (issue #4426), the same shape as
// the sibling generators since #4420/#4040/#4058/#4084: the read-once module
// constants are incompatible with runGeneration's env-injection seam, and the
// shared helper's BATCH_INDEX parser also lacks the empty-string guard the
// three runGeneration consumers carry ('' means unbatched, not NaN).
import { DRY_RUN } from './lib/batch-env.mjs'
import { createLogger } from './lib/logger.mjs'

const log = createLogger('generate-cncf-missions')

/**
 * Parses BATCH_INDEX from the injected env: a batch number, or null when
 * unset or empty (unbatched: the whole catalog, no slicing).
 *
 * The empty-string refusal is the #4426 fix (the #4420 class): the sentinel
 * a workflow-matrix regression or a future targeted-run handoff can deliver.
 * Handing it to parseInt yields NaN, and NaN != null passes the batch arm,
 * where projects.slice(NaN, NaN + size) is [] - a run that processes zero
 * projects, writes generation-report-NaN.md, records batchIndex NaN in the
 * summary event and still exits 0. The three sibling runGeneration parsers
 * (generate-platform-missions, generate-cncf-install-missions,
 * enrich-install-missions) carry the same refusal inline.
 */
function parseBatchIndex(raw) {
  if (raw == null || raw === '') return null
  return parseInt(raw, 10)
}

const FORCE_RESCAN = process.env.FORCE_RESCAN === 'true'
const ENABLED_SOURCES = process.env.ENABLED_SOURCES
  ? process.env.ENABLED_SOURCES.split(',').map(s => s.trim()).filter(Boolean)
  : null // null = use config file
const SOLUTIONS_DIR = join(process.cwd(), 'fixes', 'cncf-generated')
// MAX_ISSUES_PER_PROJECT, MAX_RETRIES, BASE_BACKOFF_MS are owned by
// ./lib/cncf-github-client.mjs (see console-kb architect finding on the
// reverse-import anti-pattern that this decoupling resolves). They are
// only used inside the client's rate-limited fetch loop and per-project
// issue search, so the main script no longer needs them at all.
const MAX_COPILOT_ISSUES_PER_RUN = parseInt(process.env.MAX_COPILOT_ISSUES || '5', 10)
const ISSUE_LABEL_PREFIX = '[Mission Gen]'
const COPILOT_REPO_OWNER = process.env.COPILOT_REPO_OWNER || 'kubestellar'
const COPILOT_REPO_NAME = process.env.COPILOT_REPO_NAME || 'console-kb'

/**
 * Load knowledge-sources.yaml config. Falls back to defaults if missing.
 */
function loadSourcesConfig(configPath = join(__dirname, 'knowledge-sources.yaml')) {
  if (!existsSync(configPath)) {
    log.warn('Warning: knowledge-sources.yaml not found, using defaults')
    return { sources: { 'github-issues': { enabled: true, minReactions: 10, maxPerProject: 20, searchWindow: '90d' } } }
  }
  return parseYaml(readFileSync(configPath, 'utf-8'))
}

/**
 * Initialize source modules based on config. `enabledSources` overrides the
 * config's enabled flags (the ENABLED_SOURCES env var at the CLI entry; the
 * injectable equivalent inside runGeneration so tests don't need to reimport
 * with a mutated env).
 */
function initializeSources(config, enabledSources = ENABLED_SOURCES) {
  const sources = []

  for (const [id, sourceConfig] of Object.entries(config.sources)) {
    // An explicit enabledSources list overrides the config's enabled
    // flags in BOTH directions: it can disable a config-enabled source
    // (the historical behavior) and re-enable a config-disabled one
    // (the #4563 opt-in: reddit ships disabled because its
    // unauthenticated JSON API 403s on every request from GitHub-hosted
    // runners, and ENABLED_SOURCES=reddit is the explicit way back in).
    if (enabledSources && !enabledSources.includes(id)) continue
    if (!sourceConfig.enabled && !(enabledSources && enabledSources.includes(id))) continue

    switch (id) {
      case 'github-issues':
        // Built-in — handled by existing findHighEngagementIssues()
        sources.push({ id, builtin: true, config: sourceConfig })
        break
      case 'reddit':
        sources.push({ id, builtin: false, instance: new RedditSource(sourceConfig), config: sourceConfig })
        break
      case 'stackoverflow':
        sources.push({ id, builtin: false, instance: new StackOverflowSource(sourceConfig), config: sourceConfig })
        break
      case 'github-discussions':
        sources.push({ id, builtin: false, instance: new GitHubDiscussionsSource(sourceConfig), config: sourceConfig })
        break
      default:
        console.log(`  Unknown source: ${id}, skipping`)
    }
  }

  return sources
}

/**
 * Create a GitHub issue for Copilot to generate a mission from.
 * Returns the issue number if created, null if skipped/failed.
 */
async function createCopilotIssue(project, issue, resolution, linkedPR) {
  const slug = slugify(`${project.name}-${issue.number}-${issue.title}`)
  const missionType = detectMissionType(issue)
  const difficulty = estimateDifficulty(issue)
  const filePath = `fixes/cncf-generated/${project.name}/${slug}.json`

  if (DRY_RUN) {
    console.log(`    [DRY RUN] Would create PR for: ${project.name}: ${truncateAtWordBoundary(issue.title, 60)}`)
    return { dryRun: true, slug }
  }

  const token = ISSUE_TOKEN
  if (!token) {
    log.warn('    [SKIP] No ISSUE_TOKEN available for PR creation')
    return null
  }

  // Header policy (Accept / API version / auth) comes from the shared
  // client; the POST/PUT calls below stay on raw fetch because they are
  // non-idempotent (branch, commit, PR creation) and must not be blindly
  // retried on 5xx the way githubApi() retries reads (console-kb#3551).
  const headers = { ...githubHeaders(token), 'Content-Type': 'application/json' }
  const requestInit = (init) => ({ ...init, headers, signal: AbortSignal.timeout(DISPATCH_REQUEST_TIMEOUT_MS) })
  const apiBase = `https://api.github.com/repos/${COPILOT_REPO_OWNER}/${COPILOT_REPO_NAME}`

  try {
    // 1. Get master branch SHA (read — goes through the shared retrying client)
    const ref = await githubApi(`${apiBase}/git/ref/heads/master`, { headers: { Authorization: headers.Authorization } })
    if (!ref?.object?.sha) {
      log.warn('    [ERROR] Could not get master ref')
      return null
    }
    const masterSha = ref.object.sha

    // 2. Create branch
    const branchName = `cncf-mission/${slug}`
    const branchResp = await fetch(`${apiBase}/git/refs`, requestInit({
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${branchName}`, sha: masterSha }),
    }))
    if (!branchResp.ok) {
      const err = await branchResp.text().catch(() => '')
      // Branch may already exist from a previous run
      if (!err.includes('Reference already exists')) {
        log.warn(`    [ERROR] Branch creation failed: ${branchResp.status} ${err.slice(0, 200)}`)
        return null
      }
    }

    // 3. Build and write mission JSON file
    const missionJson = buildMissionJson({ project, issue, resolution, linkedPR, slug, missionType, difficulty })
    const content = Buffer.from(JSON.stringify(missionJson, null, 2) + '\n').toString('base64')

    const BOT_NAME = 'github-actions[bot]'
    const BOT_EMAIL = '41898282+github-actions[bot]@users.noreply.github.com'
    const commitMessage = `🌱 Add ${project.name}: ${truncateAtWordBoundary(issue.title, 60)} mission\n\nSigned-off-by: ${BOT_NAME} <${BOT_EMAIL}>`
    const fileResp = await fetch(`${apiBase}/contents/${filePath}`, requestInit({
      method: 'PUT',
      body: JSON.stringify({
        message: commitMessage,
        content,
        branch: branchName,
        committer: { name: BOT_NAME, email: BOT_EMAIL },
        author: { name: BOT_NAME, email: BOT_EMAIL },
      }),
    }))
    if (!fileResp.ok) {
      const err = await fileResp.text().catch(() => '')
      log.warn(`    [ERROR] File creation failed: ${fileResp.status} ${err.slice(0, 200)}`)
      return null
    }

    // 4. Create PR
    const prBody = buildPRBody({ project, issue, resolution, linkedPR, filePath, missionType })
    const prResp = await fetch(`${apiBase}/pulls`, requestInit({
      method: 'POST',
      body: JSON.stringify({
        title: `🌱 ${project.name}: ${truncateAtWordBoundary(issue.title, 80)}`,
        head: branchName,
        base: 'master',
        body: prBody,
      }),
    }))

    if (!prResp.ok) {
      const err = await prResp.text().catch(() => '')
      log.warn(`    [ERROR] PR creation failed: ${prResp.status} ${err.slice(0, 200)}`)
      return null
    }

    const pr = await prResp.json()
    console.log(`    [PR] Created #${pr.number}: ${pr.html_url}`)

    // 5. Add labels to the PR
    try {
      await fetch(`${apiBase}/issues/${pr.number}/labels`, requestInit({
        method: 'POST',
        body: JSON.stringify({ labels: ['cncf-mission-gen', 'ai-fix-requested', 'triage/accepted'] }),
      }))
    } catch (labelErr) {
      log.warn(`    [WARN] Could not add labels: ${labelErr.message}`)
    }

    // 6. Assign Copilot to enhance the pre-filled content
    try {
      await fetch(`${apiBase}/issues/${pr.number}/assignees`, requestInit({
        method: 'POST',
        body: JSON.stringify({ assignees: ['copilot-swe-agent[bot]'] }),
      }))
      console.log(`    [PR] Assigned Copilot to enhance #${pr.number}`)
    } catch (assignErr) {
      log.warn(`    [WARN] Could not assign Copilot: ${assignErr.message}`)
    }

    return { prNumber: pr.number, slug, url: pr.html_url }
  } catch (err) {
    log.warn(`    [ERROR] PR creation error: ${err.message}`)
    return null
  }
}

function deduplicateAgainstExisting(slug, projectDir) {
  if (!existsSync(projectDir)) return false
  const existing = readdirSync(projectDir)
  return existing.some(f => f.replace(/\.json$/, '') === slug)
}

function formatReport(report) {
  const lines = [
    '# CNCF Mission Generation Report',
    '',
    `**Date:** ${new Date().toISOString()}`,
    `**Mission PRs created:** ${report.generated}`,
    `**Skipped:** ${report.skipped}`,
    `**Errors:** ${report.errors}`,
    '',
    '## Projects Processed',
    '',
    '| Project | Maturity | Items Found | Issues Created | Errors |',
    '|---------|----------|------------|---------------|--------|',
  ]

  for (const p of report.projects) {
    lines.push(
      `| ${p.name} | ${p.maturity} | ${p.issuesFound} | ${p.generated} | ${p.errors} |`
    )
  }

  if (report.generated > 0) {
    lines.push('', '## Copilot Issues Created', '')
    lines.push('| Mission | Difficulty | Source | Issue |')
    lines.push('|---------|-----------|--------|-------|')
    for (const m of report.missions || []) {
      const issueLink = m.issueUrl ? `[#${m.issueNumber}](${m.issueUrl})` : 'dry-run'
      lines.push(`| ${m.title} | ${m.difficulty} | [source](${m.sourceIssue}) | ${issueLink} |`)
    }
  }

  return lines.join('\n')
}

async function main() {
  process.exitCode = await runGeneration()
}

/**
 * The full generation run, extracted from main() as an injectable seam
 * following the runCli convention of the sibling scripts (see issue #3398
 * and its landed precedents: fuzz-mission-scanner #3399, fuzz-json-fixtures
 * #3400, render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, and mission-freshness-audit /
 * check-exec-sites-ledger via #4029). v8 coverage does not attribute
 * subprocess execution back to the parent, so the orchestration loop could
 * not be measured by the vitest suite until it was importable and
 * injectable.
 *
 * Every side effect main() reaches for is injectable so the in-process
 * tests can drive the whole loop deterministically without the network,
 * the clock, or the repo checkout: the GitHub client reads
 * (findHighEngagementIssues, getIssueDetails, fetchPRDiffSummary, sleep),
 * the knowledge-source config, the search-state save, the report write,
 * and the Copilot issue creation. Behavior of the real CLI entry is
 * unchanged — runGeneration() returns the POSIX exit code (0, or 1 when
 * the error rate exceeds 30%) and main() maps it to process.exitCode.
 */
export async function runGeneration({
  env = process.env,
  githubToken = GITHUB_TOKEN,
  sourcesConfig = null,
  searchState = null,
  findIssues = findHighEngagementIssues,
  getDetails = getIssueDetails,
  fetchDiffSummary = fetchPRDiffSummary,
  sleepImpl = sleep,
  createIssue = createCopilotIssue,
  saveState = saveSearchState,
  writeFile = writeFileSync,
  cwd = process.cwd(),
  // Named `logger` (not `log`) so the registry-drift scanner's static
  // regex in render-ci-step-summary-registry-drift.test.mjs keeps finding
  // the cncf-mission-generation-summary emission below — same convention
  // as the runCli seams in mission-freshness-audit.mjs and
  // check-exec-sites-ledger.mjs.
  logger = log,
  initializeSourcesImpl = null,
  // The step-summary table seam (issue #4450): the default appends
  // the same two-column table the two sibling generators append, from
  // the same lib row spec the renderer's KNOWN_EVENTS entry reads;
  // injectable so the in-process suite drives the table write the
  // same way it drives the report write.
  appendTable = appendGenerationSummaryTable,
} = {}) {
  const startedAt = Date.now()
  const targetProjects = env.TARGET_PROJECTS
    ? env.TARGET_PROJECTS.split(',').map(s => s.trim()).filter(Boolean)
    : null
  // Batch parsing on the injected env (issue #4426, the #4420 class): an
  // empty-string BATCH_INDEX means unbatched (whole catalog), the same
  // contract the three sibling runGeneration parsers carry. parseBatchIndex
  // below refuses the empty string before parseInt; on the unguarded shape,
  // parseInt('') is NaN, NaN != null passes, and
  // projects.slice(NaN, NaN + size) is [] - a batch that silently
  // processes zero projects, writes generation-report-NaN.md, records
  // batchIndex NaN in the summary event and still exits 0.
  const batchIndex = parseBatchIndex(env.BATCH_INDEX)
  const batchSize = parseInt(env.BATCH_SIZE || '20', 10)
  const dryRun = env.DRY_RUN === 'true'
  const forceRescan = env.FORCE_RESCAN === 'true'
  const maxCopilotIssues = parseInt(env.MAX_COPILOT_ISSUES || '5', 10)
  const enabledSources = env.ENABLED_SOURCES
    ? env.ENABLED_SOURCES.split(',').map(s => s.trim()).filter(Boolean)
    : null
  if (!githubToken) {
    logger.warn('Warning: GITHUB_TOKEN not set. API rate limits will be very low.')
  }

  // Load knowledge sources config and search state
  const config = sourcesConfig ?? loadSourcesConfig()
  const sources = initializeSourcesImpl
    ? initializeSourcesImpl(config, enabledSources)
    : initializeSources(config, enabledSources)
  const state = searchState ?? (forceRescan ? { version: 1, lastUpdated: null, projects: {} } : loadSearchState())

  console.log(`Active sources: ${sources.map(s => s.id).join(', ')}`)
  console.log(`Force rescan: ${forceRescan}`)

  // Merge CNCF and other projects — normalize schema for non-CNCF entries
  const ALL_PROJECTS = [
    ...CNCF_PROJECTS,
    ...OTHER_PROJECTS.map(p => ({
      name: p.name,
      repo: p.repo,
      maturity: 'community',          // non-CNCF projects use 'community' tier
      category: p.category || 'other',
      sources: p.sources || {},        // may lack SO/Reddit config
    })),
  ]

  let projects = targetProjects
    ? ALL_PROJECTS.filter(p => targetProjects.includes(p.name))
    : ALL_PROJECTS

  // Apply batch slicing if BATCH_INDEX is set
  if (batchIndex != null) {
    const start = batchIndex * batchSize
    const end = start + batchSize
    projects = projects.slice(start, end)
    console.log(`Batch ${batchIndex}: projects ${start}-${Math.min(end, ALL_PROJECTS.length) - 1} of ${ALL_PROJECTS.length}`)
  }

  if (projects.length === 0) {
    console.log('No projects in this batch range. Exiting.')
    const reportPath = join(cwd, batchIndex != null ? `generation-report-${batchIndex}.md` : 'generation-report.md')
    writeFile(reportPath, formatReport({ generated: 0, skipped: 0, errors: 0, projects: [], missions: [] }))
    const emptyBatchRecord = {
      batchIndex: batchIndex ?? -1,
      projectsProcessed: 0,
      generated: 0,
      skipped: 0,
      errors: 0,
      durationMs: Date.now() - startedAt,
    }
    logger.summary('cncf-mission-generation-summary', emptyBatchRecord)
    // The empty-batch early return surfaces its table too (issue
    // #4450): a matrix batch that legitimately processes zero
    // projects must read as that from the Summary tab, not as a run
    // that left nothing behind.
    appendTable({
      title: '🌱 CNCF Mission Generation Summary',
      rows: CNCF_MISSION_GENERATION_SUMMARY_ROWS,
      record: emptyBatchRecord,
    })
    return 0
  }

  console.log(`Processing ${projects.length} projects (${CNCF_PROJECTS.length} CNCF + ${OTHER_PROJECTS.length} other, min_reactions=${MIN_REACTIONS}, dry_run=${dryRun})`)

  const solutionsDir = join(cwd, 'fixes', 'cncf-generated')
  mkdirSync(solutionsDir, { recursive: true })

  const report = { generated: 0, skipped: 0, errors: 0, projects: [], missions: [] }

  for (const project of projects) {
    const [owner, repo] = project.repo.split('/')
    const projectReport = { name: project.name, maturity: project.maturity, issuesFound: 0, generated: 0, errors: 0 }
    console.log(`\nProcessing ${project.name} (${project.repo})...`)

    const projectDir = join(solutionsDir, project.name)
    mkdirSync(projectDir, { recursive: true })

    // --- Process each knowledge source ---
    for (const source of sources) {
      try {
        if (source.builtin && source.id === 'github-issues') {
          // Original built-in GitHub issues flow
          const sourceState = getSourceState(state, project.repo, 'github-issues')
          const issues = await findIssues(project)
          projectReport.issuesFound += issues.length
          console.log(`  [github-issues] Found ${issues.length} high-engagement issues`)

          const newIds = []
          for (const issue of issues) {
            const canonicalId = `gh:${project.repo}#${issue.number}`
            if (!forceRescan && sourceState.processedIds.includes(canonicalId)) {
              console.log(`  [github-issues] Skipping already-processed: #${issue.number}`)
              report.skipped++
              continue
            }

            const slug = slugify(`${project.name}-${issue.number}-${issue.title}`)
            if (deduplicateAgainstExisting(slug, projectDir)) {
              console.log(`  [github-issues] Skipping duplicate: ${slug}`)
              report.skipped++
              newIds.push(canonicalId) // Mark as processed even if file exists
              continue
            }

            try {
              console.log(`  [github-issues] Processing issue #${issue.number}: ${issue.title.slice(0, 60)}...`)
              const details = await getDetails(owner, repo, issue.number)
              if (!details) {
                log.warn(`  Could not fetch details for #${issue.number}, skipping.`)
                continue
              }

              const resolution = extractResolutionFromIssue(details.issue, details.comments, details.linkedPR)

              // Fetch PR diff summary for richer Copilot context
              if (details.linkedPR?.number) {
                resolution.prDiffSummary = await fetchDiffSummary(owner, repo, details.linkedPR.number)
              }

              // Quality gate — ensure enough content for Copilot to work with
              if (!passesQualityGate(resolution, details.issue)) {
                console.log(`  Skipped #${issue.number} (quality gate: insufficient actionable content)`)
                report.skipped++
                newIds.push(canonicalId)
                continue
              }

              // Enforce per-run issue limit to avoid flooding
              if (report.generated >= maxCopilotIssues) {
                console.log(`  [LIMIT] Reached max ${maxCopilotIssues} Copilot issues per run`)
                break
              }

              // Create GitHub issue for Copilot to generate the mission
              const result = await createIssue(project, details.issue, resolution, details.linkedPR)

              if (!result) {
                console.log(`  Skipped #${issue.number} (issue creation failed)`)
                report.skipped++
                newIds.push(canonicalId)
                continue
              }

              newIds.push(canonicalId)
              report.generated++
              projectReport.generated++
              report.missions.push({
                title: `${project.name}: ${issue.title}`,
                difficulty: estimateDifficulty(issue),
                sourceIssue: issue.html_url,
                issueNumber: result.issueNumber,
                issueUrl: result.url,
              })
              await sleepImpl(1000) // Rate limit: 1 issue per second
            } catch (err) {
              logger.error(`  Error processing issue #${issue.number}: ${err.message}`)
              projectReport.errors++
              report.errors++
            }
          }

          updateSourceState(state, project.repo, 'github-issues', newIds)
        } else if (!source.builtin && source.instance) {
          // External source (Reddit, SO, Discussions)
          const sourceState = getSourceState(state, project.repo, source.id)
          console.log(`  [${source.id}] Searching...`)

          try {
            const result = await source.instance.search(project, sourceState)
            const items = result.items || []
            console.log(`  [${source.id}] Found ${items.length} items`)

            const newIds = []
            for (const item of items) {
              const canonicalId = source.instance.canonicalId(item)

              try {
                const mission = await source.instance.extractMission(item, project)
                if (!mission) {
                  console.log(`  [${source.id}] Could not extract mission from ${canonicalId}, skipping`)
                  newIds.push(canonicalId)
                  continue
                }

                const slug = slugify(`${project.name}-${source.id}-${mission.mission?.title || canonicalId}`)
                const filePath = join(projectDir, `${slug}.json`)

                if (deduplicateAgainstExisting(slug, projectDir)) {
                  console.log(`  [${source.id}] Skipping duplicate: ${slug}`)
                  report.skipped++
                  newIds.push(canonicalId)
                  continue
                }

                // Quality scoring for external sources
                const qualityResult = scoreMission(mission)
                if (mission.metadata) mission.metadata.qualityScore = qualityResult.score

                if (!qualityResult.pass) {
                  console.log(`  [${source.id}] Skipped ${canonicalId} (quality score: ${qualityResult.score}/100)`)
                  report.skipped++
                  newIds.push(canonicalId)
                  continue
                }

                // Schema validation before writing
                const schemaResult = validateMissionExport(mission)
                if (!schemaResult.valid) {
                  log.warn(`  [${source.id}] ⚠️ Schema invalid for ${slug}: ${schemaResult.errors.join(', ')}`)
                  report.skipped++
                  newIds.push(canonicalId)
                  continue
                }

                if (dryRun) {
                  console.log(`  [DRY RUN] Would write: ${filePath} (score: ${qualityResult.score})`)
                } else {
                  writeFile(filePath, JSON.stringify(mission, null, 2) + '\n')
                  console.log(`  [${source.id}] Written: ${slug}.json (score: ${qualityResult.score})`)
                }

                newIds.push(canonicalId)
                report.generated++
                projectReport.generated++
                report.missions.push({
                  title: mission.mission?.title || slug,
                  difficulty: mission.metadata?.difficulty || 'intermediate',
                  sourceIssue: mission.metadata?.sourceUrl || '',
                })
              } catch (err) {
                logger.error(`  [${source.id}] Error processing ${canonicalId}: ${err.message}`)
                projectReport.errors++
                report.errors++
                newIds.push(canonicalId) // Don't retry failed items
              }
            }

            updateSourceState(state, project.repo, source.id, newIds, result.cursor || null)
          } catch (err) {
            logger.error(`  [${source.id}] Search error for ${project.name}: ${err.message}`)
            projectReport.errors++
            report.errors++
          }
        }
      } catch (err) {
        logger.error(`  [${source.id}] Fatal error for ${project.name}: ${err.message}`)
        projectReport.errors++
        report.errors++
      }
    }

    report.projects.push(projectReport)
    await sleepImpl(500)
  }

  // Save updated search state
  if (!dryRun) {
    saveState(state)
    console.log('\nSearch state saved.')
  }

  // Write generation report (batch-specific filename if batching)
  const reportName = batchIndex != null ? `generation-report-${batchIndex}.md` : 'generation-report.md'
  const reportPath = join(cwd, reportName)
  writeFile(reportPath, formatReport(report))
  console.log(`\nReport written to: ${reportPath}`)
  console.log(`Done: ${report.generated} generated, ${report.skipped} skipped, ${report.errors} errors`)

  const durationMs = Date.now() - startedAt
  const summaryRecord = {
    batchIndex: batchIndex ?? -1,
    projectsProcessed: projects.length,
    generated: report.generated,
    skipped: report.skipped,
    errors: report.errors,
    durationMs,
  }
  logger.summary('cncf-mission-generation-summary', summaryRecord)
  // Structured record + step-summary table on every path (issue
  // #4450), the same convention the two sibling generators carry:
  // the workflow greps `**Mission PRs created:**` markdown out of the
  // free-text report and loses batchIndex/durationMs entirely, so the
  // table is the run's only bounded Summary-tab surface. Rows come
  // from the same CNCF_MISSION_GENERATION_SUMMARY_ROWS the
  // renderer's KNOWN_EVENTS entry reads.
  appendTable({
    title: '🌱 CNCF Mission Generation Summary',
    rows: CNCF_MISSION_GENERATION_SUMMARY_ROWS,
    record: summaryRecord,
  })

  // Exit with error if error rate is too high (>30% of total attempted)
  const totalAttempted = report.generated + report.skipped + report.errors
  if (totalAttempted > 0 && report.errors / totalAttempted > 0.3) {
    logger.error(`Error rate ${(report.errors / totalAttempted * 100).toFixed(1)}% exceeds 30% threshold`)
    return 1
  }
  return 0
}

// Only run main when executed directly
if (process.argv[1]?.endsWith('generate-cncf-missions.mjs')) {
  main().catch(err => {
    log.error(`Unhandled error in main: ${err.message}`)
    process.exit(1)
  })
}

export { detectMissionType, extractLabels, extractResourceKinds, estimateDifficulty, slugify, generateMission, createCopilotIssue, extractResolutionFromIssue, formatReport, truncateAtWordBoundary, buildDescription, buildResolutionSummary, loadSourcesConfig, isKubernetesNative, getProjectVersionCmd, getProjectStatusCmd, generatePrerequisites, passesQualityGate, K8S_NATIVE_CATEGORIES, NON_K8S_PROJECTS, PROJECT_CLI_MAP, initializeSources, deduplicateAgainstExisting }

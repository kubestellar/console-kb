#!/usr/bin/env node
/**
 * Enriches existing install missions with uninstall, upgrade, and troubleshooting sections.
 * Reads each install-*.json, calls LLM for the 3 missing sections, merges them back.
 *
 * Environment variables:
 *   LLM_BASE_URL       — OpenAI-compatible LLM proxy base URL (required)
 *   LLM_API_KEY        — LLM proxy API key (required)
 *   LLM_MODEL          — model served by the proxy (default: see lib/llm-proxy-config.mjs)
 *   TARGET_PROJECTS    — comma-separated file names to process (empty = all)
 *   BATCH_INDEX        — batch index for parallelism
 *   BATCH_SIZE         — files per batch (default 20)
 *   DRY_RUN            — if 'true', no files written
 *   CONCURRENCY        — parallel LLM calls (default 3)
 *
 * The orchestration loop lives in the exported runGeneration() seam (issue
 * #3398 convention, landed for this file per #4111); runGeneration reads the
 * env vars above per call, and the CLI entry maps its exit code to
 * process.exitCode.
 */
import { writeFileSync, readFileSync, readdirSync } from 'fs'
import { join, dirname, basename, resolve } from 'path'
import { fileURLToPath } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))

import { createLogger } from './lib/logger.mjs'
const log = createLogger('enrich-install-missions')
// SOLUTIONS_DIR is the per-run root enrichFile()'s path guard validates
// against; the seam (runGeneration) reads DRY_RUN/BATCH_INDEX/BATCH_SIZE
// and TARGET_PROJECTS/CONCURRENCY per call from the injected env instead
// of capturing them at module load, so in-process tests can vary them
// (same move the sibling generators made in #4040/#4058/#4084).
const SOLUTIONS_DIR = join(process.cwd(), 'fixes', 'cncf-install')

const LLM_TIMEOUT_MS = 60_000

// LLM endpoint / key / model come from the env-configured proxy
// (LLM_BASE_URL / LLM_API_KEY / LLM_MODEL), owned and validated by
// lib/llm-proxy-config.mjs (console-kb#3702).
import { getLlmProxyConfig, requireLlmProxyConfig, LlmConfigError, LlmResponseError } from './lib/llm-proxy-config.mjs'
// Shared defensive request/retry/Content-Type/size-ceiling handling: canonical
// copy lives in lib/llm-json-request.mjs (console-kb architecture finding).
import { requestLlmChatJson } from './lib/llm-json-request.mjs'

// Shared path-traversal guard: canonical copy lives in lib/mission-file.mjs
// (kubestellar/console-kb#3100/#3134/#3333). Re-exported below so tests that
// import this symbol from `enrich-install-missions.mjs` keep working
// unchanged and `scripts/__tests__/assert-safe-path-drift.test.mjs` still
// runs the same guard-behaviour checks against the shared implementation.
import { assertSafePath } from './lib/mission-file.mjs'
export { assertSafePath }

const sleep = (ms) => new Promise(r => setTimeout(r, ms))

// ─── Prompt ──────────────────────────────────────────────────────────

const ENRICH_SYSTEM_PROMPT = `You are an expert Kubernetes technical writer. You are given an EXISTING install mission for a CNCF project. The mission already has install steps. Your job is to generate ONLY the missing sections: uninstall, upgrade, and troubleshooting.

Your output MUST be a JSON object with exactly these 3 fields:
{
  "uninstall": [
    {
      "title": "Short imperative title (e.g. 'Remove the Helm release')",
      "description": "Detailed step to cleanly remove the project. Include cleanup of CRDs, namespaces, PVCs, etc. Use code blocks for commands."
    }
  ],
  "upgrade": [
    {
      "title": "Short imperative title (e.g. 'Update the Helm repository')",
      "description": "Detailed step to upgrade/update an existing installation. Include backup steps, version checks, and rollback instructions. Use code blocks for commands."
    }
  ],
  "troubleshooting": [
    {
      "title": "Short title describing the issue (e.g. 'Pods stuck in CrashLoopBackOff')",
      "description": "Description of the problem, how to diagnose it, and the fix. Include exact diagnostic commands in code blocks."
    }
  ]
}

Rules:
- "uninstall" MUST have EXACTLY 3 separate steps as 3 separate objects: (1) remove the release/deployment, (2) clean up CRDs and persistent resources, (3) remove namespace and verify
- "upgrade" MUST have EXACTLY 3 separate steps as 3 separate objects: (1) backup current state, (2) update repo and run upgrade command, (3) verify the upgrade
- "troubleshooting" MUST have EXACTLY 4 separate items as 4 separate objects, each a different common issue
- IMPORTANT: Each step must be its OWN object in the array with its OWN title and description. Do NOT combine multiple steps into one.
- All commands must be copy-pasteable — never say "see the documentation"
- Use the SAME namespace, release name, and tool (helm/kubectl/etc.) from the existing install steps
- Pin versions where possible
- Do NOT repeat install steps — only generate the 3 new sections`

export function buildEnrichPrompt(mission) {
  const title = mission.mission?.title || 'Unknown'
  const description = mission.mission?.description || ''
  const steps = (mission.mission?.steps || [])
    .map((s, i) => `${i + 1}. **${s.title}**\n${s.description}`)
    .join('\n\n')
  const methods = (mission.metadata?.installMethods || []).join(', ')
  const projects = (mission.metadata?.cncfProjects || []).join(', ')

  return `# Existing Install Mission

**Title:** ${title}
**Description:** ${description}
**CNCF Project(s):** ${projects}
**Install Methods:** ${methods}

## Current Install Steps

${steps}

---

Based on the above install mission, generate the uninstall, upgrade, and troubleshooting sections. Use the same namespace, release name, and tools shown in the install steps. Return JSON only.`
}

/**
 * Sanitizes file-derived mission content before including it in an HTTP request body.
 * File content is considered untrusted input (contributor PRs can modify it);
 * explicit length limits and allowlist checks prevent exfiltration of unexpected
 * data and SSRF via embedded URLs (CWE-441 / file-access-to-http).
 */
export function sanitizeMissionForHTTP(mission) {
  const redactFileText = (s) => (typeof s === 'string'
    ? s
      .replace(/\b(?:https?:\/\/|git@)[^\s`"'<>]+/gi, '[redacted-url]')
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z]{2,}\b/gi, '[redacted-email]')
      .replace(/\b(?:token|password|secret|api[_-]?key)\s*[:=]\s*[^\s`"']+/gi, '[redacted-secret]')
    : '')
  const clampStr = (s, max) => redactFileText(s).slice(0, max)
  const steps = (mission.mission?.steps || []).slice(0, 20).map(s => ({
    title: clampStr(s.title, 200),
    description: clampStr(s.description, 2000),
  }))
  const installMethods = (mission.metadata?.installMethods || [])
    .filter(m => typeof m === 'string' && /^[a-z][a-z0-9-]{0,30}$/.test(m))
    .slice(0, 10)
  const cncfProjects = (mission.metadata?.cncfProjects || [])
    .filter(p => typeof p === 'string' && /^[a-z][a-z0-9-]{0,60}$/.test(p))
    .slice(0, 10)
  return {
    mission: {
      title: clampStr(mission.mission?.title, 200),
      description: clampStr(mission.mission?.description, 500),
      steps,
    },
    metadata: { installMethods, cncfProjects },
  }
}

// ─── LLM Call ────────────────────────────────────────────────────────

// Exported for regression tests targeting the runtime branches
// (429/retry-after, oversize body, Content-Type gate, HTTP error, JSON-parse
// failure, missing content, abort/timeout, unset proxy config).
// Throws LlmConfigError when the LLM proxy env is unset and LlmResponseError
// on a non-JSON response (console-kb#3702) — both abort the whole run.
export async function callLLM(mission) {
  // codeql[js/file-access-to-http] - mission is pre-sanitized via sanitizeMissionForHTTP() at every call site; prompt derived from sanitized fields only
  const { endpoint, apiKey, model } = getLlmProxyConfig()

  const prompt = buildEnrichPrompt(mission)

  // codeql[js/file-access-to-http] mission is pre-sanitized via sanitizeMissionForHTTP()
  // at every call site; LLM_BASE_URL structurally validated by getLlmProxyConfig()
  // (CWE-441); secret-pattern redaction in sanitizeMissionForHTTP (fixes #2896, #2909).
  // Request/retry/Content-Type/size-ceiling handling (CWE-434) lives in the
  // shared helper — see lib/llm-json-request.mjs for the full contract.
  return requestLlmChatJson({
    endpoint, // codeql[js/file-access-to-http]
    model,
    token: apiKey,
    systemPrompt: ENRICH_SYSTEM_PROMPT,
    userPrompt: prompt,
    maxTokens: 2500,
    timeoutMs: LLM_TIMEOUT_MS,
    maxResponseBytes: 500_000,
    log,
    sleep,
  })
}

// ─── Validation ──────────────────────────────────────────────────────

export function validateSection(steps, name, minCount) {
  if (!Array.isArray(steps) || steps.length < minCount) return false
  return steps.every(s => s.title && typeof s.title === 'string' && s.description && typeof s.description === 'string')
}

export function sanitizeSteps(steps, maxTitle = 120, maxDesc = 3000) {
  return steps.map(s => ({
    title: s.title.slice(0, maxTitle),
    description: s.description.slice(0, maxDesc),
  }))
}

// ─── Main ────────────────────────────────────────────────────────────

// Exported for tests covering the enrichFile branches (bad filename,
// already-enriched short-circuit, null LLM, all-invalid sections, partial
// merge, DRY_RUN write skip). No behavior change.
export async function enrichFile(filePath, fileName, { dryRun = process.env.DRY_RUN === 'true' } = {}) {
  const safeBasename = basename(fileName)
  if (!/^install-[a-z0-9-]+\.json$/.test(safeBasename)) {
    throw new Error(`Unexpected install mission filename: ${fileName}`)
  }
  const resolvedSolutionsDir = resolve(SOLUTIONS_DIR)
  const resolvedFilePath = resolve(filePath)
  assertSafePath(resolvedFilePath, resolvedSolutionsDir)

  const raw = readFileSync(resolvedFilePath, 'utf-8')
  const mission = JSON.parse(raw)

  // Skip if already enriched
  const m = mission.mission || {}
  if (m.uninstall?.length > 0 && m.upgrade?.length > 0 && m.troubleshooting?.length > 0) {
    return { status: 'skipped', reason: 'already enriched' }
  }

  console.log(`  Enriching ${fileName}...`)
  const result = await callLLM(sanitizeMissionForHTTP(mission))

  if (!result) {
    return { status: 'error', reason: 'LLM returned null' }
  }

  // Validate all 3 sections
  const hasUninstall = validateSection(result.uninstall, 'uninstall', 1)
  const hasUpgrade = validateSection(result.upgrade, 'upgrade', 1)
  const hasTrouble = validateSection(result.troubleshooting, 'troubleshooting', 1)

  if (!hasUninstall && !hasUpgrade && !hasTrouble) {
    return { status: 'error', reason: 'All sections invalid' }
  }

  // Merge into mission — only add sections that are valid AND missing
  let sectionsAdded = 0
  if (hasUninstall && !(m.uninstall?.length > 0)) {
    mission.mission.uninstall = sanitizeSteps(result.uninstall)
    sectionsAdded++
  }
  if (hasUpgrade && !(m.upgrade?.length > 0)) {
    mission.mission.upgrade = sanitizeSteps(result.upgrade)
    sectionsAdded++
  }
  if (hasTrouble && !(m.troubleshooting?.length > 0)) {
    mission.mission.troubleshooting = sanitizeSteps(result.troubleshooting)
    sectionsAdded++
  }

  if (sectionsAdded === 0) {
    return { status: 'skipped', reason: 'no new sections needed' }
  }

  if (!dryRun) {
    writeFileSync(resolvedFilePath, JSON.stringify(mission, null, 2) + '\n')
  }

  return {
    status: 'enriched',
    sections: sectionsAdded,
    uninstall: hasUninstall ? (result.uninstall?.length || 0) : 0,
    upgrade: hasUpgrade ? (result.upgrade?.length || 0) : 0,
    troubleshooting: hasTrouble ? (result.troubleshooting?.length || 0) : 0,
  }
}

// ─── Main ────────────────────────────────────────────────────────────

/**
 * The full enrichment run, extracted from main() as an injectable seam
 * following the runCli/runGeneration convention of the sibling scripts
 * (issue #3398 and its landed precedents: fuzz-mission-scanner #3399,
 * fuzz-json-fixtures #3400, render-step-summary #3401,
 * render-ci-step-summary #3402, mission-content-validation #3406,
 * mission-freshness-audit / check-exec-sites-ledger via #4029,
 * generate-cncf-missions via #4040, generate-cncf-install-missions via
 * #4058, and generate-platform-missions via #4084). v8 coverage does not
 * attribute subprocess execution back to the parent, so the batch/report
 * orchestration loop could not be measured by the vitest suite until it
 * was importable and injectable.
 *
 * Every side effect main() reaches for is injectable so in-process tests
 * drive the whole loop deterministically without the network, the LLM
 * proxy, or the repo checkout: env (TARGET_PROJECTS / BATCH_INDEX /
 * BATCH_SIZE / DRY_RUN / CONCURRENCY), the solutions directory, the
 * directory listing, the per-file enrichment worker, the inter-batch
 * sleep, and the logger. Behavior of the real CLI entry is unchanged —
 * runGeneration() returns the POSIX exit code (0 on a completed run, 1
 * when more than 30% of files errored or the run aborted on a fleet-wide
 * LlmConfigError/LlmResponseError, which still rejects the promise
 * exactly as before) and main() maps that to process.exitCode.
 */
export async function runGeneration({
  env = process.env,
  logger = log,
  cwd = process.cwd(),
  readdir = readdirSync,
  enrich = enrichFile,
  sleepImpl = sleep,
} = {}) {
  console.log('=== Enrich Install Missions ===')
  const { model } = requireLlmProxyConfig(logger)
  // Per-call env reads (not module-load captures, which the sibling
  // generators moved off in #4040/#4058/#4084): DRY_RUN/BATCH_INDEX/
  // BATCH_SIZE share lib/batch-env.mjs's exact parsing semantics.
  const dryRun = env.DRY_RUN === 'true'
  const batchIndex = env.BATCH_INDEX != null && env.BATCH_INDEX !== '' ? parseInt(env.BATCH_INDEX, 10) : null
  const batchSize = parseInt(env.BATCH_SIZE || '20', 10)
  const concurrency = parseInt(env.CONCURRENCY || '3', 10)
  const targetProjects = env.TARGET_PROJECTS
    ? env.TARGET_PROJECTS.split(',').map(s => s.trim()).filter(Boolean)
    : null
  const solutionsDir = join(cwd, 'fixes', 'cncf-install')

  console.log(`Model: ${model} | DRY_RUN: ${dryRun} | Concurrency: ${concurrency}`)

  let files = readdir(solutionsDir)
    .filter(f => f.startsWith('install-') && f.endsWith('.json'))
    .sort()

  if (targetProjects) {
    files = files.filter(f => targetProjects.some(t => f.includes(t)))
  }

  // Batch slicing
  if (batchIndex != null) {
    const start = batchIndex * batchSize
    const end = start + batchSize
    console.log(`Batch ${batchIndex}: files ${start}–${Math.min(end, files.length) - 1} of ${files.length}`)
    files = files.slice(start, end)
  }

  console.log(`Processing ${files.length} files\n`)

  const report = { enriched: 0, skipped: 0, errors: 0, total: files.length }

  // Process with concurrency limit
  for (let i = 0; i < files.length; i += concurrency) {
    const batch = files.slice(i, i + concurrency)
    const results = await Promise.all(
      batch.map(async (fileName) => {
        const filePath = join(solutionsDir, fileName)
        try {
          const result = await enrich(filePath, fileName, { dryRun })
          if (result.status === 'enriched') {
            console.log(`  ✅ ${fileName}: +${result.sections} sections (u:${result.uninstall} up:${result.upgrade} t:${result.troubleshooting})`)
            report.enriched++
          } else if (result.status === 'skipped') {
            console.log(`  ⏭️  ${fileName}: ${result.reason}`)
            report.skipped++
          } else {
            console.log(`  ❌ ${fileName}: ${result.reason}`)
            report.errors++
          }
          return result
        } catch (err) {
          // Proxy misconfiguration / non-JSON responses are fleet-wide: abort the run.
          if (err instanceof LlmConfigError || err instanceof LlmResponseError) throw err
          logger.error(`  ❌ ${fileName}: ${err.message}`)
          report.errors++
          return { status: 'error', reason: err.message }
        }
      })
    )
    // Brief pause between batches
    if (i + concurrency < files.length) await sleepImpl(500)
  }

  console.log(`\n=== Report ===`)
  console.log(`Enriched: ${report.enriched} | Skipped: ${report.skipped} | Errors: ${report.errors} | Total: ${report.total}`)

  if (report.errors > report.total * 0.3) {
    logger.error('Too many errors (>30%), exiting with failure')
    return 1
  }
  return 0
}

async function main() {
  process.exitCode = await runGeneration()
}

if (process.argv[1]?.endsWith('enrich-install-missions.mjs')) {
  main().catch(err => {
    log.error('Fatal', { error: err?.message ?? String(err), name: err?.name ?? null })
    process.exit(1)
  })
}

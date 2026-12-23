#!/usr/bin/env node
/**
 * Generates install + configure missions for Kubernetes platforms, managed
 * services, and popular cluster operators — version-aware.
 *
 * Reuses the same scanner / quality-scorer / index builder as the CNCF
 * install generator, but with a platform-specific LLM prompt that asks
 * for version-specific instructions, provider-specific CLI steps,
 * and upgrade/troubleshooting paths per platform version.
 *
 * Environment variables:
 *   GITHUB_TOKEN       — GitHub API auth
 *   LLM_BASE_URL       — OpenAI-compatible LLM proxy base URL (required)
 *   LLM_API_KEY        — LLM proxy API key (required)
 *   LLM_MODEL          — model served by the proxy (default: see lib/llm-proxy-config.mjs)
 *   TARGET_PLATFORMS    — comma-separated platform names (empty = all)
 *   BATCH_INDEX / BATCH_SIZE — for parallelised workflow runs
 *   DRY_RUN            — if 'true', no files written
 *   FORCE_REGENERATE   — if 'true', overwrite existing missions
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync } from 'fs'
import { join, dirname, basename, resolve } from 'path'
import { fileURLToPath } from 'url'
import { K8S_PLATFORMS, getPlatformByName } from './catalogs/k8s-platforms.mjs'
import { OTHER_PROJECTS } from './catalogs/other-projects.mjs'
import { validateMissionExport, scanForSensitiveData, scanForMaliciousContent } from './scanner.mjs'
import { scoreMission } from './quality-scorer.mjs'
import { genQualityThreshold } from './lib/quality-thresholds.mjs'
import { sanitizeInfraDetails } from './lib/text-utils.mjs'
// Mission-tree sanitizer previously inlined inside `main()` — extracted to
// `lib/mission-sanitizer.mjs` (kubestellar/console-kb#3641) so the policy
// lives next to the generate-cncf-install-missions.mjs sibling policy and
// both are pinned by scripts/__tests__/sanitize-mission-text-drift.test.mjs.
import { sanitizePlatformMission } from './lib/mission-sanitizer.mjs'
import { gatherPlatformContext, checkHelmRepoUrl, sleep } from './platform/github-context.mjs'
import { isSafeFetchUrl, safeFetch } from './lib/url-fetch-guard.mjs'
import { synthesizePlatformMission } from './platform/synthesize.mjs'
import { getGithubToken, requireLlmProxyConfig, LLM_TIMEOUT_MS } from './lib/platform-llm-config.mjs'
import { slugify, assertSafeSlug, assertSafePath, serializeSanitizedMissionForFile, buildMissionSkeleton, isMissionStale as sharedIsMissionStale } from './lib/mission-file.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

// ─── Config ──────────────────────────────────────────────────────────
// GITHUB_TOKEN / LLM_TIMEOUT_MS are owned by ./lib/platform-llm-config.mjs
// (console-kb#3544); the LLM proxy endpoint/key/model are owned by
// ./lib/llm-proxy-config.mjs (console-kb#3702) and validated at the top of
// main(). They are re-exported below for callers/tests that still import
// them from here; the extracted ./platform/*.mjs modules import the lib directly.
export const GITHUB_TOKEN = getGithubToken()
export { LLM_TIMEOUT_MS }
const TARGET_PLATFORMS = process.env.TARGET_PLATFORMS
  ? process.env.TARGET_PLATFORMS.split(',').map(s => s.trim()).filter(Boolean)
  : null
// Batch-env parsing (BATCH_INDEX/BATCH_SIZE/DRY_RUN) is deliberately
// inline in runGeneration() on the injected `env` object rather than
// imported from scripts/lib/batch-env.mjs: the read-once module
// constants are incompatible with the env-injection seam the in-process
// tests drive, and the two shapes also differ for an empty-string
// BATCH_INDEX (NaN vs null/unbatched — pinned by the runGeneration
// suite's empty-string arm). Importing both parsers in one file left the
// module constants dead (issue #4420); keep this file single-sourced.
import { createLogger } from './lib/logger.mjs'
import {
  buildPlatformGenerationSummaryRecord,
  appendGenerationSummaryTable,
  PLATFORM_GENERATION_SUMMARY_ROWS,
} from './lib/generation-run-summary.mjs'
const log = createLogger('generate-platform-missions')
const FORCE_REGENERATE = process.env.FORCE_REGENERATE === 'true'
const QUALITY_THRESHOLD = genQualityThreshold(60)
const DRAFT_THRESHOLD = parseInt(process.env.DRAFT_THRESHOLD || '40', 10)
const SOLUTIONS_DIR = join(process.cwd(), 'fixes', 'platform-install')

/** Missions older than this are considered stale and will be regenerated */
const STALENESS_THRESHOLD_DAYS = parseInt(process.env.STALENESS_DAYS || '14', 10)

// GitHub context fetching (fetchRepoMeta, fetchReadme, helm/kustomize fetchers,
// checkHelmRepoUrl, gatherPlatformContext — all on the shared client in
// ./lib/cncf-github-client.mjs, console-kb#3551) and LLM prompt building +
// synthesis (buildPlatformPrompt, synthesizePlatformMission) are extracted to
// ./platform/github-context.mjs and ./platform/synthesize.mjs respectively
// (console-kb#3163) — imported at the top of this file and re-exported below
// for callers/tests that still import them from here.

// ─── Quality Gate ─────────────────────────────────────────────────────

const INSTALL_CMD_RE = /helm install|helm upgrade|kubectl apply|kubectl create|docker run|operator-sdk|kustomize build|kubectl kustomize/i
const VERIFY_CMD_RE = /kubectl get|kubectl describe|kubectl logs|curl.*health|curl.*ready|kubectl port-forward|kubectl rollout status/i

export function applyQualityGate(mission) {
  const issues = []
  const steps = mission.mission?.steps || []

  // Must have at least 3 steps
  if (steps.length < 3) issues.push(`Only ${steps.length} steps (min 3)`)

  // Must have install command
  const hasInstallCmd = steps.some(s =>
    INSTALL_CMD_RE.test(s.description || '') || INSTALL_CMD_RE.test(s.title || '')
  )
  if (!hasInstallCmd) issues.push('No install command found (helm/kubectl/docker)')

  // Must have verification step
  const hasVerify = steps.some(s =>
    VERIFY_CMD_RE.test(s.description || '') || VERIFY_CMD_RE.test(s.title || '')
  )
  if (!hasVerify) issues.push('No verification step found')

  // Resolution summary required
  if (!mission.mission?.resolution?.summary) issues.push('No resolution summary')

  // Security scan
  const sensitiveFindings = scanForSensitiveData(mission)
  if (sensitiveFindings.findings.length > 0) {
    issues.push(`Sensitive data detected: ${sensitiveFindings.findings.map(f => f.type).join(', ')}`)
  }

  const maliciousFindings = scanForMaliciousContent(mission)
  if (maliciousFindings.findings.length > 0) {
    issues.push(`Malicious content detected: ${maliciousFindings.findings.map(f => f.type).join(', ')}`)
  }

  const { score } = scoreMission(mission)
  const pass = issues.length === 0 && score >= QUALITY_THRESHOLD
  const verdict = !pass
    ? (score >= DRAFT_THRESHOLD ? 'draft' : 'rejected')
    : 'pass'

  return { pass, score, verdict, issues }
}

// ─── Path helpers ─────────────────────────────────────────────────────
// slugify / assertSafeSlug / assertSafePath / serializeSanitizedMissionForFile
// are shared with generate-cncf-install-missions.mjs via ./lib/mission-file.mjs
// (kubestellar/console-kb#3134, #3333).

// ─── Helm validation ─────────────────────────────────────────────────

const HELM_VALIDATE_TIMEOUT_MS = 10000

export async function checkVersionFreshness(helmRepoUrl, chartName, version) {
  try {
    // helmRepoUrl is LLM-synthesized from untrusted scraped content (SSRF
    // guard — CWE-918; see lib/url-fetch-guard.mjs).
    const url = `${helmRepoUrl}/index.yaml`
    if (!(await isSafeFetchUrl(url))) return true
    // safeFetch (not plain fetch): pins the DNS resolution used for
    // validation to the one used for the connection, closing the
    // TOCTOU/DNS-rebinding gap a separate isSafeFetchUrl pre-check cannot.
    const res = await safeFetch(url, { timeoutMs: HELM_VALIDATE_TIMEOUT_MS })
    if (!res.ok) return true
    const text = await res.text()
    // Escape ALL regex metacharacters in the HTTP-derived version string before
    // interpolating into a RegExp (js/incomplete-sanitization — CWE-116/20).
    const escapeRegExpChars = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const versionRe = new RegExp(`version:\\s+${escapeRegExpChars(version)}`, 'm')
    return versionRe.test(text)
  } catch {
    return true
  }
}

// ─── Staleness check ─────────────────────────────────────────────────

// Delegates to the shared implementation in lib/mission-file.mjs
// (console-kb#3802, mirrors the slugify/assertSafePath/... extraction at
// #3134, #3333). STALENESS_THRESHOLD_DAYS (STALENESS_DAYS env var)
// threshold preserved exactly.
export function isMissionStale(filePath) {
  return sharedIsMissionStale(filePath, { forceRegenerate: FORCE_REGENERATE, thresholdDays: STALENESS_THRESHOLD_DAYS })
}

// ─── Report ───────────────────────────────────────────────────────────

function formatReport(results) {
  const lines = ['# Platform Mission Generation Report', `Generated: ${new Date().toISOString()}`, '']
  const published = results.filter(r => r.verdict === 'pass')
  const drafted = results.filter(r => r.verdict === 'draft')
  const rejected = results.filter(r => r.verdict === 'rejected')
  const skipped = results.filter(r => r.verdict === 'skipped')
  const failed = results.filter(r => r.verdict === 'failed')

  lines.push(`## Summary`)
  lines.push(`- Published: ${published.length}`)
  lines.push(`- Drafted: ${drafted.length}`)
  lines.push(`- Rejected: ${rejected.length}`)
  lines.push(`- Skipped: ${skipped.length}`)
  lines.push(`- Failed: ${failed.length}`)
  lines.push('')

  if (published.length > 0) {
    lines.push('## Published')
    for (const r of published) lines.push(`- **${r.platform}** (score: ${r.score})`)
    lines.push('')
  }

  if (drafted.length > 0) {
    lines.push('## Drafted (needs review)')
    for (const r of drafted) {
      lines.push(`- **${r.platform}** (score: ${r.score})`)
      if (r.issues?.length) lines.push(`  Issues: ${r.issues.join('; ')}`)
    }
    lines.push('')
  }

  if (rejected.length > 0) {
    lines.push('## Rejected')
    for (const r of rejected) {
      lines.push(`- **${r.platform}** (score: ${r.score})`)
      if (r.issues?.length) lines.push(`  Issues: ${r.issues.join('; ')}`)
    }
    lines.push('')
  }

  if (failed.length > 0) {
    lines.push('## Failed')
    for (const r of failed) {
      lines.push(`- **${r.platform}** (score: ${r.score})`)
      if (r.issues?.length) lines.push(`  Issues: ${r.issues.join('; ')}`)
    }
    lines.push('')
  }

  return lines.join('\n')
}

/**
 * Derives the on-disk mission filename for a platform from its slug and
 * quality-gate verdict, refusing anything the allowlist regex doesn't
 * recognize (CWE-73: untrusted/HTTP-derived verdict values must not be
 * able to influence the filename beyond the known `.draft` infix).
 *
 * Extracted out of `main()`'s per-platform loop (previously inline and
 * unreachable from vitest, kubestellar/console-kb#3182) so the guard can
 * be exercised directly instead of only through the full generation run.
 * `basename()` strips any residual path separators as a final safeguard
 * before the regex check.
 */
export function buildPlatformMissionFilename(platformSlug, verdict) {
  const VERDICT_SUFFIX_MAP = Object.freeze({ draft: '.draft', pass: '', review: '' })
  const verdictSuffix = Object.prototype.hasOwnProperty.call(VERDICT_SUFFIX_MAP, verdict)
    ? VERDICT_SUFFIX_MAP[verdict]
    : ''
  const finalFilename = basename(`platform-${platformSlug}${verdictSuffix}.json`)
  if (!/^platform-[a-z0-9-]+(?:\.draft)?\.json$/.test(finalFilename)) {
    throw new Error(`Unexpected output filename derived from HTTP-sourced verdict: ${finalFilename}`)
  }
  return finalFilename
}

// ─── Main ─────────────────────────────────────────────────────────────

/**
 * The full generation run, extracted from main() as an injectable seam
 * following the runCli/runGeneration convention of the sibling scripts
 * (issue #3398 and its landed precedents: fuzz-mission-scanner #3399,
 * fuzz-json-fixtures #3400, render-step-summary #3401,
 * render-ci-step-summary #3402, mission-content-validation #3406,
 * mission-freshness-audit / check-exec-sites-ledger via #4029,
 * generate-cncf-missions via #4040, and generate-cncf-install-missions
 * via #4058). v8 coverage does not attribute subprocess execution back
 * to the parent, so the orchestration loop this weekly workflow drives
 * (.github/workflows/platform-install-gen.yml) could not be measured by
 * the vitest suite until it was importable and injectable.
 *
 * Every side effect main() reaches for is injectable so in-process
 * tests drive the whole loop deterministically without the network,
 * the LLM proxy, or the repo checkout: env (TARGET_PLATFORMS /
 * BATCH_INDEX / BATCH_SIZE / DRY_RUN), the platform catalog, the
 * solutions directory root (cwd), the GitHub context gatherer, the LLM
 * synthesis, the Helm-URL check, the staleness probe, the sleep between
 * platforms, the mission/report writes, the logger, and the
 * step-summary table append. Behavior of the real CLI entry is
 * unchanged — runGeneration() always returns 0 on a completed run
 * (failures are per-platform verdicts, and a fatal error rejects the
 * promise exactly as before) and main() maps that to process.exitCode.
 *
 * Named `logger` (not `log`) so the registry-drift scanner's static
 * regex in render-ci-step-summary-registry-drift.test.mjs keeps finding
 * the platform-install-generation-summary emission below — same
 * convention as the sibling generators' runGeneration.
 */
export async function runGeneration({
  env = process.env,
  logger = log,
  platforms = null,
  cwd = process.cwd(),
  mkdirImpl = mkdirSync,
  writeFile = writeFileSync,
  existsImpl = existsSync,
  gatherContext = gatherPlatformContext,
  synthesize = synthesizePlatformMission,
  checkHelmUrl = checkHelmRepoUrl,
  isStale = isMissionStale,
  sleepImpl = sleep,
  appendTable = appendGenerationSummaryTable,
} = {}) {
  console.log('=== Platform Mission Generator ===')
  // Fail loudly (structured log + exit 1) when the LLM proxy env is unset,
  // instead of running every platform into a null result (console-kb#3702).
  const llmConfig = requireLlmProxyConfig(logger)
  console.log(`LLM proxy model: ${llmConfig.model}`)

  const targetPlatforms = env.TARGET_PLATFORMS
    ? env.TARGET_PLATFORMS.split(',').map(s => s.trim()).filter(Boolean)
    : null
  const batchIndex = env.BATCH_INDEX != null && env.BATCH_INDEX !== '' ? parseInt(env.BATCH_INDEX, 10) : null
  const batchSize = parseInt(env.BATCH_SIZE || '20', 10)
  const dryRun = env.DRY_RUN === 'true'

  const solutionsDir = join(cwd, 'fixes', 'platform-install')
  mkdirImpl(solutionsDir, { recursive: true })

  // Collect platforms
  let platformList = platforms ?? [...K8S_PLATFORMS, ...OTHER_PROJECTS]
  if (targetPlatforms?.length) {
    platformList = platformList.filter(p =>
      targetPlatforms.some(t => p.name.toLowerCase().includes(t.toLowerCase()))
    )
    console.log(`Filtered to ${platformList.length} platforms matching: ${targetPlatforms.join(', ')}`)
  }

  // Batch slicing
  if (batchIndex != null) {
    const start = batchIndex * batchSize
    const end = start + batchSize
    console.log(`Batch ${batchIndex}: platforms ${start}–${Math.min(end, platformList.length) - 1} of ${platformList.length}`)
    platformList = platformList.slice(start, end)
  }

  console.log(`Processing ${platformList.length} platforms\n`)

  const results = []

  for (const platform of platformList) {
    const slug = slugify(platform.name)
    assertSafeSlug(slug, 'platform.name')
    const outFilename = basename(`platform-${slug}.json`)
    if (!/^platform-[a-z0-9-]+\.json$/.test(outFilename)) {
      throw new Error(`Unexpected output filename: ${outFilename}`)
    }
    const outPath = join(solutionsDir, outFilename)

    // Check if exists and is fresh
    if (existsImpl(outPath) && !isStale(outPath)) {
      console.log(`  Skipping ${platform.name} — mission exists and is fresh`)
      results.push({ platform: platform.name, verdict: 'skipped', score: 0, issues: [] })
      continue
    }

    console.log(`Processing: ${platform.name}`)

    // Gather context from GitHub
    const context = await gatherContext(platform)

    // Synthesize mission via LLM
    let llmResult = await synthesize(platform, context)
    if (!llmResult) {
      console.log(`  LLM returned null — skipping`)
      results.push({ platform: platform.name, verdict: 'failed', score: 0, issues: ['LLM returned null'] })
      continue
    }

    // Build mission object
    const mission = buildMissionSkeleton({
      name: `platform-${slug}`,
      missionClass: llmResult.missionClass || 'installer',
      author: 'KubeStellar Bot',
      authorGithub: 'kubestellar',
      title: llmResult.mission?.title || `${platform.name}: Install Guide`,
      description: llmResult.mission?.description || '',
      type: llmResult.mission?.type || 'configuration',
      steps: (llmResult.mission?.steps || []).map(s => ({
        title: String(s.title || '').slice(0, 200),
        description: String(s.description || '').slice(0, 5000),
      })),
      resolutionSummary: String(llmResult.mission?.resolution?.summary || '').slice(0, 1000),
      codeSnippets: (llmResult.mission?.resolution?.codeSnippets || []).slice(0, 10).map(c => String(c).slice(0, 2000)),
      category: platform.category || 'platform',
      installMethods: platform.installMethods || ['kubectl'],
      cncfProjects: platform.cncfProjects || [],
      tools: platform.prerequisites?.tools || ['kubectl'],
      permissions: ['cluster-admin'],
    })

    // 1. Sanitize any real infra details that crept in via context
    const stepsText = JSON.stringify(mission.mission.steps)
    if (/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(stepsText)) {
      mission.mission.steps = JSON.parse(sanitizeInfraDetails(stepsText))
    }

    // 2. Validate Helm repo URL if install method is helm
    if (llmResult.installMethods?.includes('helm') && llmResult.helmRepoUrl) {
      const isValidHelmRepo = await checkHelmUrl(llmResult.helmRepoUrl)
      if (!isValidHelmRepo) {
        console.log(`  Helm repo URL ${llmResult.helmRepoUrl} unreachable — flagging for review`)
        const HELM_URL_PENALTY = 30
        mission.metadata.qualityScore = Math.max(0, (mission.metadata.qualityScore || 100) - HELM_URL_PENALTY)
      }
    }

    // 3. Apply quality gate
    const gateResult = applyQualityGate(mission)
    mission.metadata.qualityScore = gateResult.score

    console.log(`  Score: ${gateResult.score} → ${gateResult.verdict}`)
    if (gateResult.issues.length > 0) {
      console.log(`  Issues: ${gateResult.issues.join('; ')}`)
    }

    results.push({
      platform: platform.name,
      verdict: gateResult.verdict,
      score: gateResult.score,
      issues: gateResult.issues,
    })

    if (!gateResult.pass) continue

    // 4. Sanitize the mission text after LLM synthesis.
    // Policy + walker extracted to lib/mission-sanitizer.mjs
    // (CWE-80/79/434, fixes #2896; kubestellar/console-kb#3641).
    mission.mission = sanitizePlatformMission(mission.mission)

    // 5. Write mission file
    const platformSlug = slugify(platform.name)
    assertSafeSlug(platformSlug, 'platform.name')
    // Sanitize HTTP-derived verdict before using it to construct the file path (CWE-73).
    // See buildPlatformMissionFilename() for the allowlist/regex guard.
    const finalFilename = buildPlatformMissionFilename(platformSlug, gateResult.verdict)
    const finalPath = join(solutionsDir, finalFilename)

    // Path traversal guard (CWE-22)
    const resolvedPath = resolve(finalPath)
    const resolvedSolutionsDir = resolve(solutionsDir)
    assertSafePath(resolvedPath, resolvedSolutionsDir)
    const missionJson = serializeSanitizedMissionForFile(mission)

    if (!dryRun) {
      // mission.mission is sanitized by sanitizePlatformMission() above;
      // path validated via basename allowlist and assertSafePath(); serializeSanitizedMissionForFile()
      // applies a final integrity check before the bytes reach disk (fixes #2909).
      writeFile(resolvedPath, missionJson) // codeql[js/http-to-file-access]
      console.log(`  Wrote: ${finalPath}`)
    } else {
      console.log(`  [DRY RUN] Would write: ${finalPath}`)
    }

    // Rate-limit between platforms
    await sleepImpl(2000)
  }

  // Write report
  const report = formatReport(results)
  const reportPath = join(cwd, `platform-report-${batchIndex ?? 'all'}.md`)
  if (!dryRun) {
    writeFile(reportPath, report)
    console.log(`\nReport: ${reportPath}`)
  }

  // Summary
  const published = results.filter(r => r.verdict === 'pass').length
  const drafted = results.filter(r => r.verdict === 'draft').length
  const rejected = results.filter(r => r.verdict === 'rejected').length
  const skipped = results.filter(r => r.verdict === 'skipped').length
  const failed = results.filter(r => r.verdict === 'failed').length
  console.log(`\n=== Summary ===`)
  console.log(`Published: ${published} | Drafted: ${drafted} | Rejected: ${rejected} | Skipped: ${skipped} | Failed: ${failed}`)

  // Structured record + step-summary table on every path, so a weekly
  // run's counts are visible in the job summary and parseable from the
  // log without reading the free-text report (same convention as
  // generate-cncf-missions.mjs / build-index.mjs; record builder and
  // table rows live in lib/generation-run-summary.mjs). The event name
  // stays a literal so the registry-drift guard's static scan
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding it.
  const summaryRecord = buildPlatformGenerationSummaryRecord(results, batchIndex)
  logger.summary('platform-install-generation-summary', summaryRecord)
  appendTable({
    title: '🌱 Platform Install Generation Summary',
    rows: PLATFORM_GENERATION_SUMMARY_ROWS,
    record: summaryRecord,
  })
  return 0
}

async function main() {
  process.exitCode = await runGeneration()
}

// Only run main when executed directly (endsWith shape, same as
// generate-cncf-missions.mjs; keeps this entry guard textually distinct
// from the install sibling's so the jscpd ratchet stays at baseline).
if (process.argv[1]?.endsWith('generate-platform-missions.mjs')) {
  main().catch(err => {
    log.error(`Unhandled error in main: ${err.message}`)
    process.exit(1)
  })
}

// Re-export helpers extracted to ./platform/*.mjs (console-kb#3163) so
// existing imports of them from this file keep working unchanged.
export { gatherPlatformContext, checkHelmRepoUrl, sleep } from './platform/github-context.mjs'
export { buildPlatformPrompt, PLATFORM_SYSTEM_PROMPT } from './platform/synthesize.mjs'
// slugify / assertSafeSlug / assertSafePath / serializeSanitizedMissionForFile
// live in ./lib/mission-file.mjs (shared with generate-cncf-install-missions.mjs,
// kubestellar/console-kb#3134, #3333); re-exported here for existing callers.
export { slugify, assertSafeSlug, assertSafePath, serializeSanitizedMissionForFile, formatReport }
// Summary-record builder for this generator's runs, re-exported from
// lib/generation-run-summary.mjs so tests import it from the script the
// CI workflow invokes (same re-export convention as the lines above).
export { buildPlatformGenerationSummaryRecord }

#!/usr/bin/env node
/**
 * Generates 1 canonical install + configure mission per CNCF project.
 * Crawls 6 knowledge sources (docs, README, Helm, containers, configs, manifests),
 * synthesizes via LLM, and applies a 7-gate quality gate.
 *
 * Environment variables:
 *   GITHUB_TOKEN       — GitHub API auth
 *   LLM_BASE_URL       — OpenAI-compatible LLM proxy base URL (required)
 *   LLM_API_KEY        — LLM proxy API key (required)
 *   LLM_MODEL          — model served by the proxy (default: see lib/llm-proxy-config.mjs)
 *   TARGET_PROJECTS    — comma-separated project names (empty = all)
 *   BATCH_INDEX        — batch index for parallelism
 *   BATCH_SIZE         — projects per batch (default 20)
 *   DRY_RUN            — if 'true', no files written
 *   GEN_QUALITY_THRESHOLD — minimum score (default 60; falls back to legacy QUALITY_THRESHOLD)
 *   FORCE_REGENERATE   — if 'true', overwrite existing missions
 */
import { writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync } from 'fs'
import { join, dirname, basename, resolve } from 'path'
import { fileURLToPath } from 'url'
import { parse as parseYaml } from 'yaml'
import { CNCF_PROJECTS } from './catalogs/cncf-projects.mjs'
import { validateMissionExport, scanForSensitiveData, scanForMaliciousContent } from './scanner.mjs'
import { scoreMission } from './quality-scorer.mjs'
import { genQualityThreshold } from './lib/quality-thresholds.mjs'
// LLM endpoint / key / model come from the env-configured proxy
// (LLM_BASE_URL / LLM_API_KEY / LLM_MODEL), owned and validated by
// lib/llm-proxy-config.mjs (console-kb#3702).
import { getLlmProxyConfig, getLlmModel, requireLlmProxyConfig, LlmConfigError, LlmResponseError } from './lib/llm-proxy-config.mjs'
import { slugify, assertSafeSlug, assertSafePath, serializeSanitizedMissionForFile, buildMissionSkeleton, isMissionStale as sharedIsMissionStale } from './lib/mission-file.mjs'
import { checkHelmRepoUrl } from './lib/helm-sources.mjs'
// Mission-tree sanitizer previously inlined inside `main()` — extracted to
// `lib/mission-sanitizer.mjs` (kubestellar/console-kb#3641) so the policy
// lives next to the generate-platform-missions.mjs sibling policy and both
// are pinned by scripts/__tests__/sanitize-mission-text-drift.test.mjs.
import { sanitizeInstallMission, replaceUntilStable } from './lib/mission-sanitizer.mjs'
// GitHub REST primitives (rate-limit tracking, 30s timeout, 5xx/network
// backoff) are shared with generate-cncf-missions.mjs via the lib; the
// Response-returning variant is used here because the knowledge-source
// fetchers below inspect `res.ok` themselves (kubestellar/console-kb#3536).
import { sleep, githubApiResponse as githubApi } from './lib/cncf-github-client.mjs'
// Shared defensive request/retry/Content-Type/size-ceiling handling: canonical
// copy lives in lib/llm-json-request.mjs (console-kb architecture finding).
import { requestLlmChatJson } from './lib/llm-json-request.mjs'
// README/repo-meta fetchers are shared with platform/github-context.mjs
// (kubestellar/console-kb#3575).
import { fetchReadme, fetchRepoMeta } from './lib/repo-context.mjs'
// Install-asset fetchers (GitHub + ArtifactHub) extracted to a dedicated
// module following the scripts/scanner.mjs → scripts/scanner/ pattern
// (kubestellar/console-kb#3623, mirrors #3195).
import {
  fetchRawFile,
  fetchLatestRelease,
  fetchHelmCharts,
  fetchKustomizeManifests,
  fetchDockerImages,
  fetchOperatorManifests,
  fetchArtifactHubChart,
  fetchArtifactHubIndexForRepo,
  gatherProjectContext,
} from './install-gen/github-install-fetchers.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))

// ─── Config ──────────────────────────────────────────────────────────
const GITHUB_TOKEN = process.env.GITHUB_TOKEN
import { createLogger } from './lib/logger.mjs'
import {
  buildInstallGenerationSummaryRecord,
  appendGenerationSummaryTable,
  INSTALL_GENERATION_SUMMARY_ROWS,
} from './lib/generation-run-summary.mjs'
const log = createLogger('generate-cncf-install-missions')
const FORCE_REGENERATE = process.env.FORCE_REGENERATE === 'true'
const QUALITY_THRESHOLD = genQualityThreshold(60)
const DRAFT_THRESHOLD = parseInt(process.env.DRAFT_THRESHOLD || '40', 10)

const LLM_TIMEOUT_MS = parseInt(process.env.LLM_TIMEOUT_MS || '60000', 10)

function loadInstallSourcesConfig(readFileImpl = readFileSync) {
  const configPath = join(__dirname, 'install-sources.yaml')
  if (!existsSync(configPath)) {
    log.warn('Warning: install-sources.yaml not found, using defaults')
    return { sources: {}, quality: { minScore: 60, draftMinScore: 40 }, author: { name: 'KubeStellar Bot', github: 'kubestellar' } }
  }
  return parseYaml(readFileImpl(configPath, 'utf-8'))
}

// ─── GitHub + ArtifactHub install-asset fetchers ─────────────────────
// Implementations live in ./install-gen/github-install-fetchers.mjs
// (kubestellar/console-kb#3623). The symbols are re-exported at the bottom
// of this file so existing tests and callers keep importing them from here.

// checkHelmRepoUrl is shared with generate-platform-missions.mjs via
// ./lib/helm-sources.mjs (kubestellar/console-kb#3134, #3333).

// ─── Prompt builder ──────────────────────────────────────────────────

const INSTALL_SYSTEM_PROMPT = `You are an expert Kubernetes DevOps engineer. Your task is to generate a complete, accurate, and practical install mission for a CNCF project.

Rules:
- Generate REAL install steps with actual CLI commands, not placeholders
- Include verification steps using kubectl get/describe/logs
- Steps must be actionable — no "see documentation" or vague instructions
- For Helm: include helm repo add, update, install commands with specific versions
- For kubectl: include apply commands with specific manifest URLs
- Use the latest stable version from the context provided
- Each step description MUST contain the actual command in a markdown code block
- Return ONLY valid JSON, no markdown fences

IMPORTANT: If the project is not a CNCF project or cannot be meaningfully installed on Kubernetes, return {"skip": true}.`

function buildInstallPrompt(project, context) {
  const sections = []

  sections.push(`## CNCF Project: ${project.name}`)
  sections.push(`Maturity: ${project.maturity || 'sandbox'}`)
  sections.push(`Description: ${project.description || ''}`)

  if (context.repoMeta) {
    sections.push(`\nRepository: ${context.repoMeta.full_name}`)
    sections.push(`Stars: ${context.repoMeta.stargazers_count} | Language: ${context.repoMeta.language}`)
  }

  if (context.latestRelease) {
    sections.push(`Latest Release: ${context.latestRelease.tag_name} (${context.latestRelease.published_at?.slice(0, 10) || 'unknown'})`)
  }

  if (context.readme) {
    sections.push(`\n## README (excerpt)\n${context.readme.slice(0, 4000)}`)
  }

  if (context.helmCharts?.length > 0) {
    const chart = context.helmCharts[0]
    sections.push(`\n## Helm Chart.yaml\n\`\`\`yaml\n${chart.chartYaml}\n\`\`\``)
    if (chart.valuesYaml) {
      sections.push(`\n## Helm values.yaml (excerpt)\n\`\`\`yaml\n${chart.valuesYaml.slice(0, 2000)}\n\`\`\``)
    }
  }

  if (context.kustomize) {
    sections.push(`\n## kustomization.yaml\n\`\`\`yaml\n${context.kustomize.kustomization}\n\`\`\``)
  }

  if (context.operatorManifests) {
    sections.push(`\n## Operator Manifest (excerpt)\n\`\`\`yaml\n${context.operatorManifests.slice(0, 2000)}\n\`\`\``)
  }

  const slug = slugify(project.name)
  const installMethods = project.installMethods || ['kubectl']

  sections.push(`\n## Required JSON Schema\n\`\`\`json\n${JSON.stringify({
    version: 'kc-mission-v1',
    name: `install-${slug}`,
    missionClass: 'installer',
    author: 'KubeStellar Bot',
    authorGithub: 'kubestellar',
    mission: {
      title: `${project.name}: Complete Install Guide`,
      description: `Step-by-step Kubernetes installation guide for ${project.name}.`,
      type: 'configuration',
      status: 'completed',
      steps: [
        { title: 'Step title', description: 'Step with actual commands in code blocks' },
      ],
      resolution: {
        summary: 'What was installed and how to verify.',
        codeSnippets: ['key command or YAML'],
      },
    },
    metadata: {
      category: project.category || 'cncf',
      installMethods,
      cncfProjects: [project.name.toLowerCase()],
      qualityScore: 0,
    },
    prerequisites: {
      tools: ['kubectl', ...(installMethods.includes('helm') ? ['helm'] : [])],
      permissions: ['cluster-admin'],
    },
    security: {
      rbacRequired: true,
      networkPolicies: false,
    },
  }, null, 2)}\n\`\`\``)

  return sections.join('\n')
}

// ─── LLM call ────────────────────────────────────────────────────────

// Throws LlmConfigError when the LLM proxy env is unset and LlmResponseError
// on a non-JSON response (console-kb#3702); main() aborts the run on either.
async function synthesizeInstallMission(project, context) {
  const { endpoint, apiKey, model } = getLlmProxyConfig()

  const prompt = buildInstallPrompt(project, context)

  // Request/retry/Content-Type/size-ceiling handling (CWE-434) lives in the
  // shared helper — see lib/llm-json-request.mjs for the full contract.
  const parsed = await requestLlmChatJson({
    endpoint,
    model,
    token: apiKey,
    systemPrompt: INSTALL_SYSTEM_PROMPT,
    userPrompt: prompt,
    maxTokens: 3000,
    timeoutMs: LLM_TIMEOUT_MS,
    maxResponseBytes: 1_000_000,
    log,
    sleep,
  })
  if (!parsed || parsed.skip || !parsed.steps?.length) return null
  return parsed
}

// ─── Quality Gate ────────────────────────────────────────────────────

const INSTALL_CMD_RE = /helm install|helm upgrade|kubectl apply|kubectl create|docker run|operator-sdk|kustomize build|kubectl kustomize/i
const VERIFY_CMD_RE = /kubectl get|kubectl describe|kubectl logs|curl.*health|curl.*ready|kubectl port-forward|kubectl rollout status/i

export function applyQualityGate(mission, config) {
  const gates = []
  const qualityConf = config.quality || {}
  const minScore = qualityConf.minScore || QUALITY_THRESHOLD
  const draftMin = qualityConf.draftMinScore || DRAFT_THRESHOLD

  // Gate 5+6: Security scan (run first — cheapest)
  const sensitiveFindings = scanForSensitiveData(mission)
  if (sensitiveFindings.findings.length > 0) {
    return {
      tier: 'rejected',
      score: 0,
      gates: [{ gate: 'security', pass: false, reason: `Sensitive data: ${sensitiveFindings.findings.map(f => f.type).join(', ')}` }],
    }
  }

  const maliciousFindings = scanForMaliciousContent(mission)
  if (maliciousFindings.findings.length > 0) {
    return {
      tier: 'rejected',
      score: 0,
      gates: [{ gate: 'malicious', pass: false, reason: `Malicious content: ${maliciousFindings.findings.map(f => f.type).join(', ')}` }],
    }
  }

  // Gate 1: Schema
  const validation = validateMissionExport(mission)
  gates.push({ gate: 'schema', pass: validation.valid, reason: validation.errors?.join('; ') })

  // Gate 2: Install command
  const steps = mission.mission?.steps || []
  const hasInstallCmd = steps.some(s => INSTALL_CMD_RE.test(s.description || '') || INSTALL_CMD_RE.test(s.title || ''))
  gates.push({ gate: 'install-cmd', pass: hasInstallCmd, reason: hasInstallCmd ? null : 'No install command' })

  // Gate 3: Verification
  const hasVerify = steps.some(s => VERIFY_CMD_RE.test(s.description || '') || VERIFY_CMD_RE.test(s.title || ''))
  gates.push({ gate: 'verification', pass: hasVerify, reason: hasVerify ? null : 'No verification step' })

  // Gate 4: Step count
  gates.push({ gate: 'step-count', pass: steps.length >= 3, reason: steps.length < 3 ? `Only ${steps.length} steps` : null })

  // Gate 7: Quality score
  const { score } = scoreMission(mission)
  gates.push({ gate: 'quality-score', pass: score >= minScore, reason: score < minScore ? `Score ${score} < ${minScore}` : null })

  const allPass = gates.every(g => g.pass)
  const tier = allPass ? 'published' : (score >= draftMin ? 'draft' : 'rejected')

  return { tier, score, gates }
}

// ─── Path + slug helpers ─────────────────────────────────────────────
// slugify / assertSafeSlug / assertSafePath / serializeSanitizedMissionForFile
// are shared with generate-platform-missions.mjs via ./lib/mission-file.mjs
// (kubestellar/console-kb#3134, #3333).

// ─── Helm URL validation ─────────────────────────────────────────────

async function validateAndFixHelmUrl(helmUrl, projectName) {
  const isValid = await checkHelmRepoUrl(helmUrl)
  if (isValid) return { valid: true, url: helmUrl }

  const artifactHubChart = await fetchArtifactHubChart(projectName)
  if (artifactHubChart?.repoUrl) {
    const fallbackValid = await checkHelmRepoUrl(artifactHubChart.repoUrl)
    if (fallbackValid) return { valid: true, url: artifactHubChart.repoUrl, fromArtifactHub: true }
  }
  return { valid: false }
}

// ─── Staleness check ─────────────────────────────────────────────────

// Delegates to the shared implementation in lib/mission-file.mjs
// (console-kb#3802, mirrors the slugify/assertSafePath/... extraction at
// #3134, #3333). Fixed 14-day threshold preserved exactly.
function isMissionStale(filePath) {
  return sharedIsMissionStale(filePath, { forceRegenerate: FORCE_REGENERATE, thresholdDays: 14 })
}

function formatReport(report) {
  const lines = [
    '# CNCF Install Mission Generation Report',
    `Generated: ${new Date().toISOString()}`,
    `Model: ${getLlmModel()}`,
    '',
    '## Summary',
    `- Published: ${report.published}`,
    `- Drafts: ${report.drafts}`,
    `- Rejected: ${report.rejected}`,
    `- Skipped: ${report.skipped}`,
    `- Errors: ${report.errors}`,
    `- Average Score: ${report.avgScore?.toFixed(1) ?? 'N/A'}`,
    '',
  ]

  if (report.projects?.length > 0) {
    lines.push('## Projects')
    for (const p of report.projects) {
      lines.push(`- **${p.name}** (${p.maturity}): score=${p.score}, tier=${p.tier}, methods=${p.installMethods}`)
    }
  }

  if (report.rejectedProjects?.length > 0) {
    lines.push('\n## Rejected Projects')
    for (const p of report.rejectedProjects) {
      lines.push(`- **${p.name}**: ${p.reason}`)
    }
  }

  return lines.join('\n')
}

// ─── Main ─────────────────────────────────────────────────────────────

/**
 * The full generation run, extracted from main() as an injectable seam
 * following the runCli/runGeneration convention of the sibling scripts
 * (issue #3398 and its landed precedents: fuzz-mission-scanner #3399,
 * fuzz-json-fixtures #3400, render-step-summary #3401,
 * render-ci-step-summary #3402, mission-content-validation #3406,
 * mission-freshness-audit / check-exec-sites-ledger via #4029, and
 * generate-cncf-missions via #4040). v8 coverage does not attribute
 * subprocess execution back to the parent, so the orchestration loop
 * this weekly workflow drives (.github/workflows/cncf-install-gen.yml)
 * could not be measured by the vitest suite until it was importable
 * and injectable.
 *
 * Every side effect main() reaches for is injectable so in-process
 * tests drive the whole loop deterministically without the network,
 * the LLM proxy, or the repo checkout: env (TARGET_PROJECTS /
 * BATCH_INDEX / BATCH_SIZE / DRY_RUN), the GitHub token, the
 * install-sources config, the solutions directory, the project
 * context gatherer, the LLM synthesis, the Helm-URL validation, the
 * staleness probe, the sleep between projects, the mission/report
 * writes, the logger, and the process exits. Behavior of the real
 * CLI entry is unchanged — runGeneration() returns the POSIX exit
 * code (0, or 1 on the two abort guards) and main() maps it to
 * process.exitCode.
 *
 * Named `logger` (not `log`) so the registry-drift scanner's static
 * regex in render-ci-step-summary-registry-drift.test.mjs keeps
 * finding the cncf-install-generation-summary emission below — same
 * convention as generate-cncf-missions.mjs's runGeneration.
 */
export async function runGeneration({
  env = process.env,
  githubToken = GITHUB_TOKEN,
  sourcesConfig = null,
  cwd = process.cwd(),
  logger = log,
  mkdirImpl = mkdirSync,
  writeFile = writeFileSync,
  existsImpl = existsSync,
  readConfigFile = readFileSync,
  projects = null,
  gatherContext = gatherProjectContext,
  synthesize = synthesizeInstallMission,
  validateHelmUrl = validateAndFixHelmUrl,
  isStale = isMissionStale,
  sleepImpl = sleep,
  appendTable = appendGenerationSummaryTable,
} = {}) {
  console.log('=== CNCF Install Mission Generator ===')
  if (!githubToken) {
    logger.error('GITHUB_TOKEN required')
    return 1
  }
  requireLlmProxyConfig(logger)

  const config = sourcesConfig ?? loadInstallSourcesConfig(readConfigFile)
  const solutionsDir = join(cwd, 'fixes', 'cncf-install')
  mkdirImpl(solutionsDir, { recursive: true })

  const targetProjects = env.TARGET_PROJECTS
    ? env.TARGET_PROJECTS.split(',').map(s => s.trim()).filter(Boolean)
    : null
  const batchIndex = env.BATCH_INDEX != null && env.BATCH_INDEX !== '' ? parseInt(env.BATCH_INDEX, 10) : null
  const batchSize = parseInt(env.BATCH_SIZE || '20', 10)
  const dryRun = env.DRY_RUN === 'true'

  // Collect projects
  let projectList = projects ?? [...CNCF_PROJECTS]

  if (targetProjects?.length) {
    projectList = projectList.filter(p =>
      targetProjects.some(t => p.name.toLowerCase().includes(t.toLowerCase()))
    )
    console.log(`Filtered to ${projectList.length} projects matching: ${targetProjects.join(', ')}`)
  }

  // Batch slicing
  if (batchIndex != null) {
    const start = batchIndex * batchSize
    const end = start + batchSize
    console.log(`Batch ${batchIndex}: projects ${start}–${Math.min(end, projectList.length) - 1} of ${projectList.length}`)
    projectList = projectList.slice(start, end)
  }

  console.log(`Processing ${projectList.length} projects\n`)

  const report = {
    published: 0, drafts: 0, rejected: 0, skipped: 0, errors: 0,
    scores: [], avgScore: 0,
    projects: [], rejectedProjects: [],
  }

  for (const project of projectList) {
    const slug = slugify(project.name)
    assertSafeSlug(slug, 'project.name')
    const outFilename = basename(`install-${slug}.json`)
    if (!/^install-[a-z0-9-]+\.json$/.test(outFilename)) {
      throw new Error(`Unexpected output filename: ${outFilename}`)
    }
    const outPath = join(solutionsDir, outFilename)
    const draftFilename = basename(`install-${slug}.draft.json`)
    if (!/^install-[a-z0-9-]+\.draft\.json$/.test(draftFilename)) {
      throw new Error(`Unexpected draft filename: ${draftFilename}`)
    }
    const draftPath = join(solutionsDir, draftFilename)

    // Check if exists and is fresh
    if ((existsImpl(outPath) || existsImpl(draftPath)) && !isStale(existsImpl(outPath) ? outPath : draftPath)) {
      console.log(`  Skipping ${project.name} — mission exists and is fresh`)
      report.skipped++
      report.projects.push({ name: project.name, maturity: project.maturity, score: 0, tier: 'skipped', installMethods: 'N/A' })
      continue
    }

    console.log(`Processing: ${project.name} (${project.maturity})`)

    // Gather context from GitHub
    let context = {}
    try {
      context = await gatherContext(project)
    } catch (err) {
      logger.warn(`  Context gathering failed: ${err.message}`)
    }

    // Synthesize mission via LLM
    let llmResult
    try {
      llmResult = await synthesize(project, context)
    } catch (err) {
      // Proxy misconfiguration / non-JSON responses are fleet-wide: abort the run.
      if (err instanceof LlmConfigError || err instanceof LlmResponseError) throw err
      logger.error(`  LLM synthesis failed: ${err.message}`)
      report.errors++
      report.projects.push({ name: project.name, maturity: project.maturity, score: 0, tier: 'error', installMethods: 'N/A' })
      continue
    }

    if (!llmResult) {
      console.log(`  LLM returned null — skipping`)
      report.skipped++
      report.projects.push({ name: project.name, maturity: project.maturity, score: 0, tier: 'skipped', installMethods: 'N/A' })
      continue
    }

    // Build mission
    const authorConf = config.author || {}
    const mission = buildMissionSkeleton({
      name: `install-${slug}`,
      missionClass: 'installer',
      author: authorConf.name || 'KubeStellar Bot',
      authorGithub: authorConf.github || 'kubestellar',
      title: String(llmResult.mission?.title || `${project.name}: Install Guide`).slice(0, 200),
      description: String(llmResult.mission?.description || '').slice(0, 500),
      type: 'configuration',
      steps: (llmResult.mission?.steps || []).map(s => ({
        title: String(s.title || '').slice(0, 200),
        description: String(s.description || '').slice(0, 5000),
      })),
      resolutionSummary: String(llmResult.mission?.resolution?.summary || '').slice(0, 1000),
      codeSnippets: (llmResult.mission?.resolution?.codeSnippets || []).slice(0, 10).map(c => String(c).slice(0, 2000)),
      category: project.category || 'cncf',
      installMethods: project.installMethods || ['kubectl'],
      cncfProjects: [project.name.toLowerCase()],
      tools: ['kubectl', ...((project.installMethods || []).includes('helm') ? ['helm'] : [])],
      permissions: ['cluster-admin'],
    })

    // Validate Helm repo URL
    if (llmResult.installMethods?.includes('helm') && llmResult.helmRepoUrl) {
      const helmUrl = String(llmResult.helmRepoUrl).trim()
      const helmValidation = await validateHelmUrl(helmUrl, project.name)

      if (!helmValidation.valid) {
        console.log(`  ❌ Rejected: LLM generated invalid Helm repo URL and no Artifact Hub fallback`)
        report.rejected++
        report.rejectedProjects.push({ name: project.name, reason: `Invalid Helm repo URL: ${helmUrl}` })
        report.projects.push({ name: project.name, maturity: project.maturity, score: 0, tier: 'rejected', installMethods: 'N/A' })
        continue
      }

      if (helmValidation.fromArtifactHub) {
        console.log(`  🔧 Fixing: replacing with Artifact Hub URL: ${helmValidation.url}`)
        const badUrl = helmUrl
        const goodUrl = helmValidation.url
        for (const step of mission.mission.steps) {
          step.description = step.description.replace(badUrl, goodUrl)
        }
        for (const step of (mission.mission.uninstall || [])) {
          step.description = step.description.replace(badUrl, goodUrl)
        }
        for (const step of (mission.mission.upgrade || [])) {
          step.description = step.description.replace(badUrl, goodUrl)
        }
        if (mission.mission.resolution?.codeSnippets) {
          mission.mission.resolution.codeSnippets = mission.mission.resolution.codeSnippets.map(s => s.replace(badUrl, goodUrl))
        }
      } else {
        console.log(`  ✅ Helm repo URL validated: ${helmUrl}`)
      }
    }

    // Apply quality gate
    const gateResult = applyQualityGate(mission, config)
    mission.metadata.qualityScore = gateResult.score

    const failedGates = gateResult.gates.filter(g => !g.pass).map(g => `${g.gate}: ${g.reason || 'failed'}`).join(', ')
    console.log(`  Score: ${gateResult.score} → ${gateResult.tier}${failedGates ? ` (${failedGates})` : ''}`)

    if (gateResult.tier === 'rejected') {
      console.log(`  ❌ Rejected: ${failedGates}`)
      report.rejected++
      report.rejectedProjects.push({ name: project.name, reason: failedGates })
      report.projects.push({ name: project.name, maturity: project.maturity, score: gateResult.score, tier: 'rejected', installMethods: 'N/A' })
      continue
    }

    report.scores.push(gateResult.score)
    const methods = (mission.metadata.installMethods || []).join(', ')

    // Sanitize mission text after LLM synthesis.
    // Policy + walker extracted to lib/mission-sanitizer.mjs (CWE-80/79/116,
    // kubestellar/console-kb#3641).
    mission.mission = sanitizeInstallMission(mission.mission)

    if (dryRun) {
      console.log(`  [DRY RUN] Would write: ${gateResult.tier === 'draft' ? draftPath : outPath}`)
    } else {
      // Sanitize HTTP-derived tier before using it to select the output path (CWE-73).
      // Both draftPath and outPath are computed from the validated local slug; we apply
      // path.basename() to isolate the filename component and validate it against an
      // allowlist pattern to break the taint from HTTP-sourced tier data.
      const candidatePath = gateResult.tier === 'draft' ? draftPath : outPath
      const safeBasename = basename(candidatePath)
      if (!/^install-[a-z0-9-]+(?:\.draft)?\.json$/.test(safeBasename)) {
        throw new Error(`Unexpected output filename derived from HTTP-sourced tier: ${safeBasename}`)
      }
      const targetPath = join(solutionsDir, safeBasename)

      // Path traversal guard (CWE-22)
      const resolvedPath = resolve(targetPath)
      const resolvedSolutionsDir = resolve(solutionsDir)
      assertSafePath(resolvedPath, resolvedSolutionsDir)
      const missionJson = serializeSanitizedMissionForFile(mission)
      
      // mission.mission is sanitized by sanitizeInstallMission() above;
      // path validated via basename allowlist and assertSafePath(); serializeSanitizedMissionForFile()
      // applies a final integrity check before the bytes reach disk (fixes #2909).
      writeFile(resolvedPath, missionJson) // codeql[js/http-to-file-access]
      console.log(`  ✅ Written: ${safeBasename} (${methods})`)
    }

    if (gateResult.tier === 'draft') report.drafts++
    else report.published++

    report.projects.push({ name: project.name, maturity: project.maturity, score: gateResult.score, tier: gateResult.tier, installMethods: methods })

    await sleepImpl(500)
  }

  report.avgScore = report.scores.length > 0 ? report.scores.reduce((a, b) => a + b, 0) / report.scores.length : 0

  const reportName = batchIndex != null ? `install-report-${batchIndex}.md` : 'install-report.md'
  writeFile(join(cwd, reportName), formatReport(report))
  console.log(`\nDone: ${report.published} published, ${report.drafts} drafts, ${report.rejected} rejected, ${report.skipped} skipped, ${report.errors} errors`)
  console.log(`Average score: ${report.avgScore.toFixed(1)}`)

  // Structured record + step-summary table on every path, so a weekly
  // run's counts are visible in the job summary and parseable from the
  // log without reading the free-text report (same convention as
  // generate-cncf-missions.mjs / build-index.mjs; record builder and
  // table rows live in lib/generation-run-summary.mjs). The event name
  // stays a literal so the registry-drift guard's static scan
  // (render-ci-step-summary-registry-drift.test.mjs) keeps finding it.
  const summaryRecord = buildInstallGenerationSummaryRecord(report, batchIndex)
  logger.summary('cncf-install-generation-summary', summaryRecord)
  appendTable({
    title: '🌱 CNCF Install Generation Summary',
    rows: INSTALL_GENERATION_SUMMARY_ROWS,
    record: summaryRecord,
  })
  return 0
}

async function main() {
  process.exitCode = await runGeneration()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch(err => {
    log.error('Fatal error', { error: err?.message ?? String(err), name: err?.name ?? null })
    process.exit(1)
  })
}

// ─── Test exports (pure helpers) ─────────────────────────────────────
// Exported for unit testing. These are pure functions with no network I/O.
export {
  buildInstallPrompt,
  formatReport,
  isMissionStale,
  replaceUntilStable,
  loadInstallSourcesConfig,
}

// ─── Shared lib re-exports ────────────────────────────────────────────
// slugify / assertSafeSlug / assertSafePath / serializeSanitizedMissionForFile
// live in ./lib/mission-file.mjs (shared with generate-platform-missions.mjs,
// kubestellar/console-kb#3134, #3333); re-exported here so existing imports
// of them from this file keep working unchanged.
export { slugify, assertSafeSlug, assertSafePath, serializeSanitizedMissionForFile }
// Summary-record builder for this generator's runs, re-exported from
// lib/generation-run-summary.mjs so tests import it from the script the
// CI workflow invokes (same re-export convention as the lib/ helpers
// above; see the "Test exports" block below for the reasoning).
export { buildInstallGenerationSummaryRecord }

// ─── Test exports (fetch-backed helpers) ──────────────────────────────
// Exported test-only (no behavior change) so the GitHub/ArtifactHub/LLM
// fetch wrappers can be exercised with `vi.stubGlobal('fetch', ...)`
// instead of hitting the network. Mirrors the pattern already used for
// `callLLM` in enrich-install-missions.mjs. Refs kubestellar/console-kb#3165,
// kubestellar/console-kb#3174.
export {
  githubApi,
  fetchRawFile,
  fetchReadme,
  fetchRepoMeta,
  fetchLatestRelease,
  fetchHelmCharts,
  fetchKustomizeManifests,
  fetchDockerImages,
  fetchOperatorManifests,
  fetchArtifactHubChart,
  checkHelmRepoUrl,
  fetchArtifactHubIndexForRepo,
  gatherProjectContext,
  synthesizeInstallMission,
  validateAndFixHelmUrl,
}

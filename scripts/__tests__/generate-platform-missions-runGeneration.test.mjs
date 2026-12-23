/**
 * In-process orchestration coverage for runGeneration() (the main() seam)
 * in scripts/generate-platform-missions.mjs.
 *
 * Follows the runCli/runGeneration convention issue #3398 established and
 * its landed precedents (fuzz-mission-scanner #3399, fuzz-json-fixtures
 * #3400, render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, mission-freshness-audit /
 * check-exec-sites-ledger via #4029, generate-cncf-missions via #4040,
 * and generate-cncf-install-missions via #4058): v8 does not attribute
 * subprocess execution back to the parent, so main()'s whole
 * orchestration loop read as uncovered (86 missed lines, 50.00% of the
 * file) even though .github/workflows/platform-install-gen.yml drives it
 * weekly (issue #4083).
 *
 * Each test passes a fake platform catalog, stub context gathering and
 * LLM synthesis, an in-memory exists/isStale probe, an in-memory
 * writeFile, a no-op sleep and a recording logger, then asserts the
 * contracts the workflow consumes:
 *   - the platform-report(-<batch>)?.md write the artifact upload collects
 *   - the platform-install-generation-summary structured event
 *   - the platform-<slug>.json mission write and its basename-allowlist
 *     + assertSafePath guards still passing
 *   - the fresh-mission skip, the LLM-null failure, and the
 *     applyQualityGate verdict wiring in the live loop (the #3072 class:
 *     verdicts produced by the gate must reach the report buckets)
 *   - TARGET_PLATFORMS filtering and BATCH_INDEX/BATCH_SIZE slicing
 *   - the unreachable-Helm-URL quality penalty
 *   - the infra-details sanitizer arms (a raw IP in LLM steps)
 *   - the summary table append through the injected appender
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGeneration } from '../generate-platform-missions.mjs'

// requireLlmProxyConfig() reads process.env directly (not the injected
// env), so the in-process suite keeps a valid proxy env set the way the
// sibling generate-cncf-install-missions-runGeneration tests do. The
// guard path itself (exit 1 on missing proxy env) is covered by the
// subprocess test at the bottom of this file.
const PROXY_ENV = {
  LLM_BASE_URL: 'https://llm-proxy.test/v1',
  LLM_API_KEY: 'test-token',
}
const ENV_KEYS = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']
const savedEnv = {}

const PLATFORMS = [
  { name: 'Argo CD', category: 'gitops', installMethods: ['helm'] },
  { name: 'KubeVirt', category: 'virtualization', installMethods: ['kubectl'] },
  { name: 'Cilium', category: 'networking', installMethods: ['helm'] },
  { name: 'etcd', category: 'database', installMethods: ['kubectl'] },
  { name: 'Fluentd', category: 'observability', installMethods: ['kubectl'] },
]

// Mirrors the shape synthesizePlatformMission() returns on success. The
// mission body is built to clear applyQualityGate()'s hard gates (3+
// steps, an install command, a verify command, a resolution summary)
// and to score >= QUALITY_THRESHOLD (60), so the pass path writes the
// mission file. The draft fixture below keeps the shape but drops the
// verification step, which lands it in the 'draft' bucket.
const LLM_PASS = (name) => ({
  missionClass: 'installer',
  mission: {
    title: `${name}: Complete Install Guide`,
    description: `Step-by-step Kubernetes installation guide for ${name} with verification at every stage of the rollout and post-install checks for the operator to confirm the deployment is healthy.`,
    type: 'configuration',
    steps: [
      { title: 'Install via Helm', description: 'helm install platform charts/platform -n platform --create-namespace' },
      { title: 'Check pod status', description: 'Run `kubectl get pods -n platform` to confirm the pods are running.' },
      { title: 'Inspect logs', description: 'Run `kubectl logs deployment/platform-server -n platform` to see startup output.' },
      { title: 'Confirm rollout', description: 'Run `kubectl rollout status deployment/platform-server -n platform` to verify completion.' },
    ],
    resolution: {
      summary: `The chart installs every ${name} component and the verification commands confirm the pods are running and the rollout completed across the cluster.`,
      codeSnippets: ['helm repo add platform https://charts.example.com/platform'],
    },
  },
  installMethods: ['helm'],
  helmRepoUrl: 'https://charts.example.com/platform',
})

// Same shape minus the kubectl verification step and with a thinner
// description: applyQualityGate() reports 'No verification step found'
// while the score stays above DRAFT_THRESHOLD (40), so the verdict is
// 'draft' and the mission file is NOT written (gateResult.pass false).
const LLM_DRAFT = (name) => ({
  missionClass: 'installer',
  mission: {
    title: `${name}: Draft Guide`,
    description: `A detailed installation guide describing each phase of the ${name} deployment with all the prerequisites, resource sizing, namespace preparation and post-install configuration explained in full for operators running the platform in production clusters.`,
    type: 'configuration',
    steps: [
      { title: 'Add repo', description: 'helm repo add platform https://charts.example.com/platform' },
      { title: 'Install via Helm', description: 'helm install platform charts/platform -n platform --create-namespace' },
      { title: 'Check pods', description: 'kubectl get pods -n platform' },
      { title: 'More detail', description: `The ${name} operator reconciles its CRDs after install and watches the custom resources to converge the cluster state with the declared manifest.` },
    ],
    resolution: {
      summary: `Helm installs the ${name} chart and the operator reconciles the CRDs until the cluster converges on the declared state.`,
      codeSnippets: ['helm upgrade platform charts/platform'],
    },
  },
  installMethods: ['helm'],
})

function makeLogger() {
  const warns = []
  const errors = []
  const summaries = []
  return {
    logger: {
      info: () => {},
      warn: (m, f) => warns.push({ m, f }),
      error: (m, f) => errors.push({ m, f }),
      summary: (event, payload) => summaries.push({ event, payload }),
    },
    warns,
    errors,
    summaries,
  }
}

function makeWriter() {
  const writes = []
  return { writes, fn: (path, data) => writes.push({ path, data }) }
}

function makeStubs({ llmResult } = {}) {
  const calls = { gather: [], sleep: [], helm: [] }
  return {
    calls,
    gatherContext: async (platform) => {
      calls.gather.push(platform.name)
      return { repoMeta: { full_name: 'example/platform', stargazers_count: 100, language: 'Go' } }
    },
    synthesize: async (platform, context) => {
      if (typeof llmResult === 'function') return llmResult(platform, context)
      return llmResult === undefined ? LLM_PASS(platform.name) : llmResult
    },
    checkHelmUrl: async (url) => {
      calls.helm.push(url)
      return true
    },
    isStale: () => true,
    sleepImpl: async (ms) => {
      calls.sleep.push(ms)
    },
  }
}

function makeFs({ existing = [] } = {}) {
  // In-memory existsImpl so no test ever touches the real repo tree.
  const set = new Set(existing)
  return { existsImpl: (p) => set.has(p), set }
}

describe('generate-platform-missions.mjs runGeneration (in-process)', () => {
  let workdir
  let cwd
  let logSpy

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'platform-gen-run-'))
    cwd = process.cwd()
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k]
    Object.assign(process.env, PROXY_ENV)
    delete process.env.LLM_MODEL
  })

  afterEach(() => {
    process.chdir(cwd)
    rmSync(workdir, { recursive: true, force: true })
    logSpy.mockRestore()
    vi.restoreAllMocks()
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
  })

  it('returns 0 on a dry run, filters to TARGET_PLATFORMS, and writes the report + summary event', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    // Only the targeted platform was gathered/synthesized, not all five.
    expect(stubs.calls.gather).toEqual(['Argo CD'])
    // Dry run: nothing is written at all (this generator guards both the
    // mission write and the report write with !dryRun, unlike the
    // install sibling which always writes its report).
    expect(writer.writes).toEqual([])
    // The structured record the workflow's step summary renders from.
    expect(summaries).toHaveLength(1)
    expect(summaries[0].event).toBe('platform-install-generation-summary')
    expect(summaries[0].payload).toMatchObject({
      batchIndex: -1,
      published: 1,
      drafted: 0,
      rejected: 0,
      skipped: 0,
      failed: 0,
      platformsProcessed: 1,
    })
  })

  it('writes the sanitized mission file with the basename-allowlisted path on a real run', async () => {
    const { logger } = makeLogger()
    const writer = makeWriter()
    const mkdirCalls = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      mkdirImpl: (p) => mkdirCalls.push(p),
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs(),
    })

    expect(code).toBe(0)
    // The solutions directory is created under the run cwd.
    expect(mkdirCalls).toEqual([join(workdir, 'fixes', 'platform-install')])
    const missionWrite = writer.writes.find((w) => w.path.endsWith('platform-argo-cd.json'))
    expect(missionWrite).toBeDefined()
    // The written JSON parses and the sanitizer kept the mission body.
    const parsed = JSON.parse(missionWrite.data)
    expect(parsed.name).toBe('platform-argo-cd')
    expect(parsed.mission.steps.length).toBeGreaterThanOrEqual(3)
    // The report is written alongside it.
    expect(writer.writes.some((w) => w.path === join(workdir, 'platform-report-all.md'))).toBe(true)
  })

  it('slices the catalog with BATCH_INDEX/BATCH_SIZE and names the batched report', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, BATCH_INDEX: '1', BATCH_SIZE: '2' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    // Batch 1 of size 2 over five platforms is indexes 2-3: Cilium, etcd.
    expect(stubs.calls.gather).toEqual(['Cilium', 'etcd'])
    // The batched report name the artifact glob (platform-report*.md) collects.
    expect(writer.writes.some((w) => w.path === join(workdir, 'platform-report-1.md'))).toBe(true)
    expect(summaries[0].payload).toMatchObject({ batchIndex: 1 })
  })

  it('treats an empty-string BATCH_INDEX as unbatched, not NaN (the #4420 divergence pin)', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()

    const code = await runGeneration({
      // A workflow-matrix regression can hand the generator an empty
      // BATCH_INDEX. The live inline parser maps '' to null (unbatched,
      // whole catalog); the dead lib/batch-env.mjs shape it must NOT
      // regress to parses '' to NaN, and slice(NaN, NaN + size) yields
      // a silent zero-platform batch that still exits 0.
      env: { ...PROXY_ENV, BATCH_INDEX: '' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    // Unbatched: every platform in the catalog is processed, not zero.
    expect(stubs.calls.gather).toEqual(PLATFORMS.map((p) => p.name))
    // The unbatched report name (no NaN suffix) and record: the summary
    // record encodes an unbatched run as batchIndex -1 (generation-run-
    // summary.mjs's `batchIndex ?? -1`), never NaN.
    expect(writer.writes.some((w) => w.path === join(workdir, 'platform-report-all.md'))).toBe(true)
    expect(summaries[0].payload).toMatchObject({ batchIndex: -1 })
  })

  it('skips a platform whose existing mission is fresh, without synthesizing', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const freshPath = join(workdir, 'fixes', 'platform-install', 'platform-argo-cd.json')
    const fs = makeFs({ existing: [freshPath] })
    const staleProbes = []
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...fs,
      ...stubs,
      isStale: (p) => {
        staleProbes.push(p)
        return false // fresh
      },
    })

    expect(code).toBe(0)
    // The staleness probe saw the existing output path.
    expect(staleProbes).toEqual([freshPath])
    // No context gather, no LLM call, no mission write.
    expect(stubs.calls.gather).toEqual([])
    expect(writer.writes.some((w) => w.path.endsWith('platform-argo-cd.json'))).toBe(false)
    expect(summaries[0].payload).toMatchObject({ skipped: 1, published: 0 })
    // formatReport has no '## Skipped' bucket (the verdict-vocabulary
    // drift suite pins its five summary labels); the skip shows up in
    // the summary tally line only.
    const report = writer.writes.find((w) => w.path === join(workdir, 'platform-report-all.md'))
    expect(report.data).toContain('- Skipped: 1')
  })

  it('counts a null LLM result as a failed verdict and still finishes the run', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs({ llmResult: null }),
    })

    expect(code).toBe(0)
    // 'failed', not 'skipped': the LLM-null path is the run's own
    // failure verdict (the verdict-vocabulary drift suite pins both).
    expect(summaries[0].payload).toMatchObject({ failed: 1, skipped: 0, published: 0 })
    const report = writer.writes.find((w) => w.path === join(workdir, 'platform-report-all.md'))
    expect(report.data).toContain('## Failed')
    expect(report.data).toContain('LLM returned null')
  })

  it('routes a draft-verdict mission to the draft bucket without writing the file', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs({ llmResult: LLM_DRAFT('Argo CD') }),
    })

    expect(code).toBe(0)
    // The #3072 class: the gate's verdict vocabulary must reach the
    // report buckets and the summary counters with no rename in between.
    expect(summaries[0].payload).toMatchObject({ drafted: 1, published: 0 })
    const report = writer.writes.find((w) => w.path === join(workdir, 'platform-report-all.md'))
    expect(report.data).toContain('## Drafted (needs review)')
    expect(report.data).toContain('- **Argo CD** (score: 58)')
  })

  it('probes an unreachable Helm repo URL, flags it, and lets the gate overwrite the penalized score', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()
    const helmChecks = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs(),
      checkHelmUrl: async (url) => {
        helmChecks.push(url)
        return false // unreachable
      },
    })

    expect(code).toBe(0)
    // The LLM result's helmRepoUrl was probed exactly once.
    expect(helmChecks).toEqual(['https://charts.example.com/platform'])
    // The unreachable URL is flagged in the run log for review.
    expect(logSpy.mock.calls.some((args) => args.join(' ').includes('unreachable — flagging for review'))).toBe(true)
    // The penalty arm writes metadata.qualityScore = 100-30 before the
    // gate, but applyQualityGate() recomputes the score with
    // scoreMission() and its assignment overwrites the penalized value:
    // the mission still publishes and the written file carries the
    // gate's score. Pinned as-is because that is today's behavior; a
    // fix that makes the penalty bite will flip this assertion (and
    // must land in the same PR).
    expect(summaries[0].payload).toMatchObject({ published: 1, rejected: 0 })
    const missionWrite = writer.writes.find((w) => w.path.endsWith('platform-argo-cd.json'))
    expect(missionWrite).toBeDefined()
    expect(JSON.parse(missionWrite.data).metadata.qualityScore).toBeGreaterThan(30)
  })

  it('replaces a public IP the LLM leaked into the steps with the documentation-range address', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()

    const llm = LLM_PASS('Argo CD')
    llm.mission.steps[1].description =
      'Point kubectl at the control plane: export KUBECONFIG=http://198.51.100.23:6443 then run `kubectl get pods -n platform` to confirm the pods are running.'

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs({ llmResult: llm }),
    })

    expect(code).toBe(0)
    // sanitizeInfraDetails arms: the raw dotted-quad must not survive
    // into anything the run writes. The replacement (192.0.2.1) is
    // itself an IPv4 the gate's sensitive scanner still flags, so the
    // mission lands in 'draft' and no mission file is written — the
    // report is the only write, and it must carry the sanitized value
    // or nothing raw.
    const written = writer.writes.map((w) => w.data).join('\n')
    expect(written).not.toMatch(/\b198\.51\.100\.23\b/)
    expect(summaries[0].payload).toMatchObject({ drafted: 1, published: 0 })
  })

  it('does not call the Helm check when the LLM result has no helm method or URL', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()
    const llm = LLM_PASS('KubeVirt')
    delete llm.helmRepoUrl
    delete llm.installMethods

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'kubevirt', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      platforms: PLATFORMS,
      ...makeFs(),
      ...stubs,
      synthesize: async () => llm,
    })

    expect(code).toBe(0)
    expect(stubs.calls.helm).toEqual([])
    expect(summaries[0].payload).toMatchObject({ published: 1 })
  })

  it('emits the platform summary table through the injected appender', async () => {
    const { logger } = makeLogger()
    const tables = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      writeFile: () => {},
      platforms: PLATFORMS,
      ...makeFs(),
      ...makeStubs(),
      appendTable: (opts) => tables.push(opts),
    })

    expect(code).toBe(0)
    expect(tables).toHaveLength(1)
    expect(tables[0].title).toBe('🌱 Platform Install Generation Summary')
    expect(tables[0].record.batchIndex).toBe(-1)
  })

  it('keeps sleeping 2000ms between processed platforms (rate-limit contract)', async () => {
    const { logger } = makeLogger()
    const stubs = makeStubs()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PLATFORMS: 'argo,cilium', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      writeFile: () => {},
      platforms: PLATFORMS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.calls.gather).toEqual(['Argo CD', 'Cilium'])
    expect(stubs.calls.sleep).toEqual([2000, 2000])
  })
})

// The LLM-proxy abort path exits through requireLlmProxyConfig, which
// calls process.exit on a missing proxy env; that guard only makes sense
// against the real (non-injected) defaults, so drive the actual CLI
// entry in a subprocess and assert the exit code + structured error line
// (same convention as generate-cncf-install-missions-runGeneration's
// subprocess contract test).
describe('generate-platform-missions.mjs runGeneration defaults (subprocess contract)', () => {
  it('exits 1 when the LLM proxy env is unset (weekly workflow guard, console-kb#3702)', async () => {
    // spawnSync (not execFileSync) so the nonzero exit is a status we
    // assert on rather than a thrown error, and stderr carries the
    // structured error line requireLlmProxyConfig emits.
    const { spawnSync } = await import('node:child_process')
    const scriptsDir = import.meta.dirname
    const res = spawnSync('node', [join(scriptsDir, '..', 'generate-platform-missions.mjs')], {
      env: { ...process.env, LLM_BASE_URL: '', LLM_API_KEY: '', TARGET_PLATFORMS: 'argo' },
      encoding: 'utf8',
    })
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('LLM proxy configuration invalid')
  })
})

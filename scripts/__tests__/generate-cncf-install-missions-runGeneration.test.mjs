/**
 * In-process orchestration coverage for runGeneration() (the main() seam)
 * in scripts/generate-cncf-install-missions.mjs.
 *
 * Follows the runCli/runGeneration convention issue #3398 established and
 * its landed precedents (fuzz-mission-scanner #3399, fuzz-json-fixtures
 * #3400, render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, mission-freshness-audit /
 * check-exec-sites-ledger via #4029, generate-cncf-missions via #4040):
 * v8 does not attribute subprocess execution back to the parent, so the
 * whole orchestration loop the weekly cncf-install-gen.yml workflow
 * drives read as uncovered (122 missed lines, 41.9% lines of the file)
 * even though that workflow runs it every Wednesday.
 *
 * Each test passes a fake one-project catalog, stub context gathering
 * and LLM synthesis, an in-memory exists/isStale probe, an in-memory
 * writeFile, a no-op sleep and a recording logger, then asserts the
 * contracts the workflow consumes:
 *   - the install-report(-<batch>)?.md write the artifact upload collects
 *   - the cncf-install-generation-summary structured event
 *   - the install-<slug>.json mission write and its basename-allowlist
 *     + assertSafePath guards still passing
 *   - the GITHUB_TOKEN and LLM-proxy abort guards returning exit 1
 *   - TARGET_PROJECTS filtering and BATCH_INDEX/BATCH_SIZE slicing
 *   - the fresh-mission skip, the LLM null skip, the LLM error counter,
 *     and the invalid-Helm-URL rejection path
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGeneration } from '../generate-cncf-install-missions.mjs'

// requireLlmProxyConfig() reads process.env directly (not the injected
// env), so the in-process suite keeps a valid proxy env set the way the
// sibling enrich-install-missions-callLLM tests do. The guard path itself
// is covered by the subprocess test at the bottom of this file.
const PROXY_ENV = {
  LLM_BASE_URL: 'https://llm-proxy.test/v1',
  LLM_API_KEY: 'test-token',
}
const ENV_KEYS = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']
const savedEnv = {}

const PROJECTS = [
  { name: 'Argo CD', maturity: 'graduated', category: 'gitops', installMethods: ['helm'] },
  { name: 'KubeVirt', maturity: 'incubating', category: 'virtualization', installMethods: ['kubectl'] },
  { name: 'Cilium', maturity: 'graduated', category: 'networking', installMethods: ['helm'] },
  { name: 'etcd', maturity: 'graduated', category: 'database', installMethods: ['kubectl'] },
  { name: 'Fluentd', maturity: 'graduated', category: 'observability', installMethods: ['kubectl'] },
]

const CONFIG = { quality: { minScore: 60, draftMinScore: 40 }, author: { name: 'KubeStellar Bot', github: 'kubestellar' } }

// Mirrors the shape synthesizeInstallMission() returns on success: the
// parsed LLM JSON with a mission body + install method metadata.
const LLM_MISSION = (name) => ({
  mission: {
    title: `${name}: Complete Install Guide`,
    description: `Step-by-step Kubernetes installation guide for ${name} with verification at every stage.`,
    steps: [
      { title: 'Install via Helm', description: '```bash\nhelm install argocd argo/argo-cd -n argocd --create-namespace\n```' },
      { title: 'Check pod status', description: 'Run `kubectl get pods -n argocd` to confirm the pods are running.' },
      { title: 'Inspect logs', description: 'Run `kubectl logs deployment/argocd-server -n argocd` to see startup output.' },
      { title: 'Create secret', description: 'Run `kubectl create secret generic argocd-secret -n argocd --from-literal=admin.password=changeme`.' },
      { title: 'Confirm rollout', description: 'Run `kubectl rollout status deployment/argocd-server -n argocd` to verify completion.' },
    ],
    resolution: {
      summary: 'The chart installs every component and the verification commands confirm the rollout. The admin secret is recreated so the server can read the password at startup.',
      codeSnippets: ['apiVersion: v1\nkind: Secret\nmetadata:\n  name: argocd-secret\n  namespace: argocd\ntype: Opaque'],
    },
  },
  installMethods: ['helm'],
  helmRepoUrl: 'https://argoproj.github.io/argo-helm',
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

function makeStubs({ llmResult, helmValidation } = {}) {
  const calls = { gather: [], sleep: [], helm: [] }
  return {
    calls,
    gatherContext: async (project) => {
      calls.gather.push(project.name)
      return { repoMeta: { full_name: 'argoproj/argo-cd', stargazers_count: 18000, language: 'Go' } }
    },
    synthesize: async (project, context) => {
      if (typeof llmResult === 'function') return llmResult(project, context)
      return llmResult === undefined ? LLM_MISSION(project.name) : llmResult
    },
    validateHelmUrl: async (url, projectName) => {
      calls.helm.push({ url, projectName })
      if (typeof helmValidation === 'function') return helmValidation(url, projectName)
      if (helmValidation !== undefined) return helmValidation
      return { valid: true, url }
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

describe('generate-cncf-install-missions.mjs runGeneration (in-process)', () => {
  let workdir
  let cwd
  let logSpy

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'cncf-install-run-'))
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

  it('returns 1 without touching the filesystem when GITHUB_TOKEN is missing', async () => {
    const { logger, errors } = makeLogger()
    const writer = makeWriter()
    const mkdirCalls = []

    const code = await runGeneration({
      env: { ...PROXY_ENV },
      githubToken: '',
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      mkdirImpl: (p, o) => mkdirCalls.push(p),
      ...makeStubs(),
    })

    expect(code).toBe(1)
    expect(errors.map((e) => e.m)).toContain('GITHUB_TOKEN required')
    expect(mkdirCalls).toEqual([])
    expect(writer.writes).toEqual([])
  })

  it('returns 0 on a dry run, filters to TARGET_PROJECTS, and writes the report + summary event', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    // Only the targeted project was gathered/synthesized, not all five.
    expect(stubs.calls.gather).toEqual(['Argo CD'])
    // Dry run: the mission file is NOT written, only the report.
    const paths = writer.writes.map((w) => w.path)
    expect(paths.some((p) => p.endsWith('install-argo-cd.json'))).toBe(false)
    const report = writer.writes.find((w) => w.path === join(workdir, 'install-report.md'))
    expect(report).toBeDefined()
    expect(report.data).toContain('- Published: 1')
    // The structured record the collect job greps from the log.
    expect(summaries).toHaveLength(1)
    expect(summaries[0].event).toBe('cncf-install-generation-summary')
    expect(summaries[0].payload).toMatchObject({
      batchIndex: -1,
      published: 1,
      drafts: 0,
      rejected: 0,
      skipped: 0,
      errors: 0,
    })
  })

  it('writes the sanitized mission file with the basename-allowlisted path on a real run', async () => {
    const { logger } = makeLogger()
    const writer = makeWriter()
    const mkdirCalls = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      mkdirImpl: (p) => mkdirCalls.push(p),
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs(),
    })

    expect(code).toBe(0)
    // The solutions directory is created under the run cwd.
    expect(mkdirCalls).toEqual([join(workdir, 'fixes', 'cncf-install')])
    const missionWrite = writer.writes.find((w) => w.path.endsWith('install-argo-cd.json'))
    expect(missionWrite).toBeDefined()
    // The written JSON parses and the sanitizer kept the mission body.
    const parsed = JSON.parse(missionWrite.data)
    expect(parsed.name).toBe('install-argo-cd')
    expect(parsed.mission.steps.length).toBeGreaterThanOrEqual(3)
    // The report is written alongside it.
    expect(writer.writes.some((w) => w.path === join(workdir, 'install-report.md'))).toBe(true)
  })

  it('slices the catalog with BATCH_INDEX/BATCH_SIZE and names the batched report', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, BATCH_INDEX: '1', BATCH_SIZE: '2' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    // Batch 1 of size 2 over five projects is indexes 2-3: Cilium, etcd.
    expect(stubs.calls.gather).toEqual(['Cilium', 'etcd'])
    // The batched report name the artifact glob (install-report*.md) collects.
    expect(writer.writes.some((w) => w.path === join(workdir, 'install-report-1.md'))).toBe(true)
    expect(summaries[0].payload).toMatchObject({ batchIndex: 1 })
  })

  it('skips a project whose existing mission is fresh, without synthesizing', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const freshPath = join(workdir, 'fixes', 'cncf-install', 'install-argo-cd.json')
    const fs = makeFs({ existing: [freshPath] })
    const staleProbes = []
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...fs,
      ...stubs,
      isStale: (p) => {
        staleProbes.push(p)
        return false // fresh
      },
    })

    expect(code).toBe(0)
    // The staleness probe saw the existing output path, not the draft path.
    expect(staleProbes).toEqual([freshPath])
    // No context gather, no LLM call, no mission write.
    expect(stubs.calls.gather).toEqual([])
    expect(summaries[0].payload).toMatchObject({ skipped: 1, published: 0 })
    const report = writer.writes.find((w) => w.path === join(workdir, 'install-report.md'))
    expect(report.data).toContain('- **Argo CD** (graduated): score=0, tier=skipped, methods=N/A')
  })

  it('counts a null LLM result as skipped and still finishes the run', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs({ llmResult: null }),
    })

    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ skipped: 1, errors: 0, published: 0 })
  })

  it('counts a non-fatal LLM failure as an error and continues', async () => {
    const { logger, summaries, errors } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs({
        llmResult: async () => {
          throw new Error('boom: upstream 503')
        },
      }),
    })

    expect(code).toBe(0)
    expect(errors.map((e) => e.m)).toContain('  LLM synthesis failed: boom: upstream 503')
    expect(summaries[0].payload).toMatchObject({ errors: 1, published: 0 })
  })

  it('rejects a project whose LLM-generated Helm URL fails validation with no fallback', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs({
        llmResult: LLM_MISSION('Argo CD'),
        helmValidation: { valid: false },
      }),
    })

    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ rejected: 1, published: 0 })
    const report = writer.writes.find((w) => w.path === join(workdir, 'install-report.md'))
    expect(report.data).toContain('Invalid Helm repo URL: https://argoproj.github.io/argo-helm')
  })

  it('replaces a bad Helm URL with the Artifact Hub fallback across steps and snippets', async () => {
    const { logger } = makeLogger()
    const writer = makeWriter()
    const badUrl = 'https://charts.example.com/invalid'
    const goodUrl = 'https://argoproj.github.io/argo-helm'

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs({
        helmValidation: { valid: true, url: goodUrl, fromArtifactHub: true },
        llmResult: {
          mission: {
            ...LLM_MISSION('Argo CD').mission,
            steps: LLM_MISSION('Argo CD').mission.steps.map((s, i) =>
              i === 0 ? { ...s, description: `helm repo add argo ${badUrl} && helm install argocd argo/argo-cd\n\`\`\`` } : s,
            ),
          },
          installMethods: ['helm'],
          helmRepoUrl: badUrl,
        },
      }),
    })

    expect(code).toBe(0)
    const missionWrite = writer.writes.find((w) => w.path.endsWith('install-argo-cd.json'))
    expect(missionWrite).toBeDefined()
    expect(missionWrite.data).not.toContain(badUrl)
    expect(missionWrite.data).toContain(goodUrl)
  })

  it('does not call the Helm validator when the LLM result has no helm method or URL', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs()
    const writer = makeWriter()
    const llm = LLM_MISSION('KubeVirt')
    delete llm.helmRepoUrl

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'kubevirt', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      projects: PROJECTS,
      ...makeFs(),
      ...stubs,
      synthesize: async () => llm,
    })

    expect(code).toBe(0)
    expect(stubs.calls.helm).toEqual([])
    expect(summaries[0].payload).toMatchObject({ published: 1 })
  })

  it('emits the install summary table through the injected appender', async () => {
    const { logger } = makeLogger()
    const tables = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: () => {},
      projects: PROJECTS,
      ...makeFs(),
      ...makeStubs(),
      appendTable: (opts) => tables.push(opts),
    })

    expect(code).toBe(0)
    expect(tables).toHaveLength(1)
    expect(tables[0].title).toBe('🌱 CNCF Install Generation Summary')
    expect(tables[0].record.batchIndex).toBe(-1)
  })

  it('keeps sleeping 500ms between processed projects (rate-limit contract)', async () => {
    const { logger } = makeLogger()
    const stubs = makeStubs()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'argo,cilium', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      cwd: workdir,
      logger,
      writeFile: () => {},
      projects: PROJECTS,
      ...makeFs(),
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.calls.gather).toEqual(['Argo CD', 'Cilium'])
    expect(stubs.calls.sleep).toEqual([500, 500])
  })
})

// The LLM-proxy abort path exits through requireLlmProxyConfig, which
// calls process.exit on a missing proxy env; that guard only makes sense
// against the real (non-injected) defaults, so drive the actual CLI
// entry in a subprocess and assert the exit code + structured error line.
describe('generate-cncf-install-missions.mjs runGeneration defaults (subprocess contract)', () => {
  it('exits 1 when GITHUB_TOKEN is set but the LLM proxy env is unset (weekly workflow guard)', async () => {
    // spawnSync (not execFileSync) so the nonzero exit is a status we
    // assert on rather than a thrown error, and stderr carries the
    // structured error line requireLlmProxyConfig emits.
    const { spawnSync } = await import('node:child_process')
    const scriptsDir = import.meta.dirname
    const res = spawnSync('node', [join(scriptsDir, '..', 'generate-cncf-install-missions.mjs')], {
      env: { ...process.env, GITHUB_TOKEN: 'token', LLM_BASE_URL: '', LLM_API_KEY: '', TARGET_PROJECTS: 'argo' },
      encoding: 'utf8',
    })
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('LLM proxy configuration invalid')
  })
})

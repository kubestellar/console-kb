/**
 * In-process orchestration coverage for runGeneration() (the main() seam)
 * in scripts/enrich-install-missions.mjs.
 *
 * Follows the runCli/runGeneration convention issue #3398 established and
 * its landed precedents (fuzz-mission-scanner #3399, fuzz-json-fixtures
 * #3400, render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, mission-freshness-audit /
 * check-exec-sites-ledger via #4029, generate-cncf-missions via #4040,
 * generate-cncf-install-missions via #4058, and generate-platform-missions
 * via #4084): v8 does not attribute subprocess execution back to the
 * parent, so main()'s whole batch/report orchestration loop read as
 * uncovered (48 missed statements, 60.33% of the file) even though the
 * script is the operator-invoked backfill tool that produced every
 * uninstall/upgrade/troubleshooting section in fixes/cncf-install/
 * (PR #253 lineage; issue #4111).
 *
 * Each test passes an injected env, an in-memory directory listing, a
 * stub per-file enrich worker, a no-op sleep and a recording logger,
 * then asserts the contracts the run consumes:
 *   - the install-*.json discovery filter (prefix + .json suffix, sorted)
 *   - TARGET_PROJECTS substring filtering
 *   - BATCH_INDEX/BATCH_SIZE slicing
 *   - the concurrency-limited batch loop (CONCURRENCY files per Promise.all)
 *     and its 500ms inter-batch pause
 *   - enriched/skipped/error result routing into the report counters
 *   - the per-file error catch that counts (not aborts) ordinary errors
 *   - the LlmConfigError/LlmResponseError re-throw that aborts the run
 *   - the >30% errors failure exit code vs the clean-run exit code
 *   - the dryRun flag threading from the injected env into enrichFile
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGeneration } from '../enrich-install-missions.mjs'
import { LlmConfigError, LlmResponseError } from '../lib/llm-proxy-config.mjs'

// requireLlmProxyConfig() reads process.env directly (not the injected
// env), so the in-process suite keeps a valid proxy env set the way the
// sibling generate-*-missions-runGeneration tests do. The guard path
// itself (exit 1 on missing proxy env) is covered by the subprocess
// test at the bottom of this file.
const PROXY_ENV = {
  LLM_BASE_URL: 'https://llm-proxy.test/v1',
  LLM_API_KEY: 'test-token',
}
const ENV_KEYS = ['LLM_BASE_URL', 'LLM_API_KEY', 'LLM_MODEL']
const savedEnv = {}

function makeLogger() {
  const errors = []
  return {
    logger: {
      info: () => {},
      warn: () => {},
      error: (m, f) => errors.push({ m, f }),
      summary: () => {},
    },
    errors,
  }
}

// An in-memory directory listing: the run discovers install-*.json files
// (prefix + suffix filter, sorted) and ignores everything else.
function makeDir({ files = [] } = {}) {
  const calls = []
  return {
    calls,
    readdir: (dir) => {
      calls.push(dir)
      return [...files]
    },
  }
}

// A stub per-file worker recording (path, fileName, opts) per call and
// returning scripted results by fileName. The default outcome map is
// `{ '<fileName>': result | Error }`; anything unlisted enriches.
function makeEnrich(outcomes = {}, defaultResult) {
  const calls = []
  return {
    calls,
    enrich: async (filePath, fileName, opts) => {
      calls.push({ filePath, fileName, opts })
      const outcome = outcomes[fileName]
      if (outcome instanceof Error) throw outcome
      if (outcome !== undefined) return outcome
      if (defaultResult !== undefined) return defaultResult
      return { status: 'enriched', sections: 3, uninstall: 3, upgrade: 3, troubleshooting: 4 }
    },
  }
}

const ENRICHED = { status: 'enriched', sections: 3, uninstall: 3, upgrade: 3, troubleshooting: 4 }

describe('enrich-install-missions.mjs runGeneration (in-process)', () => {
  let workdir
  let cwd
  let logSpy

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'enrich-run-gen-'))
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

  it('returns 0 on a clean run, discovering only sorted install-*.json files under cwd', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-zeta.json', 'readme.md', 'install-alpha.json', 'install-beta.txt', 'other.json'] })
    const worker = makeEnrich()

    const code = await runGeneration({
      env: { ...PROXY_ENV, DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    // The solutions dir listing happens under the run cwd.
    expect(dir.calls).toEqual([join(workdir, 'fixes', 'cncf-install')])
    // Sorted, install- prefix and .json suffix only.
    expect(worker.calls.map((c) => c.fileName)).toEqual(['install-alpha.json', 'install-zeta.json'])
    // The worker receives the joined path and the dryRun flag.
    expect(worker.calls[0].filePath).toBe(join(workdir, 'fixes', 'cncf-install', 'install-alpha.json'))
    expect(worker.calls[0].opts).toEqual({ dryRun: true })
  })

  it('threads DRY_RUN=false through to the per-file worker on a real run', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-alpha.json'] })
    const worker = makeEnrich()

    const code = await runGeneration({
      env: { ...PROXY_ENV },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    expect(worker.calls[0].opts).toEqual({ dryRun: false })
  })

  it('filters files to TARGET_PROJECTS substrings', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-argo-cd.json', 'install-cilium.json', 'install-etcd.json'] })
    const worker = makeEnrich()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'cilium, etcd', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    // Comma-separated entries are trimmed; substring matching like main() did.
    expect(worker.calls.map((c) => c.fileName)).toEqual(['install-cilium.json', 'install-etcd.json'])
  })

  it('slices the file list with BATCH_INDEX/BATCH_SIZE (matrix-parallelism contract)', async () => {
    const { logger } = makeLogger()
    const files = ['a', 'b', 'c', 'd', 'e'].map((s) => `install-${s}.json`)
    const dir = makeDir({ files })
    const worker = makeEnrich()

    const code = await runGeneration({
      env: { ...PROXY_ENV, BATCH_INDEX: '1', BATCH_SIZE: '2', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    // Batch 1 of size 2 over five files is indexes 2-3.
    expect(worker.calls.map((c) => c.fileName)).toEqual(['install-c.json', 'install-d.json'])
  })

  it('runs CONCURRENCY files per Promise.all batch with a 500ms pause between batches', async () => {
    const { logger } = makeLogger()
    const files = ['a', 'b', 'c', 'd', 'e'].map((s) => `install-${s}.json`)
    const dir = makeDir({ files })
    const worker = makeEnrich()
    const sleeps = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, CONCURRENCY: '2', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async (ms) => sleeps.push(ms),
    })

    expect(code).toBe(0)
    // All five files processed (batches of 2, 2, 1).
    expect(worker.calls).toHaveLength(5)
    // A pause only between batches, never after the last: 3 batches → 2 pauses.
    expect(sleeps).toEqual([500, 500])
  })

  it('does not pause when a single batch covers every file', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-a.json', 'install-b.json'] })
    const worker = makeEnrich()
    const sleeps = []

    const code = await runGeneration({
      env: { ...PROXY_ENV, CONCURRENCY: '5', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async (ms) => sleeps.push(ms),
    })

    expect(code).toBe(0)
    expect(sleeps).toEqual([])
  })

  it('routes enriched/skipped/error results into the report counters and logs each outcome', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-a.json', 'install-b.json', 'install-c.json', 'install-d.json'] })
    const worker = makeEnrich({
      'install-b.json': { status: 'skipped', reason: 'already enriched' },
      'install-c.json': { status: 'error', reason: 'LLM returned null' },
    })

    const code = await runGeneration({
      env: { ...PROXY_ENV, DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    const out = logSpy.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(out).toContain('Enriched: 2 | Skipped: 1 | Errors: 1 | Total: 4')
    expect(out).toContain('install-b.json: already enriched')
    expect(out).toContain('install-c.json: LLM returned null')
    expect(out).toMatch(/install-a\.json: \+3 sections/)
  })

  it('counts a thrown per-file error as a run error (via the injected logger) without aborting', async () => {
    const { logger, errors } = makeLogger()
    const dir = makeDir({ files: ['a', 'b', 'c', 'd'].map((s) => `install-${s}.json`) })
    const worker = makeEnrich({ 'install-d.json': new Error('readFileSync boom') })

    const code = await runGeneration({
      env: { ...PROXY_ENV, DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    // 1 of 4 = 25% errors: under the 30% gate, so the run still exits 0.
    expect(code).toBe(0)
    // The ordinary error is logged and counted, not re-thrown.
    expect(errors.map((e) => e.m)).toContain('  ❌ install-d.json: readFileSync boom')
    const out = logSpy.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(out).toContain('Enriched: 3 | Skipped: 0 | Errors: 1 | Total: 4')
  })

  it('aborts the run by re-throwing an LlmResponseError (fleet-wide proxy failure, #3702)', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-a.json'] })
    const worker = makeEnrich({ 'install-a.json': new LlmResponseError('non-JSON response') })

    await expect(
      runGeneration({
        env: { ...PROXY_ENV, DRY_RUN: 'true' },
        cwd: workdir,
        logger,
        readdir: dir.readdir,
        enrich: worker.enrich,
        sleepImpl: async () => {},
      }),
    ).rejects.toBeInstanceOf(LlmResponseError)
  })

  it('aborts the run by re-throwing an LlmConfigError', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['install-a.json'] })
    const worker = makeEnrich({ 'install-a.json': new LlmConfigError('proxy misconfigured') })

    await expect(
      runGeneration({
        env: { ...PROXY_ENV, DRY_RUN: 'true' },
        cwd: workdir,
        logger,
        readdir: dir.readdir,
        enrich: worker.enrich,
        sleepImpl: async () => {},
      }),
    ).rejects.toBeInstanceOf(LlmConfigError)
  })

  it('returns 1 when more than 30% of files errored (the batch failure gate)', async () => {
    const { logger, errors } = makeLogger()
    const dir = makeDir({ files: ['install-a.json', 'install-b.json', 'install-c.json'] })
    // 2 of 3 = 66% errors > 30%.
    const worker = makeEnrich({
      'install-b.json': { status: 'error', reason: 'LLM returned null' },
      'install-c.json': { status: 'error', reason: 'All sections invalid' },
    })

    const code = await runGeneration({
      env: { ...PROXY_ENV, DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(1)
    expect(errors.map((e) => e.m)).toContain('Too many errors (>30%), exiting with failure')
  })

  it('returns 0 when errors stay at or under 30% of the batch', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: ['a', 'b', 'c', 'd'].map((s) => `install-${s}.json`) })
    // 1 of 4 = 25% errors: under the gate.
    const worker = makeEnrich({ 'install-d.json': { status: 'error', reason: 'LLM returned null' } })

    const code = await runGeneration({
      env: { ...PROXY_ENV, DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
  })

  it('returns 0 on an empty batch (zero files processed, no division by zero)', async () => {
    const { logger } = makeLogger()
    const dir = makeDir({ files: [] })
    const worker = makeEnrich()

    const code = await runGeneration({
      env: { ...PROXY_ENV, TARGET_PROJECTS: 'nothing-matches', DRY_RUN: 'true' },
      cwd: workdir,
      logger,
      readdir: dir.readdir,
      enrich: worker.enrich,
      sleepImpl: async () => {},
    })

    expect(code).toBe(0)
    expect(worker.calls).toEqual([])
    const out = logSpy.mock.calls.map((args) => args.join(' ')).join('\n')
    expect(out).toContain('Enriched: 0 | Skipped: 0 | Errors: 0 | Total: 0')
  })
})

// The LLM-proxy abort path exits through requireLlmProxyConfig, which
// calls process.exit on a missing proxy env; that guard only makes sense
// against the real (non-injected) defaults, so drive the actual CLI
// entry in a subprocess and assert the exit code + structured error line
// (same convention as the sibling generate-*-missions-runGeneration
// subprocess contract tests).
describe('enrich-install-missions.mjs runGeneration defaults (subprocess contract)', () => {
  it('exits 1 when the LLM proxy env is unset (backfill tool guard, console-kb#3702)', async () => {
    // spawnSync (not execFileSync) so the nonzero exit is a status we
    // assert on rather than a thrown error, and stderr carries the
    // structured error line requireLlmProxyConfig emits.
    const { spawnSync } = await import('node:child_process')
    const scriptsDir = import.meta.dirname
    const res = spawnSync('node', [join(scriptsDir, '..', 'enrich-install-missions.mjs')], {
      env: { ...process.env, LLM_BASE_URL: '', LLM_API_KEY: '', TARGET_PROJECTS: 'nothing' },
      encoding: 'utf8',
    })
    expect(res.status).toBe(1)
    expect(res.stderr).toContain('LLM proxy configuration invalid')
  })
})

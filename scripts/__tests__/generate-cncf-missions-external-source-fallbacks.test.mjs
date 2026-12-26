/**
 * generate-cncf-missions-external-source-fallbacks.test.mjs
 *
 * In-process coverage for the external-source (Reddit / Stack Overflow /
 * GitHub Discussions) item loop's fallback arms in
 * scripts/generate-cncf-missions.mjs runGeneration() - the arms between
 * extractMission() and the mission write that the existing suites never
 * drive.
 *
 * Why this file exists: the runGeneration suite
 * (__tests__/generate-cncf-missions-runGeneration.test.mjs) drives the
 * happy external-source path once (a schema-valid, quality-passing
 * mission) and the built-in github-issues fallbacks (processed skip,
 * quality gate, details-null, create-fail, limit) - but every arm the
 * DAILY cncf-mission-gen.yml run can hit on a real external item sat at
 * zero assertions: 24 zero-hit lines on master 8df0f61 (local
 * CI_COVERAGE=1 npm test and CI run 51963402289's scripts-coverage
 * artifact agree line-for-line), all of them silent-skip or silent-error
 * counters, the exact drop-silently shape the report exists to prevent.
 *
 * The arms driven here, each with the contract a regression would break:
 *   - extractMission returning null: the canonical id is still marked
 *     processed (never retried forever) and nothing is generated;
 *   - a per-item throw: errors increment, the id is marked processed,
 *     and the run still exits through the 30% error-rate gate;
 *   - a search throw (the whole-source arm): the run records one error
 *     for the project and the source's state is NOT updated;
 *   - a fatal source-shape throw (the outer arm): the per-project error
 *     counter increments and the run continues to the report write;
 *   - the quality-score rejection: a thin mission scores below the
 *     threshold, is counted skipped, never written, and the id is marked
 *     processed;
 *   - the schema-invalid rejection: a quality-passing mission with a bad
 *     version string is counted skipped and never written;
 *   - the duplicate-slug skip for BOTH flows: the external arm and the
 *     built-in github-issues arm, through the real
 *     deduplicateAgainstExisting() readdirSync (a pre-created file in
 *     the per-test workdir, not a mock);
 *   - the non-dry-run write arm: the mission JSON lands on the injected
 *     writeFile with the quality score stamped into metadata.
 *
 * Same harness shape as the runGeneration suite: fake sourcesConfig,
 * seeded searchState, stub GitHub reads, in-memory writeFile, no-op
 * sleep, recording logger, and a saveState sink so nothing touches the
 * real checkout (the #4151 leak class).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runGeneration } from '../generate-cncf-missions.mjs'
import { slugify } from '../lib/text-utils.mjs'

// Only the external source matters here; the built-in flow's fallbacks
// are the runGeneration suite's, except the duplicate arm both flows
// share, driven below through the real fs.
const CONFIG = { sources: { reddit: { enabled: true } } }

// A schema-valid, quality-passing mission (score 88/100, above the 70
// threshold) - the same shape the runGeneration suite's external-source
// test uses, so the arms below fail only through the injected fault.
const GOOD_MISSION = JSON.parse("{\"version\": \"kc-mission-v1\", \"name\": \"fix-ingress-deadlock\", \"mission\": {\"title\": \"Fix ingress deadlock after node drain\", \"description\": \"The ingress controller deadlocks after a node drain because the leader-election lease is not released, so kubectl get pods shows containers stuck Terminating and traffic fails with 503 errors. Reproduce it by draining a worker node while traffic flows, then clear the lease and restart the controller pods so they re-elect a healthy leader.\", \"difficulty\": \"intermediate\", \"steps\": [{\"title\": \"Patch the deployment lease TTL\", \"description\": \"```bash\\nkubectl patch deployment ingress -n ingress --type=json -p 'op=replace'\\n```\"}, {\"title\": \"Delete the stale lease\", \"description\": \"```bash\\nkubectl delete lease ingress-leader -n ingress\\nkubectl get pods -n ingress -w\\n```\"}, {\"title\": \"Roll back if needed\", \"description\": \"```bash\\nkubectl rollout undo deployment/ingress -n ingress\\n```\"}], \"resolution\": {\"summary\": \"Patch the deployment to lower the lease TTL because the old lease never expires, delete the stale lease so a fresh leader election runs, and watch the pods until a new leader is elected; this prevents the deadlock from recurring on the next drain.\", \"steps\": [\"Patch lease TTL\", \"Delete stale lease\", \"Watch for new leader\"], \"codeSnippets\": [\"apiVersion: coordination.k8s.io/v1\\nkind: Lease\\nmetadata:\\n  name: ingress-leader\"]}}, \"metadata\": {\"difficulty\": \"advanced\", \"sourceUrl\": \"https://example.test/x\", \"sourceId\": \"reddit:abc\", \"tags\": [\"ingress\", \"leader-election\", \"node-drain\"], \"targetResourceKinds\": [\"Deployment\", \"Lease\"], \"reactions\": 25, \"cncfProjects\": [\"argo-cd\"]}}")

function makeLogger() {
  const errors = []
  const summaries = []
  return {
    logger: {
      info: () => {},
      warn: () => {},
      error: (m) => errors.push(String(m)),
      summary: (event, payload) => summaries.push({ event, payload }),
    },
    errors,
    summaries,
  }
}

function makeWriter() {
  const writes = []
  return { writes, fn: (path, data) => writes.push({ path, data }) }
}

// The built-in-flow stubs the runGeneration suite carries: no network,
// no state leak (saveState sink per #4151).
function makeStubs() {
  return {
    findIssues: async () => [],
    getDetails: async () => null,
    fetchDiffSummary: async () => '',
    sleepImpl: async () => {},
    createIssue: async () => null,
    saveState: () => {},
  }
}

// Builds a fake external source whose extractMission can be faulted.
function fakeSource({ extractMission, search } = {}) {
  return {
    id: 'reddit',
    builtin: false,
    instance: {
      search: search ?? (async () => ({ items: [{ data: { id: 'abc' } }], cursor: null })),
      canonicalId: (item) => `reddit:${item.data.id}`,
      extractMission: extractMission ?? (async () => GOOD_MISSION),
    },
  }
}

describe('generate-cncf-missions.mjs external-source fallback arms (in-process)', () => {
  let workdir
  let cwd
  let logSpy

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'cncf-gen-ext-'))
    cwd = process.cwd()
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    process.chdir(cwd)
    rmSync(workdir, { recursive: true, force: true })
    logSpy.mockRestore()
    vi.restoreAllMocks()
  })

  async function run({ source, env = {} } = {}) {
    const { logger, errors, summaries } = makeLogger()
    const writer = makeWriter()
    const state = { version: 1, projects: {} }
    const code = await runGeneration({
      env: { TARGET_PROJECTS: 'argo', ...env },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      initializeSourcesImpl: () => [source],
      ...makeStubs(),
    })
    return { code, errors, summaries, writer, state }
  }

  it('marks a null extractMission as processed without generating or erroring', async () => {
    // The extractor punting on an item must not retry it forever: the
    // canonical id lands in the search state, the counters stay clean.
    const { code, summaries, state } = await run({
      source: fakeSource({ extractMission: async () => null }),
    })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 0, errors: 0 })
    const redditState = state.projects['argoproj/argo-cd'].reddit
    expect(redditState.processedIds).toEqual(['reddit:abc'])
  })

  it('counts a per-item throw as an error, still marks the id processed, and trips the 30% gate', async () => {
    // One item, one throw: errors=1 of totalAttempted=1 exceeds 30%, so
    // the run exits 1 - the error-rate gate the workflow consumes.
    const { code, summaries, errors, state } = await run({
      source: fakeSource({ extractMission: async () => { throw new Error('extract boom') } }),
    })
    expect(code).toBe(1)
    expect(summaries[0].payload).toMatchObject({ generated: 0, errors: 1 })
    expect(errors.some((e) => e.includes('Error processing reddit:abc'))).toBe(true)
    const redditState = state.projects['argoproj/argo-cd'].reddit
    expect(redditState.processedIds).toEqual(['reddit:abc'])
  })

  it('records one project error on a whole-source search throw and leaves the source state unset', async () => {
    // A dead search must not write a source entry: there is nothing to
    // mark processed, and a written entry would pin a stale cursor.
    const { code, summaries, errors, state } = await run({
      source: fakeSource({ search: async () => { throw new Error('search boom') } }),
    })
    expect(code).toBe(1)
    expect(summaries[0].payload).toMatchObject({ generated: 0, errors: 1 })
    expect(errors.some((e) => e.includes('Search error for argo'))).toBe(true)
    expect(state.projects['argoproj/argo-cd']).toBeUndefined()
  })

  it('counts a fatal source-shape throw as a per-project error and still writes the report', async () => {
    // The outer catch: a source whose construction itself dies must not
    // kill the run before the report write the artifact upload collects.
    const { code, summaries, errors, writer } = await run({
      source: { id: 'reddit', builtin: false, get instance() { throw new Error('constructor died') } },
    })
    expect(code).toBe(1)
    expect(summaries[0].payload).toMatchObject({ generated: 0, errors: 1 })
    expect(errors.some((e) => e.includes('Fatal error for argo'))).toBe(true)
    expect(writer.writes.some((w) => w.path === join(workdir, 'generation-report.md'))).toBe(true)
  })

  it('skips a thin mission on the quality score, never writes it, and marks the id processed', async () => {
    // A mission with no steps, description or resolution scores 19/100,
    // below the 70 threshold: counted skipped, no file write.
    const thin = {
      version: 'kc-mission-v1', name: 'x',
      mission: { title: 'T', steps: [], description: '', resolution: {} },
      metadata: {},
    }
    const { code, summaries, writer, state } = await run({
      source: fakeSource({ extractMission: async () => thin }),
    })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
    expect(writer.writes.some((w) => w.path.endsWith('.json') && !w.path.includes('generation-report'))).toBe(false)
    expect(state.projects['argoproj/argo-cd'].reddit.processedIds).toEqual(['reddit:abc'])
  })

  it('skips a quality-passing mission whose schema is invalid, never writes it', async () => {
    // The schema check runs AFTER the quality gate: a rich mission with
    // a wrong version string passes scoring and must still be refused.
    const broken = { ...GOOD_MISSION, version: 'kc-mission-v2' }
    const { code, summaries, writer, state } = await run({
      source: fakeSource({ extractMission: async () => broken }),
    })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
    expect(writer.writes.some((w) => w.path.endsWith('.json') && !w.path.includes('generation-report'))).toBe(false)
    expect(state.projects['argoproj/argo-cd'].reddit.processedIds).toEqual(['reddit:abc'])
  })

  it('skips an external item whose slug already exists on disk, through the real dedup read', async () => {
    // deduplicateAgainstExisting reads the REAL fs (readdirSync on the
    // project dir): a pre-created file in the per-test workdir exercises
    // the arm without a mock, the same shape the source-helpers suite
    // uses for the helper itself. The id is marked processed (the file
    // existing IS the processed state for file-based sources).
    const projectDir = join(workdir, 'fixes', 'cncf-generated', 'argo')
    mkdirSync(projectDir, { recursive: true })
    const slug = slugify(`argo-reddit-${GOOD_MISSION.mission.title}`)
    writeFileSync(join(projectDir, `${slug}.json`), '{}')
    const { code, summaries, writer } = await run({ source: fakeSource() })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
    expect(writer.writes.some((w) => w.path.endsWith(`${slug}.json`))).toBe(false)
  })

  it('skips a built-in github-issues item whose slug already exists on disk', async () => {
    // The built-in flow's twin of the same arm (lines 492-495): the
    // issue is counted skipped and marked processed, never fetched.
    const projectDir = join(workdir, 'fixes', 'cncf-generated', 'argo')
    mkdirSync(projectDir, { recursive: true })
    const issue = {
      title: 'Helm upgrade leaves stale secrets', number: 2789, html_url: 'u',
      comments: 12, reactions: { total_count: 15 }, labels: [{ name: 'bug' }], body: 'b',
    }
    const slug = slugify(`argo-${issue.number}-${issue.title}`)
    writeFileSync(join(projectDir, `${slug}.json`), '{}')
    const { logger, summaries } = makeLogger()
    const state = { version: 1, projects: {} }
    const getDetails = vi.fn(async () => ({ issue, comments: [], linkedPR: null }))
    const code = await runGeneration({
      env: { TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: { sources: { 'github-issues': { enabled: true } } },
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: () => {},
      findIssues: async () => [issue],
      getDetails,
      fetchDiffSummary: async () => '',
      sleepImpl: async () => {},
      createIssue: async () => null,
      saveState: () => {},
    })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
    // The duplicate arm fires before getDetails: no fetch for a file
    // that already exists.
    expect(getDetails).not.toHaveBeenCalled()
    expect(state.projects['argoproj/argo-cd']['github-issues'].processedIds).toEqual(['gh:argoproj/argo-cd#2789'])
  })

  it('writes the mission JSON through the injected writeFile with the quality score stamped', async () => {
    // The non-dry-run write arm: the report write and the mission write
    // share the seam, so both are observable in-process. The score the
    // gate computed must land in metadata.qualityScore - the number the
    // score-and-merge flow later reads.
    const { code, writer } = await run({ source: fakeSource() })
    expect(code).toBe(0)
    const missionWrite = writer.writes.find(
      (w) => w.path.endsWith('.json') && !w.path.includes('generation-report'),
    )
    expect(missionWrite).toBeDefined()
    expect(missionWrite.path).toBe(
      join(workdir, 'fixes', 'cncf-generated', 'argo', 'argo-reddit-fix-ingress-deadlock-after-node-drain.json'),
    )
    const parsed = JSON.parse(missionWrite.data)
    expect(parsed.metadata.qualityScore).toBeGreaterThanOrEqual(70)
    expect(parsed.version).toBe('kc-mission-v1')
  })
})

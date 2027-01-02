/**
 * In-process orchestration coverage for runGeneration() (the main() seam) in
 * scripts/generate-cncf-missions.mjs.
 *
 * Follows the runCli convention issue #3398 established and its landed
 * precedents landed for the sibling scripts (fuzz-mission-scanner #3399,
 * fuzz-json-fixtures #3400, render-step-summary #3401,
 * render-ci-step-summary #3402, mission-content-validation #3406, and
 * mission-freshness-audit / check-exec-sites-ledger via #4029): v8 does not
 * attribute subprocess execution back to the parent, so main()'s whole
 * orchestration loop read as uncovered (161 missed lines, 38.78% of the
 * file) even though .github/workflows/cncf-mission-gen.yml drives it daily.
 *
 * Each test passes a fake sourcesConfig (so no RedditSource /
 * StackOverflowSource instance is constructed), a seeded searchState, stub
 * GitHub reads, an in-memory writeFile, a no-op sleep and a recording
 * logger, then asserts the contracts the workflow consumes:
 *   - the generation-report(-<batch>)?.md write the artifact upload collects
 *   - the cncf-mission-generation-summary structured event
 *   - the 30% error-rate exit-code gate
 *   - batch slicing and the empty-batch early return
 *   - per-source canonical-id/cursor updates in the search state (what
 *     merge-search-state.mjs merges across the matrix batches)
 *
 * makeStubs() also injects a recording saveState sink on every test: without
 * it the non-dry-run tests fall through to the real saveSearchState, which
 * writes search-state.json into process.cwd() — the scripts/ checkout —
 * because runGeneration's saveState call site does not honor the cwd seam
 * the report write does. The leak was real (a full-suite run left a scratch
 * search-state.json in scripts/ next to the tracked source), and the final
 * guard test below pins the fix: a non-dry-run run saves state through the
 * seam only, leaving nothing on disk outside the per-test workdir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { runGeneration } from '../generate-cncf-missions.mjs'
import { CNCF_MISSION_GENERATION_SUMMARY_ROWS } from '../lib/generation-run-summary.mjs'

// Only the built-in github-issues source: the external source classes have
// their own suites and would need network stubs irrelevant here.
const CONFIG = { sources: { 'github-issues': { enabled: true } } }

function mockIssue(overrides = {}) {
  return {
    title: 'Helm upgrade leaves stale secrets',
    body: 'After upgrading the chart, the upgrade leaves stale secrets behind.',
    labels: [{ name: 'bug' }],
    comments: 12,
    reactions: { total_count: 15 },
    html_url: 'https://github.com/argoproj/argo-cd/issues/2789',
    number: 2789,
    ...overrides,
  }
}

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

// A linked PR + one substantive comment whose extracted resolution passes
// passesQualityGate() (long problem, >100-char solution, English).
const GATING_PR = {
  number: 99,
  merged: true,
  body: '## Solution\n\nDelete the stale secrets before upgrading, then run the helm upgrade again so the chart recreates them with fresh owner references that it manages going forward.',
  pull_request: { url: 'https://api.github.com/repos/argoproj/argo-cd/pulls/99' },
}
const GATING_COMMENT = {
  body: 'The stale secrets keep the old owner references around. Delete them with kubectl delete secret -l app=argo-cd before running helm upgrade argocd argo/argo-cd, and the chart recreates them fresh every time.',
}

function makeStubs({ issues, details, createResult } = {}) {
  const calls = { findIssues: [], getDetails: [], diff: [], create: [], sleeps: [] }
  const savedStates = []
  return {
    savedStates,
    calls,
    findIssues: async (project) => {
      calls.findIssues.push(project.name)
      return issues || []
    },
    getDetails: async (owner, repo, number) => {
      calls.getDetails.push(`${owner}/${repo}#${number}`)
      if (typeof details === 'function') return details(number)
      if (details !== undefined) return details
      return { issue: mockIssue({ number }), comments: [GATING_COMMENT], linkedPR: GATING_PR }
    },
    fetchDiffSummary: async (owner, repo, number) => {
      calls.diff.push(`${owner}/${repo}#${number}`)
      return 'modified: values.yaml (+2/-1)'
    },
    sleepImpl: async (ms) => {
      calls.sleeps.push(ms)
    },
    createIssue: async (project, issue, res, linkedPR) => {
      calls.create.push({ project: project.name, number: issue.number })
      if (typeof createResult === 'function') return createResult(issue, res)
      if (createResult !== undefined) return createResult
      return { prNumber: 42, slug: 'x', url: 'https://github.com/kubestellar/console-kb/pull/42' }
    },
    // The state-save seam: without it the nine non-dry-run tests below
    // fall through to the real saveSearchState, which writes
    // search-state.json into process.cwd() — the scripts/ checkout —
    // because runGeneration's saveState call ignores the cwd seam (the
    // report write honors it, the state save does not). A recording
    // sink keeps every save in-process and observable.
    saveState: (s) => savedStates.push(s),
  }
}

const EMPTY_ENV = {}

describe('generate-cncf-missions.mjs runGeneration (in-process)', () => {
  let workdir
  let cwd
  let logSpy

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'cncf-gen-run-'))
    cwd = process.cwd()
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    process.chdir(cwd)
    rmSync(workdir, { recursive: true, force: true })
    logSpy.mockRestore()
    vi.restoreAllMocks()
  })

  it('warns when GITHUB_TOKEN is unset and still runs to completion', async () => {
    const { logger, warns, summaries } = makeLogger()
    const writer = makeWriter()

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: '',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      ...makeStubs(),
    })

    expect(code).toBe(0)
    expect(warns.map((w) => w.m)).toContain('Warning: GITHUB_TOKEN not set. API rate limits will be very low.')
    expect(summaries).toHaveLength(1)
    expect(summaries[0].event).toBe('cncf-mission-generation-summary')
    // The report is written even in a dry run; the search state is not saved.
    expect(writer.writes.some((w) => w.path === join(workdir, 'generation-report.md'))).toBe(true)
  })

  it('filters to TARGET_PROJECTS, creates Copilot issues, updates state and writes the report', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue()] })
    const writer = makeWriter()
    const state = { version: 1, projects: {} }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', MAX_COPILOT_ISSUES: '5' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      ...stubs,
    })
    const savedStates = stubs.savedStates

    expect(code).toBe(0)
    // Only the targeted project was searched, not all 264.
    expect(stubs.calls.findIssues).toEqual(['argo'])
    // One Copilot issue created for the one high-engagement issue found.
    expect(stubs.calls.create).toEqual([{ project: 'argo', number: 2789 }])
    // The canonical id was recorded in the search state.
    const githubState = state.projects['argoproj/argo-cd']['github-issues']
    expect(githubState.processedIds).toEqual(['gh:argoproj/argo-cd#2789'])
    expect(savedStates).toHaveLength(1)
    // The report records the generated mission count.
    const report = writer.writes.find((w) => w.path === join(workdir, 'generation-report.md'))
    expect(report).toBeDefined()
    expect(report.data).toContain('**Mission PRs created:** 1')
    // The structured summary the workflow renders.
    expect(summaries[0].payload).toMatchObject({
      batchIndex: -1,
      projectsProcessed: 1,
      generated: 1,
      skipped: 0,
      errors: 0,
    })
  })

  it('skips an already-processed issue via the search state without re-fetching it', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue()] })
    const state = {
      version: 1,
      projects: {
        'argoproj/argo-cd': {
          'github-issues': { lastSearched: null, processedIds: ['gh:argoproj/argo-cd#2789'], cursor: null },
        },
      },
    }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.calls.create).toEqual([])
    expect(stubs.calls.getDetails).toEqual([])
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
  })

  it('FORCE_RESCAN reprocesses an issue the state already knows', async () => {
    const { logger } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue()] })
    const state = {
      version: 1,
      projects: {
        'argoproj/argo-cd': {
          'github-issues': { lastSearched: null, processedIds: ['gh:argoproj/argo-cd#2789'], cursor: null },
        },
      },
    }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', FORCE_RESCAN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.calls.create).toHaveLength(1)
  })

  it('skips an issue whose extracted resolution fails the quality gate', async () => {
    const { logger, summaries } = makeLogger()
    // No linked PR and no substantive comments: the extracted resolution
    // has an empty solution, which fails passesQualityGate(), so no Copilot
    // issue is created and the canonical id is still marked processed.
    const stubs = makeStubs({
      issues: [mockIssue({ number: 11 })],
      details: { issue: mockIssue({ number: 11 }), comments: [], linkedPR: null },
    })

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.calls.create).toEqual([])
    expect(summaries[0].payload).toMatchObject({ generated: 0, errors: 0 })
  })

  it('counts per-issue errors and exits 1 when the error rate exceeds 30%', async () => {
    const { logger, summaries, errors } = makeLogger()
    const stubs = makeStubs({
      issues: [mockIssue({ number: 1 }), mockIssue({ number: 2 }), mockIssue({ number: 3 })],
      details: () => {
        throw new Error('boom')
      },
    })

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(1)
    expect(summaries[0].payload).toMatchObject({ generated: 0, errors: 3 })
    expect(errors.some((e) => String(e.m).includes('Error processing issue'))).toBe(true)
  })

  it('writes the batch-named report and returns 0 for an out-of-range batch', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()
    const stubs = makeStubs()

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', BATCH_INDEX: '999', BATCH_SIZE: '20' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      ...stubs,
    })

    expect(code).toBe(0)
    const report = writer.writes.find((w) => w.path === join(workdir, 'generation-report-999.md'))
    expect(report).toBeDefined()
    expect(stubs.calls.findIssues).toEqual([])
    expect(summaries[0].payload).toMatchObject({ batchIndex: 999, projectsProcessed: 0 })
  })

  it('treats an empty-string BATCH_INDEX as unbatched, not NaN (the #4426 pin)', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()
    const stubs = makeStubs({ issues: [mockIssue()] })

    // A workflow-matrix regression can hand the generator an empty-string
    // BATCH_INDEX (the sentinel .github/workflows/cncf-mission-gen.yml's
    // `is_targeted == 'true' && '' || matrix.batch` expression intends for
    // unbatched runs). The guarded parser maps '' to null (unbatched, whole
    // targeted list); the unguarded shape this test must NOT regress to
    // parses '' to NaN, and slice(NaN, NaN + size) yields a silent
    // zero-project batch that writes generation-report-NaN.md, records
    // batchIndex NaN and still exits 0 (issue #4426, the #4420 class).
    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', BATCH_INDEX: '', BATCH_SIZE: '20' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: writer.fn,
      ...stubs,
    })

    expect(code).toBe(0)
    // Unbatched: the targeted project is searched, not zero projects.
    expect(stubs.calls.findIssues).toEqual(['argo'])
    // The unbatched report name (never a NaN suffix) and record: the summary
    // encodes an unbatched run as batchIndex -1, never NaN.
    expect(writer.writes.some((w) => w.path === join(workdir, 'generation-report.md'))).toBe(true)
    expect(writer.writes.some((w) => w.path === join(workdir, 'generation-report-NaN.md'))).toBe(false)
    expect(summaries[0].payload).toMatchObject({ batchIndex: -1, projectsProcessed: 1 })
  })

  it('records the canonical id even when Copilot issue creation fails', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue({ number: 55 })], createResult: null })

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 1, errors: 0 })
  })

  it('skips an issue when getIssueDetails returns null (details unavailable)', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs({
      issues: [mockIssue({ number: 7 })],
      details: null,
    })

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    // The issue is not counted in any bucket: it is retried next run.
    expect(code).toBe(0)
    expect(stubs.calls.create).toEqual([])
    expect(summaries[0].payload).toMatchObject({ generated: 0, skipped: 0, errors: 0 })
  })

  it('stops creating Copilot issues once MAX_COPILOT_ISSUES is reached', async () => {
    const { logger, summaries } = makeLogger()
    const issues = [mockIssue({ number: 1 }), mockIssue({ number: 2 })]
    const stubs = makeStubs({ issues })

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', MAX_COPILOT_ISSUES: '1' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    // Only the first issue creates a Copilot issue; the second hits the limit.
    expect(stubs.calls.create).toEqual([{ project: 'argo', number: 1 }])
    expect(summaries[0].payload).toMatchObject({ generated: 1 })
  })

  it('filters sources by ENABLED_SOURCES so an excluded source never runs', async () => {
    const { logger } = makeLogger()
    const stubs = makeStubs()

    await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', ENABLED_SOURCES: 'reddit' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    // github-issues was disabled by ENABLED_SOURCES, so no issue search ran.
    expect(stubs.calls.findIssues).toEqual([])
  })

  it('drives an external (non-builtin) source and records its canonical id and cursor', async () => {
    const { logger, summaries } = makeLogger()
    const state = { version: 1, projects: {} }

    const searchedWith = []
    // A schema-valid, quality-passing mission (score 89/100, above the 70
    // threshold) so the external-source write path is reached.
    const mission = JSON.parse("{\"version\": \"kc-mission-v1\", \"name\": \"fix-ingress-deadlock\", \"mission\": {\"title\": \"Fix ingress deadlock after node drain\", \"description\": \"The ingress controller deadlocks after a node drain because the leader-election lease is not released, so kubectl get pods shows containers stuck Terminating and traffic fails with 503 errors. Reproduce it by draining a worker node while traffic flows, then clear the lease and restart the controller pods so they re-elect a healthy leader.\", \"difficulty\": \"intermediate\", \"steps\": [{\"title\": \"Patch the deployment lease TTL\", \"description\": \"```bash\\nkubectl patch deployment ingress -n ingress --type=json -p 'op=replace'\\n```\"}, {\"title\": \"Delete the stale lease\", \"description\": \"```bash\\nkubectl delete lease ingress-leader -n ingress\\nkubectl get pods -n ingress -w\\n```\"}, {\"title\": \"Roll back if needed\", \"description\": \"```bash\\nkubectl rollout undo deployment/ingress -n ingress\\n```\"}], \"resolution\": {\"summary\": \"Patch the deployment to lower the lease TTL because the old lease never expires, delete the stale lease so a fresh leader election runs, and watch the pods until a new leader is elected; this prevents the deadlock from recurring on the next drain.\", \"steps\": [\"Patch lease TTL\", \"Delete stale lease\", \"Watch for new leader\"], \"codeSnippets\": [\"apiVersion: coordination.k8s.io/v1\\nkind: Lease\\nmetadata:\\n  name: ingress-leader\"]}}, \"metadata\": {\"difficulty\": \"advanced\", \"sourceUrl\": \"https://example.test/x\", \"sourceId\": \"reddit:abc\", \"tags\": [\"ingress\", \"leader-election\", \"node-drain\"], \"targetResourceKinds\": [\"Deployment\", \"Lease\"], \"reactions\": 25, \"cncfProjects\": [\"argo-cd\"]}}")
    const fakeSource = {
      id: 'reddit',
      builtin: false,
      instance: {
        search: async (project) => {
          searchedWith.push(project.name)
          return { items: [{ data: { id: 'abc' } }], cursor: 'cur-1' }
        },
        canonicalId: (item) => `reddit:${item.data.id}`,
        extractMission: async () => mission,
      },
    }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: { sources: { reddit: { enabled: true } } },
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      initializeSourcesImpl: () => [fakeSource],
      ...makeStubs(),
    })

    expect(code).toBe(0)
    expect(searchedWith).toEqual(['argo'])
    const redditState = state.projects['argoproj/argo-cd'].reddit
    expect(redditState.processedIds).toEqual(['reddit:abc'])
    expect(redditState.cursor).toBe('cur-1')
    expect(summaries[0].payload).toMatchObject({ generated: 1 })
  })

  it('leaves no search-state.json outside the workdir: the non-dry-run save goes through the injected seam only', async () => {
    // The regression guard for the artifact leak this suite used to have:
    // before makeStubs() carried a saveState sink, the nine non-dry-run
    // tests fell through to the real saveSearchState, whose default
    // baseDir is process.cwd() — the scripts/ checkout — so every
    // full-suite run (local and CI) left a scratch search-state.json
    // next to the tracked source. The save must be observable through
    // the seam (exactly one save, the state object the run mutated)
    // and must put nothing on disk outside the per-test workdir.
    const { logger } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue()] })
    const state = { version: 1, projects: {} }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: state,
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(stubs.savedStates).toHaveLength(1)
    expect(stubs.savedStates[0]).toBe(state)
    // Nothing on disk in this suite's own directory (where the leak
    // used to land) nor in the process cwd the seam would have used.
    const suiteDir = dirname(resolve(import.meta.url.replace('file://', '')))
    expect(existsSync(join(suiteDir, 'search-state.json'))).toBe(false)
    expect(existsSync(join(process.cwd(), 'search-state.json'))).toBe(false)
  })

  // ── The $GITHUB_STEP_SUMMARY table (issue #4450) ──────────────────
  //
  // The generator's workflow greps `**Mission PRs created:**`
  // markdown out of the free-text report and loses batchIndex and
  // durationMs entirely; the table the run itself appends is the
  // run's only bounded Summary-tab surface. The appendTable seam
  // mirrors the report-write seam (injectable, in-process).
  function makeTableSink() {
    const tables = []
    return {
      tables,
      appendTable: ({ title, rows, record }) => tables.push({ title, rows, record }),
    }
  }

  it('appends the step-summary table after the record on the completion path', async () => {
    const { logger, summaries } = makeLogger()
    const stubs = makeStubs({ issues: [mockIssue()] })
    const sink = makeTableSink()

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
      ...sink,
    })

    expect(code).toBe(0)
    expect(sink.tables).toHaveLength(1)
    const table = sink.tables[0]
    expect(table.title).toBe('🌱 CNCF Mission Generation Summary')
    expect(table.rows).toEqual(CNCF_MISSION_GENERATION_SUMMARY_ROWS)
    // The table's record IS the emitted summary record (one shape,
    // two surfaces): every field the JSON line carries, the table
    // carries too, so batchIndex and durationMs are no longer
    // Summary-tab-invisible.
    expect(table.record).toEqual(summaries[0].payload)
    expect(table.record.batchIndex).toBe(-1)
    expect(table.record.projectsProcessed).toBe(1)
    expect(typeof table.record.durationMs).toBe('number')
  })

  it('appends the table on the empty-batch early return too', async () => {
    // The out-of-range batch shape: a matrix batch that legitimately
    // processes zero projects must read as that from the Summary tab,
    // not as a run that left nothing behind.
    const { logger, summaries } = makeLogger()
    const sink = makeTableSink()

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', BATCH_INDEX: '999', BATCH_SIZE: '20' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...makeStubs(),
      ...sink,
    })

    expect(code).toBe(0)
    expect(sink.tables).toHaveLength(1)
    expect(sink.tables[0].record).toEqual(summaries[0].payload)
    expect(sink.tables[0].record).toMatchObject({ batchIndex: 999, projectsProcessed: 0 })
  })

  it('the real default seam writes the table to $GITHUB_STEP_SUMMARY and is a no-op when unset', async () => {
    // The default appendTable (appendGenerationSummaryTable): with
    // the env var set, the run leaves the two-column markdown in the
    // file the runner provides; with it unset, nothing is written
    // and nothing throws.
    const { logger } = makeLogger()
    const dir = mkdtempSync(join(tmpdir(), 'cncf-gen-summary-'))
    const stepSummaryPath = join(dir, 'step-summary.md')
    writeFileSync(stepSummaryPath, '')
    try {
      const prev = process.env.GITHUB_STEP_SUMMARY
      process.env.GITHUB_STEP_SUMMARY = stepSummaryPath
      let code
      try {
        code = await runGeneration({
          env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true', GITHUB_STEP_SUMMARY: stepSummaryPath },
          githubToken: 'token',
          sourcesConfig: CONFIG,
          searchState: { version: 1, projects: {} },
          cwd: workdir,
          logger,
          writeFile: makeWriter().fn,
          ...makeStubs(),
        })
      } finally {
        if (prev === undefined) delete process.env.GITHUB_STEP_SUMMARY
        else process.env.GITHUB_STEP_SUMMARY = prev
      }
      expect(code).toBe(0)
      const table = readFileSync(stepSummaryPath, 'utf8')
      expect(table).toContain('## 🌱 CNCF Mission Generation Summary')
      expect(table).toContain('| Metric | Value |')
      expect(table).toContain('| Projects processed | 1 |')
      expect(table).toContain('| Mission PRs created | 0 |')

      // Unset: the same run writes nothing more and does not throw.
      const before = readFileSync(stepSummaryPath, 'utf8')
      await runGeneration({
        env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
        githubToken: 'token',
        sourcesConfig: CONFIG,
        searchState: { version: 1, projects: {} },
        cwd: workdir,
        logger,
        writeFile: makeWriter().fn,
        ...makeStubs(),
      })
      expect(readFileSync(stepSummaryPath, 'utf8')).toBe(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes the github-issues source config through to findIssues (console-kb#4575)', async () => {
    // The yaml's github-issues block is the tuning surface its header claims
    // only if runGeneration hands source.config to the injected findIssues -
    // before the wiring, findIssues(project) was called with the project
    // alone and every threshold key in the yaml was dead configuration.
    const findIssuesConfigs = []
    const stubs = makeStubs()
    stubs.findIssues = async (project, config) => {
      findIssuesConfigs.push(config)
      return []
    }
    const { logger } = makeLogger()
    const yamlConfig = {
      sources: {
        'github-issues': {
          enabled: true,
          minReactions: 10,
          minComments: 10,
          maxPerProject: 20,
          searchWindow: '90d',
          rateLimitDelay: 200,
        },
      },
    }

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: yamlConfig,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    expect(findIssuesConfigs).toHaveLength(1)
    expect(findIssuesConfigs[0]).toBe(yamlConfig.sources['github-issues'])
  })

  it('falls back to an empty config object for a source entry that carries none', async () => {
    // The minimal { enabled: true } entry (this suite's own CONFIG shape)
    // must not pass undefined through: the client's options resolution
    // treats undefined and {} the same, and the call site's || {} keeps
    // that contract even for hand-written configs.
    const findIssuesConfigs = []
    const stubs = makeStubs()
    stubs.findIssues = async (project, config) => {
      findIssuesConfigs.push(config)
      return []
    }
    const { logger } = makeLogger()

    const code = await runGeneration({
      env: { ...EMPTY_ENV, TARGET_PROJECTS: 'argo', DRY_RUN: 'true' },
      githubToken: 'token',
      sourcesConfig: CONFIG,
      searchState: { version: 1, projects: {} },
      cwd: workdir,
      logger,
      writeFile: makeWriter().fn,
      ...stubs,
    })

    expect(code).toBe(0)
    // The config rides through as the source entry itself ({ enabled:
    // true }): the client's option resolution reads only the threshold
    // keys, so an entry without them resolves to the defaults.
    expect(findIssuesConfigs).toEqual([{ enabled: true }])
  })
})

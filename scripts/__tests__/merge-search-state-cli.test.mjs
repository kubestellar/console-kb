/**
 * merge-search-state-cli.test.mjs
 *
 * The pure merge algorithm in lib/search-state-merge.mjs is already unit-tested
 * via search-state-merge.test.mjs, but the CLI wrapper — scripts/merge-search-state.mjs,
 * which is what .github/workflows/cncf-mission-gen.yml actually invokes (see the
 * "Merge search state files" step, kubestellar/console-kb#3197) — was at 0% coverage.
 *
 * A regression in the wrapper (wrong glob for search-state-<N>.json, wrong output
 * path, swallowed JSON error, wrong stdout summary) would silently corrupt the
 * merged search-state.json in production while the pure-algorithm tests all
 * still pass. These tests spawn the CLI the same way CI does — in a tempdir
 * with real fixture files on disk — and assert the on-disk result.
 *
 * Mirrors the spawnSync + tempdir pattern already used by
 * render-ci-step-summary-cli.test.mjs.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, existsSync, closeSync, openSync } from 'fs'
import { tmpdir } from 'os'
import { resolve, dirname, join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPT = resolve(__dirname, '..', 'merge-search-state.mjs')
const SCRIPT_URL = pathToFileURL(SCRIPT).href

// Import the CLI script in-process with cwd set to `cwd`, using a
// cache-busting query so `main()` re-runs against fresh fixtures on each call
// and its executed lines are attributed to this file by v8 coverage
// (spawn-based tests would run in a subprocess and be invisible to the
// coverage collector).
async function runIn(cwd) {
  const prevCwd = process.cwd()
  const logs = []
  const stdoutWrites = []
  const stderrWrites = []
  const exit = { called: false, code: 0 }
  const logSpy = vi.spyOn(console, 'log').mockImplementation((m) => logs.push(String(m)))
  // The shared structured logger (scripts/lib/logger.mjs) writes both its
  // per-event JSON lines (stderr) and its summary() records (stdout)
  // directly to the process streams instead of console.* — see #3599 —
  // so the search-state-merge-summary record needs the stdout spy too.
  const stdoutSpy = vi.spyOn(process.stdout, 'write').mockImplementation((m) => {
    stdoutWrites.push(String(m))
    return true
  })
  const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((m) => {
    stderrWrites.push(String(m))
    return true
  })
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
    exit.called = true
    exit.code = Number(code)
    throw new Error('__PROCESS_EXIT__')
  })
  process.chdir(cwd)
  try {
    try {
      await import(`${SCRIPT_URL}?t=${Date.now()}-${Math.random()}`)
    } catch (e) {
      if (e.message !== '__PROCESS_EXIT__') throw e
    }
    const status = exit.called ? exit.code : 0
    return {
      status,
      stdout: logs.join('\n'),
      record: stdoutWrites.join('\n'),
      stderr: stderrWrites.join('\n'),
    }
  } finally {
    process.chdir(prevCwd)
    logSpy.mockRestore()
    stdoutSpy.mockRestore()
    stderrSpy.mockRestore()
    exitSpy.mockRestore()
  }
}

describe('merge-search-state.mjs CLI', () => {
  let workdir

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'merge-search-state-cli-'))
  })

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true })
  })

  it('merges a base search-state.json with two batch files and writes back to search-state.json', async () => {
    writeFileSync(
      join(workdir, 'search-state.json'),
      JSON.stringify({
        version: 1,
        lastUpdated: '2020-01-01T00:00:00.000Z',
        projects: {
          'foo/bar': {
            github: { processedIds: ['a'], lastSearched: '2020-01-01', cursor: 'c0' },
          },
        },
      }),
    )
    writeFileSync(
      join(workdir, 'search-state-1.json'),
      JSON.stringify({
        projects: {
          'foo/bar': {
            github: { processedIds: ['b'], lastSearched: '2021-01-01', cursor: 'c1' },
          },
        },
      }),
    )
    writeFileSync(
      join(workdir, 'search-state-2.json'),
      JSON.stringify({
        projects: {
          'baz/qux': {
            reddit: { processedIds: ['x'], lastSearched: '2022-06-15' },
          },
        },
      }),
    )

    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain('Merged search state: 2 projects')

    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(Object.keys(merged.projects).sort()).toEqual(['baz/qux', 'foo/bar'])

    const fooGithub = merged.projects['foo/bar'].github
    expect([...fooGithub.processedIds].sort()).toEqual(['a', 'b'])
    expect(fooGithub.lastSearched).toBe('2021-01-01')
    expect(fooGithub.cursor).toBe('c1')

    expect(merged.projects['baz/qux'].reddit.processedIds).toEqual(['x'])
  })

  it('runs with no base search-state.json — only per-batch files present — and still produces a merged file', async () => {
    writeFileSync(
      join(workdir, 'search-state-10.json'),
      JSON.stringify({
        projects: {
          'only/batch': {
            stackoverflow: { processedIds: ['s1', 's2'], lastSearched: '2023-03-03' },
          },
        },
      }),
    )

    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Merged search state: 1 projects')

    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(merged.projects['only/batch'].stackoverflow.processedIds).toEqual(['s1', 's2'])
  })

  it('runs with no inputs at all and writes an empty projects map — 0 projects reported', async () => {
    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Merged search state: 0 projects')

    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(merged.projects).toEqual({})
  })

  it('self-heals from an invalid base search-state.json: preserves it as .corrupt-<ts>, warns, and still merges incoming batches', async () => {
    writeFileSync(join(workdir, 'search-state.json'), '{ this is not valid json')
    writeFileSync(
      join(workdir, 'search-state-3.json'),
      JSON.stringify({
        projects: {
          'from/batch': {
            github: { processedIds: ['g'] },
          },
        },
      }),
    )

    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('Error parsing search-state.json')
    expect(result.stderr).toContain('treating base as empty and continuing')
    expect(result.stdout).toContain('Merged search state: 1 projects')

    // The clean merged output overwrites search-state.json.
    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(merged.projects['from/batch'].github.processedIds).toEqual(['g'])

    // And the original corrupt bytes are preserved under a timestamped name
    // (the "Commit search state" step in cncf-mission-gen.yml only stages
    // `search-state.json`, so this preserved file stays out of git history
    // while remaining available on the runner for triage).
    const preserved = readdirSync(workdir).filter((f) =>
      /^search-state\.json\.corrupt-/.test(f),
    )
    expect(preserved).toHaveLength(1)
    expect(readFileSync(join(workdir, preserved[0]), 'utf8')).toBe('{ this is not valid json')
  })

  it('appends a job-summary warning when GITHUB_STEP_SUMMARY is set and the base is corrupt', async () => {
    writeFileSync(join(workdir, 'search-state.json'), 'not json at all')
    const summaryPath = join(workdir, 'step-summary.md')
    closeSync(openSync(summaryPath, 'w'))
    const prevSummary = process.env.GITHUB_STEP_SUMMARY
    process.env.GITHUB_STEP_SUMMARY = summaryPath
    try {
      const result = await runIn(workdir)
      expect(result.status).toBe(0)

      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('search-state.json self-healed from corrupt base')
      expect(summary).toContain('incident-response-search-state-corruption.md')
    } finally {
      if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY
      else process.env.GITHUB_STEP_SUMMARY = prevSummary
    }
  })

  it('does not write a job-summary warning when the base search-state.json is valid (only the record table)', async () => {
    // Before the search-state-merge-summary record, a valid base wrote
    // NOTHING to the job summary; now the run appends exactly its own
    // bounded table and no corrupt-base warning beside it. The old
    // assertion (summary === '') was the gap this record closes: the
    // healthy path left the step's whole story in the one free-text
    // stdout line.
    writeFileSync(
      join(workdir, 'search-state.json'),
      JSON.stringify({ projects: { 'ok/repo': { github: { processedIds: ['a'] } } } }),
    )
    const summaryPath = join(workdir, 'step-summary.md')
    // Create the summary with a plain write rather than
    // closeSync(openSync(path, 'w')): openSync is an access whose
    // result can go stale before the read below (the CLI appends by
    // path between them), the check-then-use shape CodeQL's
    // file-system-race query flags on this test (console 0b925d2ac
    // is the repo-family precedent for dropping the shape).
    writeFileSync(summaryPath, '')
    const prevSummary = process.env.GITHUB_STEP_SUMMARY
    process.env.GITHUB_STEP_SUMMARY = summaryPath
    try {
      const result = await runIn(workdir)
      expect(result.status).toBe(0)
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('## Search State Merge')
      expect(summary).toContain('| Status | pass |')
      expect(summary).toContain('| Base projects | 1 |')
      expect(summary).toContain('| Merged projects | 1 |')
      // The corrupt-base warnings stay on the corrupt paths only.
      expect(summary).not.toContain('self-healed')
      expect(summary).not.toContain('guard tripped')
    } finally {
      if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY
      else process.env.GITHUB_STEP_SUMMARY = prevSummary
    }
  })

  it('warns to stderr about an unparseable batch file and continues with the remaining batches', async () => {
    writeFileSync(join(workdir, 'search-state-4.json'), '{ broken')
    writeFileSync(
      join(workdir, 'search-state-5.json'),
      JSON.stringify({
        projects: {
          'good/one': {
            github: { processedIds: ['ok'] },
          },
        },
      }),
    )

    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('Error merging search-state-4.json')
    expect(result.stdout).toContain('Merged search state: 1 projects')

    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(merged.projects['good/one'].github.processedIds).toEqual(['ok'])
  })

  // The corrupt-base guard (issue kubestellar/console-kb#4176): the torn-read
  // shape the collect job actually sees is one COMPLETE state document plus
  // trailing bytes from a second concurrent writer (14 batch artifacts all
  // extract onto the same search-state.json path under
  // download-artifact@merge-multiple), and the pre-guard self-heal erased the
  // whole ledger from that single bad read (48 wipe events in the ledger's
  // history; 2026-12-11 run 48744631449: 60 projects / 571 processedIds -> 0
  // in commit 47ed64f5).
  describe('corrupt-base guard (issue #4176)', () => {
    /**
     * Builds the torn-read shape: a valid state document for `n` projects,
     * newline-terminated, followed by the trailing bytes a second writer
     * leaves behind (the closing fragments that made the Dec-11/Dec-7
     * incident files unparseable at "position <len-3>").
     */
    function tornBase(n) {
      const state = {
        version: 1,
        lastUpdated: '2026-12-10T06:34:32.276Z',
        projects: Object.fromEntries(
          Array.from({ length: n }, (_, i) => [
            `proj${i}/repo`,
            { github: { processedIds: [`id${i}a`, `id${i}b`], lastSearched: '2026-12-01' } },
          ]),
        ),
      }
      return `${JSON.stringify(state, null, 2)}\n}`
    }

    it('exits 1 on a torn base carrying a real ledger (60 projects): the run stops for triage instead of erasing it', async () => {
      writeFileSync(join(workdir, 'search-state.json'), tornBase(60))

      const result = await runIn(workdir)

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('refusing to self-heal')
      expect(result.stderr).toContain('60 projects')
      // The summary names the guard, not the self-heal.
      // The corrupt bytes are still preserved for triage.
      const preserved = readdirSync(workdir).filter((f) =>
        /^search-state\.json\.corrupt-/.test(f),
      )
      expect(preserved).toHaveLength(1)
      expect(readFileSync(join(workdir, preserved[0]), 'utf8')).toBe(tornBase(60))
    })

    it('does not overwrite search-state.json when the guard trips (no empty state is written for the commit step to push)', async () => {
      const torn = tornBase(40)
      writeFileSync(join(workdir, 'search-state.json'), torn)

      const result = await runIn(workdir)

      expect(result.status).toBe(1)
      // The base was renamed to the preserved copy; no fresh empty state
      // took its place, so the "Commit search state" step's
      // `git diff --quiet search-state.json` sees only the rename (which it
      // never stages) and pushes nothing.
      expect(existsSync(join(workdir, 'search-state.json'))).toBe(false)
    })

    it("posts the guard's job-summary warning when GITHUB_STEP_SUMMARY is set and the base is a real ledger", async () => {
      writeFileSync(join(workdir, 'search-state.json'), tornBase(5))
      const summaryPath = join(workdir, 'step-summary.md')
      // Create the summary with a plain write rather than
      // closeSync(openSync(path, 'w')): openSync is an access whose
      // result can go stale before the read below (the CLI appends by
      // path between them), the check-then-use shape CodeQL's
      // file-system-race query flags on this test (console 0b925d2ac
      // is the repo-family precedent for dropping the shape). A
      // create-by-write followed by the awaited CLI's append and one
      // read of the final bytes has no probe to go stale.
      writeFileSync(summaryPath, '')
      const prevSummary = process.env.GITHUB_STEP_SUMMARY
      process.env.GITHUB_STEP_SUMMARY = summaryPath
      try {
        const result = await runIn(workdir)
        expect(result.status).toBe(1)

        const summary = readFileSync(summaryPath, 'utf8')
        expect(summary).toContain('corrupt-base guard tripped')
        expect(summary).toContain('#4176')
      } finally {
        if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY
        else process.env.GITHUB_STEP_SUMMARY = prevSummary
      }
    })

    it('self-heals a torn base below the ledger threshold (1 project): the #3568 wedge fix stands when there is nothing to erase', async () => {
      writeFileSync(
        join(workdir, 'search-state.json'),
        `${JSON.stringify({
          version: 1,
          projects: { 'one/proj': { github: { processedIds: ['x'] } } },
        })}\n}`,
      )

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      expect(result.stderr).toContain('treating base as empty and continuing')
      expect(result.stderr).toContain('below the 2-project ledger threshold')

      const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
      expect(merged.projects).toEqual({})
    })

    it('salvages the project count from a two-document concatenation (the Dec-7 run-47760600773 shape)', async () => {
      const doc1 = JSON.stringify({
        version: 1,
        projects: Object.fromEntries(
          Array.from({ length: 40 }, (_, i) => [`p${i}/r`, { github: { processedIds: [`i${i}`] } }]),
        ),
      })
      const doc2 = JSON.stringify({ version: 1, projects: { 'other/repo': { github: { processedIds: ['y'] } } } })
      writeFileSync(join(workdir, 'search-state.json'), `${doc1}\n${doc2}`)

      const result = await runIn(workdir)

      expect(result.status).toBe(1)
      expect(result.stderr).toContain('40 projects')
      expect(result.stderr).toContain('refusing to self-heal')
    })

    it('self-heals when the torn prefix parses to a non-state value (an array): nothing to salvage', async () => {
      writeFileSync(join(workdir, 'search-state.json'), '[1, 2, 3]}')

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      expect(result.stderr).toContain('treating base as empty and continuing')
      expect(result.stderr).toContain('0 project(s)')
    })

    it('self-heals when the torn prefix closes but does not parse: no salvageable ledger', async () => {
      // First balanced value is '{"a":}' — invalid JSON — so the prefix
      // parse throws and the salvage returns nothing.
      writeFileSync(join(workdir, 'search-state.json'), '{"a":} trailing')

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      expect(result.stderr).toContain('treating base as empty and continuing')
      expect(result.stderr).toContain('0 project(s)')
    })
  })

  it('ignores files that do not match the search-state-<N>.json pattern', async () => {
    writeFileSync(
      join(workdir, 'search-state-notanumber.json'),
      JSON.stringify({
        projects: { 'should/be/ignored': { github: { processedIds: ['nope'] } } },
      }),
    )
    writeFileSync(
      join(workdir, 'search-state-backup.json'),
      JSON.stringify({
        projects: { 'also/ignored': { github: { processedIds: ['nope'] } } },
      }),
    )
    writeFileSync(join(workdir, 'unrelated.json'), '{"projects":{"x/y":{"github":{"processedIds":["z"]}}}}')

    const result = await runIn(workdir)

    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Merged search state: 0 projects')

    const merged = JSON.parse(readFileSync(join(workdir, 'search-state.json'), 'utf8'))
    expect(merged.projects).toEqual({})
    // Base file was overwritten
    expect(existsSync(join(workdir, 'search-state.json'))).toBe(true)
  })

  describe('search-state-merge-summary record (the workflow-invoked CLI\'s structured output)', () => {
    it('emits the pass record on the healthy path: base projects, batch files, and merged count', async () => {
      writeFileSync(
        join(workdir, 'search-state.json'),
        JSON.stringify({
          version: 1,
          lastUpdated: '2020-01-01T00:00:00.000Z',
          projects: {
            'foo/bar': { github: { processedIds: ['a'], lastSearched: '2020-01-01' } },
          },
        }),
      )
      writeFileSync(
        join(workdir, 'search-state-0.json'),
        JSON.stringify({
          projects: {
            'baz/qux': { reddit: { processedIds: ['x'], lastSearched: '2022-06-15' } },
          },
        }),
      )

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      // The record is one bounded JSON line on stdout beside the
      // free-text line, through the shared summary() helper.
      const line = result.record
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('{"event":"search-state-merge-summary"'))
      expect(line).toBeTruthy()
      const record = JSON.parse(line)
      expect(record).toEqual({
        event: 'search-state-merge-summary',
        level: 'info',
        status: 'pass',
        base_projects: 1,
        batch_files: 1,
        batch_parse_failures: 0,
        merged_projects: 2,
      })
    })

    it('aggregates the per-batch parse failures into the record (the count the log.warn lines never totaled)', async () => {
      writeFileSync(join(workdir, 'search-state-0.json'), '{ broken')
      writeFileSync(join(workdir, 'search-state-1.json'), 'also not json')
      writeFileSync(
        join(workdir, 'search-state-2.json'),
        JSON.stringify({
          projects: { 'ok/repo': { github: { processedIds: ['a'] } } },
        }),
      )

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      const line = result.record
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('{"event":"search-state-merge-summary"'))
      const record = JSON.parse(line)
      expect(record.batch_files).toBe(3)
      expect(record.batch_parse_failures).toBe(2)
      expect(record.status).toBe('pass')
      expect(record.merged_projects).toBe(1)
    })

    it('emits the self_heal record at info level when the corrupt base is below the ledger threshold', async () => {
      writeFileSync(join(workdir, 'search-state.json'), 'not json at all')
      writeFileSync(
        join(workdir, 'search-state-0.json'),
        JSON.stringify({
          projects: { 'fresh/repo': { github: { processedIds: ['a'] } } },
        }),
      )

      const result = await runIn(workdir)

      expect(result.status).toBe(0)
      const line = result.record
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('{"event":"search-state-merge-summary"'))
      const record = JSON.parse(line)
      // A self-heal is the #3568 wedge fix firing, not a merge
      // failure: info level, so a wired step does not redden a run
      // the guard correctly self-healed.
      expect(record.level).toBe('info')
      expect(record.status).toBe('self_heal')
      expect(record.base_projects).toBe(0)
      expect(record.merged_projects).toBe(1)
    })

    it('emits the guard_tripped record BEFORE the exit 1 (emit-before-exit, the patrol-summary contract)', async () => {
      // A torn base carrying a real ledger: the guard refuses to
      // self-heal and the run stops for triage, but the record - the
      // one artifact naming the salvaged ledger size - must ride the
      // failed path too.
      const state = {
        version: 1,
        lastUpdated: '2026-12-10T06:34:32.276Z',
        projects: Object.fromEntries(
          Array.from({ length: 60 }, (_, i) => [
            `proj${i}/repo`,
            { github: { processedIds: [`id${i}`], lastSearched: '2026-12-01' } },
          ]),
        ),
      }
      writeFileSync(join(workdir, 'search-state.json'), `${JSON.stringify(state, null, 2)}\n}`)

      const result = await runIn(workdir)

      expect(result.status).toBe(1)
      const line = result.record
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.startsWith('{"event":"search-state-merge-summary"'))
      expect(line).toBeTruthy()
      const record = JSON.parse(line)
      expect(record.level).toBe('error')
      expect(record.status).toBe('guard_tripped')
      // The salvaged ledger size the guard decided on: the number a
      // triage reads first, previously reconstructible only by
      // re-running the salvage by hand.
      expect(record.base_projects).toBe(60)
      // Nothing was merged or written on this path.
      expect(record.merged_projects).toBe(0)
      expect(record.batch_files).toBe(0)
    })

    it('appends the record table to $GITHUB_STEP_SUMMARY when set (the in-process mirror the ROWS spec drives)', async () => {
      writeFileSync(
        join(workdir, 'search-state.json'),
        JSON.stringify({ projects: { 'ok/repo': { github: { processedIds: ['a'] } } } }),
      )
      const summaryPath = join(workdir, 'step-summary.md')
      // Same create-by-write shape as the sibling tests above: a
      // plain write followed by the awaited CLI's append and one read
      // of the final bytes has no probe to go stale (the CodeQL
      // file-system-race shape the guard-warning test documents).
      writeFileSync(summaryPath, '')
      const prevSummary = process.env.GITHUB_STEP_SUMMARY
      process.env.GITHUB_STEP_SUMMARY = summaryPath
      try {
        const result = await runIn(workdir)
        expect(result.status).toBe(0)
        const summary = readFileSync(summaryPath, 'utf8')
        expect(summary).toContain('## Search State Merge')
        expect(summary).toContain('| Status | pass |')
        expect(summary).toContain('| Base projects | 1 |')
        expect(summary).toContain('| Batch files | 0 |')
        expect(summary).toContain('| Batch parse failures | 0 |')
        expect(summary).toContain('| Merged projects | 1 |')
      } finally {
        if (prevSummary === undefined) delete process.env.GITHUB_STEP_SUMMARY
        else process.env.GITHUB_STEP_SUMMARY = prevSummary
      }
    })
  })
})

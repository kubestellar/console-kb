/**
 * slo-prose-refresh.test.mjs
 *
 * In-process behavior tests for the generated-count prose refresh
 * (issue #4363): the pure helpers in
 * `scripts/lib/slo-prose-refresh.mjs` (the generated-mission count
 * over an index document, the en-US separator format, and the
 * one-site splice contract) and the wiring of the thin CLI in
 * `scripts/slo-prose-refresh.mjs` through its exported `runCli`
 * seam (the #3398 in-process requirement - v8 does not attribute
 * spawned-subprocess coverage, and the per-file `CLI_ENTRY_FLOORS`
 * gate ratchets on the measured ratio).
 *
 * The race this tool closes (the issue's own measurement, Dec
 * 19-20 2026): docs/slo.md quoted 1,712 generated missions while
 * the index carried 1,713, reddening the drift pin on every
 * mission-adding PR (#4361/#4362) with no author-side fix. The
 * refresh makes the automation that re-commits the index rewrite
 * the prose in the same commit, so the window between an
 * auto-ingest and a hand refresh can no longer exist.
 *
 * The contract under test:
 *   1. countGeneratedMissions counts the generated identity only,
 *      with the same author-default rule the drift pin applies;
 *   2. formatGeneratedCount renders en-US thousands separators
 *      (the exact string the pin's toContain assertion reads);
 *   3. refreshGeneratedCount splices the ONE `<N> generated ones`
 *      site, reports 'current' on an already-matching number
 *      (idempotent), and 'absent' when the anchor is missing OR
 *      duplicated (never a blind guess between two sites);
 *   4. the CLI reads the index, rewrites the doc on a real lag,
 *      writes nothing on 'current' and 'absent', and exits 0 on all
 *      three outcomes;
 *   5. an unreadable or unparseable input exits 1 after emitting
 *      the error record (emit-before-exit);
 *   6. the emitted record is one bounded slo-prose-refresh-summary
 *      line carrying the outcome, the count, and the from/to pair.
 *
 * Pure in-process calls: no network, no GitHub API, no process
 * spawn, no writes outside the injected writeFile seam.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  countGeneratedMissions,
  formatGeneratedCount,
  GENERATED_AUTHOR,
  GENERATED_ONES_ANCHOR,
  refreshGeneratedCount,
  SLO_PROSE_REFRESH_ROWS,
} from '../lib/slo-prose-refresh.mjs'

// The drift pin's prose shape, lifted from the live docs/slo.md
// adoption-signals sentence (the one site the refresh owns).
const REAL_PROSE =
  "identities that are not external contributors (#4087): 18 community-authored missions from 3 authors,\n" +
  "9 owner-authored under a partner project's name, against 1,712 generated ones, ~1% community content) are mapped in\n"

describe('countGeneratedMissions: the counting rule the drift pin shares', () => {
  it('counts the generated identity only', () => {
    const index = {
      missions: [
        { author: 'KubeStellar Bot' },
        { author: 'KubeStellar Bot' },
        { author: 'Vinay B M' },
        { author: 'llm-d' },
      ],
    }
    expect(countGeneratedMissions(index)).toBe(2)
  })

  it('defaults a missing author field to the generated identity (the build-index default)', () => {
    // build-index.mjs writes `data.author || 'KubeStellar Bot'`, so an
    // index entry with no author field IS a generated mission; the
    // drift pin applies the same `m.author ?? GENERATED_AUTHOR_DEFAULT`
    // rule and the two must not diverge.
    const index = { missions: [{ author: 'KubeStellar Bot' }, {}, { author: 'Vinay B M' }] }
    expect(countGeneratedMissions(index)).toBe(2)
  })

  it('treats an empty or malformed index as zero missions, never a crash', () => {
    expect(countGeneratedMissions({})).toBe(0)
    expect(countGeneratedMissions(null)).toBe(0)
    expect(countGeneratedMissions({ missions: 'not-an-array' })).toBe(0)
  })

  it('names the same generated identity the drift pin and build-index default carry', () => {
    // One identity, three homes: build-index.mjs's author default, the
    // drift pin's GENERATED_AUTHOR_DEFAULT, and this module. A rename
    // in any one of them must land in all three the same change.
    expect(GENERATED_AUTHOR).toBe('KubeStellar Bot')
  })
})

describe('formatGeneratedCount: the separator the pin reads', () => {
  it('renders en-US thousands separators', () => {
    expect(formatGeneratedCount(1713)).toBe('1,713')
    expect(formatGeneratedCount(999)).toBe('999')
    expect(formatGeneratedCount(1000000)).toBe('1,000,000')
  })

  it('matches the toContain string the drift pin asserts with', () => {
    // The pin reads `expect(slo).toContain(`${withSeparator(generated)} generated ones`)`
    // with withSeparator = n.toLocaleString('en-US'); the refresh must
    // render byte-identically or a refreshed doc still fails the pin.
    const n = 1713
    expect(formatGeneratedCount(n)).toBe(n.toLocaleString('en-US'))
    expect(`${formatGeneratedCount(n)} ${GENERATED_ONES_ANCHOR}`).toBe('1,713 generated ones')
  })
})

describe('refreshGeneratedCount: the one-site splice contract', () => {
  it('rewrites the lagging number and reports the from/to pair', () => {
    const result = refreshGeneratedCount(REAL_PROSE, 1713)
    expect(result.outcome).toBe('updated')
    expect(result.from).toBe('1,712')
    expect(result.to).toBe('1,713')
    expect(result.text).toContain('against 1,713 generated ones,')
    expect(result.text).not.toContain('1,712 generated ones')
  })

  it('leaves the surrounding sentence untouched (a one-number splice, not a rewrite)', () => {
    const result = refreshGeneratedCount(REAL_PROSE, 1713)
    const before = REAL_PROSE.split('\n')
    const after = result.text.split('\n')
    expect(after.length).toBe(before.length)
    const changed = before
      .map((line, i) => (line !== after[i] ? i : -1))
      .filter((i) => i >= 0)
    expect(changed).toEqual([1]) // exactly the quoted-count line
    expect(after[0]).toBe(before[0]) // the community-count line is untouched
  })

  it('reports current when the prose already matches (idempotent rerun)', () => {
    const refreshed = refreshGeneratedCount(REAL_PROSE, 1713)
    const rerun = refreshGeneratedCount(refreshed.text, 1713)
    expect(rerun.outcome).toBe('current')
    expect(rerun.text).toBe(refreshed.text)
  })

  it('reports absent when the anchor sentence is missing (never inserts prose)', () => {
    // A reworded doc is the drift pin's class to catch; this tool must
    // not paper over it by inserting a sentence the doc no longer
    // carries.
    const result = refreshGeneratedCount('no anchor anywhere in this document', 1713)
    expect(result.outcome).toBe('absent')
    expect(result.text).toBe('no anchor anywhere in this document')
  })

  it('reports absent when the anchor appears twice (never guesses between sites)', () => {
    // Two `<N> generated ones` sites means the doc grew a second
    // occurrence the drift pin does not know about; splicing the first
    // (or the second) blindly could pick the wrong one.
    const two = 'first 1,700 generated ones here\nsecond 1,700 generated ones there\n'
    const result = refreshGeneratedCount(two, 1713)
    expect(result.outcome).toBe('absent')
    expect(result.text).toBe(two)
  })

  it('matches a bare number with no separator too (a sub-1000 count)', () => {
    const result = refreshGeneratedCount('against 999 generated ones, ~2% community', 1000)
    expect(result.outcome).toBe('updated')
    expect(result.text).toContain('against 1,000 generated ones')
  })
})

// The runCli describe carries the module-reimport shape (vi.resetModules
// + dynamic import), so it rides the #3387/#4191/#4316/#4326 timeout
// convention the slow-shaped-test gate enforces: measured well under a
// second on an idle box, but the cold module-graph re-import under
// worker contention is what the 30s ceiling budgets.
describe('runCli: the in-process wiring of scripts/slo-prose-refresh.mjs', { timeout: 30_000 }, () => {
  let summaryLines
  let fakeLogger
  let files
  let writes

  function loadModule() {
    vi.resetModules()
    return import('../slo-prose-refresh.mjs')
  }

  beforeEach(() => {
    summaryLines = []
    fakeLogger = {
      summary: (event, fields) => summaryLines.push({ event, ...fields }),
    }
    files = new Map()
    writes = []
  })

  function drive({ index, slo, extraEnv = {} } = {}) {
    const indexJson = typeof index === 'string' ? index : JSON.stringify(index)
    files.set('/repo/fixes/index.json', indexJson)
    files.set('/repo/docs/slo.md', slo)
    const readFile = (p) => {
      if (!files.has(p)) {
        const err = new Error(`ENOENT: no such file or directory, open '${p}'`)
        err.code = 'ENOENT'
        throw err
      }
      return files.get(p)
    }
    const writeFile = (p, content) => {
      writes.push(p)
      files.set(p, content)
    }
    return { readFile, writeFile }
  }

  const LAGGED_INDEX = {
    missions: Array.from({ length: 5 }, () => ({ author: 'KubeStellar Bot' })),
  }
  const CURRENT_PROSE = 'against 5 generated ones, ~1% community content) are mapped in\n'

  function emittedRecord() {
    expect(summaryLines.length).toBe(1)
    expect(summaryLines[0].event).toBe('slo-prose-refresh-summary')
    return summaryLines[0]
  }

  it('rewrites the lagging prose, writes the doc, and returns 0', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: LAGGED_INDEX,
      slo: 'against 4 generated ones, ~1% community content) are mapped in\n',
    })
    const code = runCli({
      env: {},
      readFile,
      writeFile,
      logger: fakeLogger,
      repoRoot: '/repo',
    })
    expect(code).toBe(0)
    expect(writes).toEqual(['/repo/docs/slo.md'])
    expect(files.get('/repo/docs/slo.md')).toContain('against 5 generated ones')
    const record = emittedRecord()
    expect(record).toMatchObject({
      level: 'info',
      status: 'updated',
      generated: 5,
      from: '4',
      to: '5',
      wrote: true,
    })
  })

  it('writes nothing when the prose already matches (idempotent)', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: LAGGED_INDEX,
      slo: CURRENT_PROSE,
    })
    const code = runCli({
      env: {},
      readFile,
      writeFile,
      logger: fakeLogger,
      repoRoot: '/repo',
    })
    expect(code).toBe(0)
    expect(writes).toEqual([])
    const record = emittedRecord()
    expect(record.status).toBe('current')
    expect(record.wrote).toBe(false)
  })

  it('writes nothing and returns 0 when the anchor is absent', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: LAGGED_INDEX,
      slo: 'a reworded adoption-signals section with no quoted count\n',
    })
    const code = runCli({
      env: {},
      readFile,
      writeFile,
      logger: fakeLogger,
      repoRoot: '/repo',
    })
    expect(code).toBe(0)
    expect(writes).toEqual([])
    expect(emittedRecord().status).toBe('absent')
  })

  it('exits 1 after emitting the error record when the index is unreadable', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: LAGGED_INDEX,
      slo: CURRENT_PROSE,
    })
    const err = new Error("ENOENT: no such file or directory, open '/repo/fixes/index.json'")
    err.code = 'ENOENT'
    const code = runCli({
      env: {},
      readFile: () => {
        throw err
      },
      writeFile,
      logger: fakeLogger,
      repoRoot: '/repo',
    })
    expect(code).toBe(1)
    const record = emittedRecord()
    expect(record.status).toBe('input_error')
    expect(record.level).toBe('error')
    expect(writes).toEqual([])
  })

  it('exits 1 after emitting the error record when the index is not valid JSON', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: '{not json',
      slo: CURRENT_PROSE,
    })
    const code = runCli({
      env: {},
      readFile,
      writeFile,
      logger: fakeLogger,
      repoRoot: '/repo',
    })
    expect(code).toBe(1)
    expect(emittedRecord().status).toBe('input_error')
    expect(writes).toEqual([])
  })

  it('honors INDEX_PATH and SLO_PATH overrides (the tests and by-hand surface)', async () => {
    const { runCli } = await loadModule()
    files.set('/alt/index.json', JSON.stringify(LAGGED_INDEX))
    files.set('/alt/slo.md', 'against 4 generated ones\n')
    const code = runCli({
      env: { INDEX_PATH: '/alt/index.json', SLO_PATH: '/alt/slo.md' },
      readFile: (p) => files.get(p),
      writeFile: (p, c) => {
        writes.push(p)
        files.set(p, c)
      },
      logger: fakeLogger,
      repoRoot: '/repo', // must be ignored when both overrides are set
    })
    expect(code).toBe(0)
    expect(writes).toEqual(['/alt/slo.md'])
    expect(files.get('/alt/slo.md')).toContain('against 5 generated ones')
  })

  // ── The $GITHUB_STEP_SUMMARY table (issue #4450) ──────────────────
  //
  // The three auto-ingest workflows invoke this script inside their
  // commit steps and never render the tee'd log, so the table the
  // CLI itself appends is the run's only Summary-tab surface. The
  // seam mirrors the doc-write seam: injectable, in-process, no real
  // $GITHUB_STEP_SUMMARY file.
  let tableWrites

  function tableAppend(title, rows, opts = {}) {
    tableWrites.push({ title, rows, opts })
  }

  beforeEach(() => {
    tableWrites = []
  })

  function tableFor() {
    expect(tableWrites).toHaveLength(1)
    const { title, rows } = tableWrites[0]
    expect(title).toBe('📝 SLO Prose Refresh Summary')
    return { title, rows }
  }

  it('appends the step-summary table with the verdict rows on a current run', async () => {
    const { runCli } = await loadModule()
    const { readFile } = drive({
      index: LAGGED_INDEX,
      slo: CURRENT_PROSE,
    })
    const code = runCli({
      env: {},
      readFile,
      writeFile: () => {},
      logger: fakeLogger,
      repoRoot: '/repo',
      appendTable: tableAppend,
    })
    expect(code).toBe(0)
    const { rows } = tableFor()
    const byLabel = Object.fromEntries(rows)
    expect(byLabel['Outcome']).toBe('current')
    expect(byLabel['Generated missions']).toBe(5)
    expect(byLabel['Generated (formatted)']).toBe('5')
    expect(byLabel['Doc rewritten']).toBe(false)
  })

  it('appends the table with the from/to pair on an updated run, after the record', async () => {
    const { runCli } = await loadModule()
    const { readFile, writeFile } = drive({
      index: LAGGED_INDEX,
      slo: 'against 4 generated ones, ~1% community content) are mapped in\n',
    })
    const order = []
    const code = runCli({
      env: {},
      readFile,
      writeFile,
      logger: {
        summary: (event, fields) => {
          order.push('record')
          fakeLogger.summary(event, fields)
        },
      },
      repoRoot: '/repo',
      appendTable: (title, rows) => {
        order.push('table')
        tableAppend(title, rows)
      },
    })
    expect(code).toBe(0)
    // Emit-before-table (issue #4450): the JSON line stays
    // grep-able in the raw log on every path, and the table never
    // replaces it.
    expect(order).toEqual(['record', 'table'])
    const byLabel = Object.fromEntries(tableFor().rows)
    expect(byLabel['Outcome']).toBe('updated')
    expect(byLabel['Prose said']).toBe('4')
    expect(byLabel['Index says']).toBe('5')
    expect(byLabel['Doc rewritten']).toBe(true)
  })

  it('appends the table on the input_error path too (a failed run is not an empty Summary tab)', async () => {
    const { runCli } = await loadModule()
    const err = new Error("ENOENT: no such file or directory, open '/repo/fixes/index.json'")
    err.code = 'ENOENT'
    const code = runCli({
      env: {},
      readFile: () => {
        throw err
      },
      writeFile: () => {},
      logger: fakeLogger,
      repoRoot: '/repo',
      appendTable: tableAppend,
    })
    expect(code).toBe(1)
    const byLabel = Object.fromEntries(tableFor().rows)
    expect(byLabel['Outcome']).toBe('input_error')
  })

  it('the table rows are exactly SLO_PROSE_REFRESH_ROWS (the renderer and the CLI share one row spec)', async () => {
    const { runCli } = await loadModule()
    const { readFile } = drive({
      index: LAGGED_INDEX,
      slo: CURRENT_PROSE,
    })
    runCli({
      env: {},
      readFile,
      writeFile: () => {},
      logger: fakeLogger,
      repoRoot: '/repo',
      appendTable: tableAppend,
    })
    const labels = tableWrites[0].rows.map(([label]) => label)
    expect(labels).toEqual(SLO_PROSE_REFRESH_ROWS.map(([, label]) => label))
  })

  it('the default seam writes the real table to $GITHUB_STEP_SUMMARY and is a no-op when unset', async () => {
    // The default appendTable (appendStepSummaryTable): with the env
    // var set, the run leaves the two-column markdown in the file the
    // runner provides; with it unset, nothing is written and nothing
    // throws (the local-run contract).
    const { runCli } = await loadModule()
    const { readFile } = drive({
      index: LAGGED_INDEX,
      slo: CURRENT_PROSE,
    })
    const dir = mkdtempSync(join(tmpdir(), 'slo-prose-summary-'))
    const stepSummaryPath = join(dir, 'step-summary.md')
    writeFileSync(stepSummaryPath, '')
    try {
      const code = runCli({
        env: { GITHUB_STEP_SUMMARY: stepSummaryPath },
        readFile,
        writeFile: () => {},
        logger: fakeLogger,
        repoRoot: '/repo',
      })
      expect(code).toBe(0)
      const table = readFileSync(stepSummaryPath, 'utf8')
      expect(table).toContain('## 📝 SLO Prose Refresh Summary')
      expect(table).toContain('| Metric | Value |')
      expect(table).toContain('| Outcome | current |')
      expect(table).toContain('| Generated (formatted) | 5 |')

      // Unset: the same run writes nothing and does not throw.
      const before = readFileSync(stepSummaryPath, 'utf8')
      runCli({
        env: {},
        readFile,
        writeFile: () => {},
        logger: fakeLogger,
        repoRoot: '/repo',
      })
      expect(readFileSync(stepSummaryPath, 'utf8')).toBe(before)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

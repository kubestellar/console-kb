/**
 * burst-tracker-close-audit-helpers.test.mjs
 *
 * In-process tests for the network-adjacent helper layer of
 * scripts/check-burst-tracker-closes.mjs: `ghApi`, `listClosedTrackers`
 * and `auditRepository` (the unexported functions below the `runCli`
 * seam), driven through runCli's existing `ghBin` parameter so v8
 * attributes their execution to the file.
 *
 * Before this file, the helper layer was exercised only by
 * burst-tracker-close-audit-cli.test.mjs, which spawns the CLI as a
 * child process with a stubbed `gh` on PATH. v8/vitest coverage
 * instrumentation does not attribute code executed in a spawned
 * subprocess back to the file under test, so
 * scripts/check-burst-tracker-closes.mjs reported 59.01% statements
 * with missed regions 95-154, 268: the `gh api` JSON reader with its
 * #4049 maxBuffer bound, the paged closed-issue walk with the loud
 * page-cap refusal (the truncation-polarity rule the #4049/#913
 * lineage established), and the per-tracker comment-timeline loop
 * with the #4118 full-page guard. The gap was measurement, not
 * behavior: the spawn suite proves the exit codes through the OS.
 *
 * The stub trick is startup-failure-patrol.test.mjs's `stubGh()` /
 * `makeWrapper()` pair, driven in-process: `execFileSync` cannot exec
 * a node script directly, so a tiny shell wrapper execs node with the
 * stub. Because runCli takes `ghBin` directly (not env.GH), the stub
 * path is an argv element the test owns, and the real
 * `execFileSync` call site stays exactly as the exec-sites ledger
 * records it (scripts/check-burst-tracker-closes.mjs:97) - this file
 * adds no exec site and changes none.
 */
import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../check-burst-tracker-closes.mjs'
import {
  BURST_TRACKER_TITLE,
  LISTING_PAGE_CAP,
  LISTING_PAGE_SIZE,
} from '../lib/burst-tracker-close-audit.mjs'

// Stubs live in a per-suite tmpdir (created once, removed afterAll):
// the repo tree stays clean and parallel suites cannot collide on
// shared fixture filenames.
const stubDir = mkdtempSync(join(tmpdir(), 'burst-audit-helpers-'))
afterAll(() => rmSync(stubDir, { recursive: true, force: true }))

const BURST_TITLE = BURST_TRACKER_TITLE
const CLEAN_HEADING = '## Clean window: pull_request_target startup_failure burst'

// Two closed trackers with different comment timelines, the shape the
// paged-walk test serves: one violation (no all-clear), one compliant
// (the patrol's clean-window all-clear present).
const VIOLATION_TRACKER = {
  number: 4095,
  title: BURST_TITLE,
  state: 'closed',
  closed_at: '2026-12-08T20:21:38Z',
}
const COMPLIANT_TRACKER = {
  number: 4090,
  title: BURST_TITLE,
  state: 'closed',
  closed_at: '2026-12-09T09:00:00Z',
}
const VIOLATION_COMMENTS = [
  { body: '## pull_request_target startup_failure burst\n\n(run table)', created_at: '2026-12-08T08:22:27Z' },
  { body: 'Reopened: the close was a closing-keyword artifact.', created_at: '2026-12-08T19:20:55Z' },
]
const COMPLIANT_COMMENTS = [
  { body: 'Burst signature verified; sibling-correlated.', created_at: '2026-12-08T10:14:13Z' },
  { body: CLEAN_HEADING + '\n\nzero in-window runs.', created_at: '2026-12-09T08:24:00Z' },
]

/**
 * Writes a node stub `gh` that serves scripted `gh api` responses
 * keyed by a path substring, and the shell wrapper execFileSync can
 * spawn. The routes array is consumed in order per needle; a payload
 * of `null` exits 1 (a dead query), matching the spawn suite's
 * writeGhStub contract so the two suites assert the same stub shape.
 *
 * @param {Array<[string, object|null|Array]>} routes - [needle,
 *   payload] pairs; a payload of `null` fails the query, an array of
 *   arrays pops one page per matching call (a paged walk).
 */
function stubGh(routes) {
  const ghPath = join(stubDir, `gh-${Math.random().toString(36).slice(2)}.mjs`)
  writeFileSync(
    ghPath,
    `#!/usr/bin/env node
import { readFileSync } from 'node:fs'
const argv = process.argv.slice(2)
const path = argv[1] || ''
const lines = ${JSON.stringify(
  routes.map(([needle, payload]) => [needle, payload]),
)}
for (const [needle, payload] of lines) {
  if (path.includes(needle)) {
    if (payload === null) {
      process.stderr.write('gh api: Not Found')
      process.exit(1)
    }
    if (Array.isArray(payload) && payload.length && Array.isArray(payload[0])) {
      // A paged route: pop the first page for this call. The page
      // number rides the path, so pick by &page=N when present.
      const page = Number((path.match(/&page=(\\d+)/) || [null, 1])[1])
      const chosen = payload[page - 1]
      if (chosen === undefined) {
        process.stderr.write('gh api: no page ' + page + ' scripted')
        process.exit(1)
      }
      process.stdout.write(JSON.stringify(chosen))
      process.exit(0)
    }
    process.stdout.write(JSON.stringify(payload))
    process.exit(0)
  }
}
process.stderr.write('gh api: no scripted route matched: ' + path)
process.exit(1)
`,
  )
  const wrapperPath = ghPath.replace(/\.mjs$/, '.sh')
  writeFileSync(
    wrapperPath,
    `#!/usr/bin/env bash\nexec ${process.execPath} '${ghPath}' "$@"\n`,
    { mode: 0o755 },
  )
  return wrapperPath
}

/** Captures stdout/stderr writes and logger summary lines. */
function capture() {
  const out = []
  const err = []
  const summary = []
  return {
    stdout: { write: s => out.push(String(s)) },
    stderr: { write: s => err.push(String(s)) },
    logger: { summary: (event, fields) => summary.push(JSON.stringify({ event, ...fields })) },
    out: () => out.join(''),
    err: () => err.join(''),
    summary: () => summary.join('\n'),
  }
}

function run(ghBin, env = {}) {
  const cap = capture()
  const code = runCli({
    argv: ['--audit', 'kubestellar/console-kb'],
    env,
    stdout: cap.stdout,
    stderr: cap.stderr,
    logger: cap.logger,
    ghBin,
  })
  return { code, ...cap }
}

describe('check-burst-tracker-closes.mjs helper layer (in-process, stubbed gh)', () => {
  it('walks the paged listing and prints one verdict per closed tracker', async () => {
    // Page 1 is full (LISTING_PAGE_SIZE items, two of them burst
    // trackers) so the walk pages on; page 2 is short (one unrelated
    // closed item) so the walk stops. The verdict lines and the
    // structured record are the runCli output contract, but every gh
    // call below the seam runs through the real ghApi,
    // listClosedTrackers and auditRepository bodies.
    const filler = Array.from(
      { length: LISTING_PAGE_SIZE - 2 },
      (_, i) => ({
        number: 4000 + i,
        title: `closed PR #${4000 + i}`,
        state: 'closed',
        closed_at: '2026-12-08T00:00:00Z',
      }),
    )
    const page1 = [...filler, VIOLATION_TRACKER, COMPLIANT_TRACKER]
    const page2 = [
      { number: 3999, title: 'some other closed issue', state: 'closed', closed_at: '2026-12-07T00:00:00Z' },
    ]
    const result = run(
      stubGh([
        ['&page=', [page1, page2]],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4090/comments', COMPLIANT_COMMENTS],
      ]),
    )
    expect(result.code).toBe(0)
    expect(result.out()).toContain(
      `#4095 closed 2026-12-08T20:21:38Z: VIOLATION - closed at 2026-12-08T20:21:38Z with no clean-window all-clear`,
    )
    expect(result.out()).toContain(`#4090 closed 2026-12-09T09:00:00Z: OK`)
    // Historical violations exit 0 (the tap's ruling, kept identical).
    expect(result.summary()).toContain('"status":"violations"')
    expect(result.summary()).toContain('"trackers":2')
    expect(result.summary()).toContain('"violations":1')
  })

  it('stops the walk on a short first page (one gh api call, no page 2)', async () => {
    // The short-page stop is the walk's exhaustion rule: a page with
    // fewer than LISTING_PAGE_SIZE items ends the walk without a
    // second listing request. Served through the paged route, a page-2
    // request would exit 1 and fail the run, so passing at exit 0
    // with the verdict proves the walk never asked.
    const result = run(
      stubGh([
        ['&page=', [[{ ...VIOLATION_TRACKER }]]],
        ['issues/4095/comments', VIOLATION_COMMENTS],
      ]),
    )
    expect(result.code).toBe(0)
    expect(result.out()).toContain('#4095 closed 2026-12-08T20:21:38Z: VIOLATION')
  })

  it('refuses to audit a listing still full at the page cap (truncation polarity)', async () => {
    // A pathological listing (every page full through the cap) must
    // fail loudly instead of auditing a truncated read - the
    // #4049/#913 rule. The stub serves a full page for every listing
    // request, so listClosedTrackers hits the cap and the audit exits
    // 1 with the query_error record, in-process. The paged route
    // needs LISTING_PAGE_CAP pages scripted (the walk asks for each
    // one; page 50's is the cap refusal).
    const fullPage = Array.from({ length: LISTING_PAGE_SIZE }, (_, i) => ({
      number: 4000 + i,
      title: 'closed item',
      state: 'closed',
      closed_at: '2026-12-08T00:00:00Z',
    }))
    const pages = Array.from({ length: LISTING_PAGE_CAP }, () => fullPage)
    const result = run(stubGh([['&page=', pages]]))
    expect(result.code).toBe(1)
    expect(result.err()).toContain('still full at page ' + LISTING_PAGE_CAP)
    expect(result.err()).toContain('refusing to audit a truncated read')
    expect(result.summary()).toContain('"status":"query_error"')
  })

  it('refuses to judge a tracker whose comment page came back full (#4118)', async () => {
    // The per-tracker comment read is one page; a full page may hold
    // the all-clear past what was read, so the audit fails loudly
    // rather than guessing. Red-first against the pristine audit: it
    // consumed the full page silently and reported a verdict.
    const fullComments = Array.from({ length: 100 }, (_, i) => ({
      body: `patrol comment ${i} (no all-clear on this page)`,
      created_at: '2026-12-08T10:00:00Z',
    }))
    const result = run(
      stubGh([
        ['&page=', [[{ ...VIOLATION_TRACKER }]]],
        ['issues/4095/comments', fullComments],
      ]),
    )
    expect(result.code).toBe(1)
    expect(result.err()).toContain('comment timeline for #4095 possibly truncated')
    expect(result.err()).toContain('walk the timeline by hand')
    expect(result.summary()).toContain('"status":"query_error"')
  })

  it('judges a timeline one comment short of the page as complete (boundary arm)', async () => {
    // 99 comments is a complete read (the API would have filled the
    // page), so the guard must not false-alarm; the all-clear sits
    // LAST, exactly the comment a complete page-1 read keeps.
    const comments = Array.from({ length: 98 }, (_, i) => ({
      body: `comment ${i}`,
      created_at: '2026-12-08T10:00:00Z',
    }))
    comments.push({
      body: CLEAN_HEADING + '\n\nzero in-window runs.',
      created_at: '2026-12-09T08:24:00Z',
    })
    expect(comments.length).toBe(99)
    const result = run(
      stubGh([
        ['&page=', [[{ ...COMPLIANT_TRACKER }]]],
        ['issues/4090/comments', comments],
      ]),
    )
    expect(result.code).toBe(0)
    expect(result.out()).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
  })

  it('exits 1 with the query_error record on a dead query (no false all-clear)', async () => {
    const result = run(stubGh([['&page=', null]]))
    expect(result.code).toBe(1)
    expect(result.err()).toContain('query failed')
    expect(result.summary()).toContain('"status":"query_error"')
    expect(result.summary()).toContain('"level":"error"')
    expect(result.out()).not.toContain('no closed')
  })

  it('reports a clean repository with the pass record and the no-trackers line', async () => {
    const result = run(stubGh([['&page=', [[]]]]))
    expect(result.code).toBe(0)
    expect(result.out()).toContain('no closed')
    expect(result.summary()).toContain('"status":"pass"')
    expect(result.summary()).toContain('"trackers":0')
  })

  it('audits a single-tracker first page without paging (the common live shape)', async () => {
    // One closed tracker alone on page 1 is fewer than
    // LISTING_PAGE_SIZE items, so the walk stops after one listing
    // request (the paged route would exit 1 on a page-2 ask); the
    // tracker is selected by exact title and judged from its timeline.
    const result = run(
      stubGh([
        ['&page=', [[{ ...COMPLIANT_TRACKER }]]],
        ['issues/4090/comments', COMPLIANT_COMMENTS],
      ]),
    )
    expect(result.code).toBe(0)
    expect(result.out()).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
  })
})

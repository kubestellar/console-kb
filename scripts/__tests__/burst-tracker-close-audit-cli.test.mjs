/**
 * burst-tracker-close-audit-cli.test.mjs
 *
 * Exercises scripts/check-burst-tracker-closes.mjs's live `--audit`
 * mode the way its wired workflow step would run it: spawn the CLI
 * with a stubbed `gh` binary on PATH (the startup-failure-patrol
 * test's stub convention), and assert on stdout/stderr/exit code.
 *
 * The sibling behavior suite (burst-tracker-close-audit.test.mjs)
 * covers the pure classification and the in-process runCli wiring;
 * this suite covers what only a real spawn can: the `gh api` call
 * shape (path, argv), the paged listing walk stopping on a short page,
 * the loud page-cap refusal, and the JSON parsing of real-shaped
 * pages.
 *
 * The fixtures mirror this repository's own 2026-12-08 instances
 * (issue #4106): a closed tracker whose comment timeline carries the
 * patrol's clean-window all-clear (compliant), and #4095's timeline
 * through its two collateral closes (violation).
 */
import { describe, it, expect } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync, chmodSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const CLI = resolve(__dirname, '..', 'check-burst-tracker-closes.mjs')

const BURST_TITLE = 'Workflow failure: pull_request_target startup_failure burst'
const CLEAN_HEADING = '## Clean window: pull_request_target startup_failure burst'

// A closed tracker with the patrol's all-clear on its timeline.
const COMPLIANT_COMMENTS = [
  {
    body: 'Burst signature verified; sibling-correlated.',
    created_at: '2026-12-08T10:14:13Z',
  },
  {
    body:
      CLEAN_HEADING +
      '\n\nThe scheduled Actions-API patrol found **zero** `pull_request_target` workflow runs that concluded `startup_failure` in the last 26 hours.\n',
    created_at: '2026-12-09T08:24:00Z',
  },
]

// #4095's timeline through both collateral closes: rich, but no all-clear.
const VIOLATION_COMMENTS = [
  { body: '## pull_request_target startup_failure burst\n\n(run table)', created_at: '2026-12-08T08:22:27Z' },
  { body: 'Reopened: the close was a closing-keyword artifact, and this tracker\'s close condition is unmet.', created_at: '2026-12-08T19:20:55Z' },
]

// #4095's close-event history through the same two closes: the
// tracker reads open, so only the events carry the closes (#4131).
const REOPENED_CLOSE_EVENTS = [
  { event: 'closed', created_at: '2026-12-08T14:07:19Z' },
  { event: 'reopened', created_at: '2026-12-08T19:20:55Z' },
  { event: 'closed', created_at: '2026-12-08T20:21:38Z' },
  { event: 'reopened', created_at: '2026-12-08T21:28:39Z' },
]

// An empty history for finally-closed fixtures that need the
// listing closed_at fallback path.
const NO_EVENTS = []

/**
 * Writes a `gh` stub that serves one scripted `gh api` call per
 * invocation, keyed by path substring, then exits.
 *
 * @param {string} dir - the temp dir for the stub
 * @param {Array<[string, object]>} routes - [pathSubstring, jsonPayload]
 *   pairs; each `gh api` call consumes the next matching route. A
 *   payload of `null` makes the stub exit 1 (a dead query).
 */
function writeGhStub(dir, routes) {
  const ghPath = join(dir, 'gh')
  const script = [
    '#!/bin/sh',
    '# echo the argv for call-shape assertions',
    'echo "GH:$*" >&2',
    '# the server-side projection is part of every call shape (#4049)',
    'echo "JQ-ARGS:$*" | grep -q -- "--jq" || { echo "missing --jq projection" >&2; exit 1; }',
    ...routes.map(([needle, payload]) =>
      payload === null
        ? `case "$*" in *"${needle}"*) echo "gh api: Not Found" >&2; exit 1;; esac`
        : `case "$*" in *"${needle}"*) cat <<'JSON'\n${JSON.stringify(payload)}\nJSON\nexit 0;; esac`,
    ),
    'echo "gh api: no scripted route matched: $*" >&2',
    'exit 1',
  ].join('\n')
  writeFileSync(ghPath, script)
  chmodSync(ghPath, 0o755)
  return ghPath
}

function runCli(args, env) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  })
}

function runCliExit(args, env) {
  try {
    runCli(args, env)
    return 0
  } catch (err) {
    return err.status ?? 1
  }
}

describe('check-burst-tracker-closes.mjs CLI (stubbed gh)', () => {
  it('audits a paged listing: verdicts for every closed tracker, exit 0 on historical violations', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    try {
      // Page 1: 100 closed items (full page, so the walk pages on),
      // two of them burst trackers - one compliant, one violation.
      const page1 = Array.from({ length: 98 }, (_, i) => ({
        number: 4000 + i,
        title: `closed PR #${4000 + i}`,
        state: 'closed',
        closed_at: '2026-12-08T00:00:00Z',
      }))
      page1.push(
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' },
        { number: 4090, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-09T09:00:00Z' },
      )
      // Page 2: a short page (the listing is exhausted).
      const page2 = [{ number: 3999, title: 'some other closed issue', state: 'closed', closed_at: '2026-12-07T00:00:00Z' }]
      // Needles carry the state so the closed and open walks cannot
      // cross-match (and 'page=1' cannot match inside 'per_page=100').
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', page1],
        ['state=closed&per_page=100&page=2', page2],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4090/comments', COMPLIANT_COMMENTS],
        ['issues/4095/events', NO_EVENTS],
        ['issues/4090/events', NO_EVENTS],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('#4095 closed 2026-12-08T20:21:38Z: VIOLATION')
      expect(out).toContain('#4090 closed 2026-12-09T09:00:00Z: OK')
      // The walk asked for page 2 (the short page stopped it there).
      // The structured record lands on stdout after the verdict lines,
      // with the baseline/breach legs the #4229 port added (one
      // violation under the committed six: breach 0, the warn shape).
      expect(out).toContain('"event":"burst-tracker-close-audit-summary"')
      expect(out).toContain('"status":"violations"')
      expect(out).toContain('"trackers":2')
      expect(out).toContain('"closes":2')
      expect(out).toContain('"violations":1')
      expect(out).toContain('"baseline":6')
      expect(out).toContain('"breach":0')
      expect(out).toContain('"level":"warn"')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to audit a listing still full at the page cap (truncation polarity)', () => {
    // A pathological listing (every page full through the cap) must
    // fail loudly instead of auditing a truncated read - the
    // #4049/#913 rule. The stub serves a full 100-item page for
    // every listing request, so the walk hits the cap and exits 1.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    try {
      const fullPage = Array.from({ length: 100 }, (_, i) => ({
        number: 4000 + i,
        title: 'closed item',
        state: 'closed',
        closed_at: '2026-12-08T00:00:00Z',
      }))
      writeGhStub(dir, [['state=closed&per_page=100&page=1', fullPage]])
      const code = runCliExit(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(code).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads the live census at its committed baseline: the steady state, breach 0, warn level (#4229)', () => {
    // The exact shape every patrol run reports over the recorded war
    // debt: two trackers (#4143 owner-closed OK, #4095 finally
    // closed), seven closes judged, six violations - all on #4095,
    // all immutable. At the committed baseline of six the record
    // reads warn/breach 0, distinguishable at one read from a fresh
    // breach.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-census-'))
    try {
      const trackers = [
        { number: 4143, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-10T14:34:56Z' },
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-09T17:03:22Z' },
      ]
      // #4095's six recorded closes: the ten-close war's bot closes,
      // every one without an all-clear (reopened each time until the
      // tenth stood).
      const warCloseEvents = [
        '2026-12-08T14:07:19Z',
        '2026-12-08T20:21:38Z',
        '2026-12-08T22:38:39Z',
        '2026-12-08T23:48:13Z',
        '2026-12-09T00:06:43Z',
        '2026-12-09T17:03:22Z',
      ].map(at => ({ event: 'closed', created_at: at, actor: { type: 'Bot' } }))
      const ownerCloseEvents = [
        { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } },
      ]
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', trackers],
        ['state=open&per_page=100&page=1', []],
        ['issues/4143/comments', VIOLATION_COMMENTS],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4143/events', ownerCloseEvents],
        ['issues/4095/events', warCloseEvents],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('"level":"warn"')
      expect(out).toContain('"status":"violations"')
      expect(out).toContain('"trackers":2')
      expect(out).toContain('"closes":7')
      expect(out).toContain('"violations":6')
      expect(out).toContain('"baseline":6')
      expect(out).toContain('"breach":0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reads a fresh breach: a seventh bot close beyond the settled six carries the error level (#4229)', () => {
    // Red-first against the pristine CLI: the same census plus one
    // more bot close reads level warn - byte-identical to the steady
    // state except the bare count, the exact indistinguishable shape
    // the port exists to fix. With the breach leg, the same census
    // reads error/breach 1.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-breach-'))
    try {
      const trackers = [
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-09T17:03:22Z' },
      ]
      const sevenBotCloses = [
        '2026-12-08T14:07:19Z',
        '2026-12-08T20:21:38Z',
        '2026-12-08T22:38:39Z',
        '2026-12-08T23:48:13Z',
        '2026-12-09T00:06:43Z',
        '2026-12-09T17:03:22Z',
        '2026-12-14T09:00:00Z',
      ].map(at => ({ event: 'closed', created_at: at, actor: { type: 'Bot' } }))
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', trackers],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4095/events', sevenBotCloses],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('"level":"error"')
      expect(out).toContain('"violations":7')
      expect(out).toContain('"baseline":6')
      expect(out).toContain('"breach":1')
      // The verdict lines stay complete: the seventh close prints its
      // own line like the settled six.
      expect(out).toContain('#4095 closed 2026-12-14T09:00:00Z: VIOLATION')
      // Exit 0 unchanged: a fresh breach is the detected state, not
      // a gate regression (the tap's #897 ruling the port keeps).
      expect(runCliExit(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 on a malformed AUDIT_BASELINE_VIOLATIONS, verdict lines still printed (#4229)', () => {
    // A broken comparison must not read as an at-baseline pass: the
    // refusal records the query_error shape and exits 1, after the
    // verdict lines so the recorded facts stay complete.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-malformed-'))
    try {
      const tracker = [
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-09T17:03:22Z' },
      ]
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4095/events', NO_EVENTS],
      ])
      let stderrText = ''
      let stdoutText = ''
      try {
        execFileSync(process.execPath, [CLI, '--audit', 'kubestellar/console-kb'], {
          encoding: 'utf8',
          env: { ...process.env, GH: join(dir, 'gh'), AUDIT_BASELINE_VIOLATIONS: 'six' },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch (err) {
        stdoutText = err.stdout?.toString() || ''
        stderrText = err.stderr?.toString() || ''
      }
      expect(stderrText).toContain('AUDIT_BASELINE_VIOLATIONS must be a non-negative integer')
      expect(stdoutText).toContain('#4095 closed 2026-12-09T17:03:22Z: VIOLATION')
      expect(stdoutText).toContain('"status":"query_error"')
      expect(
        runCliExit(['--audit', 'kubestellar/console-kb'], {
          GH: join(dir, 'gh'),
          AUDIT_BASELINE_VIOLATIONS: 'six',
        }),
      ).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports a clean repository (no closed trackers) with the pass record', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    try {
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', []],
        ['state=open&per_page=100&page=1', []],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('no ')
      expect(out).toContain(BURST_TITLE)
      expect(out).toContain('"status":"pass"')
      expect(out).toContain('"trackers":0')
      expect(out).toContain('"closes":0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('judges a reopened tracker from the open listing: one VIOLATION per past close (#4131)', () => {
    // Red-first against the pristine audit: the closed-only listing
    // never selects the open tracker, so its two collateral closes
    // produce no verdict and the run reports trackers 0 (the exact
    // green-over-incident shape today's 08:26Z patrol run showed on
    // #4095, which carries five).
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-reopened-'))
    try {
      const openPage = [
        { number: 4001, title: 'some ordinary open issue', state: 'open', closed_at: null },
        { number: 4095, title: BURST_TITLE, state: 'open', closed_at: null },
      ]
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', []],
        ['state=open&per_page=100&page=1', openPage],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4095/events', REOPENED_CLOSE_EVENTS],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('#4095 closed 2026-12-08T14:07:19Z: VIOLATION')
      expect(out).toContain('#4095 closed 2026-12-08T20:21:38Z: VIOLATION')
      expect(out).toContain('the tracker was reopened (state: open)')
      expect(out).toContain('"status":"violations"')
      expect(out).toContain('"trackers":1')
      expect(out).toContain('"closes":2')
      expect(out).toContain('"violations":2')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports the owner-closed successor as OK: a User close needs no all-clear (#4158)', () => {
    // Red-first against the pristine CLI: the same shape as the live
    // seventh standing violation (#4143 closed by the org owner
    // 2026-12-10T14:34:56Z, actor type User, ruling on the timeline,
    // no all-clear anywhere). The close-event history carries the
    // actor; the verdict must read OK, and the summary record must
    // not count it as a violation.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-human-'))
    try {
      const tracker = [
        { number: 4143, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-10T14:34:56Z' },
      ]
      const ownerCloseEvents = [
        { event: 'labeled', created_at: '2026-12-10T08:27:07Z' },
        { event: 'closed', created_at: '2026-12-10T14:34:56Z', actor: { type: 'User' } },
      ]
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4143/comments', VIOLATION_COMMENTS],
        ['issues/4143/events', ownerCloseEvents],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('#4143 closed 2026-12-10T14:34:56Z: OK')
      expect(out).toContain('closed by a human')
      expect(out).toContain('the all-clear requirement applies to bot closes')
      expect(out).not.toContain('#4143 closed 2026-12-10T14:34:56Z: VIOLATION')
      expect(out).toContain('"status":"pass"')
      expect(out).toContain('"violations":0')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps a Bot-closed tracker with no all-clear a VIOLATION beside the human-close arm (#4158)', () => {
    // The arm must not widen: the audit's real class (every
    // collateral close on #4095 was a bot close) keeps the all-clear
    // requirement when the actor reads Bot.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-bot-'))
    try {
      const tracker = [
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-08T14:07:19Z' },
      ]
      const botCloseEvents = [
        { event: 'closed', created_at: '2026-12-08T14:07:19Z', actor: { type: 'Bot' } },
      ]
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', VIOLATION_COMMENTS],
        ['issues/4095/events', botCloseEvents],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('#4095 closed 2026-12-08T14:07:19Z: VIOLATION')
      expect(out).toContain('"violations":1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 on a dead query, with the query_error record emitted first', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    try {
      writeGhStub(dir, [['state=closed&per_page=100&page=1', null]])
      const code = runCliExit(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(code).toBe(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('refuses to audit a tracker whose comment page is full (truncation polarity, #4118)', () => {
    // COMMENTS_PAGE_SIZE is the page size of the per-tracker comment
    // read. A page that comes back full means the timeline may hold
    // more comments than were read, and the all-clear the classifier
    // keys on can sit past page 1 - the audit must fail loudly rather
    // than guess, the same polarity rule the listing walk carries.
    // Red-first: the pristine audit consumes the full page silently
    // and reports a verdict.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-full-'))
    try {
      const tracker = [
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' },
      ]
      const fullComments = Array.from({ length: 100 }, (_, i) => ({
        body: `patrol comment ${i} (no all-clear on this page)`,
        created_at: '2026-12-08T10:00:00Z',
      }))
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', fullComments],
      ])
      let stderrText = ''
      try {
        execFileSync(process.execPath, [CLI, '--audit', 'kubestellar/console-kb'], {
          encoding: 'utf8',
          env: { ...process.env, GH: join(dir, 'gh') },
          stdio: ['ignore', 'ignore', 'pipe'],
        })
      } catch (err) {
        stderrText = err.stderr?.toString() || ''
      }
      const code = runCliExit(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(code).toBe(1)
      expect(stderrText).toContain('comment timeline for #4095')
      expect(stderrText).toContain('possibly truncated')
      expect(stderrText).toContain('walk the timeline by hand')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('audits a tracker at the comment-count boundary (99 comments, one short of the page)', () => {
    // The boundary arm: a page one comment short of COMMENTS_PAGE_SIZE
    // is a complete read (the API would have filled the page), so the
    // audit proceeds - the guard must not false-alarm at 99.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-boundary-'))
    try {
      const tracker = [
        { number: 4095, title: BURST_TITLE, state: 'closed', closed_at: '2026-12-08T20:21:38Z' },
      ]
      const comments = Array.from({ length: 98 }, (_, i) => ({
        body: `comment ${i}`,
        created_at: '2026-12-08T10:00:00Z',
      }))
      // The all-clear sits LAST: exactly the comment a page-1-only read
      // keeps iff the page held everything (99 total < 100, so it does).
      comments.push({
        body: CLEAN_HEADING + '\n\nzero in-window runs.',
        created_at: '2026-12-09T08:24:00Z',
      })
      expect(comments.length).toBe(99)
      writeGhStub(dir, [
        ['state=closed&per_page=100&page=1', tracker],
        ['state=open&per_page=100&page=1', []],
        ['issues/4095/comments', comments],
        ['issues/4095/events', NO_EVENTS],
      ])
      const out = runCli(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(out).toContain('#4095 closed 2026-12-08T20:21:38Z: OK')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 2 on a usage error', () => {
    expect(runCliExit([], {})).toBe(2)
    expect(runCliExit(['--audit'], {})).toBe(2)
    expect(runCliExit(['--audit', 'not-a-repo'], {})).toBe(2)
  })

  it('writes the step-summary table only to $GITHUB_STEP_SUMMARY, never stdout', () => {
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    const summaryPath = join(dir, 'step-summary.md')
    try {
      writeGhStub(dir, [['state=closed&per_page=100&page=1', []], ['state=open&per_page=100&page=1', []]])
      const out = runCli(['--audit', 'kubestellar/console-kb'], {
        GH: join(dir, 'gh'),
        GITHUB_STEP_SUMMARY: summaryPath,
      })
      expect(out.trim()).not.toContain('| Status |')
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('## Burst Tracker Close Audit')
      expect(summary).toContain('| Status | pass |')
      expect(summary).toContain('| Trackers audited | 0 |')
      expect(summary).toContain('| Close events judged | 0 |')
      expect(summary).toContain('| Contract violations | 0 |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('projects every query server-side (the #4049 maxBuffer fix, on every gh call)', () => {
    // The audit's own first live run died with ENOBUFS on the raw
    // 1 MiB closed-issue page; every gh api call must carry the
    // --jq projection so a page stays in kilobytes. The stub fails
    // (exit 1) on any gh call without --jq, which turns this suite's
    // green runs into the assertion.
    const dir = mkdtempSync(join(tmpdir(), 'burst-audit-'))
    try {
      writeGhStub(dir, [['state=closed&per_page=100&page=1', []], ['state=open&per_page=100&page=1', []]])
      const code = runCliExit(['--audit', 'kubestellar/console-kb'], { GH: join(dir, 'gh') })
      expect(code).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('selftest prints the fixture verdict', () => {
    const out = runCli(['--selftest'], {})
    expect(out).toContain('compliant=false')
    expect(out).toContain('no clean-window all-clear')
    // The human-close arm's own fixture (#4158): a User close is OK
    // with no all-clear.
    expect(out).toContain('human-close compliant=true')
  })
})

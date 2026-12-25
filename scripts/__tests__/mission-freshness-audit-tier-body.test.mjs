import { describe, it, expect } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { renderTierBody, runCli, UNPINNED_REASON } from '../mission-freshness-audit.mjs'

// tier-body tests for mission-freshness-audit.mjs: the rendering half of
// issue #3975's proposed action step 3 ("a weekly workflow running the
// audit and filing one issue per tier when the counts grow"). The
// workflow landed by #4021 runs the audit and posts the tier counts to
// the run's step summary, but the filing half has no body renderer and
// no workflow step; this suite pins the renderer's contract so the
// workflows-capable lane that lands the step cannot silently drift from
// the tested half (the same script-half-first shape the alert canary
// and the startup-failure patrol took).
//
// Guards:
//   renderTierBody:
//     - the Detail table carries repository, detected, and the ghAuth
//       marker (the marker exists precisely so an anonymous,
//       rate-limited run's counts are never mistaken for an
//       authenticated run's - the body must not drop it);
//     - the counts table covers every tier the report names, including
//       zero-count tiers (a tier shrinking to zero is signal, not
//       noise) and current (the healthy majority);
//     - one detail table per action tier with the mission file, the
//       pinned and latest versions, and for stale-app the repo slug;
//     - the `current` tier gets NO detail table (its rows would bury
//       the actionable ones);
//     - unknown rows carry their reason, and the unknown tier's detail
//       section is SPLIT into its two populations (issue #4458): the
//       unpinned missions (UNPINNED_REASON rows - a catalog verdict:
//       no pin exists, so no auth mode or retry reclassifies them) and
//       the audit-side unknowns, each with its own sub-heading and
//       count, so a responder triaging the body sees the split instead
//       of reading 89 reason strings to find it;
//     - the remediation paragraph names the #3975 method and both
//       unknown populations with their opposite responses (the
//       unpinned half is catalog work; the audit-side half is a
//       limitation of the run, the rate-limit caveat included);
//     - catalog-controlled strings (mission file names, chart names,
//       reasons) are markdown-escaped: hostile values cannot break out
//       of the inline-code span, split the table row, or plant live
//       link syntax in an auto-filed issue;
//     - auditRunUrl appends a row when set and omits it when not.
//   runCli tier-body:
//     - reads the report JSON from --report and writes the body to
//       stdout;
//     - REPOSITORY is required (exit 1, no stdout);
//     - --report is required (exit 1);
//     - a missing file, invalid JSON, or a JSON object that is not an
//       audit report each exit 1 (a broken render must fail the
//       calling step instead of filing an empty issue);
//     - NOW overrides the timestamp line, AUDIT_RUN_URL the run row.

const REPORT = {
  generatedAt: '2026-12-07T07:30:00.000Z',
  ghAuth: 'token',
  counts: { broken: 2, 'stale-chart': 1, 'stale-app': 1, 'behind-prerelease': 0, unknown: 2, current: 3 },
  results: [
    { file: 'install-akri.json', tier: 'broken', chart: 'akri', pinned: '0.12.55', latest: '0.14.0' },
    { file: 'install-kured.json', tier: 'broken', chart: 'kured', pinned: '1.21.0', latest: '6.1.0' },
    { file: 'install-argo-events.json', tier: 'stale-chart', chart: 'argo-events', pinned: 'v1.9.10', latest: '2.4.28' },
    { file: 'install-flux.json', tier: 'current', chart: 'flux2', pinned: '2.16.0', latest: '2.16.0' },
    { file: 'install-flux2.json', tier: 'current', chart: 'flux2', pinned: '2.16.0', latest: '2.16.0' },
    { file: 'install-velero.json', tier: 'stale-app', pinned: '1.14.0', latest: '1.15.0', repo: 'vmware-tanzu/velero' },
    { file: 'install-x.json', tier: 'unknown', reason: 'chart index unreachable: https://charts.example.com' },
    { file: 'install-x2.json', dir: 'fixes/platform-install', tier: 'unknown', reason: UNPINNED_REASON },
    { file: 'install-y.json', tier: 'current', chart: 'y', pinned: '1.0.0', latest: '1.0.0' },
  ],
}

const NOW = '2026-12-07 07:31 UTC'

function render(extra = {}) {
  return renderTierBody({ report: REPORT, repository: 'kubestellar/console-kb', now: NOW, ...extra })
}

function makeStdout() {
  const chunks = []
  return { chunks, write: (s) => chunks.push(s), text: () => chunks.join('') }
}

describe('renderTierBody', () => {
  it('renders the heading and audit summary line', () => {
    const body = render()
    expect(body).toContain('## Catalog freshness audit')
    expect(body).toContain('pinned install version against the artifact it names')
  })

  it('carries the repository, detected and ghAuth rows', () => {
    const body = render()
    expect(body).toContain('| **Repository** | `kubestellar/console-kb` |')
    expect(body).toContain(`| **Detected** | ${NOW} |`)
    // The ghAuth marker is the whole point of the Detail table: an
    // anonymous rate-limited run reads very different counts at the
    // same catalog state, and the body must never let the two be
    // confused.
    expect(body).toContain('| **GitHub auth** | `token` |')
  })

  it('marks an anonymous run in the auth row', () => {
    const body = renderTierBody({
      report: { ...REPORT, ghAuth: 'anonymous' },
      repository: 'kubestellar/console-kb',
      now: NOW,
    })
    expect(body).toContain('| **GitHub auth** | `anonymous` |')
  })

  it('appends the audit run row when a URL is given and omits it when not', () => {
    const withUrl = render({ auditRunUrl: 'https://github.com/kubestellar/console-kb/actions/runs/123' })
    expect(withUrl).toContain('| **Audit run** | https://github.com/kubestellar/console-kb/actions/runs/123 |')
    const withoutUrl = render()
    expect(withoutUrl).not.toContain('**Audit run**')
  })

  it('renders a counts table covering every tier, zero counts included', () => {
    const body = render()
    expect(body).toContain('| Tier | Missions |')
    expect(body).toContain('| `broken` | 2 |')
    expect(body).toContain('| `stale-chart` | 1 |')
    expect(body).toContain('| `stale-app` | 1 |')
    expect(body).toContain('| `behind-prerelease` | 0 |')
    expect(body).toContain('| `unknown` | 2 |')
    expect(body).toContain('| `current` | 3 |')
    expect(body).toContain('**9 mission(s) audited.**')
  })

  it('renders one detail table per action tier with the pinned/latest columns', () => {
    const body = render()
    expect(body).toContain('### Tier: `broken` (2)')
    expect(body).toContain('| `install-akri.json` | akri | `0.12.55` | `0.14.0` |')
    expect(body).toContain('| `install-kured.json` | kured | `1.21.0` | `6.1.0` |')
    expect(body).toContain('### Tier: `stale-chart` (1)')
    expect(body).toContain('| `install-argo-events.json` | argo-events | `v1.9.10` | `2.4.28` |')
  })

  it('renders the repo slug column for stale-app rows', () => {
    const body = render()
    expect(body).toContain('### Tier: `stale-app` (1)')
    expect(body).toContain('| `install-velero.json` | vmware-tanzu/velero | `1.14.0` | `1.15.0` |')
  })

  it('renders the reason for unknown rows', () => {
    const body = render()
    expect(body).toContain('### Tier: `unknown` (2)')
    expect(body).toContain('| `install-x.json` | chart index unreachable: https://charts.example.com |')
  })

  it('splits the unknown tier into its two populations with separate headings and counts (issue #4458)', () => {
    const body = render()
    // The unpinned population: its own sub-heading with its count, the
    // explanatory sentence a responder triages on, and the row itself
    // (directory-qualified like every other unknown row).
    expect(body).toContain('#### Unpinned missions (1)')
    expect(body).toContain('No version pin exists anywhere in the mission JSON')
    expect(body).toContain(`| \`fixes/platform-install/install-x2.json\` | ${UNPINNED_REASON} |`)
    // The audit-side population: the rate-limit class the remediation
    // line used to claim the whole tier was.
    expect(body).toContain('#### Audit-side unknowns (1)')
    expect(body).toContain('| `install-x.json` | chart index unreachable: https://charts.example.com |')
    // The two sub-tables sit under the unknown tier's heading, and the
    // tier's own count stays the SUM of both populations (the counts
    // table above still reads the report's counts, unchanged).
    const tierIdx = body.indexOf('### Tier: `unknown` (2)')
    const unpinnedIdx = body.indexOf('#### Unpinned missions (1)')
    const auditIdx = body.indexOf('#### Audit-side unknowns (1)')
    expect(tierIdx).toBeGreaterThan(-1)
    expect(unpinnedIdx).toBeGreaterThan(tierIdx)
    expect(auditIdx).toBeGreaterThan(unpinnedIdx)
  })

  it('renders NO detail table for the current tier, and none for an empty tier', () => {
    const body = render()
    expect(body).not.toContain('### Tier: `current`')
    expect(body).not.toContain('### Tier: `behind-prerelease` (0)')
  })

  it('renders an empty unpinned sub-section heading when every unknown row is audit-side', () => {
    // A report whose unknown tier is entirely audit-side (the
    // pre-#4388 catalog's steady state, and a fully-pinned future
    // catalog's): the split must still render, with zero in the
    // unpinned count, so the two-population shape is stable across
    // report states rather than appearing only when pins are missing.
    const report = {
      ...REPORT,
      counts: { ...REPORT.counts, unknown: 1 },
      results: REPORT.results.filter((r) => r.tier !== 'unknown' || r.reason !== UNPINNED_REASON),
    }
    const body = renderTierBody({ report, repository: 'kubestellar/console-kb', now: NOW })
    expect(body).toContain('#### Unpinned missions (0)')
    expect(body).toContain('#### Audit-side unknowns (1)')
  })

  it('names the remediation method and both unknown populations with their opposite responses', () => {
    const body = render()
    expect(body).toContain('issues/3975')
    expect(body).toContain('fix `broken` first')
    // The unpinned half is catalog work, never a run limitation.
    expect(body).toContain('the unpinned missions above are a catalog verdict')
    expect(body).toContain('auth mode and retries cannot reclassify them')
    // The audit-side half keeps the rate-limit caveat the old blanket
    // claim carried, now scoped to its own population.
    expect(body).toContain('the audit-side unknowns are limitations of the run, not catalog verdicts')
    expect(body).toContain('a rate-limited anonymous run classifies real drift as `unknown`')
    expect(body.endsWith('*This issue was automatically created by the Mission Freshness Audit workflow.*\n'))
      .toBe(true)
  })

  it('escapes hostile mission file names, chart names and reasons', () => {
    const hostile = {
      generatedAt: '2026-12-07T07:30:00.000Z',
      ghAuth: 'token',
      counts: { broken: 1, unknown: 1, current: 0 },
      results: [
        {
          file: 'ev`il|[b](https://evil.example/x).json',
          tier: 'broken',
          chart: 'ch`art|[n](https://evil.example/y)',
          pinned: '1.0.0',
          latest: '2.0.0',
        },
        {
          file: 're`ason|[c](https://evil.example/z).json',
          tier: 'unknown',
          reason: 'chart index unreachable: https://ch`arts|[l](https://evil.example/w).example.com',
        },
      ],
    }
    const body = renderTierBody({ report: hostile, repository: 'kubestellar/console-kb', now: NOW })
    // No live link syntax from catalog-controlled fields: a markdown
    // link needs the [text] half, and every bracket in the hostile
    // values is entity-escaped, so the bare (url) remainder renders as
    // inert text.
    expect(body).not.toMatch(/\[[^\]]+\]\(https:\/\/evil\.example\//)
    // The metacharacters are entity-escaped, not silently dropped: the
    // reader still sees the original names.
    expect(body).toContain('&#96;il')
    expect(body).toContain('&#91;b&#93;')
    // A pipe in a chart name cannot split the table row.
    expect(body).not.toMatch(/\| ch`art\|/)
  })

  it('qualifies mission rows with their directory in a multi-directory report (issue #4388)', () => {
    // The two install directories share file names (README.md and
    // install-openeverest.json today), so a merged report's rows must
    // carry the directory or the tracker's remediation work list names
    // the wrong mission.
    const report = {
      generatedAt: '2026-12-22T07:30:00.000Z',
      ghAuth: 'token',
      fixesDirs: ['fixes/cncf-install', 'fixes/platform-install'],
      counts: { broken: 2, current: 0 },
      results: [
        { dir: 'fixes/platform-install', file: 'platform-velero.json', tier: 'broken', chart: 'velero', pinned: '1.0.0', latest: '2.0.0' },
        { file: 'install-akri.json', tier: 'broken', chart: 'akri', pinned: '0.12.55', latest: '0.14.0' },
      ],
    }
    const body = renderTierBody({ report, repository: 'kubestellar/console-kb', now: NOW })
    expect(body).toContain('| `fixes/platform-install/platform-velero.json` | velero | `1.0.0` | `2.0.0` |')
    // A row with no dir (a pre-#4388 report) renders the bare file name.
    expect(body).toContain('| `install-akri.json` | akri | `0.12.55` | `0.14.0` |')
    // The audited-directories line names the scope the report carried.
    expect(body).toContain('Audited directories: `fixes/cncf-install`, `fixes/platform-install`')
  })

  it('keeps the single-directory scope line for a report that names no directory set', () => {
    // Backwards compatibility: the pre-#4388 report shape (no
    // fixesDirs) still renders the cncf-install scope it was produced
    // with, so an old artifact rendered after the change reads the
    // same as it did before.
    const body = render()
    expect(body).toContain('Audited directories: `fixes/cncf-install`')
  })

  it('renders an unknown tier name the fixed ordering does not know, instead of dropping it', () => {
    const report = {
      generatedAt: '2026-12-07T07:30:00.000Z',
      ghAuth: 'token',
      counts: { broken: 1, 'future-tier': 2 },
      results: [
        { file: 'install-a.json', tier: 'broken', chart: 'a', pinned: '1.0.0', latest: '2.0.0' },
        { file: 'install-b.json', tier: 'future-tier', reason: 'not yet classified' },
        { file: 'install-c.json', tier: 'future-tier', reason: 'not yet classified' },
      ],
    }
    const body = renderTierBody({ report, repository: 'kubestellar/console-kb', now: NOW })
    expect(body).toContain('| `future-tier` | 2 |')
    expect(body).toContain('### Tier: `future-tier` (2)')
    expect(body).toContain('| `install-b.json` | not yet classified |')
  })
})

describe('mission-freshness-audit.mjs runCli tier-body (in-process)', () => {
  it('reads the report from --report and writes the body to stdout', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-'))
    try {
      const reportPath = join(dir, 'freshness.json')
      writeFileSync(reportPath, JSON.stringify(REPORT) + '\n')
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', reportPath],
        readFile: (p) => (p === reportPath ? JSON.stringify(REPORT) + '\n' : (() => { throw new Error('ENOENT') })()),
        stdout,
        now: () => new Date('2026-12-07T07:31:00Z'),
        env: { REPOSITORY: 'kubestellar/console-kb', NOW },
      })
      expect(code).toBe(0)
      const body = stdout.text()
      expect(body).toContain('## Catalog freshness audit')
      expect(body).toContain(`| **Detected** | ${NOW} |`)
      expect(body).toContain('| **GitHub auth** | `token` |')
      expect(body).toContain('| `broken` | 2 |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 with no stdout when REPOSITORY is missing', async () => {
    // The --report path lives in a private mkdtempSync dir, not a fixed
    // /tmp name: CodeQL's js/insecure-temporary-file reads the path the
    // argv feeds runCli's report path, and a fixed name in the shared
    // temp dir is the exact shape it flags (252ec33a's lesson, re-hit
    // here).
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-env-'))
    try {
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', join(dir, 'freshness.json')],
        readFile: () => JSON.stringify(REPORT),
        stdout,
        env: {},
      })
      expect(code).toBe(1)
      expect(stdout.text()).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 when --report is missing', async () => {
    const stdout = makeStdout()
    const code = await runCli({
      argv: ['tier-body'],
      readFile: () => JSON.stringify(REPORT),
      stdout,
      env: { REPOSITORY: 'kubestellar/console-kb' },
    })
    expect(code).toBe(1)
    expect(stdout.text()).toBe('')
  })

  it('exits 1 when the report file cannot be read', async () => {
    // A path inside a private mkdtempSync dir that holds no report (not a
    // fixed /tmp name: js/insecure-temporary-file reads the argv-fed
    // path, 252ec33a's lesson).
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-read-'))
    try {
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', join(dir, 'missing-report.json')],
        readFile: () => { throw new Error('ENOENT: no such file or directory') },
        stdout,
        env: { REPOSITORY: 'kubestellar/console-kb' },
      })
      expect(code).toBe(1)
      expect(stdout.text()).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 when the report is not valid JSON', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-json-'))
    try {
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', join(dir, 'freshness.json')],
        readFile: () => 'not json',
        stdout,
        env: { REPOSITORY: 'kubestellar/console-kb' },
      })
      expect(code).toBe(1)
      expect(stdout.text()).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('exits 1 when the JSON is not an audit report (no results array)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-shape-'))
    try {
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', join(dir, 'freshness.json')],
        readFile: () => JSON.stringify({ foo: 1 }),
        stdout,
        env: { REPOSITORY: 'kubestellar/console-kb' },
      })
      expect(code).toBe(1)
      expect(stdout.text()).toBe('')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('honors AUDIT_RUN_URL and NOW from the env', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-tier-body-env2-'))
    try {
      const stdout = makeStdout()
      const code = await runCli({
        argv: ['tier-body', '--report', join(dir, 'freshness.json')],
        readFile: () => JSON.stringify(REPORT),
        stdout,
        now: () => new Date('2026-12-07T07:31:00Z'),
        env: {
          REPOSITORY: 'kubestellar/console-kb',
          NOW: '2027-01-04 07:31 UTC',
          AUDIT_RUN_URL: 'https://github.com/kubestellar/console-kb/actions/runs/987',
        },
      })
      expect(code).toBe(0)
      const body = stdout.text()
      expect(body).toContain('| **Detected** | 2027-01-04 07:31 UTC |')
      expect(body).toContain('| **Audit run** | https://github.com/kubestellar/console-kb/actions/runs/987 |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

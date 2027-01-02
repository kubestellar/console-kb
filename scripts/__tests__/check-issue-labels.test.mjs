import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
import {
  parseAllowlist,
  findLabelSites,
  buildReport,
  parseArgs,
  buildSummaryRecord,
  summaryTableRows,
  runCli,
} from '../check-issue-labels.mjs'

// Behavior tests for scripts/check-issue-labels.mjs — the pre-filled
// issue-label gate (issue #4055; port of the gate kubestellar/console#25368
// landed for kubestellar/console#25365). GitHub drops an unknown label from
// a pre-filled issue URL silently, so the issue arrives uncategorized. The
// gate extracts every label-bearing site under scripts/ and
// .github/workflows/, resolves its target repository, and compares against
// .github/issue-labels-allowlist.txt; the ratchet only tightens (class S).
//
// These tests exercise the exported pure functions against fixture trees
// (no network, no real repository access), plus the runCli wiring through
// injectable seams.

const ALLOWLIST = [
  '# comment line, ignored',
  '',
  'kubestellar/console-kb community',
  'kubestellar/console-kb install-missions',
  'kubestellar/console-kb cncf-mission-gen',
].join('\n')

function parse(content = ALLOWLIST) {
  return parseAllowlist(content)
}

describe('parseAllowlist', () => {
  it('parses owner/repo label pairs and ignores comments and blanks', () => {
    const { pairs, byRepo } = parse()
    expect(pairs.has('kubestellar/console-kb community')).toBe(true)
    expect(pairs.has('kubestellar/console-kb install-missions')).toBe(true)
    expect([...byRepo.keys()]).toEqual(['kubestellar/console-kb'])
    expect(byRepo.get('kubestellar/console-kb')).toEqual(
      new Set(['community', 'install-missions', 'cncf-mission-gen'])
    )
  })

  it('flags a malformed line (missing label token) instead of passing it', () => {
    const { malformed } = parseAllowlist('kubestellar/console-kb\nother/x a b')
    expect(malformed.length).toBe(2)
    expect(malformed[0].lineno).toBe(1)
  })

  it('flags a line whose first token is not an owner/repo pair', () => {
    const { malformed } = parseAllowlist('not-a-pair community')
    expect(malformed.length).toBe(1)
  })
})

// ---- findLabelSites: the three recognized shapes ----

function buildFixture(dir, files) {
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, '.github', 'workflows'), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, content)
  }
  return [join(dir, 'scripts'), join(dir, '.github', 'workflows')]
}

function sitesIn(roots, keyBase) {
  return findLabelSites(roots, keyBase)
}

describe('findLabelSites: issues/new URL labels (shape a)', () => {
  it('extracts a labels= list from an issues/new URL with a literal host', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          "const url = `https://github.com/kubestellar/console-kb/issues/new?title=x&labels=community,install-missions&body=y`",
          'export const u = url',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites).toEqual([
        { target: 'kubestellar/console-kb', label: 'community', where: 'scripts/gen.mjs:1' },
        { target: 'kubestellar/console-kb', label: 'install-missions', where: 'scripts/gen.mjs:1' },
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('resolves a single same-file constant holding the owner/repo pair (KB_REPO style)', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/lib/oh.mjs': [
          "const KB_REPO = 'kubestellar/console-kb'",
          'export const url = `https://github.com/${KB_REPO}/issues/new?title=x&labels=community`',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites).toEqual([
        { target: 'kubestellar/console-kb', label: 'community', where: 'scripts/lib/oh.mjs:2' },
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('decodes URL-encoded label values', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=kind%2Fbug`',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites.map(s => s.label)).toEqual(['kind/bug'])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('skips comment lines and test files', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          '// export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          'export const x = 1',
          '',
        ].join('\n'),
        'scripts/gen.test.mjs': [
          'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          '',
        ].join('\n'),
      })
      expect(sitesIn(roots, d)).toEqual([])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

describe('findLabelSites: gh issue create --label (shape b)', () => {
  it('extracts a comma list with an inline --repo literal', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/file-issue.mjs': [
          "const out = run(['gh', 'issue', 'create', '--repo', 'kubestellar/console-kb', '--label', 'workflow-failure,kind/bug'])",
          'export const o = out',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
        'kubestellar/console-kb kind/bug',
        'kubestellar/console-kb workflow-failure',
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('resolves a workflow ${{ github.repository }} env var to the default repo in YAML', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        '.github/workflows/fail.yml': [
          'name: F',
          'on: push',
          'jobs:',
          '  x:',
          '    runs-on: ubuntu-latest',
          '    env:',
          '      REPOSITORY: ${{ github.repository }}',
          '    steps:',
          '      - run: |',
          '          gh issue create \\',
          '            --repo "$REPOSITORY" \\',
          '            --label "workflow-failure,kind/bug"',
          '',
        ].join('\n'),
      })
      const sites = findLabelSites(roots, d, undefined, 'kubestellar/console-kb')
      expect(sites.map(s => `${s.target} ${s.label}`).sort()).toEqual([
        'kubestellar/console-kb kind/bug',
        'kubestellar/console-kb workflow-failure',
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

describe('findLabelSites: API labels payloads (shape c)', () => {
  it('extracts a labels array, resolving the target from an apiBase const pair', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          "const OWNER = process.env.OWNER || 'kubestellar'",
          "const NAME = process.env.NAME || 'console-kb'",
          'const apiBase = `https://api.github.com/repos/${OWNER}/${NAME}`',
          'export async function go() {',
          "  await fetch(`${apiBase}/issues/1/labels`, {",
          "    method: 'POST',",
          "    body: JSON.stringify({ labels: ['cncf-mission-gen', 'ai-fix-requested'] }),",
          '  })',
          '}',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
        'kubestellar/console-kb ai-fix-requested',
        'kubestellar/console-kb cncf-mission-gen',
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('reports a non-literal label slot as dynamic instead of passing it', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
          'export async function go() {',
          '  await fetch(`${apiBase}/issues/1/labels`, {',
          "    method: 'POST',",
          '    body: JSON.stringify({ labels: [labelVar] }),',
          '  })',
          '}',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites.length).toBe(1)
      expect(sites[0].label.startsWith('<dynamic:')).toBe(true)
      expect(sites[0].label).toContain('labelVar')
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('does not resolve a labels array to one of its own label-shaped values', () => {
    // 'triage/accepted' looks exactly like an owner/repo pair; the target
    // must stay the apiBase repository, not the label (the #4055 bug class
    // the first draft of the resolver had).
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        'scripts/gen.mjs': [
          "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
          'export async function go() {',
          '  await fetch(`${apiBase}/issues/1/labels`, {',
          "    method: 'POST',",
          "    body: JSON.stringify({ labels: ['triage/accepted'] }),",
          '  })',
          '}',
          '',
        ].join('\n'),
      })
      const sites = sitesIn(roots, d)
      expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
        'kubestellar/console-kb triage/accepted',
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('resolves a workflow repository: owner/name env form', () => {
    const d = mkdtempSync(join(tmpdir(), 'il-'))
    try {
      const roots = buildFixture(d, {
        '.github/workflows/gen.yml': [
          'name: G',
          'on: push',
          'jobs:',
          '  x:',
          '    runs-on: ubuntu-latest',
          '    env:',
          "      REPOSITORY: kubestellar/console-kb",
          '    steps:',
          '      - run: |',
          '          gh issue create \\',
          '            --repo "$REPOSITORY" \\',
          '            --label "cncf-mission-gen"',
          '',
        ].join('\n'),
      })
      const sites = findLabelSites(roots, d, undefined, 'kubestellar/console-kb')
      expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
        'kubestellar/console-kb cncf-mission-gen',
      ])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

// ---- buildReport: the L/T/S failure classes ----

describe('buildReport', () => {
  const SITES = [
    { target: 'kubestellar/console-kb', label: 'community', where: 'scripts/a.mjs:1' },
    { target: 'kubestellar/console-kb', label: 'install-missions', where: 'scripts/a.mjs:1' },
  ]

  it('passes when every site label is allowlisted and none is stale', () => {
    const tight = parseAllowlist(
      ['kubestellar/console-kb community', 'kubestellar/console-kb install-missions'].join('\n')
    )
    const report = buildReport({ allowlist: tight, sites: SITES })
    expect(report.errors).toEqual([])
    expect(report.stale).toEqual([])
    expect(report.total).toBe(2)
  })

  it('class L: an unknown label for a known target fails', () => {
    const report = buildReport({
      allowlist: parse(),
      sites: [{ target: 'kubestellar/console-kb', label: 'install-missions-typo', where: 'scripts/a.mjs:1' }],
    })
    expect(report.errors.length).toBe(1)
    expect(report.errors[0].cls).toBe('L')
    expect(report.errors[0].kind).toBe('unknown')
  })

  it('class L: a dynamic label slot fails as unreadable', () => {
    const report = buildReport({
      allowlist: parse(),
      sites: [{ target: 'kubestellar/console-kb', label: '<dynamic:labelVar>', where: 'scripts/a.mjs:1' }],
    })
    expect(report.errors[0].cls).toBe('L')
    expect(report.errors[0].kind).toBe('dynamic')
  })

  it('class T: a site targeting an allowlist-absent repository fails', () => {
    const report = buildReport({
      allowlist: parse(),
      sites: [{ target: 'kubestellar/docs', label: 'community', where: 'scripts/a.mjs:1' }],
    })
    expect(report.errors.some(e => e.cls === 'T' && e.repo === 'kubestellar/docs')).toBe(true)
  })

  it('class S: an allowlist entry no site names fails (ratchet only tightens)', () => {
    const report = buildReport({
      allowlist: parse(),
      sites: [{ target: 'kubestellar/console-kb', label: 'community', where: 'scripts/a.mjs:1' }],
    })
    expect(report.stale).toEqual(['kubestellar/console-kb install-missions', 'kubestellar/console-kb cncf-mission-gen'])
  })
})

describe('buildSummaryRecord and summaryTableRows', () => {
  it('records a green run as info with zero counts', () => {
    const rec = buildSummaryRecord({ total: 8, errors: [], stale: [], malformed: [] })
    expect(rec).toMatchObject({ event: 'issue-labels-summary', level: 'info', total: 8 })
  })

  it('records an error run with per-class counts', () => {
    const report = buildReport({
      allowlist: parse(),
      sites: [
        { target: 'kubestellar/console-kb', label: 'ghost', where: 'a:1' },
        { target: 'kubestellar/console-kb', label: 'community', where: 'a:1' },
      ],
    })
    const rec = buildSummaryRecord(report)
    expect(rec.level).toBe('error')
    expect(rec.unknown).toBe(1)
    expect(rec.stale).toBeGreaterThanOrEqual(1)
  })

  it('emits the six summary table rows', () => {
    const rows = summaryTableRows({ total: 0, errors: [], stale: [], malformed: [] })
    expect(rows.map(r => r[0])).toEqual([
      'Label sites found',
      'Unknown labels (L)',
      'Dynamic labels (L)',
      'Unregistered targets (T)',
      'Stale entries (S)',
      'Malformed allowlist lines',
    ])
  })
})

// ---- runCli wiring ----

describe('runCli', () => {
  function runWith({ allowlist = ALLOWLIST, sites = [], argv = ['--strict'] } = {}) {
    const out = []
    const err = []
    const summaries = []
    const exit = runCli({
      argv,
      stdout: (...a) => out.push(a.join(' ')),
      stderr: (...a) => err.push(a.join(' ')),
      appendFile: () => {},
      logger: { summary: (event, payload) => summaries.push({ event, payload }) },
      findSites: () => sites,
      readAllowlist: () => allowlist,
    })
    return { exit, out, err, summaries }
  }

  it('exits 0 on a clean tree under --strict and reports the site count', () => {
    const sites = [
      { target: 'kubestellar/console-kb', label: 'community', where: 'scripts/a.mjs:1' },
      { target: 'kubestellar/console-kb', label: 'install-missions', where: 'scripts/a.mjs:1' },
    ]
    const tight = ['kubestellar/console-kb community', 'kubestellar/console-kb install-missions'].join('\n')
    const { exit, out, summaries } = runWith({ allowlist: tight, sites })
    expect(exit).toBe(0)
    expect(out[0]).toContain('2 label site(s)')
    expect(summaries[0].payload.level).toBe('info')
  })

  it('exits 1 under --strict when a label is unknown (class L)', () => {
    const sites = [{ target: 'kubestellar/console-kb', label: 'ghost', where: 'scripts/a.mjs:1' }]
    const { exit, err } = runWith({ sites })
    expect(exit).toBe(1)
    expect(err.some(e => e.includes("label 'ghost' is not in the allowlist"))).toBe(true)
  })

  it('exits 0 without --strict even when findings exist (report-only default)', () => {
    const sites = [{ target: 'kubestellar/console-kb', label: 'ghost', where: 'scripts/a.mjs:1' }]
    const { exit } = runWith({ sites, argv: [] })
    expect(exit).toBe(0)
  })

  it('exits 1 when the allowlist is malformed', () => {
    const { exit, err } = runWith({ allowlist: 'kubestellar/console-kb\n' })
    expect(exit).toBe(1)
    expect(err.some(e => e.includes('malformed allowlist line'))).toBe(true)
  })

  it('exits 2 when the allowlist file is missing', () => {
    const out = []
    const err = []
    const exit = runCli({
      argv: ['--strict', '/nonexistent/allowlist.txt'],
      stdout: () => {},
      stderr: (...a) => err.push(a.join(' ')),
      findSites: () => [],
      readAllowlist: () => '',
    })
    expect(exit).toBe(2)
    expect(err.some(e => e.includes('Issue-label allowlist not found'))).toBe(true)
  })
})

// ---- the real tree ----

describe('the committed tree and allowlist', () => {
  const REPO_ROOT = join(__dirname, '..', '..')

  // The ${{ github.repository }} sites resolve to this checkout's origin
  // remote (a local git-config read), the same way runCli does.
  const REPO = defaultRepoForTests(REPO_ROOT)

  it('every label site in the repository is allowlisted (the gate is green on main)', () => {
    const allowlist = parseAllowlist(
      readAllowlistFile(join(REPO_ROOT, '.github', 'issue-labels-allowlist.txt'))
    )
    const sites = findLabelSites([join(REPO_ROOT, 'scripts'), join(REPO_ROOT, '.github', 'workflows')], REPO_ROOT, undefined, REPO)
    expect(sites.length).toBeGreaterThan(0)
    const report = buildReport({ allowlist, sites })
    expect(report.errors).toEqual([])
    expect(report.stale).toEqual([])
    expect(report.malformed).toEqual([])
  })

  it('finds the three production sites the issue names (outreach CTA, mission-gen PR labels, workflow failure issue)', () => {
    const sites = findLabelSites([join(REPO_ROOT, 'scripts'), join(REPO_ROOT, '.github', 'workflows')], REPO_ROOT, undefined, REPO)
    const where = new Set(sites.map(s => s.where))
    expect(where.has('scripts/lib/outreach-helpers.mjs:34')).toBe(true)
    // Line 272 since #4564's initializeSources comment block (the reddit
    // source's disabled-by-default rationale) landed above it; was 266
    // since the import-hygiene PR (docs#7792 kb instance) dropped two
    // dead imports and documented the surviving one (258 since #4450's
    // import block, 254 before that).
    expect(where.has('scripts/generate-cncf-missions.mjs:272')).toBe(true)
    expect(where.has('.github/workflows/scheduled-workflow-failure-issue.yml:199')).toBe(true)
  })
})

import { readFileSync as readAllowlistFileSync } from 'node:fs'
function readAllowlistFile(p) {
  return readAllowlistFileSync(p, 'utf8')
}

// Resolves this checkout's origin remote to an owner/repo pair the same way
// the CLI's detectDefaultRepo does (a local git-config read; the env
// override keeps the test deterministic in trees without a remote).
import { execSync as defaultRepoExecSync } from 'node:child_process'
function defaultRepoForTests(root) {
  if (process.env.ISSUE_LABELS_DEFAULT_REPO) return process.env.ISSUE_LABELS_DEFAULT_REPO
  try {
    const url = defaultRepoExecSync('git remote get-url origin', {
      cwd: root,
      encoding: 'utf8',
    }).trim()
    const m = url.match(/[A-Za-z0-9_.-]+[\/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/)
    return m ? `${m[1]}/${m[2]}` : null
  } catch {
    return null
  }
}

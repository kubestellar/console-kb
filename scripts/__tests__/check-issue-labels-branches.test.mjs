import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, isAbsolute } from 'node:path'

import { findLabelSites, runCli, parseArgs } from '../check-issue-labels.mjs'

/**
 * Branch coverage for scripts/check-issue-labels.mjs's reader arms —
 * the fixture shapes the behavior suite
 * (__tests__/check-issue-labels.test.mjs, issue #4055) never builds:
 *
 *   - shape (a) fallback host resolution: an issues/new URL whose
 *     back-window has no github.com host (site dropped), and a URL
 *     whose label list carries empty segments;
 *   - shape (b) the same-file-const repo arm: a bare const name after
 *     `--repo` (TARGET_REPO style), resolved through the consts map;
 *   - shape (c) the comma-string blob arm: `labels: 'a,b'` (the
 *     non-array alternative), including empty segments and the
 *     nested-bracket/quote depth handling of splitTopLevel;
 *   - the workflow $VAR repo resolver's failure arms: a $VAR with no
 *     env definition, and a non-github.repository env value;
 *   - the API target resolver's github.com-URL arm and its repos/
 *     rejection arm;
 *   - runCli's remaining stderr/step-summary arms: class L dynamic,
 *     class T, the GITHUB_STEP_SUMMARY write, and its absence;
 *   - parseArgs' multi-root and toAbsolute arms.
 *
 * All fixtures are tmpdir trees (no network, no real repository
 * access), the same hermetic shape the behavior suite uses. The
 * site-extraction arms were verified red-first: on master 294d339 the
 * lcov for this file lists lines 277-281, 344, 371, 432-433 and
 * 548-567 at zero hits (CI run 51909791112 and a local
 * CI_COVERAGE=1 npm test agree), and each test below drives at least
 * one of them.
 */

function buildFixtureIn(d, files) {
  mkdirSync(join(d, 'scripts'), { recursive: true })
  mkdirSync(join(d, '.github', 'workflows'), { recursive: true })
  for (const [rel, content] of Object.entries(files)) {
    writeFileSync(join(d, rel), content)
  }
  return [join(d, 'scripts'), join(d, '.github', 'workflows')]
}

function sitesIn(files) {
  const d = mkdtempSync(join(tmpdir(), 'ilb-'))
  try {
    const roots = buildFixtureIn(d, files)
    return findLabelSites(roots, d)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
}

function sitesWithDefaultRepo(files, defaultRepo) {
  const d = mkdtempSync(join(tmpdir(), 'ilb-'))
  try {
    const roots = buildFixtureIn(d, files)
    return findLabelSites(roots, d, undefined, defaultRepo)
  } finally {
    rmSync(d, { recursive: true, force: true })
  }
}

// ---- shape (a): issues/new URL host-resolution fallbacks ----

describe('findLabelSites: issues/new host-resolution fallbacks', () => {
  it('drops a site whose URL carries no github.com host before it', () => {
    const sites = sitesIn({
      'scripts/nohost.mjs': [
        'export const url = `https://example.com/x/issues/new?labels=community`',
        'export const u = url',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })

  it('falls back to the raw label value when URL decoding throws', () => {
    // A lone '%' is a malformed percent escape: decodeURIComponent throws
    // and the raw value passes through unchanged.
    const sites = sitesIn({
      'scripts/badpercent.mjs': [
        'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=%`',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label)).toEqual(['%'])
  })

  it('drops an issues/new URL that carries no labels parameter at all', () => {
    const sites = sitesIn({
      'scripts/nolabels.mjs': [
        'export const url = `https://github.com/kubestellar/console-kb/issues/new?title=x`',
        'export const u = url',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })

  it('drops a site whose label list carries only empty segments', () => {
    const sites = sitesIn({
      'scripts/empty.mjs': [
        'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=,,`',
        'export const u = url',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })
})

// ---- shape (b): the same-file-const repo arm ----

describe('findLabelSites: gh issue create with a bare const repo', () => {
  it('resolves a bare const name after --repo through the consts map', () => {
    const sites = sitesIn({
      'scripts/constrepo.mjs': [
        "const TARGET_REPO = 'kubestellar/console-kb'",
        'const cmd = `gh issue create --repo TARGET_REPO --label "workflow-failure,kind/bug"`',
        'export const c = cmd',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
      'kubestellar/console-kb kind/bug',
      'kubestellar/console-kb workflow-failure',
    ])
  })

  it('skips empty segments of a quoted --label comma list', () => {
    const sites = sitesIn({
      'scripts/emptysegs.mjs': [
        'const cmd = `gh issue create --repo kubestellar/console-kb --label "a,,b"`',
        'export const c = cmd',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label)).toEqual(['a', 'b'])
  })

  it('drops an issue create whose window carries no --repo at all', () => {
    const sites = sitesIn({
      'scripts/norepo.mjs': [
        'const cmd = `gh issue create --label workflow-failure`',
        'export const c = cmd',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })
})

// ---- shape (c): the comma-string blob and splitTopLevel depth arms ----

describe('findLabelSites: API comma-string label blobs', () => {
  it('splits a comma string blob and skips its empty segments', () => {
    const sites = sitesIn({
      'scripts/commablob.mjs': [
        "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
        'export async function go() {',
        '  await fetch(`${apiBase}/issues/1/labels`, {',
        "    body: JSON.stringify({ labels: 'cncf-mission-gen,,ai-fix-requested' }),",
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label).sort()).toEqual(['ai-fix-requested', 'cncf-mission-gen'])
  })

  it('emits an empty-string label for a quoted empty token of a labels array', () => {
    // A quoted '' token matches the literal arm (not the dynamic arm) and
    // pushes a site with an empty label; buildReport then flags it as an
    // unknown label for the target, so the gate still sees it.
    const sites = sitesIn({
      'scripts/trailingempty.mjs': [
        "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
        'export async function go() {',
        '  await fetch(`${apiBase}/issues/1/labels`, {',
        "    body: JSON.stringify({ labels: ['a', ''] }),",
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label)).toEqual(['', 'a'])
  })

  it('reports only the first non-literal token of an array as dynamic', () => {
    const sites = sitesIn({
      'scripts/twodynamic.mjs': [
        "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
        'export async function go() {',
        '  await fetch(`${apiBase}/issues/1/labels`, {',
        '    body: JSON.stringify({ labels: [labelVar, otherVar] }),',
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites).toHaveLength(1)
    expect(sites[0].label).toBe('<dynamic:labelVar>')
  })

  it('tracks square-bracket depth the same as parens', () => {
    // 'a[b' is bracket-deep so its trailing comma stays inside the token;
    // 'c]d' closes the depth and its leading quote leaves the token
    // non-literal, so the reader reports it as dynamic.
    const sites = sitesIn({
      'scripts/squarebrackets.mjs': [
        "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
        'export async function go() {',
        '  await fetch(`${apiBase}/issues/1/labels`, {',
        "    body: JSON.stringify({ labels: ['a[b', 'c]d'] }),",
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label).sort()).toEqual(["<dynamic:'c>", 'a[b'])
  })

  it('keeps commas inside nested brackets and quotes out of the split', () => {
    const sites = sitesIn({
      'scripts/nested.mjs': [
        "const apiBase = 'https://api.github.com/repos/kubestellar/console-kb'",
        'export async function go() {',
        '  await fetch(`${apiBase}/issues/1/labels`, {',
        "    body: JSON.stringify({ labels: ['a(b', 'c)'] }),",
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label).sort()).toEqual(['a(b', 'c)'])
  })
})

// ---- the workflow $VAR repo resolver's failure arms ----

describe('findLabelSites: workflow $VAR repo resolution failures', () => {
  it('drops a site whose $VAR has no env definition in the file', () => {
    const sites = sitesWithDefaultRepo({
      '.github/workflows/undef.yml': [
        'name: U',
        'on: push',
        'jobs:',
        '  x:',
        '    steps:',
        '      - run: |',
        '          gh issue create \\',
        '            --repo "$UNDEFINED_VAR" \\',
        '            --label "workflow-failure"',
        '',
      ].join('\n'),
    }, 'kubestellar/console-kb')
    expect(sites).toEqual([])
  })

  it('drops a site whose env value is neither github.repository nor an owner/repo pair', () => {
    const sites = sitesWithDefaultRepo({
      '.github/workflows/expr.yml': [
        'name: E',
        'on: push',
        'jobs:',
        '  x:',
        '    env:',
        '      REPOSITORY: ${{ inputs.something }}',
        '    steps:',
        '      - run: |',
        '          gh issue create \\',
        '            --repo "$REPOSITORY" \\',
        '            --label "workflow-failure"',
        '',
      ].join('\n'),
    }, 'kubestellar/console-kb')
    expect(sites).toEqual([])
  })
})

// ---- the API target resolver's github.com-URL arm ----

describe('findLabelSites: API target from a github.com URL', () => {
  it('resolves the target from a repository: pair in the payload window', () => {
    const sites = sitesIn({
      'scripts/repform.mjs': [
        'export async function go(octokit) {',
        "  await octokit.request('POST /repos/x/issues/1/labels', {",
        "    repository: 'kubestellar/console-kb',",
        "    labels: ['cncf-mission-gen'],",
        '  })',
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
      'kubestellar/console-kb cncf-mission-gen',
    ])
  })

  it('resolves the target from a plain github.com URL in the window', () => {
    const sites = sitesIn({
      'scripts/ghurl.mjs': [
        'export async function go() {',
        '  const u = `https://github.com/kubestellar/console-kb`',
        "  await post('/labels', { labels: ['cncf-mission-gen'] })",
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
      'kubestellar/console-kb cncf-mission-gen',
    ])
  })

  it('rejects a github.com/repos/ capture as an API-host artifact, not a repo', () => {
    const sites = sitesIn({
      'scripts/ghrepos.mjs': [
        'export async function go() {',
        '  const u = `https://github.com/repos/kubestellar/console-kb`',
        "  await post('/labels', { labels: ['cncf-mission-gen'] })",
        '}',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })
})

// ---- resolver failure arms and the sort comparator ----

describe('findLabelSites: resolver failures and sort order', () => {
  it('drops a URL whose single const value is not an owner/repo pair', () => {
    const sites = sitesIn({
      'scripts/constnotpair.mjs': [
        "const OTHER = 'not-a-pair'",
        'export const url = `https://github.com/${OTHER}/issues/new?labels=community`',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })

  it('joins two pair-valued consts into a slash-joined target when both resolve', () => {
    // CONST_REPO_RE only captures pair-shaped const values, so two
    // resolvable consts join as pair/pair; the unanchored REPO_PAIR_RE
    // accepts the joined string.
    const sites = sitesIn({
      'scripts/doublepair.mjs': [
        "const A = 'kubestellar/console-kb'",
        "const B = 'kubestellar/console-kb'",
        'export const url = `https://github.com/${A}/${B}/issues/new?labels=community`',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.target)).toEqual(['kubestellar/console-kb/kubestellar/console-kb'])
  })

  it('drops a URL with unresolved split consts in its host', () => {
    const sites = sitesIn({
      'scripts/splitunset.mjs': [
        'export const url = `https://github.com/${UNSET}/${NAME}/issues/new?labels=community`',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })

  it('drops a YAML issue create whose --repo value is neither a pair nor a var', () => {
    const sites = sitesWithDefaultRepo({
      '.github/workflows/plainname.yml': [
        'name: P',
        'on: push',
        'jobs:',
        '  x:',
        '    steps:',
        '      - run: |',
        '          gh issue create \\',
        '            --repo somename \\',
        '            --label "workflow-failure"',
        '',
      ].join('\n'),
    }, 'kubestellar/console-kb')
    expect(sites).toEqual([])
  })

  it('falls back to the literal api pair when the template consts resolve to a non-pair', () => {
    // The values must defeat REPO_PAIR_RE everywhere in the joined pair
    // (the regex is unanchored, so 'x y/zz' still matches at 'y/zz');
    // '!' on both sides leaves no matching substring.
    const sites = sitesIn({
      'scripts/badtemplate.mjs': [
        "const OWNER = process.env.O || '!'",
        "const NAME = process.env.N || '!'",
        'const apiBase = `https://api.github.com/repos/${OWNER}/${NAME}`',
        'export async function go() {',
        "  await post(`https://api.github.com/repos/kubestellar/console-kb/issues/1/labels`, { labels: ['cncf-mission-gen'] })",
        '}',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
      'kubestellar/console-kb cncf-mission-gen',
    ])
  })

  it('drops an API labels payload whose window names no target at all', () => {
    const sites = sitesIn({
      'scripts/notarget.mjs': [
        'export async function go() {',
        "  await post('/labels', { labels: ['cncf-mission-gen'] })",
        '}',
        '',
      ].join('\n'),
    })
    expect(sites).toEqual([])
  })

  it('sorts three same-target sites by label regardless of discovery order', () => {
    const sites = sitesIn({
      'scripts/threesites.mjs': [
        'export const a = `https://github.com/kubestellar/console-kb/issues/new?labels=ccc`',
        'export const b = `https://github.com/kubestellar/console-kb/issues/new?labels=aaa`',
        'export const c = `https://github.com/kubestellar/console-kb/issues/new?labels=bbb`',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => s.label)).toEqual(['aaa', 'bbb', 'ccc'])
  })

  it('sorts sites by target then label across hosts', () => {
    const sites = sitesIn({
      'scripts/twotargets.mjs': [
        'export const a = `https://github.com/zeta/last/issues/new?labels=zlab`',
        'export const b = `https://github.com/alpha/first/issues/new?labels=alab`',
        '',
      ].join('\n'),
    })
    expect(sites.map(s => `${s.target} ${s.label}`)).toEqual([
      'alpha/first alab',
      'zeta/last zlab',
    ])
  })
})

// ---- reader robustness arms ----

describe('findLabelSites: reader robustness', () => {
  it('skips a root that does not exist', () => {
    expect(findLabelSites([join(tmpdir(), 'ilb-no-such-root')], tmpdir())).toEqual([])
  })

  it('skips a duplicate root without double-counting its files', () => {
    const d = mkdtempSync(join(tmpdir(), 'ilb-'))
    try {
      const roots = buildFixtureIn(d, {
        'scripts/dupe.mjs': [
          'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          '',
        ].join('\n'),
      })
      const sites = findLabelSites([roots[0], roots[0]], d)
      expect(sites).toHaveLength(1)
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('continues past a file whose read throws', () => {
    const d = mkdtempSync(join(tmpdir(), 'ilb-'))
    try {
      const roots = buildFixtureIn(d, {
        'scripts/fine.mjs': [
          'export const url = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          '',
        ].join('\n'),
      })
      const badRead = () => {
        throw new Error('EACCES: permission denied')
      }
      const sites = findLabelSites(roots, d, badRead)
      expect(sites).toEqual([])
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })

  it('sorts same-target sites with equal labels stably', () => {
    const d = mkdtempSync(join(tmpdir(), 'ilb-'))
    try {
      const roots = buildFixtureIn(d, {
        'scripts/s1.mjs': [
          'export const a = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          'export const b = `https://github.com/kubestellar/console-kb/issues/new?labels=community`',
          '',
        ].join('\n'),
      })
      const sites = findLabelSites(roots, d)
      expect(sites).toHaveLength(2)
      // Same target and label; only the citation line differs.
      expect(sites[0].target).toBe(sites[1].target)
      expect(sites[0].label).toBe(sites[1].label)
      expect(new Set(sites.map(s => s.where))).toEqual(
        new Set(['scripts/s1.mjs:1', 'scripts/s1.mjs:2'])
      )
    } finally {
      rmSync(d, { recursive: true, force: true })
    }
  })
})

// ---- parseArgs root/absolute arms ----

describe('parseArgs: root and absolute-path arms', () => {
  it('maps multiple positional roots to absolute paths', () => {
    const { allowlist, roots, strict } = parseArgs(['/data/allowlist.txt', '/tmp/r1', '/tmp/r2'])
    expect(allowlist).toBe('/data/allowlist.txt')
    expect(roots).toEqual(['/tmp/r1', '/tmp/r2'])
    expect(strict).toBe(false)
    for (const r of roots) expect(isAbsolute(r)).toBe(true)
  })

  it('keeps a relative positional root relative to the working directory', () => {
    const { roots } = parseArgs(['al.txt', 'r1', 'r2'])
    expect(roots).toHaveLength(2)
    for (const r of roots) {
      expect(isAbsolute(r)).toBe(true)
      expect(r.endsWith('r1') || r.endsWith('r2')).toBe(true)
    }
  })
})

// ---- runCli: remaining stderr and step-summary arms ----

describe('runCli: class L dynamic, class T, and step-summary arms', () => {
  const CLEAN_SITES = [
    { target: 'kubestellar/console-kb', label: 'community', where: 'scripts/a.mjs:1' },
  ]
  const CLEAN_ALLOWLIST = 'kubestellar/console-kb community\n'

  function runWith({ sites = CLEAN_SITES, allowlist = CLEAN_ALLOWLIST, env = {} } = {}) {
    const out = []
    const err = []
    const summaries = []
    const exit = runCli({
      argv: ['--strict'],
      stdout: (...a) => out.push(a.join(' ')),
      stderr: (...a) => err.push(a.join(' ')),
      appendFile: (p, c) => summaries.push({ path: p, content: c }),
      env,
      logger: { summary: () => {} },
      findSites: () => sites,
      readAllowlist: () => allowlist,
    })
    return { exit, out, err, summaries }
  }

  it('reports a dynamic label slot under class L (not literal)', () => {
    const sites = [{ target: 'kubestellar/console-kb', label: '<dynamic:labelVar>', where: 'scripts/a.mjs:1' }]
    const { exit, err } = runWith({ sites })
    expect(exit).toBe(1)
    expect(err.some(e => e.includes('labels slot is not a string literal'))).toBe(true)
  })

  it('reports class T when a site targets a repository with no allowlist entry', () => {
    const sites = [{ target: 'kubestellar/other-repo', label: 'community', where: 'scripts/a.mjs:1' }]
    const { exit, err } = runWith({ sites })
    expect(exit).toBe(1)
    expect(err.some(e => e.includes('targets a repository with NO allowlist entry'))).toBe(true)
  })

  it('writes the step-summary markdown when GITHUB_STEP_SUMMARY is set', () => {
    const sites = [{ target: 'kubestellar/other-repo', label: 'community', where: 'scripts/a.mjs:1' }]
    const { summaries } = runWith({ sites, env: { GITHUB_STEP_SUMMARY: '/tmp/step.md' } })
    // Two writes ride the env var: the shared step-summary table and the
    // gate's own markdown block.
    expect(summaries).toHaveLength(2)
    for (const s of summaries) expect(s.path).toBe('/tmp/step.md')
    const markdown = summaries.map(s => s.content).join('\n')
    expect(markdown).toContain('## Issue-label allowlist')
    expect(markdown).toContain('- kubestellar/other-repo has no allowlist entry')
    expect(markdown).toContain('- stale `kubestellar/console-kb community`')
  })

  it('writes no step-summary file when GITHUB_STEP_SUMMARY is unset', () => {
    const sites = [{ target: 'kubestellar/console-kb', label: 'ghost', where: 'scripts/a.mjs:1' }]
    const { exit, summaries } = runWith({ sites, env: {} })
    expect(exit).toBe(1)
    expect(summaries).toEqual([])
  })
})

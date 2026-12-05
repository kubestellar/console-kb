import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
import {
  parseLedger,
  collectScriptFiles,
  findExecSites,
  buildReport,
  parseArgs,
  buildSummaryRecord,
  summaryTableRows,
} from '../check-exec-sites-ledger.mjs'

// Behavior tests for scripts/check-exec-sites-ledger.mjs — the exec-site
// ledger gate (ruling option A on kubestellar/kubestellar-mcp#1399, this
// repo's instance #4008). The ledger turns the absence of a gate into an
// enforced invariant: every non-test spawnSync/execFileSync/execSync/spawn
// site under scripts/ must be listed in .github/exec-sites.txt with its
// validators, and a new or moved site fails --strict.
//
// These tests exercise the exported pure functions against fixture trees
// (no child process is spawned; findExecSites takes an injectable reader).

function buildFixture(dir) {
  mkdirSync(join(dir, 'scripts'), { recursive: true })
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  mkdirSync(join(dir, 'scripts', '__tests__'), { recursive: true })
  // production site 1: spawnSync with a validator
  writeFileSync(
    join(dir, 'scripts', 'runner.mjs'),
    [
      "import { spawnSync } from 'node:child_process'",
      'export function run(bin, args) {',
      '  // a comment mentioning spawnSync( must not count as a site',
      '  const r = spawnSync(bin, args)',
      '  return r.status',
      '}',
      '',
    ].join('\n')
  )
  // production site 2: execFileSync
  writeFileSync(
    join(dir, 'scripts', 'lib', 'probe.mjs'),
    [
      "import { execFileSync } from 'node:child_process'",
      'export function probe(img) {',
      "  execFileSync('crane', ['digest', img])",
      '}',
      '',
    ].join('\n')
  )
  // test file: excluded from the sweep
  writeFileSync(
    join(dir, 'scripts', '__tests__', 'runner.test.mjs'),
    [
      "import { spawnSync } from 'node:child_process'",
      'spawnSync("echo", ["hi"])',
      '',
    ].join('\n')
  )
  // test-named file outside __tests__: also excluded
  writeFileSync(
    join(dir, 'scripts', 'helper.test.mjs'),
    [
      "import { execSync } from 'node:child_process'",
      'execSync("ls")',
      '',
    ].join('\n')
  )
  return join(dir, 'scripts')
}

const LEDGER = [
  '# comment line, ignored',
  '',
  'scripts/runner.mjs:4 spawnSync validateCommand',
  'scripts/lib/probe.mjs:3 execFileSync validateContainerImageRef',
].join('\n')

describe('check-exec-sites-ledger parseLedger', () => {
  it('ignores comments and blank lines, keeps file:line entries', () => {
    const entries = parseLedger(LEDGER)
    expect(entries.map(e => e.entry)).toEqual([
      'scripts/runner.mjs:4',
      'scripts/lib/probe.mjs:3',
    ])
  })

  it('keeps the validator annotation text for the reviewer', () => {
    const entries = parseLedger(LEDGER)
    expect(entries[0].rest).toBe('scripts/runner.mjs:4 spawnSync validateCommand')
  })
})

describe('check-exec-sites-ledger findExecSites', () => {
  it('finds production sites and excludes __tests__/ and *.test.* files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
    try {
      const root = buildFixture(dir)
      const sites = findExecSites([root], dir)
      expect(sites.map(s => s.key).sort()).toEqual([
        'scripts/lib/probe.mjs:3',
        'scripts/runner.mjs:4',
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not count a comment line mentioning spawnSync( as a site', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
    try {
      const root = buildFixture(dir)
      const sites = findExecSites([root], dir)
      // runner.mjs line 3 is the comment; only line 4 is the call
      expect(sites.map(s => s.key)).not.toContain('scripts/runner.mjs:3')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('names the call that matched so the ledger annotation can be checked', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
    try {
      const root = buildFixture(dir)
      const sites = findExecSites([root], dir)
      const byKey = Object.fromEntries(sites.map(s => [s.key, s.callName]))
      expect(byKey['scripts/runner.mjs:4']).toBe('spawnSync')
      expect(byKey['scripts/lib/probe.mjs:3']).toBe('execFileSync')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('collectScriptFiles skips node_modules and coverage', () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
    try {
      const root = buildFixture(dir)
      mkdirSync(join(root, 'node_modules', 'x'), { recursive: true })
      writeFileSync(join(root, 'node_modules', 'x', 'y.mjs'), 'spawnSync(1)\n')
      const files = collectScriptFiles(root).map(f => f.split('/').pop())
      expect(files).not.toContain('y.mjs')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('check-exec-sites-ledger buildReport (ledger vs tree)', () => {
  const withFixture = fn => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-'))
    try {
      const root = buildFixture(dir)
      fn(root, dir)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('complete ledger reports zero missing and zero stale', () => {
    withFixture((root, dir) => {
      const report = buildReport({
        ledgerEntries: parseLedger(LEDGER),
        sites: findExecSites([root], dir),
      })
      expect(report.missing).toEqual([])
      expect(report.stale).toEqual([])
      expect(report.total).toBe(2)
    })
  })

  it('a new unlisted site is reported missing', () => {
    withFixture((root, dir) => {
      writeFileSync(
        join(dir, 'scripts', 'extra.mjs'),
        "import { execSync } from 'node:child_process'\nexecSync('ls')\n"
      )
      const report = buildReport({
        ledgerEntries: parseLedger(LEDGER),
        sites: findExecSites([root], dir),
      })
      expect(report.missing.map(s => s.key)).toContain('scripts/extra.mjs:2')
    })
  })

  it('a moved site is both missing (new line) and stale (old line)', () => {
    withFixture((root, dir) => {
      // insert a line above the probe call, moving it from 3 to 4
      const probePath = join(dir, 'scripts', 'lib', 'probe.mjs')
      const src = [
        "import { execFileSync } from 'node:child_process'",
        'export function probe(img) {',
        "  execFileSync('crane', ['digest', img])",
        '}',
        '',
      ].join('\n')
      writeFileSync(
        probePath,
        ["import { execFileSync } from 'node:child_process'", 'const PAD = 1', ...src.split('\n').slice(1)].join('\n')
      )
      const report = buildReport({
        ledgerEntries: parseLedger(LEDGER),
        sites: findExecSites([root], dir),
      })
      expect(report.missing.map(s => s.key)).toContain('scripts/lib/probe.mjs:4')
      expect(report.stale.map(e => e.entry)).toContain('scripts/lib/probe.mjs:3')
    })
  })

  it('a deleted site leaves a stale ledger entry', () => {
    withFixture((root, dir) => {
      rmSync(join(dir, 'scripts', 'lib', 'probe.mjs'))
      const report = buildReport({
        ledgerEntries: parseLedger(LEDGER),
        sites: findExecSites([root], dir),
      })
      expect(report.stale.map(e => e.entry)).toContain('scripts/lib/probe.mjs:3')
    })
  })
})

describe('check-exec-sites-ledger parseArgs', () => {
  it('defaults the ledger and roots and reads --strict', () => {
    const parsed = parseArgs(['--strict'])
    expect(parsed.strict).toBe(true)
    expect(parsed.ledger.endsWith('exec-sites.txt')).toBe(true)
  })

  it('accepts an explicit ledger path', () => {
    const parsed = parseArgs(['/tmp/x.txt'])
    expect(parsed.ledger).toBe('/tmp/x.txt')
  })
})

describe('check-exec-sites-ledger against the real tree', () => {
  it('every current exec site under scripts/ is ledgered and no entry is stale', () => {
    // The real-tree ratchet: this is the assertion CI enforces via
    // `node scripts/check-exec-sites-ledger.mjs --strict`.
    const ledgerPath = join(__dirname, '..', '..', '.github', 'exec-sites.txt')
    const report = buildReport({
      ledgerEntries: parseLedger(readFileSync(ledgerPath, 'utf8')),
      sites: findExecSites([join(__dirname, '..')]),
    })
    expect(report.missing).toEqual([])
    expect(report.stale).toEqual([])
    expect(report.total).toBeGreaterThan(0)
  })

  it('the mission-content-validation crane site cites the #4007 validator', () => {
    const ledgerPath = join(__dirname, '..', '..', '.github', 'exec-sites.txt')
    const entries = parseLedger(readFileSync(ledgerPath, 'utf8'))
    // Derive the crane site's line from the source instead of hardcoding
    // it: #4010's validator insertion moved the call, which is exactly
    // the drift the ledger exists to pin.
    const src = readFileSync(join(__dirname, '..', 'mission-content-validation.mjs'), 'utf8').split('\n')
    const craneLine = src.findIndex(l => l.includes("execFileSync('crane'")) + 1
    expect(craneLine).toBeGreaterThan(0)
    const crane = entries.find(e =>
      e.rest.startsWith(`scripts/mission-content-validation.mjs:${craneLine} `)
    )
    expect(crane?.rest).toContain('validateContainerImageRef')
  })
})

describe('check-exec-sites-ledger structured summary (#4023)', () => {
  // The summary emission lives in main(), which only runs when the file is
  // invoked as a script (the same seam jscpd-ratchet.cli.test.mjs uses), so
  // these spawn the real CLI against a fixture tree.
  const SCRIPT = join(__dirname, '..', 'check-exec-sites-ledger.mjs')

  /**
   * Builds a two-site fixture with a ledger whose entries match the keys the
   * spawned CLI derives. Key base is the CHECKED-OUT scripts/'s repo root
   * (REPO_ROOT inside the script), so a fixture under /tmp gets absolute
   * "../..."-style keys relative to that root; findExecSites([root], dir) in
   * the in-process tests uses the same keyBase seam, and this helper mirrors
   * it for the spawned CLI (findExecSites is exported, so the ledger lines
   * are derived, never hardcoded).
   */
  const buildCleanFixture = () => {
    const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-cli-'))
    const root = buildFixture(dir)
    // Keys exactly as the spawned CLI computes them: keyBase is the
    // checked-out scripts/'s parent (the script's own REPO_ROOT).
    const repoRoot = join(__dirname, '..', '..')
    const sites = findExecSites([root], repoRoot)
    expect(sites.length, 'fixture must contain the two production sites').toBe(2)
    const ledger = join(dir, 'ledger.txt')
    writeFileSync(ledger, sites.map(s => `${s.key} ${s.callName} validator`).join('\n') + '\n')
    return { dir, ledger, root, sites }
  }

  /** Parses the single log.summary() JSON line out of stdout. */
  const parseSummaryLine = stdout => {
    const line = stdout.split('\n').find(l => l.startsWith('{"event"'))
    expect(line, 'expected a log.summary() JSON line on stdout').toBeTruthy()
    return JSON.parse(line)
  }

  const runScript = (cwd, args, { stepSummary } = {}) => {
    const env = { ...process.env }
    if (stepSummary) {
      writeFileSync(stepSummary, '')
      env.GITHUB_STEP_SUMMARY = stepSummary
    }
    return spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env })
  }

  it('emits exec-sites-ledger-summary with zero drift on a clean --strict run', () => {
    const { dir, ledger, root } = buildCleanFixture()
    try {
      const result = runScript(dir, [ledger, root, '--strict'])
      expect(result.status).toBe(0)
      expect(parseSummaryLine(result.stdout)).toEqual({
        event: 'exec-sites-ledger-summary',
        level: 'info',
        total: 2,
        missing: 0,
        stale: 0,
      })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('appends the ledger table to $GITHUB_STEP_SUMMARY on a clean run (previously zero bytes)', () => {
    const { dir, ledger, root } = buildCleanFixture()
    try {
      const summaryPath = join(dir, 'step-summary.md')
      const result = runScript(dir, [ledger, root, '--strict'], { stepSummary: summaryPath })
      expect(result.status).toBe(0)
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('## Exec-site ledger')
      expect(summary).toContain('| Sites found | 2 |')
      expect(summary).toContain('| Missing from ledger | 0 |')
      expect(summary).toContain('| Stale entries | 0 |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('emits the summary with level=error and drift counts on a missing site', () => {
    const { dir, ledger, root } = buildCleanFixture()
    try {
      writeFileSync(join(dir, 'scripts', 'extra.mjs'), "execSync('ls')\n")
      const summaryPath = join(dir, 'step-summary.md')
      const result = runScript(dir, [ledger, root, '--strict'], { stepSummary: summaryPath })
      expect(result.status).toBe(1)
      expect(parseSummaryLine(result.stdout)).toMatchObject({
        event: 'exec-sites-ledger-summary',
        level: 'error',
        total: 3,
        missing: 1,
        stale: 0,
      })
      // The step-summary table is written on the failure path too, so the
      // drift counts survive in the job summary even when the gate fails.
      const summary = readFileSync(summaryPath, 'utf8')
      expect(summary).toContain('| Missing from ledger | 1 |')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps the existing drift-only markdown block alongside the new table on drift', () => {
    const { dir, ledger, root } = buildCleanFixture()
    try {
      writeFileSync(join(dir, 'scripts', 'extra.mjs'), "execSync('ls')\n")
      const summaryPath = join(dir, 'step-summary.md')
      const result = runScript(dir, [ledger, root, '--strict'], { stepSummary: summaryPath })
      expect(result.status).toBe(1)
      const summary = readFileSync(summaryPath, 'utf8')
      // The legacy drift block (missing-site bullet list) is unchanged and
      // still names the fixture's unlisted site with the key the CLI
      // derives (relative to the script's own repo root).
      const repoRoot = join(__dirname, '..', '..')
      const extraKey = `${relative(repoRoot, join(dir, 'scripts', 'extra.mjs'))}:1`
      expect(summary).toContain('**1** missing')
      expect(summary).toContain(`- missing \`${extraKey}\` (execSync)`)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

describe('check-exec-sites-ledger structured summary helpers (#4023)', () => {
  it('buildSummaryRecord reports level=info with zero drift counts on a clean report', () => {
    const record = buildSummaryRecord({ total: 7, missing: [], stale: [] })
    expect(record).toEqual({
      event: 'exec-sites-ledger-summary',
      level: 'info',
      total: 7,
      missing: 0,
      stale: 0,
    })
  })

  it('buildSummaryRecord reports level=error when sites are missing', () => {
    const record = buildSummaryRecord({ total: 3, missing: [{ key: 'scripts/x.mjs:1', callName: 'execSync' }], stale: [] })
    expect(record.level).toBe('error')
    expect(record.missing).toBe(1)
    expect(record.stale).toBe(0)
  })

  it('buildSummaryRecord reports level=error when entries are stale', () => {
    const record = buildSummaryRecord({ total: 2, missing: [], stale: [{ entry: 'scripts/old.mjs:9' }] })
    expect(record.level).toBe('error')
    expect(record.missing).toBe(0)
    expect(record.stale).toBe(1)
  })

  it('summaryTableRows flattens the report into ordered label/value pairs', () => {
    const rows = summaryTableRows({ total: 7, missing: [], stale: [] })
    expect(rows).toEqual([
      ['Sites found', 7],
      ['Missing from ledger', 0],
      ['Stale entries', 0],
    ])
  })

  it('the emitted record and table agree on the drift counts', () => {
    const report = { total: 3, missing: [{ key: 'a' }], stale: [{ entry: 'b' }, { entry: 'c' }] }
    const record = buildSummaryRecord(report)
    const rows = summaryTableRows(report)
    expect(rows.find(([label]) => label === 'Missing from ledger')[1]).toBe(record.missing)
    expect(rows.find(([label]) => label === 'Stale entries')[1]).toBe(record.stale)
    expect(rows.find(([label]) => label === 'Sites found')[1]).toBe(record.total)
  })
})
})

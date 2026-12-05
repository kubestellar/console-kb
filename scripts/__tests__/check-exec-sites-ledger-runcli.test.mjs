import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli, findExecSites } from '../check-exec-sites-ledger.mjs'

// In-process runCli tests for check-exec-sites-ledger.mjs, the --strict
// security gate wired into .github/workflows/scripts-tests.yml (ruling
// option A on kubestellar/kubestellar-mcp#1399, this repo's instance
// #4008). The sibling behavior suite covers the exported pure functions
// (parseLedger/findExecSites/buildReport) against fixture trees, but v8
// does not attribute subprocess coverage back to the parent, so the
// wiring that turns a report into an exit code -- the exact code CI runs
// as `node check-exec-sites-ledger.mjs --strict` -- read as uncovered
// (issue #3398 class, fixed here with the same runCli seam used by
// mission-content-validation.mjs #3406 and the #3399-#3402 rollout).
//
// What a regression here would hide: the strict exit inverting to 0 (the
// gate stops failing on a new unvalidated exec site), the missing-ledger
// exit dropping from 2, or the ::error::/::warning::/step-summary formats
// the reviewer workflow depends on changing shape.

function buildFixture(dir) {
  // Same fixture shape as check-exec-sites-ledger.test.mjs: one spawnSync
  // site and one execFileSync site under a scripts/ root, keyed relative
  // to the fixture dir.
  mkdirSync(join(dir, 'scripts', 'lib'), { recursive: true })
  writeFileSync(
    join(dir, 'scripts', 'runner.mjs'),
    [
      "import { spawnSync } from 'node:child_process'",
      'export function run(bin, args) {',
      '  const r = spawnSync(bin, args)',
      '  return r.status',
      '}',
      '',
    ].join('\n')
  )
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
  return join(dir, 'scripts')
}

const COMPLETE_LEDGER = [
  '# ledger for the fixture tree',
  'scripts/runner.mjs:3 spawnSync validateCommand',
  'scripts/lib/probe.mjs:3 execFileSync validateContainerImageRef',
].join('\n')

const INCOMPLETE_LEDGER = 'scripts/runner.mjs:3 spawnSync validateCommand\n'
const STALE_ONLY_LEDGER = [
  'scripts/runner.mjs:3 spawnSync validateCommand',
  'scripts/lib/probe.mjs:3 execFileSync validateContainerImageRef',
  'scripts/deleted.mjs:9 execSync oldValidator',
].join('\n')

function makeStd() {
  const out = []
  const err = []
  return {
    stdout: (line) => out.push(String(line)),
    stderr: (line) => err.push(String(line)),
    out,
    err,
  }
}

function makeLogger() {
  const summaries = []
  return {
    logger: { summary: (event, payload) => summaries.push({ event, payload }) },
    summaries,
  }
}

function makeAppender() {
  const writes = []
  return { writes, fn: (path, data) => writes.push({ path, data }) }
}

// findExecSites keys sites relative to the REPOSITORY root by default
// (matching .github/exec-sites.txt); a fixture tree in /tmp would key as
// ../../tmp/... and never match the ledger. Re-key against the fixture
// dir so runCli sees the same "scripts/..." keys production does.
function sitesRelativeTo(keyBase) {
  return (roots) => findExecSites(roots, keyBase)
}

function withFixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'exec-ledger-runcli-'))
  try {
    const root = buildFixture(dir)
    fn(dir, root)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('check-exec-sites-ledger.mjs runCli (in-process)', () => {
  it('returns 0 and prints the all-clear line when the ledger is complete', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, COMPLETE_LEDGER)
      const { stdout, stderr, out, err } = makeStd()
      const { logger, summaries } = makeLogger()
      const code = runCli({ argv: [ledgerPath, root], stdout, stderr, findSites: sitesRelativeTo(dir), logger })
      expect(code).toBe(0)
      expect(out.some(l => l.includes('Exec-site ledger: 2 site(s) found, 0 missing, 0 stale.'))).toBe(true)
      expect(out.some(l => l.includes('are listed in'))).toBe(true)
      expect(err).toEqual([])
      // #4023: the structured record is emitted on the clean path too, so a
      // green --strict run is distinguishable from a gate that never ran.
      expect(summaries).toHaveLength(1)
      expect(summaries[0]).toMatchObject({
        event: 'exec-sites-ledger-summary',
        payload: { level: 'info', total: 2, missing: 0, stale: 0 },
      })
    })
  })

  it('returns 2 and writes to stderr when the ledger file does not exist', () => {
    withFixture((dir, root) => {
      const { stdout, stderr, err } = makeStd()
      const code = runCli({ argv: [join(dir, 'missing-ledger.txt'), root], stdout, stderr, findSites: sitesRelativeTo(dir) })
      expect(code).toBe(2)
      expect(err.some(l => l.includes('Exec-site ledger file not found'))).toBe(true)
    })
  })

  it('annotates a missing site with ::error:: and the file:line key, but still exits 0 without --strict', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, INCOMPLETE_LEDGER)
      const { stdout, stderr, out, err } = makeStd()
      const code = runCli({ argv: [ledgerPath, root], stdout, stderr, findSites: sitesRelativeTo(dir) })
      expect(code).toBe(0)
      expect(err.some(l => l.startsWith('::error::1 exec site(s) missing from'))).toBe(true)
      expect(err.some(l => l.trim() === '- scripts/lib/probe.mjs:3 (execFileSync)')).toBe(true)
      expect(out.some(l => l.includes('1 missing, 0 stale'))).toBe(true)
    })
  })

  it('returns 1 under --strict when a site is missing: the CI gate exit', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, INCOMPLETE_LEDGER)
      const { stdout, stderr, err } = makeStd()
      const code = runCli({ argv: [ledgerPath, root, '--strict'], stdout, stderr, findSites: sitesRelativeTo(dir) })
      expect(code).toBe(1)
      expect(err.some(l => l.startsWith('::error::Exec-site ledger is incomplete (1 missing, 0 stale)'))).toBe(true)
    })
  })

  it('annotates a stale ledger entry with ::warning:: and exits 0 without --strict', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, STALE_ONLY_LEDGER)
      const { stdout, stderr, err } = makeStd()
      const code = runCli({ argv: [ledgerPath, root], stdout, stderr, findSites: sitesRelativeTo(dir) })
      expect(code).toBe(0)
      expect(err.some(l => l.startsWith('::warning::1 ledger entr(y/ies) no longer match an exec site'))).toBe(true)
      expect(err.some(l => l.trim() === '- scripts/deleted.mjs:9')).toBe(true)
    })
  })

  it('returns 1 under --strict when an entry is stale (a moved site must re-review)', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, STALE_ONLY_LEDGER)
      const { stdout, stderr, err } = makeStd()
      const code = runCli({ argv: [ledgerPath, root, '--strict'], stdout, stderr, findSites: sitesRelativeTo(dir) })
      expect(code).toBe(1)
      expect(err.some(l => l.startsWith('::error::Exec-site ledger is incomplete (0 missing, 1 stale)'))).toBe(true)
    })
  })

  it('appends the missing/stale markdown mirror to $GITHUB_STEP_SUMMARY exactly once', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      // One missing (probe.mjs not listed) and one stale (deleted.mjs).
      const ledger = [
        'scripts/runner.mjs:3 spawnSync validateCommand',
        'scripts/deleted.mjs:9 execSync oldValidator',
      ].join('\n')
      writeFileSync(ledgerPath, ledger)
      const summaryPath = join(dir, 'step-summary.md')
      const { stdout, stderr } = makeStd()
      const appender = makeAppender()
      const code = runCli({
        argv: [ledgerPath, root],
        env: { GITHUB_STEP_SUMMARY: summaryPath },
        stdout,
        stderr,
        appendFile: appender.fn,
        findSites: sitesRelativeTo(dir),
      })
      expect(code).toBe(0)
      // Two appends to $GITHUB_STEP_SUMMARY: the #4023 metrics table first,
      // then the drift-only markdown block.
      expect(appender.writes).toHaveLength(2)
      expect(appender.writes.every(w => w.path === summaryPath)).toBe(true)
      const table = appender.writes[0].data
      expect(table).toContain('## Exec-site ledger')
      expect(table).toContain('| Sites found | 2 |')
      expect(table).toContain('| Missing from ledger | 1 |')
      expect(table).toContain('| Stale entries | 1 |')
      const markdown = appender.writes[1].data
      expect(markdown).toContain('## Exec-site ledger')
      expect(markdown).toContain('**1** missing, **1** stale entries')
      expect(markdown).toContain('- missing `scripts/lib/probe.mjs:3` (execFileSync)')
      expect(markdown).toContain('- stale `scripts/deleted.mjs:9`')
    })
  })

  it('does not touch $GITHUB_STEP_SUMMARY when it is unset', () => {
    withFixture((dir, root) => {
      const ledgerPath = join(dir, 'ledger.txt')
      writeFileSync(ledgerPath, INCOMPLETE_LEDGER)
      const { stdout, stderr } = makeStd()
      const appender = makeAppender()
      const { logger } = makeLogger()
      const code = runCli({
        argv: [ledgerPath, root],
        env: {},
        stdout,
        stderr,
        appendFile: appender.fn,
        findSites: sitesRelativeTo(dir),
        logger,
      })
      expect(code).toBe(0)
      expect(appender.writes).toHaveLength(0)
    })
  })
})

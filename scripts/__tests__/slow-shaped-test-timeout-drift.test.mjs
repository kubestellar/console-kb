/**
 * The slow-shaped-test timeout gate (issue #4328, maintainer ruling
 * accepted 2026-12-18: "accept the gate as specified (drift test +
 * exemption ledger)").
 *
 * A test file whose per-test cost can approach vitest's 5000ms default
 * testTimeout ships with no review-time signal: the cost only appears
 * on a loaded runner, as a nondeterministic red required check. Seven
 * prior instances of the class flaked exactly that way before a
 * per-site timeout landed (#3156/#3851/#3903, #3387, #4191, #4316 and
 * #4326 in this repository; docs#8003/#8004 and #8007 in
 * kubestellar/docs) - and the #4316 events-cap twin shipped in the
 * same PR as its listing-cap twin's fix, still carrying the 5s
 * default, because nothing at review time distinguishes a slow-shaped
 * test from a fast one.
 *
 * This suite walks every scripts/__tests__/*.test.mjs, classifies each
 * through the pure detector in lib/slow-shaped-test-detector.mjs
 * (spawn-script / catalog-walk / module-reimport shapes inside
 * it()/test() bodies), and requires every flagged file to either
 * carry a recognized explicit timeout (vi.setConfig({ testTimeout }),
 * a { timeout } options object, or the legacy trailing-number form)
 * or ride the exemption ledger below with a one-line reason.
 *
 * Pure filesystem reads: no network, no GitHub API calls, no workflow
 * changes (the same constraints the accepted drift-gate precedents
 * #4168, #4248, #4260 and #4315 carry).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { classifyTestFile } from '../lib/slow-shaped-test-detector.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const TESTS_DIR = __dirname
const LEDGER_PATH = resolve(join(__dirname, '..'), 'slow-shaped-test-exemptions.json')

/**
 * Files reviewed as honestly sub-second per test despite carrying a
 * slow shape, each with a one-line reason. The ruling's escape hatch:
 * add a file here only with a reason, and remove the entry when the
 * file gains a real timeout or loses its slow shape. The ledger must
 * not grow without bound - entries whose file no longer exists or no
 * longer carries a slow shape fail the stale-entry test below.
 */
function readLedger () {
  return JSON.parse(readFileSync(LEDGER_PATH, 'utf8'))
}

/** Lists every scripts/__tests__/*.test.mjs, sorted for stable output. */
function listTestFiles () {
  return readdirSync(TESTS_DIR)
    .filter((f) => f.endsWith('.test.mjs'))
    .sort()
}

/** Collects the flagged (slow-shaped, unprotected, unexempted) files. */
function collectBreaches () {
  const ledger = readLedger()
  const exempted = new Map(Object.entries(ledger.exempted || {}))
  const breaches = []
  for (const file of listTestFiles()) {
    const src = readFileSync(join(TESTS_DIR, file), 'utf8')
    const { riskyTests, heuristics, protected: isProtected, hookProtected } = classifyTestFile(src)
    // A shape counts whether it sits inside an it() body (riskyTests)
    // or at file level (issue #4340's widened heuristics): the gate
    // asks for a timeout or a ledger entry either way. The first
    // widening delivery taught only the staleness arm this reading;
    // the enforcement arm here still skipped riskyTests === 0 files,
    // so stripping the { timeout: 20000 } from mission-safety-
    // catalog-scan-main.test.mjs (riskyTests 0, catalog-walk at file
    // level) kept the gate green - the exact regression the issue
    // was filed to stop. The pinned headline test below fails on
    // that reading.
    if ((riskyTests === 0 && heuristics.length === 0) || isProtected) continue
    // A slow-shaped beforeAll/beforeEach hook needs its OWN protection
    // (issue #4498): vitest's describe-level { timeout } never applies
    // to hooks, so a file can be protected for its it() bodies while
    // its hook still runs under the 10s default hook ceiling. Only the
    // per-hook trailing timeout or a config-level hookTimeout counts.
    // This check rides BEFORE the exemption lookup on purpose: the
    // ledger exempts a file's it() shapes, and a hook that can red a
    // run at the 10s ceiling is not a "reviewed as sub-second" shape.
    if (!hookProtected) {
      breaches.push(
        `${file} (slow-shaped beforeAll/beforeEach hook with no per-hook trailing timeout or config hookTimeout entry: ${heuristics.join(', ')})`,
      )
      continue
    }
    if (exempted.has(file)) continue
    breaches.push(`${file} (${riskyTests} slow-shaped test(s): ${heuristics.join(', ')})`)
  }
  return breaches.sort()
}

describe('slow-shaped test timeout gate (#4328, accepted Option A)', () => {
  it('walks a real suite: at least 200 test files, and the known slow ones are present', () => {
    // The guard must have a subject. If the suite count collapses (a
    // renamed directory, a changed vitest include), the other cases
    // would pass vacuously.
    const files = listTestFiles()
    expect(files.length).toBeGreaterThan(200)
    // The files this gate was filed against exist and are classified.
    expect(files).toContain('startup-failure-patrol.test.mjs')
    expect(files).toContain('slo-ga4-adoption-signals-drift.test.mjs')
  })

  it('every slow-shaped test file carries an explicit timeout or a ledgered exemption', () => {
    const breaches = collectBreaches()
    expect(
      breaches,
      'Test files with slow-shaped tests (spawn-in-test, catalog walk, or ' +
        'module re-import) that carry no explicit timeout and no exemption ' +
        'entry - add { timeout: 30_000 } to the describe/it (the #3387/#4191/' +
        '#4316/#4326 convention) or, only for a file reviewed as ' +
        'sub-second, add it to scripts/slow-shaped-test-exemptions.json ' +
        'with a reason): ' +
        breaches.join('; ')
    ).toEqual([])
  })

  it('the gate reddens when a file-level-only shape loses its timeout (issue #4340 headline, red-first)', () => {
    // mission-safety-catalog-scan-main.test.mjs carries the
    // catalog-walk shape ONLY at file level (its it() bodies drive the
    // CLI's main() with no enumerate token in them), so the per-block
    // walk reads riskyTests 0 - the first widening delivery taught the
    // staleness arm the file-level reading but left the enforcement
    // arm skipping riskyTests === 0 files, and stripping the file's
    // one { timeout: 20000 } kept the gate green. This pin is that
    // exact regression: strip every protection form from the real
    // file in memory and the breach walk must flag it.
    const file = 'mission-safety-catalog-scan-main.test.mjs'
    const raw = readFileSync(join(TESTS_DIR, file), 'utf8')
    const stripped = raw
      .replace(/\{\s*timeout\s*:\s*[\d_]+\s*\}/g, '{}')
      .replace(/vi\.setConfig\s*\([^)]*testTimeout[^)]*\)/g, '')
      .replace(/\},?\s*\d{4,6}\s*\)/g, '})')
    // sanity: the mutation removes every protection form the
    // detector recognizes, and the file still carries its shape.
    expect(classifyTestFile(stripped).protected).toBe(false)
    expect(classifyTestFile(stripped).heuristics).toContain('catalog-walk')
    // the gate walk over a tree where only this file is mutated must
    // produce exactly one breach, naming it.
    const ledger = readLedger()
    const exempted = new Map(Object.entries(ledger.exempted || {}))
    const breaches = []
    for (const f of listTestFiles()) {
      const src = readFileSync(join(TESTS_DIR, f), 'utf8')
      const mutated = f === file ? stripped : src
      const { riskyTests, heuristics, protected: isProtected } = classifyTestFile(mutated)
      if ((riskyTests === 0 && heuristics.length === 0) || isProtected) continue
      if (exempted.has(f)) continue
      breaches.push(f)
    }
    expect(breaches).toEqual([file])
  })

  it('the gate reddens when a slow-shaped hook hides behind a sibling describe timeout (issue #4498 headline, red-first)', () => {
    // runbook-catalog-invariants' race-discriminator beforeAll awaits
    // classifyOrphans(), whose body pairs vi.resetModules() with the
    // build-index.mjs import and the whole computeIndex() walk (7.2s
    // quiet, 14.9s loaded). The file's `fixes/index.json integrity`
    // describe carries { timeout: 30_000 }, which made the file read
    // protected - but vitest's describe-level option never applies to
    // hooks, so the hook ran under the 10s default ceiling and
    // timed out in a full-suite run. This pin is that exact shape:
    // strip ONLY the hook's own trailing 30_000 (leaving the sibling
    // describe's option intact) and the breach walk must flag the
    // file for the hook, not for its it() shapes.
    const file = 'runbook-catalog-invariants.test.mjs'
    const raw = readFileSync(join(TESTS_DIR, file), 'utf8')
    const stripped = raw.replace(/\},\s*30_000\s*\)/, '})')
    // sanity: the mutation leaves the file protected (the sibling
    // describe's { timeout } survives) while the hook loses its own
    // form - the exact blind spot.
    const strippedClass = classifyTestFile(stripped)
    expect(strippedClass.protected).toBe(true)
    expect(strippedClass.hookProtected).toBe(false)
    expect(strippedClass.heuristics).toContain('slow-hook')
    // the real file (with the trailing 30_000) reads hook-protected.
    const realClass = classifyTestFile(raw)
    expect(realClass.hookProtected).toBe(true)
    // the gate walk over a tree where only this file is mutated must
    // produce exactly one breach, naming it for the hook shape.
    const breaches = []
    for (const f of listTestFiles()) {
      const src = readFileSync(join(TESTS_DIR, f), 'utf8')
      const mutated = f === file ? stripped : src
      const { hookProtected: hp } = classifyTestFile(mutated)
      if (hp) continue
      breaches.push(f)
    }
    expect(breaches).toEqual([file])
  })

  it('the files this gate was filed against are protected, not exempted', () => {
    // The four files #4329 gave describe-level timeouts must be
    // recognized as protected by their { timeout } options objects -
    // not riding the ledger. If one of them shows up in the ledger,
    // the gate has been circumvented for a known-flaky file.
    const ledger = readLedger()
    for (const f of [
      'startup-failure-patrol.test.mjs',
      'slo-ga4-adoption-signals-drift.test.mjs',
      'scheduled-set-staleness.test.mjs',
      'mission-safety-catalog-scan.test.mjs',
    ]) {
      expect(ledger.exempted, `${f} must not ride the exemption ledger`).not.toHaveProperty(f)
    }
  })

  it('the exemption ledger carries no stale or unshaped entries', () => {
    // The ledger is an escape hatch, not a dumping ground: an entry
    // whose file is gone, or whose file now carries a timeout, or
    // whose file never had a slow shape, is stale and fails here.
    const ledger = readLedger()
    const files = new Set(listTestFiles())
    const problems = []
    for (const [file, reason] of Object.entries(ledger.exempted || {})) {
      if (!files.has(file)) problems.push(`${file}: no such test file`)
      if (typeof reason !== 'string' || reason.trim() === '') {
        problems.push(`${file}: exemption carries no reason`)
      }
      if (files.has(file)) {
        const src = readFileSync(join(TESTS_DIR, file), 'utf8')
        const { riskyTests, heuristics, protected: isProtected } = classifyTestFile(src)
        // A shape counts whether it sits inside an it() body
        // (riskyTests) or at file level (issue #4340's widened
        // heuristics): an entry can only ride the ledger for a real
        // shape, however the file carries it.
        if (riskyTests === 0 && heuristics.length === 0) {
          problems.push(`${file}: no slow-shaped tests to exempt`)
        }
        if (isProtected) problems.push(`${file}: already carries a timeout; drop the exemption`)
      }
    }
    expect(problems, problems.join('; ')).toEqual([])
  })

  it('the detector recognizes every protection form (red-first: each form clears the flag)', () => {
    const risky = `
      it('spawns the CLI', () => {
        const res = spawnSync(process.execPath, [SCRIPT, 'list'], { encoding: 'utf8' })
        expect(res.status).toBe(0)
      })
    `
    // Unprotected: flagged
    expect(classifyTestFile(risky)).toMatchObject({ riskyTests: 1, protected: false })
    // describe-level options object
    expect(
      classifyTestFile(`describe('x', { timeout: 30_000 }, () => { ${risky} })`)
    ).toMatchObject({ protected: true })
    // it-level options object
    expect(
      classifyTestFile(`it('spawns', { timeout: 30_000 }, () => { spawnSync(process.execPath, [SCRIPT]) })`)
    ).toMatchObject({ protected: true })
    // file-local setConfig
    expect(
      classifyTestFile(`vi.setConfig({ testTimeout: 30000 })\n${risky}`)
    ).toMatchObject({ protected: true })
    // legacy trailing-number form (#3903's shape)
    expect(
      classifyTestFile(`it('spawns', async () => { await import('../x.mjs'); vi.resetModules() }, 15000)`)
    ).toMatchObject({ protected: true })
    // legacy trailing-number form with the numeric separator (#4457 folded finding):
    // the SAME spelling the landed convention writes everywhere else
    // ({ timeout: 30_000 }, the hook's beforeAll(fn, 30_000) in this
    // file's own #4498 pin) - TRAILING_TIMEOUT read only the plain
    // digit run, so a file protected solely as it('x', fn, 30_000)
    // breached the gate while its hook twin read protected. The two
    // arms must agree about the same form.
    expect(
      classifyTestFile(`it('spawns', async () => { await import('../x.mjs'); vi.resetModules() }, 15_000)`)
    ).toMatchObject({ protected: true })
  })

  it('the detector sees each slow shape (red-first: the shapes that flaked CI)', () => {
    // spawn-script shape (#4191/#4316: stub-gh walks)
    expect(
      classifyTestFile(`it('walks', () => { const r = execFileSync(GH, ['api', 'x']) })`)
    ).toMatchObject({ riskyTests: 1, heuristics: ['spawn-script'] })
    // catalog-walk shape (#3387/#4326: real-tree enumeration)
    expect(
      classifyTestFile(`it('scans', () => { const files = listCatalogFiles(['fixes'], fs, REPO_ROOT) })`)
    ).toMatchObject({ riskyTests: 1, heuristics: ['catalog-walk'] })
    // module-reimport shape (#4326's slo-ga4: vi.resetModules + import).
    // The imported module here is NOT one of the CLI_DRIVER_IMPORT
    // CLIs, so only the re-import heuristic fires (importing
    // build-index.mjs itself would also carry the catalog-walk shape
    // under the #4340 file-level heuristic).
    expect(
      classifyTestFile(`it('rebuilds', async () => { vi.resetModules(); await import('../slo-ga4-adoption-signals.mjs') })`)
    ).toMatchObject({ riskyTests: 1, heuristics: ['module-reimport'] })
    // module-reimport at FILE level (#4340 blind shape 1): the
    // resetModules call sits in a module-scope helper between it()
    // blocks, exactly runbook-catalog-invariants' classifyOrphans()
    // shape - the per-block walk cannot see it, so the file-level
    // heuristic must.
    expect(
      classifyTestFile(`async function classifyOrphans () { vi.resetModules(); const m = await import('../build-index.mjs'); return m }\nit('classifies', async () => { await classifyOrphans() })`)
    ).toMatchObject({ heuristics: expect.arrayContaining(['module-reimport']) })
    // catalog-walk via an in-process CLI driver (#4340 blind shape 2):
    // driving mission-safety-catalog-scan's main() performs the whole
    // real-tree walk inside the driven module, so no enumerate token
    // appears in the it() body.
    expect(
      classifyTestFile(`it('passes at the committed baseline', async () => { const { main } = await import('../mission-safety-catalog-scan.mjs'); main() })`)
    ).toMatchObject({ heuristics: expect.arrayContaining(['catalog-walk']) })
    // spawn-script BEFORE the first it() (#4492 blind shape 1): the
    // runScan() helper sits in the preamble, so it lands in no block -
    // exactly mission-safety-catalog-scan-cli.test.mjs' shape, which
    // timed out at 5000ms while the detector read the file unshaped.
    expect(
      classifyTestFile(`function runScan(cwd, args = []) { return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' }) }\ndescribe('CLI', () => { it('exits 1', () => { withTempRepo(dir => { const r = runScan(dir) }) }) })`)
    ).toMatchObject({ heuristics: expect.arrayContaining(['spawn-script']) })
    // catalog-walk via a readdirSync(identifier) resolved through its
    // const initializer (#4492): the runbooks-dir enumeration sits in a
    // preamble helper, so neither the per-block walk (no it() carries
    // it) nor the literal-only CATALOG_ENUMERATE (no literal inside the
    // call parens) can see it.
    expect(
      classifyTestFile(`const RUNBOOKS_DIR = join(__dirname, '..', '..', 'runbooks')\nfunction shippedRunbooks () { return readdirSync(RUNBOOKS_DIR).filter(f => f.endsWith('.json')) }\ndescribe('ratchet', () => { it('walks', () => { for (const f of shippedRunbooks()) {} }) })`)
    ).toMatchObject({ heuristics: expect.arrayContaining(['catalog-walk']) })
    // catalog-walk via a self-recursive walk helper rooted at a catalog
    // const (#4492 blind shape 2): readdirSync(dir) over the recursion
    // parameter - the fixes-sleep-ratchet missionFiles() shape that
    // timed out at 5000ms while the detector read the file unshaped.
    expect(
      classifyTestFile(`const FIXES_DIR = join(__dirname, '..', '..', 'fixes')\nfunction missionFiles () { const files = []; const walk = (dir) => { for (const entry of readdirSync(dir).sort()) { const path = join(dir, entry); if (statSync(path).isDirectory()) { walk(path) } else { files.push(path) } } }; walk(FIXES_DIR); return files }\ndescribe('ratchet', () => { it('walks', () => { for (const f of missionFiles()) {} }) })`)
    ).toMatchObject({ heuristics: expect.arrayContaining(['catalog-walk']) })
    // NOT slow shapes: a doc-drift readFileSync pin, a workflows-dir
    // readdir, a git ls-files helper spawn (constant argv, no script).
    expect(
      classifyTestFile(`it('pins the doc', () => { const s = readFileSync(SLO, 'utf8'); expect(s).toContain('x') })`)
    ).toMatchObject({ riskyTests: 0, protected: false })
    expect(
      classifyTestFile(`it('lists workflows', () => { const f = readdirSync(WORKFLOWS_DIR); expect(f.length).toBe(28) })`)
    ).toMatchObject({ riskyTests: 0, protected: false })
    expect(
      classifyTestFile(`it('lists tracked files', () => { const out = execFileSync('git', ['ls-files'], { cwd: REPO_ROOT }) })`)
    ).toMatchObject({ riskyTests: 0, protected: false })
    // NOT a catalog walk (#4492's false-positive guard): a doc-drift
    // suite readdirSyncs WORKFLOWS_DIR (the dir this gate deliberately
    // ignores) while defining REPO_ROOT and a runbooks path const in
    // the same preamble - the mention alone must not fire.
    expect(
      classifyTestFile(`const REPO_ROOT = join(__dirname, '..', '..')\nconst WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')\nconst RUNBOOK_DIR = join(REPO_ROOT, 'runbooks', 'incident-response-scheduled-workflow-failure')\nfunction workflowFiles () { return readdirSync(WORKFLOWS_DIR).filter(f => f.endsWith('.yml')) }\ndescribe('drift', () => { it('walks', () => { for (const f of workflowFiles()) {} }) })`)
    ).toMatchObject({ riskyTests: 0, heuristics: [], protected: false })
  })

  it('records the #4316 trade-off: a per-test timeout in a file leaves its unprotected twin outside this gate', () => {
    // The recurrence shape the proposal names: the events-cap test's
    // real source (pre-751f092e) had no timeout while its listing-cap
    // twin in the same file carried one - but the twin's protection
    // was per-test, so the FILE also read as protected. The accepted
    // gate is file-level by design (the ruling's Option A text), and
    // this test records that trade-off honestly rather than claiming
    // the gate would have caught #4316: a file where SOME tests carry
    // { timeout } and others do not reads as protected, so the
    // file-level walk alone does not flag the unprotected twin. Two
    // design choices keep the exposure small, and this test pins both:
    // (a) the breach message asks for describe-level protection, which
    // covers every test in the file (the shape the prior fixes
    // landed), so the protected set converges toward whole-file
    // coverage rather than per-test sprinkling; and (b) the detector
    // still counts the slow-shaped tests, so a reviewer reading the
    // gate's output sees how much slow work a file carries even when
    // it reads as protected.
    const twinSource = `
      it('cap walk', { timeout: 30_000 }, () => { const r = spawnSync(GH, ['api', 'x']) })
      it('twin walk', () => { const r = spawnSync(GH, ['api', 'x']) })
    `
    const result = classifyTestFile(twinSource)
    // File-level: the one protected twin makes the file read as
    // protected - the known limit, stated.
    expect(result.protected).toBe(true)
    // Per-test: BOTH walks still count as slow-shaped.
    expect(result.riskyTests).toBe(2)
  })
})

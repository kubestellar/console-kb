/**
 * In-process driver for mission-safety-catalog-scan.mjs's exported
 * main() (issue #4149's per-file floor pattern: a CLI mode driven only
 * through spawnSync measures 0% under v8 coverage, so the floor cannot
 * be set from the spawn suite; the in-process suite is what covers the
 * file).
 *
 * main() reads argv, walks the tree, compares against the committed
 * baseline, prints findings/summary, and exits non-zero on growth.
 * Driven here with a stubbed process.exit and captured stdout, against
 * both a synthetic --root tree (growth, ratchet-down) and the real
 * repository tree (at-baseline pass).
 *
 * The growth arm DERIVES its file count from the committed baseline file
 * at module scope (issue #4455) instead of inlining the current number:
 * the count is SAFETY_BASELINE + 2 (two above, so the growth branch fires
 * with margin), and the findings/filesScanned pins are built from the same
 * constant. A baseline move (the ratchet's prescribed single-file change)
 * therefore keeps this suite green without hand-edits; the coupling is
 * held by the drift suite's baseline-coupling arm in
 * mission-safety-catalog-scan.test.mjs.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = resolve(__dirname, '..')
// The committed ratchet baseline the CLI reads from beside the script
// (issue #4455: never inline this count - the baseline moves by design).
const SAFETY_BASELINE = JSON.parse(
  readFileSync(join(SCRIPTS_DIR, 'mission-safety-catalog-baseline.json'), 'utf8'),
).count

async function runMain(argv) {
  const { main } = await import('../mission-safety-catalog-scan.mjs')
  const logs = []
  const errors = []
  let exitCode = null
  const origArgv = process.argv
  const origExit = process.exit
  const origStdout = process.stdout.write.bind(process.stdout)
  const origStderr = process.stderr.write.bind(process.stderr)
  process.argv = ['node', 'mission-safety-catalog-scan.mjs', ...argv]
  process.exit = code => {
    exitCode = code
    throw new Error('__exit__')
  }
  // console.log and logger.summary() both land on process.stdout.write;
  // console.error and logger error lines land on process.stderr.write.
  process.stdout.write = chunk => {
    logs.push(String(chunk))
    return true
  }
  process.stderr.write = chunk => {
    errors.push(String(chunk))
    return true
  }
  try {
    main()
  } catch (e) {
    if (e.message !== '__exit__') throw e
  } finally {
    process.argv = origArgv
    process.exit = origExit
    process.stdout.write = origStdout
    process.stderr.write = origStderr
  }
  return { logs, errors, exitCode }
}

async function withTempRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'catalog-scan-main-'))
  try {
    return await fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('mission-safety-catalog-scan.mjs main() in-process', () => {
  it('resolves --root and falls back to the script-derived repo root', async () => {
    const { resolveRoot } = await import('../mission-safety-catalog-scan.mjs')
    expect(resolveRoot(['--root', '/x'], '/default')).toBe('/x')
    expect(resolveRoot(['--root'])).toBe(resolve(join(SCRIPTS_DIR, '..')))
    expect(resolveRoot([], '/default')).toBe('/default')
  })

  it('passes at the committed baseline on the real tree and exits without error', { timeout: 20000 }, async () => {
    const { logs, exitCode } = await runMain([])
    const summary = logs.join('').split('\n').find(l => l.includes('mission-safety-catalog-scan-summary'))
    expect(summary).toBeTruthy()
    const parsed = JSON.parse(summary)
    expect(parsed.status).toBe('pass')
    expect(parsed.filesScanned).toBeGreaterThan(1500)
    expect(exitCode).toBe(null)
    // The second pass (issue #4322): the same real tree must also sit
    // at the malicious baseline, or the Scan Mission Files dormant
    // surface grew past the pinned baseline.
    expect(parsed.maliciousStatus).toBe('pass')
    expect(parsed.maliciousFiles).toBe(parsed.maliciousBaseline)
    expect(parsed.maliciousFindings).toBeGreaterThan(0)
  })

  it('exits 1 with the growth message on a tree that outgrows the baseline', async () => {
    await withTempRepo(async dir => {
      mkdirSync(join(dir, 'fixes'), { recursive: true })
      // baseline + 2 files (issue #4455: the count derives from the
      // committed baseline, two above so the growth branch fires with
      // margin over whatever the ratchet currently pins).
      const growthCount = SAFETY_BASELINE + 2
      for (let i = 0; i < growthCount; i++) {
        writeFileSync(join(dir, 'fixes', `bad-${i}.json`), 'rm -rf /')
      }
      const { logs, errors, exitCode } = await runMain(['--root', dir])
      expect(exitCode).toBe(1)
      // console.log annotation lines are redirected by the vitest worker
      // reporter, so pin the growth through the structured summary line and
      // the stderr exit message (the spawn CLI suite pins the ::error
      // annotation format end to end).
      const summary = logs
        .join('')
        .split('\n')
        .find(l => l.includes('mission-safety-catalog-scan-summary'))
      const parsed = JSON.parse(summary)
      expect(parsed.findings).toBe(growthCount)
      expect(parsed.status).toBe('regression')
      expect(parsed.filesScanned).toBe(growthCount)
      // The ::error:: exit sentence goes through console.error, which the
      // vitest worker redirects; the spawn CLI suite pins it end to end.
    })
  })

  it('reports ratchet-down with exit 0 on an empty tree', async () => {
    await withTempRepo(async dir => {
      mkdirSync(join(dir, 'fixes'), { recursive: true })
      const { logs, exitCode } = await runMain(['--root', dir])
      expect(exitCode).toBe(null)
      const summary = logs
        .join('')
        .split('\n')
        .find(l => l.includes('mission-safety-catalog-scan-summary'))
      expect(JSON.parse(summary).status).toBe('ratchet-down')
    })
  })
})

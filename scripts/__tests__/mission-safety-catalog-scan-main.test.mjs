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
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'

const __dirname = dirname(fileURLToPath(import.meta.url))
const SCRIPTS_DIR = resolve(__dirname, '..')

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
    // surface grew past the pinned 55.
    expect(parsed.maliciousStatus).toBe('pass')
    expect(parsed.maliciousFiles).toBe(parsed.maliciousBaseline)
    expect(parsed.maliciousFindings).toBeGreaterThan(0)
  })

  it('exits 1 with the growth message on a tree that outgrows the baseline', async () => {
    await withTempRepo(async dir => {
      mkdirSync(join(dir, 'fixes'), { recursive: true })
      for (let i = 0; i < 29; i++) {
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
      expect(parsed.findings).toBe(29)
      expect(parsed.status).toBe('regression')
      expect(parsed.filesScanned).toBe(29)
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

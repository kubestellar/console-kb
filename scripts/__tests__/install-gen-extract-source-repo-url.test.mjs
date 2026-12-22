/**
 * install-gen-extract-source-repo-url.test.mjs
 *
 * Issue #4402: the "Review: Link validation" step of
 * .github/workflows/cncf-install-gen.yml hands `curl -sL` whatever
 * `metadata.sourceUrls.repo` names, with no SSRF guard - the #3668/
 * #3704/#4319 class, this time in a workflow-inline block the exec-site
 * ledger's scripts/ roots cannot see. The fix is this script: a named
 * validator for that argv element, printing the URL only when
 * assertSafeFetchUrlLiteral accepts it.
 *
 * These tests import the script in-process with a cache-busting query
 * (the install-gen-cli.test.mjs pattern) so v8 coverage attributes the
 * executed lines correctly.
 *
 * Red-first contract: on the unfixed tree this file cannot exist
 * (nothing to import); the suite pins the validator behavior the
 * workflow half will rely on - public http(s) URLs print, and every
 * guard-rejected shape prints nothing.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const INSTALL_GEN_DIR = resolve(__dirname, '..', 'install-gen')

function scriptUrl() {
  return pathToFileURL(resolve(INSTALL_GEN_DIR, 'extract-source-repo-url.mjs')).href
}

// Imports the script in-process, capturing console output and
// process.exit calls instead of letting them tear down the runner.
async function runScript({ env = {} } = {}) {
  const logs = []
  const logSpy = vi.spyOn(console, 'log').mockImplementation((m) => logs.push(String(m)))
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
  const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
    throw new Error(`__exit__:${code}`)
  })

  const prevEnv = { ...process.env }
  Object.assign(process.env, env)

  let threwExit = null
  try {
    await import(`${scriptUrl()}?t=${Date.now()}-${Math.random()}`)
  } catch (e) {
    if (typeof e.message === 'string' && e.message.startsWith('__exit__:')) {
      threwExit = Number(e.message.split(':')[1])
    } else {
      throw e
    }
  } finally {
    process.env = prevEnv
    logSpy.mockRestore()
    errSpy.mockRestore()
    exitSpy.mockRestore()
  }

  return { stdout: logs.join('\n'), threwExit }
}

function writeMission(workdir, mission) {
  const file = join(workdir, 'mission.json')
  writeFileSync(file, JSON.stringify(mission))
  return file
}

describe('install-gen/extract-source-repo-url.mjs', () => {
  let workdir

  beforeEach(() => {
    workdir = mkdtempSync(join(tmpdir(), 'extract-source-repo-url-'))
  })

  afterEach(() => {
    rmSync(workdir, { recursive: true, force: true })
  })

  it('exits 2 with no FILE env var (the requireFileEnv convention)', async () => {
    const result = await runScript({ env: { FILE: '' } })
    expect(result.threwExit).toBe(2)
  })

  it('prints a public https repo URL', async () => {
    const file = writeMission(workdir, {
      version: 'kc-mission-v1',
      name: 'demo',
      metadata: { sourceUrls: { repo: 'https://github.com/owner/name' } },
    })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('https://github.com/owner/name')
    expect(result.threwExit).toBeNull()
  })

  it('prints a public non-github repo URL (the catalog carries these today)', async () => {
    const file = writeMission(workdir, {
      metadata: { sourceUrls: { repo: 'https://lmstudio.ai' } },
    })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('https://lmstudio.ai')
  })

  it('prints nothing for a mission with no sourceUrls.repo', async () => {
    const file = writeMission(workdir, { metadata: { sourceUrls: {} } })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('')
  })

  it('prints nothing when sourceUrls.repo is a cloud metadata literal', async () => {
    const file = writeMission(workdir, {
      metadata: { sourceUrls: { repo: 'http://169.254.169.254/latest/meta-data/' } },
    })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('')
  })

  it('prints nothing for loopback, private, and link-local literals', async () => {
    for (const url of [
      'http://localhost:8080/x',
      'http://127.0.0.1/',
      'http://10.1.2.3/',
      'http://192.168.1.1/',
      'http://172.16.5.4/',
      'https://[::ffff:127.0.0.1]/',
    ]) {
      const file = writeMission(workdir, { metadata: { sourceUrls: { repo: url } } })
      const result = await runScript({ env: { FILE: file } })
      expect(result.stdout, url).toBe('')
    }
  })

  it('prints nothing for a non-http(s) scheme', async () => {
    const file = writeMission(workdir, {
      metadata: { sourceUrls: { repo: 'file:///etc/passwd' } },
    })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('')
  })

  it('prints nothing for a flag-shaped value curl would parse as an option', async () => {
    const file = writeMission(workdir, {
      metadata: { sourceUrls: { repo: '--config' } },
    })
    const result = await runScript({ env: { FILE: file } })
    expect(result.stdout).toBe('')
  })
})

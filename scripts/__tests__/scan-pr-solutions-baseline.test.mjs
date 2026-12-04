/**
 * Keeps the solutions/ tree clean under the PR-mode scan so the blocking
 * mission-safety-scan / scan-missions gates stay green (console-kb#3752).
 */
import { describe, it, expect } from 'vitest'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { runScan, MALICIOUS_ALLOWLIST } from '../scan-pr.mjs'
import { discoverMissionFiles } from '../lib/mission-discovery.mjs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')

describe('scan-pr over solutions/', () => {
  it('reports zero failures and zero findings (PR-mode scan)', () => {
    const files = discoverMissionFiles(join(REPO_ROOT, 'solutions'))
    expect(files.length).toBeGreaterThan(0)
    const result = runScan(files, { isFullScan: false })
    expect(result.failedCount).toBe(0)
    expect(result.hasFailures).toBe(false)
    expect(result.report).not.toContain('🚨')
  })

  it('the envoy install mission passes PR-mode scan (official func-e installer is allow-listed)', () => {
    // func-e is the Envoy ecosystem installer (listed at envoyproxy.io,
    // github.com/tetratelabs/func-e) whose README prescribes exactly
    // `curl -fsSL https://func-e.io/install.sh | sh`; the mission quotes
    // it verbatim. Without the scoped allow-list entry this scan fails
    // on the "Suspicious curl pipe" finding.
    const result = runScan([join(REPO_ROOT, 'fixes/cncf-install/install-envoy.json')], {
      isFullScan: false,
    })
    expect(result.failedCount).toBe(0)
    expect(result.hasFailures).toBe(false)
  })

  it('allow-list entries are file-scoped and carry a pattern', () => {
    for (const e of MALICIOUS_ALLOWLIST) {
      // Mission roots the PR-mode scan covers (scan-pr runScan walks
      // fixes/, runbooks/ and solutions/). Entries were solutions/-only
      // until the envoy install mission's official func-e installer
      // needed an entry under fixes/cncf-install/.
      expect(e.file).toMatch(/^(solutions|fixes|runbooks)\/.+\.json$/)
      expect(e.type).toBeTruthy()
      expect(e.value).toBeInstanceOf(RegExp)
    }
  })
})

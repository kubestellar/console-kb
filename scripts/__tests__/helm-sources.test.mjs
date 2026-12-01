// Unit tests for lib/helm-sources.mjs — specifically the SSRF
// short-circuit in checkHelmRepoUrl(). The existing coverage for this
// function (in generate-cncf-install-missions-fetch-helpers.test.mjs and
// platform-github-context.test.mjs) only ever exercises reachable
// example.com-style URLs, so isSafeFetchUrl() always returns true there and
// the "isSafeFetchUrl rejected the URL" branch is never hit. That branch is
// exactly what protects checkHelmRepoUrl against the SSRF primitive
// (CWE-918) described in this file's header comment, so it is worth
// covering directly rather than only indirectly through the happy path.
import { describe, it, expect } from 'vitest'
import { checkHelmRepoUrl } from '../lib/helm-sources.mjs'

describe('checkHelmRepoUrl SSRF guard short-circuit', () => {
  it('returns false for a loopback IP literal', async () => {
    expect(await checkHelmRepoUrl('http://127.0.0.1')).toBe(false)
  })

  it('returns false for a cloud metadata IP literal (169.254.169.254)', async () => {
    expect(await checkHelmRepoUrl('http://169.254.169.254')).toBe(false)
  })

  it('returns false for a non-http(s) scheme', async () => {
    expect(await checkHelmRepoUrl('ftp://example.com')).toBe(false)
  })

  it('returns false for localhost', async () => {
    expect(await checkHelmRepoUrl('http://localhost')).toBe(false)
  })
})

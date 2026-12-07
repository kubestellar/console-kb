import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  slugify,
  titleCase,
  generateIssueTitle,
  generateIssueBody,
  generateIssueLabels,
} from '../lib/outreach-helpers.mjs'

describe('slugify', () => {
  it('lowercases and hyphenates', () => {
    expect(slugify('Cert Manager')).toBe('cert-manager')
  })

  it('strips non-alphanumeric characters', () => {
    expect(slugify('Envoy!! Gateway++')).toBe('envoy-gateway')
  })

  it('collapses runs of separators into a single hyphen', () => {
    expect(slugify('foo   bar___baz')).toBe('foo-bar-baz')
  })

  it('trims leading and trailing hyphens', () => {
    expect(slugify('--Kubernetes--')).toBe('kubernetes')
  })
})

describe('titleCase', () => {
  it('title-cases a hyphenated string', () => {
    expect(titleCase('cert-manager')).toBe('Cert Manager')
  })

  it('title-cases an underscored string', () => {
    expect(titleCase('open_telemetry')).toBe('Open Telemetry')
  })

  it('handles a single-word string', () => {
    expect(titleCase('istio')).toBe('Istio')
  })
})

describe('generateIssueTitle', () => {
  it('embeds the title-cased project name', () => {
    const title = generateIssueTitle({ name: 'cert-manager' })
    expect(title).toContain('Cert Manager')
    expect(title).toContain('AI-Powered Install Mission')
  })
})

describe('generateIssueBody', () => {
  it('reuses the same slug for the mission URL and file path reference', () => {
    const body = generateIssueBody({ name: 'Cert Manager' })
    expect(body).toContain('/missions/install-cert-manager')
    expect(body).toContain('install-cert-manager.json')
  })

  it('honors an explicit consoleUrl override', () => {
    const body = generateIssueBody({ name: 'istio' }, 'https://custom.example.com')
    expect(body).toContain('https://custom.example.com/missions/install-istio')
  })

  it('URL-encodes the improveUrl query parameters', () => {
    const body = generateIssueBody({ name: 'istio' })
    const match = body.match(/\[📝 Suggest an Improvement →\]\((.*?)\)/)
    expect(match).not.toBeNull()
    const improveUrl = match[1]
    expect(improveUrl).toContain('issues/new?title=')
    expect(improveUrl).not.toContain(' ')
    expect(improveUrl).toContain(encodeURIComponent('Improve AI Mission: Istio'))
  })

  it('points the improve-CTA at labels that exist in this repository', () => {
    const body = generateIssueBody({ name: 'istio' })
    const match = body.match(/\[📝 Suggest an Improvement →\]\((.*?)\)/)
    expect(match).not.toBeNull()
    const improveUrl = match[1]
    expect(improveUrl).toContain('labels=community,install-missions')
    expect(improveUrl).not.toContain('ai-mission')
    expect(improveUrl).not.toContain('community-improvement')
  })

  it('produces a body of substantial minimum length', () => {
    const body = generateIssueBody({ name: 'istio' })
    expect(body.length).toBeGreaterThan(500)
  })

  it('does not claim testing or regeneration cadence the pipeline does not currently provide', () => {
    // The campaign body goes to external CNCF projects' issue trackers, so
    // every claim must be verifiable against what the pipeline does today.
    // Three claims were removed on 2026-12-07 after audit:
    //   "Kind cluster integration testing — commands are actually executed
    //    on a test cluster": the cncf-install-gen integration-test job has
    //    been skipped on every run since 2026-10-21 (LLM secrets unset), and
    //    even its last execution (2026-10-14) reported every mission as
    //    "PASS (unverified — no verification step confirmed)" with all LLM
    //    calls failing, so commands were not actually executed.
    //   "regenerated weekly": the generator's schedule is weekly, but
    //    generation is skipped whenever the LLM secrets are unset; the body
    //    must not promise a cadence that depends on repo secrets the
    //    campaign cannot verify.
    //   "(GitHub Models)": retired 2026-07-30 (see lib/llm-proxy-config.mjs).
    // These assertions keep all three out of the generated body.
    const body = generateIssueBody({ name: 'istio' })
    expect(body).not.toMatch(/Kind cluster/i)
    expect(body).not.toMatch(/integration test/i)
    expect(body).not.toMatch(/actually executed/i)
    expect(body).not.toMatch(/regenerated weekly/i)
    expect(body).not.toMatch(/GitHub Models/)
  })
})

describe('generateIssueLabels', () => {
  it('returns the expected labels', () => {
    expect(generateIssueLabels()).toEqual(['community', 'install-missions'])
  })

  it('returns only labels allowlisted for the console-kb repository', () => {
    // The improve-CTA and the generated upstream issues pass labels GitHub
    // silently drops when they do not exist in the target repository. This
    // assertion reads the REAL allowlist the repo's label gate enforces
    // (.github/issue-labels-allowlist.txt, seeded from the live label list;
    // issue #4055), so a future edit that renames or removes either label
    // fails here instead of silently re-tautologizing (the previous form of
    // this test asserted the same hardcoded literal generateIssueLabels()
    // returns, so it could never fail on any code change).
    const allowlist = readFileSync(
      join(__dirname, '..', '..', '.github', 'issue-labels-allowlist.txt'),
      'utf8'
    )
    const allowed = new Set(
      allowlist
        .split('\n')
        .map(l => l.trim())
        .filter(l => l !== '' && !l.startsWith('#'))
        .map(l => l.split(/\s+/))
        .filter(parts => parts[0] === 'kubestellar/console-kb')
        .map(parts => parts[1])
    )
    expect(allowed.size).toBeGreaterThan(0)
    for (const label of generateIssueLabels()) {
      expect(allowed.has(label)).toBe(true)
    }
    // And the improve-CTA URL carries exactly the same set (the second
    // place the pair is spelled out; see check-issue-labels.mjs shape a).
    const body = generateIssueBody({ name: 'istio' })
    const improveUrl = body.match(/\[📝 Suggest an Improvement →\]\((.*?)\)/)[1]
    const urlLabels = decodeURIComponent(
      improveUrl.match(/labels=([^&]+)/)[1]
    ).split(',')
    expect(urlLabels.sort()).toEqual([...generateIssueLabels()].sort())
    for (const label of urlLabels) {
      expect(allowed.has(label)).toBe(true)
    }
  })

  it('returns a fresh array each call (no shared reference)', () => {
    const a = generateIssueLabels()
    const b = generateIssueLabels()
    expect(a).not.toBe(b)
    a.push('mutated')
    expect(b).toEqual(['community', 'install-missions'])
  })
})

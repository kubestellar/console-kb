import { describe, it, expect, afterAll } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  parseVersion,
  isPrerelease,
  compareVersions,
  extractHelmPin,
  pinResolves,
  latestStable,
  chartVersionsFromIndexBody,
  auditCatalog,
  auditCatalogs,
  isSafeChartIndexUrl,
  DEFAULT_FIXES_DIRS,
  UNPINNED_REASON,
} from '../mission-freshness-audit.mjs'

describe('parseVersion', () => {
  it('parses plain and v-prefixed versions', () => {
    expect(parseVersion('1.21.0')).toEqual([1, 21, 0])
    expect(parseVersion('v0.58.1')).toEqual([0, 58, 1])
    expect(parseVersion('2')).toEqual([2, 0, 0])
  })
  it('returns null for non-version strings', () => {
    expect(parseVersion('flag')).toBeNull()
    expect(parseVersion('latest')).toBeNull()
    expect(parseVersion('')).toBeNull()
    expect(parseVersion(null)).toBeNull()
  })
})

describe('isPrerelease', () => {
  it('detects alpha/beta/rc/test markers', () => {
    expect(isPrerelease('1.21.0-pre.5')).toBe(true)
    expect(isPrerelease('0.8.0-rc.0')).toBe(true)
    expect(isPrerelease('1.0.0-beta.1')).toBe(true)
    expect(isPrerelease('2.1.0-alpha')).toBe(true)
  })
  it('passes stable versions', () => {
    expect(isPrerelease('1.21.0')).toBe(false)
    expect(isPrerelease('0.58.1')).toBe(false)
  })
})

describe('compareVersions', () => {
  it('marks equal versions current (v-prefix tolerant)', () => {
    expect(compareVersions('v0.58.1', '0.58.1')).toBe('current')
  })
  it('marks older pinned versions stale', () => {
    expect(compareVersions('14.0.0', '31.0.2')).toBe('stale')
    expect(compareVersions('1.19.1', '1.20.5')).toBe('stale')
  })
  it('marks newer pinned versions current', () => {
    expect(compareVersions('1.22.0', '1.21.0')).toBe('current')
  })
  it('reports behind-prerelease when latest is a prerelease', () => {
    expect(compareVersions('1.19.1', '1.21.0-pre.5')).toBe('behind-prerelease')
  })
  it('reports behind-prerelease when the prerelease minor is two digits (tuple compare, not string)', () => {
    // Regression: `p >= l` on the [major, minor, patch] arrays coerced them
    // to comma-joined strings, so '1,2,0' >= '1,10,0' was true and a pin
    // behind a two-digit-minor prerelease read as current (#4042).
    expect(compareVersions('1.2.0', '1.10.0-beta')).toBe('behind-prerelease')
    expect(compareVersions('2.0.0', '10.0.0-rc1')).toBe('behind-prerelease')
    expect(compareVersions('1.2', '1.2.10-rc.1')).toBe('behind-prerelease')
  })
  it('still reports current for an equal or newer pin against a prerelease latest', () => {
    expect(compareVersions('1.10.0', '1.10.0-beta')).toBe('current')
    expect(compareVersions('1.2.0', '1.2.0-alpha')).toBe('current')
    expect(compareVersions('1.2.1', '1.2.0-beta')).toBe('current')
  })
  it('returns unknown for unparseable inputs', () => {
    expect(compareVersions('flag', '1.0.0')).toBe('unknown')
  })
})

describe('extractHelmPin', () => {
  it('extracts repo url, chart and pinned version', () => {
    const mission = {
      mission: {
        steps: [
          {
            description:
              '```bash\nhelm repo add kubereboot https://kubereboot.github.io/charts\nhelm repo update\n```',
          },
          {
            description:
              '```bash\nhelm install kured kubereboot/kured --namespace kured --create-namespace --version 1.21.0\n```',
          },
        ],
      },
    }
    const pin = extractHelmPin(mission)
    expect(pin.repoUrl).toBe('https://kubereboot.github.io/charts')
    expect(pin.chart).toBe('kured')
    expect(pin.pinned).toBe('1.21.0')
  })
  it('returns null when no helm install command exists', () => {
    expect(extractHelmPin({ mission: { steps: [{ description: 'kubectl apply -f x.yaml' }] } })).toBeNull()
  })
})

describe('pinResolves', () => {
  it('resolves exact matches', () => {
    expect(pinResolves('0.58.1', ['0.58.1', '0.58.0'])).toBe(true)
  })
  it('resolves v-prefix differences in either direction', () => {
    expect(pinResolves('v0.58.1', ['0.58.1'])).toBe(true)
    expect(pinResolves('2.8.1', ['v2.8.1'])).toBe(true)
  })
  it('resolves k8up-style full-name pins', () => {
    expect(pinResolves('k8up-4.8.6', ['4.10.1', '4.8.6'])).toBe(true)
  })
  it('does not resolve app-version-as-chart pins (harbor/atlantis class)', () => {
    expect(pinResolves('v0.40.0', ['7.9.0', '7.8.0'])).toBe(false)
  })
  it('does not resolve dropped chart lines (kured class)', () => {
    expect(pinResolves('1.21.0', ['6.1.0', '6.0.0', '5.12.1'])).toBe(false)
  })
})

describe('latestStable', () => {
  it('skips prerelease versions', () => {
    expect(latestStable(['1.21.0-pre.5', '1.20.3', '1.20.2'])).toBe('1.20.3')
  })
  it('returns the only version even when prerelease', () => {
    expect(latestStable(['0.8.0-rc.0'])).toBe('0.8.0-rc.0')
  })
})

describe('chartVersionsFromIndexBody', () => {
  const indexBody = [
    'apiVersion: v1',
    'entries:',
    '  kured:',
    '  - version: 6.1.0',
    '  - version: 6.0.0',
    '  other-chart:',
    '  - version: 1.0.0',
    '',
  ].join('\n')
  it('extracts versions for the named chart only', () => {
    expect(chartVersionsFromIndexBody(indexBody, 'kured')).toEqual(['6.1.0', '6.0.0'])
    expect(chartVersionsFromIndexBody(indexBody, 'other-chart')).toEqual(['1.0.0'])
    expect(chartVersionsFromIndexBody(indexBody, 'absent')).toEqual([])
  })
  it('ignores dependency and annotation sub-block versions (kaito/argo-cd class)', () => {
    // Shape of https://kaito-project.github.io/kaito/index.yaml: the
    // workspace entry opens with `annotations:`/`dependencies:` items whose
    // nested `version:` lines are foreign chart versions (flux2 2.16.3), not
    // workspace chart versions. The regression this guards: the fallback
    // parsed 2.16.3 as the workspace chart's latest.
    const kaitoIndexBody = [
      'apiVersion: v1',
      'entries:',
      '  workspace:',
      '  - annotations:',
      '      artifacthub.io/license: Apache-2.0',
      '    apiVersion: v2',
      '    appVersion: 0.8.0-rc.0',
      '    dependencies:',
      '    - condition: featureGates.gatewayAPIInferenceExtension',
      '      name: flux2',
      '      repository: https://fluxcd-community.github.io/helm-charts',
      '      version: 2.16.3',
      '    - condition: featureGates.disableNodeAutoProvisioning',
      '      name: gpu-feature-discovery',
      '      version: 0.17.4',
      '    description: A Helm chart to install AI Toolchain Operator Workspace',
      '    name: workspace',
      '    urls:',
      '    - https://kaito-project.github.io/kaito/charts/kaito/workspace-0.8.0-rc.0.tgz',
      '    version: 0.8.0-rc.0',
      '  - apiVersion: v2',
      '    dependencies:',
      '    - name: flux2',
      '      version: 2.16.3',
      '    name: workspace',
      '    version: 0.7.2',
      '  gpu-provisioner:',
      '  - apiVersion: v2',
      '    appVersion: 0.2.0',
      '    version: 0.2.0',
      '',
    ].join('\n')
    const workspace = chartVersionsFromIndexBody(kaitoIndexBody, 'workspace')
    expect(workspace).toEqual(['0.8.0-rc.0', '0.7.2'])
    expect(latestStable(workspace)).toBe('0.7.2')
    // appVersion (0.2.0 here) must never be collected as a chart version
    expect(chartVersionsFromIndexBody(kaitoIndexBody, 'gpu-provisioner')).toEqual(['0.2.0'])
    expect(chartVersionsFromIndexBody(kaitoIndexBody, 'absent')).toEqual([])
  })
})

describe('isSafeChartIndexUrl (SSRF guard, issue #4319)', () => {
  it('allows a public https chart repo URL', () => {
    expect(isSafeChartIndexUrl('https://charts.example.com')).toBe(true)
    expect(isSafeChartIndexUrl('https://kubereboot.github.io/charts')).toBe(true)
    expect(isSafeChartIndexUrl('http://charts.example.com')).toBe(true)
  })
  it('rejects loopback, private, link-local and metadata IP literals', () => {
    expect(isSafeChartIndexUrl('https://169.254.169.254')).toBe(false)
    expect(isSafeChartIndexUrl('http://localhost')).toBe(false)
    expect(isSafeChartIndexUrl('https://127.0.0.1')).toBe(false)
    expect(isSafeChartIndexUrl('http://10.0.0.5')).toBe(false)
    expect(isSafeChartIndexUrl('http://192.168.1.10')).toBe(false)
    expect(isSafeChartIndexUrl('http://172.16.0.1')).toBe(false)
  })
  it('rejects non-http(s) schemes (file:, ftp:, gopher:)', () => {
    expect(isSafeChartIndexUrl('file:///etc/passwd')).toBe(false)
    expect(isSafeChartIndexUrl('ftp://charts.example.com')).toBe(false)
  })
  it('rejects bracketed IPv4-mapped IPv6 loopback literals', () => {
    expect(isSafeChartIndexUrl('http://[::ffff:127.0.0.1]')).toBe(false)
  })
})

describe('auditCatalog', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'freshness-audit-'))
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  const chartIndexBody = (versions) =>
    ['apiVersion: v1', 'entries:', '  demo:', ...versions.map((v) => `  - version: ${v}`), ''].join('\n')

  it('classifies broken, stale and current helm missions against a served index', async () => {
    writeFileSync(join(tmp, 'install-demo-current.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
        { description: '```bash\nhelm install d demo/demo --version 2.0.0\n```' },
      ] },
    }))
    writeFileSync(join(tmp, 'install-demo-stale.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
        { description: '```bash\nhelm install d demo/demo --version 1.0.0\n```' },
      ] },
    }))
    writeFileSync(join(tmp, 'install-demo-broken.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
        { description: '```bash\nhelm install d demo/demo --version 9.9.9\n```' },
      ] },
    }))
    writeFileSync(join(tmp, 'install-demo-manifest.json'), JSON.stringify({
      metadata: { projectVersion: 'v1.2.0', sourceUrls: { repo: 'https://github.com/example/project' } },
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))

    const fetchImpl = async (url) => {
      if (url === 'https://charts.example.com/index.yaml') {
        return { ok: true, text: async () => chartIndexBody(['2.0.0', '1.5.0', '1.0.0']) }
      }
      if (url === 'https://api.github.com/repos/example/project/releases/latest') {
        return { ok: true, json: async () => ({ tag_name: 'v1.4.0' }) }
      }
      return { ok: false }
    }

    const report = await auditCatalog(tmp, { fetchImpl })
    const byFile = Object.fromEntries(report.results.map((r) => [r.file, r]))
    expect(byFile['install-demo-current.json'].tier).toBe('current')
    expect(byFile['install-demo-stale.json'].tier).toBe('stale-chart')
    expect(byFile['install-demo-broken.json'].tier).toBe('broken')
    expect(byFile['install-demo-broken.json'].reason).toBe('pinned version not in chart index')
    expect(byFile['install-demo-manifest.json'].tier).toBe('stale-app')
    expect(report.counts).toEqual({ current: 1, 'stale-chart': 1, broken: 1, 'stale-app': 1 })
  })

  it('marks unreachable chart indexes unknown, never broken', async () => {
    writeFileSync(join(tmp, 'install-demo-unreachable.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
        { description: '```bash\nhelm install d demo/demo --version 1.0.0\n```' },
      ] },
    }))
    const report = await auditCatalog(tmp, { fetchImpl: async () => ({ ok: false }) })
    const r = report.results.find((x) => x.file === 'install-demo-unreachable.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toContain('unreachable')
  })

  it('refuses to fetch a private/metadata chart repo URL, classifying it unknown (SSRF, issue #4319)', async () => {
    // Regression: fetchChartIndex called its injectable fetchImpl with
    // `${repoUrl}/index.yaml` and no host validation, so a mission whose
    // `helm repo add` names https://169.254.169.254 (or any loopback/
    // private literal) made the scheduled audit probe that host from the
    // runner. The guard must reject the URL BEFORE any network I/O: the
    // stub's throw fails the test if the fetch is attempted at all.
    writeFileSync(join(tmp, 'install-demo-metadata.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://169.254.169.254\n```' },
        { description: '```bash\nhelm install d demo/demo --version 1.0.0\n```' },
      ] },
    }))
    writeFileSync(join(tmp, 'install-demo-loopback.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://127.0.0.1:8080\n```' },
        { description: '```bash\nhelm install d demo/demo --version 1.0.0\n```' },
      ] },
    }))
    const report = await auditCatalog(tmp, {
      fetchImpl: async () => { throw new Error('network I/O attempted on a guard-rejected URL') },
    })
    const metadata = report.results.find((x) => x.file === 'install-demo-metadata.json')
    const loopback = report.results.find((x) => x.file === 'install-demo-loopback.json')
    for (const r of [metadata, loopback]) {
      expect(r.tier).toBe('unknown')
      expect(r.reason).toContain('unreachable')
      // A guard rejection is never a catalog verdict: the pin is not
      // reported broken, and no latest version is recorded.
      expect(r.tier).not.toBe('broken')
    }
  })

  it('still fetches a public chart repo URL through the injectable fetchImpl', async () => {
    // The guard must not break the healthy path: a public repo URL still
    // reaches the fetchImpl seam (which tests and the workflow rely on).
    writeFileSync(join(tmp, 'install-demo-public.json'), JSON.stringify({
      mission: { steps: [
        { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
        { description: '```bash\nhelm install d demo/demo --version 1.0.0\n```' },
      ] },
    }))
    const report = await auditCatalog(tmp, {
      fetchImpl: async (url) => url === 'https://charts.example.com/index.yaml'
        ? { ok: true, text: async () => chartIndexBody(['1.0.0']) }
        : { ok: false },
    })
    const r = report.results.find((x) => x.file === 'install-demo-public.json')
    expect(r.tier).toBe('current')
  })

  it('sends the GITHUB_TOKEN as a Bearer header to the GitHub releases fallback', async () => {
    writeFileSync(join(tmp, 'install-demo-token.json'), JSON.stringify({
      metadata: { projectVersion: 'v1.4.0', sourceUrls: { repo: 'https://github.com/example/tokenized' } },
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))
    const prevToken = process.env.GITHUB_TOKEN
    process.env.GITHUB_TOKEN = 'ghp_test_token_value'
    try {
      let seenHeaders = null
      const fetchImpl = async (url, opts) => {
        if (url === 'https://api.github.com/repos/example/tokenized/releases/latest') {
          seenHeaders = opts.headers
          return { ok: true, json: async () => ({ tag_name: 'v1.4.0' }) }
        }
        return { ok: false }
      }
      const report = await auditCatalog(tmp, { fetchImpl })
      const r = report.results.find((x) => x.file === 'install-demo-token.json')
      expect(seenHeaders.Authorization).toBe('Bearer ghp_test_token_value')
      expect(seenHeaders.Accept).toBe('application/vnd.github+json')
      expect(r.tier).toBe('current')
    } finally {
      if (prevToken === undefined) delete process.env.GITHUB_TOKEN
      else process.env.GITHUB_TOKEN = prevToken
    }
  })

  it('omits the Authorization header when GITHUB_TOKEN is unset', async () => {
    writeFileSync(join(tmp, 'install-demo-notoken.json'), JSON.stringify({
      metadata: { projectVersion: 'v1.4.0', sourceUrls: { repo: 'https://github.com/example/anonymous' } },
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))
    const prevToken = process.env.GITHUB_TOKEN
    delete process.env.GITHUB_TOKEN
    try {
      let seenHeaders = null
      const fetchImpl = async (url, opts) => {
        if (url === 'https://api.github.com/repos/example/anonymous/releases/latest') {
          seenHeaders = opts.headers
          return { ok: true, json: async () => ({ tag_name: 'v1.4.0' }) }
        }
        return { ok: false }
      }
      const report = await auditCatalog(tmp, { fetchImpl })
      expect(seenHeaders.Authorization).toBeUndefined()
      expect(report.results.find((x) => x.file === 'install-demo-notoken.json').tier).toBe('current')
    } finally {
      if (prevToken !== undefined) process.env.GITHUB_TOKEN = prevToken
    }
  })
})



describe('auditCatalogs multi-directory merge (issue #4388)', () => {
  const tmpA = mkdtempSync(join(tmpdir(), 'freshness-audit-multi-a-'))
  const tmpB = mkdtempSync(join(tmpdir(), 'freshness-audit-multi-b-'))
  afterAll(() => {
    rmSync(tmpA, { recursive: true, force: true })
    rmSync(tmpB, { recursive: true, force: true })
  })

  const chartIndexBody = ['apiVersion: v1', 'entries:', '  demo:', '  - version: 2.0.0', '  - version: 1.0.0', ''].join('\n')
  const helmMission = (version) => ({
    mission: { steps: [
      { description: '```bash\nhelm repo add demo https://charts.example.com\n```' },
      { description: '```bash\nhelm install d demo/demo --version ' + version + '\n```' },
    ] },
  })
  const fetchImpl = async (url) => url === 'https://charts.example.com/index.yaml'
    ? { ok: true, text: async () => chartIndexBody }
    : { ok: false }

  it('merges two directories into one report with summed counts and dir-stamped rows', async () => {
    // The collision shape the real catalog carries: the same file name
    // (README.md, install-openeverest.json) exists in both install
    // directories, so the merged report's rows must stay distinct and
    // each row must name its directory.
    writeFileSync(join(tmpA, 'install-demo.json'), JSON.stringify(helmMission('2.0.0')))
    writeFileSync(join(tmpB, 'install-demo.json'), JSON.stringify(helmMission('9.9.9')))
    const report = await auditCatalogs([tmpA, tmpB], { fetchImpl })
    expect(report.fixesDirs).toEqual([tmpA, tmpB])
    expect(report.counts).toEqual({ current: 1, broken: 1 })
    expect(report.results).toHaveLength(2)
    const byDir = Object.fromEntries(report.results.map((r) => [r.dir, r]))
    expect(byDir[tmpA].tier).toBe('current')
    expect(byDir[tmpB].tier).toBe('broken')
    // Both rows share the file name; only the dir disambiguates them.
    expect(new Set(report.results.map((r) => r.file)).size).toBe(1)
  })

  it('carries the first directory run as the report scope record', async () => {
    const now = () => new Date('2026-12-22T07:30:00Z')
    writeFileSync(join(tmpA, 'install-demo.json'), JSON.stringify(helmMission('2.0.0')))
    const report = await auditCatalogs([tmpA], { fetchImpl, now, env: {} })
    expect(report.generatedAt).toBe('2026-12-22T07:30:00.000Z')
    expect(report.ghAuth).toBe('anonymous')
  })

  it('exposes both install directories as the default audit set', () => {
    // The pushable half of #4388's scope widening: the script's
    // default set must cover both install-mission directories even
    // while a caller names only one, so the intended scope travels
    // with the script (the same shape the slo-prose-refresh wiring
    // drift suite pins for its invocation).
    expect(DEFAULT_FIXES_DIRS).toEqual(['fixes/cncf-install', 'fixes/platform-install'])
  })
})

describe('auditCatalog remaining tier branches (issue #4025)', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'freshness-audit-branches-'))
  afterAll(() => rmSync(tmp, { recursive: true, force: true }))

  const helmMission = (repoUrl, version) => ({
    mission: { steps: [
      ...(repoUrl ? [{ description: '```bash\nhelm repo add demo ' + repoUrl + '\n```' }] : []),
      { description: '```bash\nhelm install d demo/demo --version ' + version + '\n```' },
    ] },
  })

  it('classifies an unparseable mission file unknown with a reason', async () => {
    writeFileSync(join(tmp, 'install-corrupt.json'), '{not json')
    const report = await auditCatalog(tmp, { fetchImpl: async () => ({ ok: false }) })
    const r = report.results.find((x) => x.file === 'install-corrupt.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe('unparseable json')
  })

  it('classifies a helm install without a repo add url unknown, never probing the network', async () => {
    writeFileSync(join(tmp, 'install-norepourl.json'), JSON.stringify(helmMission(null, '1.0.0')))
    let probed = false
    const fetchImpl = async () => { probed = true; return { ok: false } }
    const report = await auditCatalog(tmp, { fetchImpl })
    const r = report.results.find((x) => x.file === 'install-norepourl.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe('helm install without helm repo add url')
    expect(probed).toBe(false)
  })

  it('classifies a chart missing from its own index unknown, not broken', async () => {
    writeFileSync(join(tmp, 'install-absentchart.json'), JSON.stringify(helmMission('https://charts.example.com', '1.0.0')))
    const indexBody = ['apiVersion: v1', 'entries:', '  other-chart:', '  - version: 1.0.0', ''].join('\n')
    const fetchImpl = async (url) => url === 'https://charts.example.com/index.yaml'
      ? { ok: true, text: async () => indexBody }
      : { ok: false }
    const report = await auditCatalog(tmp, { fetchImpl })
    const r = report.results.find((x) => x.file === 'install-absentchart.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe('chart not in index: demo')
  })

  it('classifies a helm pin behind a prerelease-only chart line behind-prerelease', async () => {
    // latestStable skips prereleases; when every published entry is a
    // prerelease it falls back to the prerelease itself (versions[0]),
    // and compareVersions then reports behind-prerelease for an older pin.
    // An all-prerelease chart line: latestStable falls back to versions[0]
    // (3.0.0-rc.1), the older pin still resolves, and compareVersions
    // reports the pin behind the prerelease latest.
    writeFileSync(join(tmp, 'install-behindpre-chart.json'), JSON.stringify(helmMission('https://charts.example.com', '2.0.0-rc.1')))
    const indexBody = ['apiVersion: v1', 'entries:', '  demo:', '  - version: 3.0.0-rc.1', '  - version: 2.0.0-rc.1', ''].join('\n')
    const fetchImpl = async (url) => url === 'https://charts.example.com/index.yaml'
      ? { ok: true, text: async () => indexBody }
      : { ok: false }
    const report = await auditCatalog(tmp, { fetchImpl })
    const r = report.results.find((x) => x.file === 'install-behindpre-chart.json')
    expect(r.tier).toBe('behind-prerelease')
    expect(r.pinned).toBe('2.0.0-rc.1')
    expect(r.latest).toBe('3.0.0-rc.1')
  })

  it('classifies a helm mission unknown when the chart latest is not version-shaped', async () => {
    // The pin resolves (1.0.0 is published) but the only other entry is a
    // non-version token that becomes latestStable's fallback, so
    // compareVersions cannot parse the latest side and returns unknown.
    writeFileSync(join(tmp, 'install-flagpin.json'), JSON.stringify(helmMission('https://charts.example.com', '1.0.0')))
    const indexBody = ['apiVersion: v1', 'entries:', '  demo:', '  - version: flag', '  - version: 1.0.0', ''].join('\n')
    const fetchImpl = async (url) => url === 'https://charts.example.com/index.yaml'
      ? { ok: true, text: async () => indexBody }
      : { ok: false }
    const report = await auditCatalog(tmp, { fetchImpl })
    const r = report.results.find((x) => x.file === 'install-flagpin.json')
    expect(r.tier).toBe('unknown')
    expect(r.chart).toBe('demo')
    expect(r.pinned).toBe('1.0.0')
  })

  it('classifies a non-Helm mission with no repo/projectVersion unknown', async () => {
    writeFileSync(join(tmp, 'install-nometa.json'), JSON.stringify({
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))
    const report = await auditCatalog(tmp, { fetchImpl: async () => ({ ok: false }) })
    const r = report.results.find((x) => x.file === 'install-nometa.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe(UNPINNED_REASON)
    expect(r.reason).toBe('no helm pin and no repo/projectVersion')
  })

  it('gives a helm unknown row a reason when the pinned value is not version-shaped (issue #4458)', async () => {
    // The symbolic-pin class the live catalog carries (`latest`,
    // `redirect`, `server`, `main`): the pin resolves against the index
    // but parseVersion refuses it, and the row used to arrive in the
    // unknown tier with NO reason - indistinguishable in the tracker's
    // detail table from a rate-limited lookup. The reason string names
    // the pinned value so the responder can see the row is a mission
    // property, not an audit-side failure.
    writeFileSync(join(tmp, 'install-symbolic-pin.json'), JSON.stringify(helmMission('https://charts.example.com', 'latest')))
    const indexBody = ['apiVersion: v1', 'entries:', '  demo:', '  - version: latest', '  - version: 1.0.0', ''].join('\n')
    const fetchImpl = async (url) => url === 'https://charts.example.com/index.yaml'
      ? { ok: true, text: async () => indexBody }
      : { ok: false }
    const report = await auditCatalog(tmp, { fetchImpl })
    const r = report.results.find((x) => x.file === 'install-symbolic-pin.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe('pinned value not version-shaped: latest')
  })

  it('gives an app unknown row a reason when projectVersion is not version-shaped (issue #4458)', async () => {
    // The non-Helm arm of the same class: metadata.projectVersion and a
    // repo both exist, the latest release parses, but the pinned side
    // does not - the row must not arrive reason-blank.
    writeFileSync(join(tmp, 'install-symbolic-pv.json'), JSON.stringify({
      metadata: { projectVersion: 'main', sourceUrls: { repo: 'https://github.com/example/app' } },
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))
    const report = await auditCatalog(tmp, {
      fetchImpl: async () => ({ ok: false }),
      ghLatest: async () => 'v2.0.0',
    })
    const r = report.results.find((x) => x.file === 'install-symbolic-pv.json')
    expect(r.tier).toBe('unknown')
    expect(r.reason).toBe('projectVersion not version-shaped: main')
  })

  it('classifies an app pin behind a prerelease latest release behind-prerelease', async () => {
    writeFileSync(join(tmp, 'install-behindpre-app.json'), JSON.stringify({
      metadata: { projectVersion: 'v1.0.0', sourceUrls: { repo: 'https://github.com/example/pre' } },
      mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
    }))
    const report = await auditCatalog(tmp, {
      fetchImpl: async () => ({ ok: false }),
      ghLatest: async () => 'v2.0.0-rc.1',
    })
    const r = report.results.find((x) => x.file === 'install-behindpre-app.json')
    expect(r.tier).toBe('behind-prerelease')
    expect(r.pinned).toBe('v1.0.0')
    expect(r.latest).toBe('v2.0.0-rc.1')
  })
})

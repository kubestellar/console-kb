import { describe, it, expect } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCli } from '../mission-freshness-audit.mjs'

// In-process runCli tests for mission-freshness-audit.mjs, following the
// convention landed for render-step-summary (#3401), render-ci-step-summary
// (#3402) and mission-content-validation (#3406) under issue #3398: v8
// coverage does not attribute subprocess execution back to the parent, so
// the CLI entry (argv parsing, the broken/stale log loop, the
// mission-freshness-audit-summary event, the --report-out JSON write) reads
// as uncovered unless driven in the same worker. The scheduled workflow
// (.github/workflows/mission-freshness-audit.yml) pipes the summary event
// into render-ci-step-summary.mjs and uploads the --report-out JSON as an
// artifact, so both contracts are pinned here.

function makeLogger() {
  const warns = []
  const infos = []
  const summaries = []
  return {
    logger: {
      info: (message, fields) => infos.push({ message, fields }),
      warn: (message, fields) => warns.push({ message, fields }),
      error: (message, fields) => infos.push({ message, fields }),
      summary: (event, payload) => summaries.push({ event, payload }),
    },
    warns,
    infos,
    summaries,
  }
}

function makeWriter() {
  const writes = []
  return { writes, fn: (path, data) => writes.push({ path, data }) }
}

// A catalog with one broken pin, one stale chart pin and one current chart
// pin, served by a stubbed fetchImpl: enough to drive every runCli log
// branch (broken -> warn, stale-chart -> info, current -> no log line).
function writeCatalog(dir) {
  mkdirSync(dir, { recursive: true })
  const mission = (repoUrl, version) => ({
    mission: { steps: [
      { description: '```bash\nhelm repo add demo ' + repoUrl + '\n```' },
      { description: '```bash\nhelm install d demo/demo --version ' + version + '\n```' },
    ] },
  })
  writeFileSync(join(dir, 'install-demo-current.json'), JSON.stringify(mission('https://charts.example.com', '2.0.0')))
  writeFileSync(join(dir, 'install-demo-stale.json'), JSON.stringify(mission('https://charts.example.com', '1.0.0')))
  writeFileSync(join(dir, 'install-demo-broken.json'), JSON.stringify(mission('https://charts.example.com', '9.9.9')))
}

const chartIndexBody = ['apiVersion: v1', 'entries:', '  demo:', '  - version: 2.0.0', '  - version: 1.0.0', ''].join('\n')

const fetchImpl = async (url) => {
  if (url === 'https://charts.example.com/index.yaml') {
    return { ok: true, text: async () => chartIndexBody }
  }
  return { ok: false }
}

describe('mission-freshness-audit.mjs runCli (in-process)', () => {
  it('parses --fixes-dir, emits the summary event with per-tier counts, and returns 0', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-runcli-'))
    try {
      writeCatalog(dir)
      const { logger, warns, infos, summaries } = makeLogger()
      const code = await runCli({
        argv: ['--fixes-dir', dir],
        logger,
        fetchImpl,
      })
      expect(code).toBe(0)
      // One summary event, carrying the fixesDirs (comma-joined, the
      // #4388 multi-directory scope) and tier counts.
      expect(summaries).toHaveLength(1)
      expect(summaries[0].event).toBe('mission-freshness-audit-summary')
      expect(summaries[0].payload).toMatchObject({
        fixesDirs: dir,
        total: 3,
        current: 1,
        'stale-chart': 1,
        broken: 1,
      })
      // Broken pins warn; stale pins log info; current pins log nothing.
      expect(warns).toHaveLength(1)
      expect(warns[0]).toMatchObject({ message: 'broken pin' })
      expect(warns[0].fields).toMatchObject({ file: 'install-demo-broken.json', pinned: '9.9.9' })
      expect(infos).toHaveLength(1)
      expect(infos[0]).toMatchObject({ message: 'stale pin' })
      expect(infos[0].fields).toMatchObject({ file: 'install-demo-stale.json', pinned: '1.0.0', latest: '2.0.0' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('writes the JSON report to --report-out and logs the path', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-runcli-'))
    try {
      writeCatalog(dir)
      const reportPath = join(dir, 'freshness.json')
      const { logger, infos } = makeLogger()
      const writer = makeWriter()
      const code = await runCli({
        argv: ['--fixes-dir', dir, '--report-out', reportPath],
        logger,
        writeFile: writer.fn,
        fetchImpl,
      })
      expect(code).toBe(0)
      expect(writer.writes).toHaveLength(1)
      expect(writer.writes[0].path).toBe(reportPath)
      const report = JSON.parse(writer.writes[0].data)
      expect(report.ghAuth).toBe('anonymous')
      expect(report.counts).toEqual({ current: 1, 'stale-chart': 1, broken: 1 })
      expect(report.results.map(r => r.file).sort()).toEqual([
        'install-demo-broken.json',
        'install-demo-current.json',
        'install-demo-stale.json',
      ])
      // The "report written" info line names the path.
      expect(infos.some(l => l.message === 'report written' && l.fields.path === reportPath)).toBe(true)
      // The file the workflow uploads is valid JSON ending in a newline.
      expect(writer.writes[0].data.endsWith('\n')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('marks the report and summary record ghAuth:token when env carries GITHUB_TOKEN', async () => {
    // The anonymous/token split decides how far into the catalog the
    // GitHub fallback gets before the rate limit, so both the JSON
    // report and the summary record must carry it. The token VALUE must
    // never appear in either: the report is an uploaded artifact and the
    // summary lands in the job log.
    const dir = mkdtempSync(join(tmpdir(), 'freshness-ghauth-'))
    try {
      const { logger, summaries, warns, infos } = makeLogger()
      const writer = makeWriter()
      const fakeToken = 'ghp_definitely-not-a-real-token-value'
      const code = await runCli({
        argv: ['--fixes-dir', '/nonexistent/does-not-exist', '--report-out', join(dir, 'freshness.json')],
        logger,
        writeFile: writer.fn,
        fetchImpl: async () => ({ ok: false }),
        env: { GITHUB_TOKEN: fakeToken },
      })
      expect(code).toBe(0)
      expect(summaries).toHaveLength(1)
      expect(summaries[0].payload.ghAuth).toBe('token')
      expect(warns).toHaveLength(0)
      expect(infos.filter(l => l.message === 'stale pin')).toHaveLength(0)
      // The marker is the mode, never the credential.
      const reportJson = JSON.stringify(writer.writes[0])
      expect(reportJson).not.toContain(fakeToken)
      const summaryJson = JSON.stringify(summaries)
      expect(summaryJson).not.toContain(fakeToken)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('marks the summary record ghAuth:anonymous when env has no GITHUB_TOKEN', async () => {
    const { logger, summaries } = makeLogger()
    const code = await runCli({
      argv: ['--fixes-dir', '/nonexistent/does-not-exist'],
      logger,
      fetchImpl: async () => ({ ok: false }),
      env: {},
    })
    expect(code).toBe(0)
    expect(summaries).toHaveLength(1)
    expect(summaries[0].payload.ghAuth).toBe('anonymous')
    expect(summaries[0].payload.total).toBe(0)
  })

  it('defaults --fixes-dir to both install directories when the flag is absent (issue #4388)', async () => {
    const { logger, summaries } = makeLogger()
    const writer = makeWriter()
    // A nonexistent default dir must not throw: auditCatalog treats a
    // missing dir as an empty catalog and the CLI still exits 0.
    const code = await runCli({
      argv: [],
      logger,
      writeFile: writer.fn,
      fetchImpl,
    })
    expect(code).toBe(0)
    expect(summaries).toHaveLength(1)
    // The default set is the catalog's two install-mission directories:
    // before #4388 the default (and the workflow's hardcoded
    // invocation) covered only cncf-install, leaving platform-install's
    // 65 missions with zero freshness coverage.
    expect(summaries[0].payload.fixesDirs).toBe('fixes/cncf-install,fixes/platform-install')
    expect(summaries[0].payload.total).toBe(0)
  })

  it('exits 0 with an empty-catalog summary when --fixes-dir names a missing directory', async () => {
    const { logger, summaries, warns, infos } = makeLogger()
    const code = await runCli({
      argv: ['--fixes-dir', '/nonexistent/does-not-exist'],
      logger,
      fetchImpl,
    })
    expect(code).toBe(0)
    expect(summaries[0].payload).toMatchObject({ total: 0 })
    expect(warns).toHaveLength(0)
    expect(infos.filter(l => l.message === 'stale pin')).toHaveLength(0)
  })

  it('audits a comma-separated --fixes-dir list and merges the results (issue #4388)', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'freshness-runcli-multi-'))
    const dirB = mkdtempSync(join(tmpdir(), 'freshness-runcli-multi-'))
    try {
      // Same file name in both directories - the collision shape the
      // real catalog carries (README.md and install-openeverest.json
      // exist in both fixes/cncf-install and fixes/platform-install) -
      // so the merged report's rows must stay distinct and the mission
      // cell must carry the directory.
      writeCatalog(dirA)
      writeFileSync(join(dirB, 'install-demo-broken.json'), JSON.stringify((() => {
        const mission = (repoUrl, version) => ({
          mission: { steps: [
            { description: '```bash\nhelm repo add demo ' + repoUrl + '\n```' },
            { description: '```bash\nhelm install d demo/demo --version ' + version + '\n```' },
          ] },
        })
        return mission('https://charts.example.com', '8.8.8')
      })()))
      const { logger, summaries } = makeLogger()
      const writer = makeWriter()
      const code = await runCli({
        argv: ['--fixes-dir', `${dirA},${dirB}`, '--report-out', join(dirA, 'freshness.json')],
        logger,
        writeFile: writer.fn,
        fetchImpl,
      })
      expect(code).toBe(0)
      // The summary names both directories, comma-joined.
      expect(summaries[0].payload.fixesDirs).toBe(`${dirA},${dirB}`)
      // Counts are summed across the two directories (dirA carries
      // current+stale+broken; dirB adds a second broken).
      expect(summaries[0].payload).toMatchObject({
        total: 4,
        current: 1,
        'stale-chart': 1,
        broken: 2,
      })
      const report = JSON.parse(writer.writes[0].data)
      // Every row carries the directory it came from.
      expect(report.results.every(r => r.dir === dirA || r.dir === dirB)).toBe(true)
      expect(report.fixesDirs).toEqual([dirA, dirB])
    } finally {
      rmSync(dirA, { recursive: true, force: true })
      rmSync(dirB, { recursive: true, force: true })
    }
  })

  it('deduplicates repeated --fixes-dir values and keeps first-seen order', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-runcli-dedupe-'))
    try {
      writeCatalog(dir)
      const { logger, summaries } = makeLogger()
      const code = await runCli({
        argv: ['--fixes-dir', dir, '--fixes-dir', `${dir},${dir}`],
        logger,
        fetchImpl,
      })
      expect(code).toBe(0)
      // The same directory named three ways audits once: total is the
      // one catalog's 3 missions, not 9.
      expect(summaries[0].payload.fixesDirs).toBe(dir)
      expect(summaries[0].payload.total).toBe(3)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('stale-app tiers log info like stale-chart tiers (non-Helm branch of the log loop)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'freshness-runcli-'))
    try {
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'install-manifest.json'), JSON.stringify({
        metadata: { projectVersion: 'v1.0.0', sourceUrls: { repo: 'https://github.com/example/project' } },
        mission: { steps: [{ description: 'kubectl apply -f https://example.com/install.yaml' }] },
      }))
      const { logger, infos, summaries } = makeLogger()
      const ghLatest = async () => 'v1.4.0'
      const code = await runCli({
        argv: ['--fixes-dir', dir],
        logger,
        fetchImpl,
        ghLatest,
      })
      expect(code).toBe(0)
      expect(summaries[0].payload).toMatchObject({ total: 1, 'stale-app': 1 })
      expect(infos).toHaveLength(1)
      expect(infos[0]).toMatchObject({ message: 'stale pin' })
      expect(infos[0].fields).toMatchObject({ file: 'install-manifest.json', pinned: 'v1.0.0', latest: 'v1.4.0' })
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

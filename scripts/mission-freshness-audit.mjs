#!/usr/bin/env node
/**
 * mission-freshness-audit.mjs
 *
 * Catalog freshness audit: compares every `fixes/cncf-install/*.json`
 * mission's pinned install version against the artifact it actually
 * names — the Helm chart repository the mission's own `helm repo add`
 * step adds (fetched `<repo>/index.yaml`), falling back to the GitHub
 * repo recorded in `metadata.sourceUrls.repo` (`releases/latest`) for
 * non-Helm missions. Implements the audit whose 2026-12-04 results are
 * filed in issue #3975 (26 unresolvable pins, 46 resolvable-but-stale
 * chart pins, 65 app-version drifts), so the finding can be re-run on
 * schedule instead of by hand.
 *
 * Design notes:
 * - Network calls are made ONLY when the script runs as a CLI (its
 *   `main()`); the exported `auditCatalog()`/`compareVersions()`/
 *   `extractHelmPin()` functions are pure and unit-tested against
 *   fixture indexes, following the split `mission-safety-scan.mjs`
 *   established.
 * - The GitHub `releases/latest` fallback reads GITHUB_TOKEN from the
 *   environment when present (60/hour anonymous vs 5,000/hour
 *   authenticated; the catalog's ~100 non-Helm missions exhaust the
 *   anonymous budget mid-run, which classifies real drift as
 *   `unknown`). CI wiring that exports the token belongs to the
 *   workflows lane. The summary record and JSON report carry a `ghAuth`
 *   marker ('token' | 'anonymous') so a rate-limited run's tier counts
 *   can never be mistaken for an authenticated run's: two local runs
 *   minutes apart read 13 vs 0 stale-app and 93 vs 108 unknown on the
 *   same catalog, and nothing in either record said why.
 * - Version comparison is semver-shaped, v-prefix tolerant (helm
 *   constraints accept a leading `v`), and prerelease-suffixed latest
 *   versions (alpha/beta/rc) are reported but never counted as the
 *   upgrade target, matching how the #3970/#3971 refreshes chose pins.
 * - Emits one bounded JSON summary line via `scripts/lib/logger.mjs`
 *   `summary()` (`mission-freshness-audit-summary`: counts per tier),
 *   matching the convention of `validate-schema.mjs` and
 *   `mission-safety-scan.mjs`.
 *
 * This is intentionally a STANDALONE, unit-tested script — it does not
 * add or modify any `.github/workflows/**` file. Wiring it into a
 * scheduled job requires the GitHub App `workflows` permission, which
 * this lane's token cannot push. A lane that holds it can run:
 *
 *   - name: Mission freshness audit
 *     run: node scripts/mission-freshness-audit.mjs --fixes-dir fixes/cncf-install --report-out /tmp/freshness.json
 *
 * Exit code 0 always: the audit reports, it does not gate. Callers
 * that want a gate can diff the JSON report against a baseline.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from './lib/logger.mjs'

const log = createLogger('mission_freshness_audit')

/**
 * Parse a version string into a comparable [major, minor, patch] tuple.
 * Returns null when the string is not version-shaped (e.g. "flag",
 * "latest", "") so callers can classify as unknown rather than guess.
 */
export function parseVersion(v) {
  if (typeof v !== 'string') return null
  const m = v.trim().match(/^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/)
  if (!m) return null
  return [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)]
}

/**
 * True when a latest-version string is a prerelease (alpha/beta/rc/
 * test/bogus marker). Prerelease latests are reported as-is but not
 * treated as the stable upgrade target.
 */
export function isPrerelease(v) {
  return /[.-](alpha|beta|rc\d*|pre\d*|test\.|bogus)/i.test(String(v || ''))
}

/**
 * True when the [major, minor, patch] tuple `a` is at least `b`,
 * compared numerically component by component. Comparing the arrays
 * with >= directly would coerce them to comma-joined strings and
 * compare lexicographically ("1,2,0" >= "1,10,0" is true), so a pin
 * behind a two-digit-minor prerelease would read as current.
 */
function tupleAtLeast(a, b) {
  if (a[0] !== b[0]) return a[0] > b[0]
  if (a[1] !== b[1]) return a[1] > b[1]
  return a[2] >= b[2]
}

/**
 * Compare a pinned version against the latest available version.
 * Returns one of: 'current' | 'stale' | 'behind-prerelease' | 'unknown'.
 */
export function compareVersions(pinned, latest) {
  const p = parseVersion(pinned)
  const l = parseVersion(latest)
  if (!p || !l) return 'unknown'
  if (isPrerelease(latest)) return tupleAtLeast(p, l) ? 'current' : 'behind-prerelease'
  if (tupleAtLeast(p, l)) {
    return 'current'
  }
  return 'stale'
}

/**
 * Extract the Helm pin from a mission body: the `helm repo add <name> <url>`
 * URL plus the `helm install <rel> <name>/<chart> ... --version <ver>` chart
 * and version. Returns null when the mission has no helm install command.
 */
export function extractHelmPin(missionJson) {
  const text = JSON.stringify(missionJson).replace(/\\n/g, ' ')
  const repo = text.match(/helm repo add \S+ (https:\/\/[^\s"`,]+)/)
  const install = text.match(/helm install \S+ (\S+)\/(\S+)[^`]*?--version[= ]([\w.\-]+)/)
  if (!install) return null
  return {
    repoUrl: repo ? repo[1].replace(/\/+$/, '') : null,
    chart: install[2],
    pinned: install[3],
  }
}

/**
 * Decide whether a pinned version resolves against a chart's published
 * version list. Semver-equivalent: a leading `v` on either side, or the
 * k8up-style `<chart>-<version>` full-name form, still resolves.
 */
export function pinResolves(pinned, versions) {
  const norm = (v) => String(v).trim().replace(/^v/i, '')
  const p = norm(pinned)
  if (versions.some((v) => norm(v) === p)) return true
  if (p.includes('-')) {
    const tail = p.split('-').pop()
    if (/^\d/.test(tail) && versions.some((v) => norm(v) === tail || norm(v).endsWith(tail))) {
      return true
    }
  }
  return false
}

/**
 * Find the latest stable (non-prerelease) version in a chart index
 * entries array (index entries are newest-first per Helm convention).
 */
export function latestStable(versions) {
  for (const v of versions) {
    if (!isPrerelease(v)) return v
  }
  return versions[0] ?? null
}

async function fetchChartIndex(url, fetchImpl) {
  try {
    const res = await fetchImpl(`${url}/index.yaml`)
    if (!res.ok) return null
    const body = await res.text()
    // Minimal YAML subset parse for the entries block we need: chart name
    // followed by version lines. Avoids importing a YAML parser for the
    // common flat layout; falls back to null on unexpected shapes.
    return body
  } catch {
    return null
  }
}

/**
 * Extract the version list for one chart from an index.yaml body.
 * Handles the standard `entries:\n  <chart>:\n  - version: X` layout.
 *
 * Chart entries are one-item-per-version list blocks; everything indented
 * deeper than the entry items belongs to a nested mapping (dependencies,
 * annotations, maintainers) and is NOT a chart version. Matching deeper
 * lines anyway mis-resolves the latest version from foreign sections:
 * the kaito workspace chart's dependency list (flux2 2.16.3) was reported
 * as the workspace chart's latest, and argo-cd matched a dependency
 * version the same way. Only lines that open an entry item (or continue
 * one at item depth, e.g. `appVersion` siblings) count.
 */
export function chartVersionsFromIndexBody(body, chart) {
  if (typeof body !== 'string') return []
  const lines = body.split('\n')
  const versions = []
  let inChart = false
  let inEntries = false
  for (const line of lines) {
    if (/^entries:/.test(line)) {
      inEntries = true
      continue
    }
    if (inEntries && !/^ /.test(line) && line.trim() !== '') {
      inEntries = false
      inChart = false
    }
    if (inEntries) {
      const chartHeader = line.match(/^ {2}([\w.-]+):/)
      if (chartHeader) {
        inChart = chartHeader[1] === chart
        continue
      }
      if (inChart) {
        // Entry-item lines only: `  - version: X` (a new item) or the
        // `    version: X` sibling that completes an item opened by another
        // key (`  - annotations:` … `    version: X`). Deeper
        // `      version:` lines are nested-block values (dependencies,
        // annotations) and must not count as chart versions: the kaito
        // workspace chart's flux2 dependency 2.16.3 was mis-read as the
        // chart's latest that way.
        const itemOpen = line.match(/^ {2}- /)
        const itemField = line.match(/^ {4}(?! )\w[\w.-]*:\s*["']?([\w.\-]*)["']?/)
        const isVersionKey =
          (itemOpen && /- version:/.test(line)) ||
          (!itemOpen && itemField && /^ {4}version:/.test(line))
        if (isVersionKey) {
          const vm = line.match(/version:\s*["']?([\w.\-]+)["']?/)
          if (vm) versions.push(vm[1])
        }
      }
    }
  }
  return versions
}

/**
 * Audit every mission in a fixes directory.
 * fetchImpl is injectable for tests (default: global fetch).
 * ghLatest is injectable for tests: (repo) => Promise<tag|null>.
 * env is injectable for tests (default: process.env): the auth mode it
 * selects is reported back as ghAuth, so a rate-limited anonymous run's
 * counts cannot be mistaken for an authenticated run's.
 */
export async function auditCatalog(
  fixesDir,
  { fetchImpl = fetch, ghLatest = null, now = () => new Date(), env = process.env } = {}
) {
  const files = existsSync(fixesDir)
    ? readdirSync(fixesDir).filter((f) => f.endsWith('.json')).sort()
    : []
  const results = []
  const indexCache = new Map()

  // 'token' | 'anonymous': recorded in the report and the summary record
  // because the two modes read very different tier counts at the same
  // catalog state (60/hour anonymous exhausts mid-catalog).
  const ghAuth = env.GITHUB_TOKEN ? 'token' : 'anonymous'
  const ghHeaders = { Accept: 'application/vnd.github+json' }
  // Anonymous api.github.com allows 60 requests/hour per IP; the catalog
  // has ~100 non-Helm missions, so an unauthenticated run exhausts the
  // budget mid-catalog and classifies every remaining mission
  // `unknown` with reason `no latest release` even when the repo has
  // releases. CI and local callers that export GITHUB_TOKEN get the
  // 5,000/hour authenticated budget and a truthful tier count.
  if (ghAuth === 'token') {
    ghHeaders.Authorization = `Bearer ${env.GITHUB_TOKEN}`
  }
  const defaultGhLatest = async (repo) => {
    try {
      const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: ghHeaders,
      })
      if (!res.ok) return null
      const d = await res.json()
      return d.tag_name || null
    } catch {
      return null
    }
  }
  const latest = ghLatest || defaultGhLatest

  for (const file of files) {
    let mission
    try {
      mission = JSON.parse(readFileSync(join(fixesDir, file), 'utf8'))
    } catch {
      results.push({ file, tier: 'unknown', reason: 'unparseable json' })
      continue
    }
    const pin = extractHelmPin(mission)
    if (pin) {
      if (!pin.repoUrl) {
        results.push({ file, tier: 'unknown', reason: 'helm install without helm repo add url' })
        continue
      }
      let body = indexCache.get(pin.repoUrl)
      if (body === undefined) {
        body = await fetchChartIndex(pin.repoUrl, fetchImpl)
        indexCache.set(pin.repoUrl, body)
      }
      if (body === null) {
        results.push({ file, tier: 'unknown', reason: `chart index unreachable: ${pin.repoUrl}` })
        continue
      }
      const versions = chartVersionsFromIndexBody(body, pin.chart)
      if (versions.length === 0) {
        results.push({ file, tier: 'unknown', reason: `chart not in index: ${pin.chart}` })
        continue
      }
      const top = latestStable(versions)
      if (!pinResolves(pin.pinned, versions)) {
        results.push({
          file, tier: 'broken', chart: pin.chart, pinned: pin.pinned, latest: top,
          reason: 'pinned version not in chart index',
        })
        continue
      }
      const cmp = compareVersions(pin.pinned, top)
      if (cmp === 'stale') {
        results.push({ file, tier: 'stale-chart', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else if (cmp === 'behind-prerelease') {
        results.push({ file, tier: 'behind-prerelease', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else if (cmp === 'current') {
        results.push({ file, tier: 'current', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else {
        results.push({ file, tier: 'unknown', chart: pin.chart, pinned: pin.pinned, latest: top })
      }
      continue
    }

    // Non-Helm mission: compare metadata.projectVersion against the GitHub latest release.
    const repo = mission?.metadata?.sourceUrls?.repo?.replace('https://github.com/', '').replace(/\/+$/, '')
    const pv = mission?.metadata?.projectVersion
    if (!repo || !pv) {
      results.push({ file, tier: 'unknown', reason: 'no helm pin and no repo/projectVersion' })
      continue
    }
    const tag = await latest(repo)
    if (!tag) {
      results.push({ file, tier: 'unknown', reason: `no latest release for ${repo}` })
      continue
    }
    const cmp = compareVersions(pv, tag)
    if (cmp === 'stale') {
      results.push({ file, tier: 'stale-app', pinned: pv, latest: tag, repo })
    } else if (cmp === 'behind-prerelease') {
      results.push({ file, tier: 'behind-prerelease', pinned: pv, latest: tag, repo })
    } else {
      results.push({ file, tier: cmp, pinned: pv, latest: tag, repo })
    }
  }

  const counts = {}
  for (const r of results) counts[r.tier] = (counts[r.tier] || 0) + 1
  return { generatedAt: now().toISOString(), ghAuth, counts, results }
}

/**
 * CLI entry, exported for in-process testing. Matches the runCli convention
 * of the sibling scripts rolled out under #3398 (fuzz-mission-scanner
 * #3399, fuzz-json-fixtures #3400, render-step-summary #3401,
 * render-ci-step-summary #3402, mission-content-validation #3406): v8 does
 * not attribute subprocess coverage back to the parent, so main() has to be
 * importable and injectable before its lines can be measured.
 *
 * Behavior is identical to the previous inline main(): argv parsing
 * (--fixes-dir, --report-out), the broken/stale log loop, the
 * mission-freshness-audit-summary structured event (what
 * .github/workflows/mission-freshness-audit.yml pipes into
 * render-ci-step-summary.mjs), and the --report-out JSON write. Returns a
 * POSIX exit code (always 0: reporting tool, never fails the pipeline).
 *
 * `argv`, `logger`, `writeFile`, `now` and `fetchImpl`/`ghLatest`/`env`
 * (passed through to auditCatalog) are injectable so tests can drive the
 * CLI path without spawning a process or touching the network.
 */
export async function runCli({
  argv = process.argv.slice(2),
  logger = log,
  writeFile = writeFileSync,
  now = () => new Date(),
  fetchImpl = fetch,
  ghLatest = null,
  env = process.env,
} = {}) {
  const fixesDir = argValue(argv, '--fixes-dir') || 'fixes/cncf-install'
  const reportOut = argValue(argv, '--report-out')
  const report = await auditCatalog(fixesDir, { fetchImpl, ghLatest, now, env })
  for (const r of report.results) {
    if (r.tier === 'broken') {
      logger.warn('broken pin', { file: r.file, chart: r.chart, pinned: r.pinned, latest: r.latest })
    } else if (r.tier === 'stale-chart' || r.tier === 'stale-app') {
      logger.info('stale pin', { file: r.file, pinned: r.pinned, latest: r.latest })
    }
  }
  logger.summary('mission-freshness-audit-summary', {
    fixesDir,
    ghAuth: report.ghAuth,
    total: report.results.length,
    ...report.counts,
  })
  if (reportOut) {
    writeFile(reportOut, JSON.stringify(report, null, 2) + '\n')
    logger.info('report written', { path: reportOut })
  }
  return 0
}

function argValue(args, name) {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : null
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli().catch((err) => {
    log.error('audit failed', { error: String(err && err.message ? err.message : err) })
    process.exit(0) // reporting tool: never fail the pipeline
  })
}

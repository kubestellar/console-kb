#!/usr/bin/env node
/**
 * mission-freshness-audit.mjs
 *
 * Catalog freshness audit: compares every install mission's
 * (`fixes/cncf-install/*.json` and `fixes/platform-install/*.json`,
 * the catalog's two install-mission directories - issue #4388
 * widened the scope from cncf-install alone, which left the 65
 * platform-install missions with zero freshness coverage) pinned
 * install version against the artifact it actually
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
 * - Multiple directories: `--fixes-dir` may be repeated and/or carry a
 *   comma-separated list (`--fixes-dir fixes/cncf-install,fixes/platform-install`,
 *   the #4388 widened default). All directories' results merge into one
 *   report, and the tier rows are qualified with the directory they came
 *   from (`dir` on each result, mission file names still bare), because
 *   the two install directories carry two filename collisions today
 *   (`README.md` and `install-openeverest.json`).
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
 * - The `unknown` tier holds two populations with opposite responses
 *   (issue #4458, made visible by the #4388 widened scope): unpinned
 *   missions (UNPINNED_REASON - no version pin anywhere in the mission
 *   JSON, a catalog verdict; 36 of 65 platform-install missions on
 *   2026-12-25) and audit-side unknowns (rate limits, unreachable
 *   indexes, symbolic pins). Every unknown row carries a reason; a pin
 *   that exists but does not parse as a version gets its own
 *   `not version-shaped` reason rather than arriving reason-blank; and
 *   renderTierBody() splits the unknown detail table into the two
 *   sub-sections so the tracker body a responder triages names the
 *   split instead of burying it in 89 reason strings.
 * - Emits one bounded JSON summary line via `scripts/lib/logger.mjs`
 *   `summary()` (`mission-freshness-audit-summary`: counts per tier),
 *   matching the convention of `validate-schema.mjs` and
 *   `mission-safety-scan.mjs`.
 * - A second mode renders the tracking-issue body from a written report:
 *   `node scripts/mission-freshness-audit.mjs tier-body --report <path>`
 *   (see renderTierBody) - the tested half of #3975 step 3's
 *   "filing one issue per tier when the counts grow", whose workflow
 *   step needs the GitHub App workflows permission to land.
 *
 * This is intentionally a STANDALONE, unit-tested script — it does not
 * add or modify any `.github/workflows/**` file. Wiring it into a
 * scheduled job requires the GitHub App `workflows` permission, which
 * this lane's token cannot push. A lane that holds it can run:
 *
 *   - name: Mission freshness audit
 *     run: node scripts/mission-freshness-audit.mjs --report-out /tmp/freshness.json
 *
 * (No --fixes-dir needed since #4388: the default set is both install
 * directories. Pass --fixes-dir to narrow to one, repeatable or comma
 * separated.)
 *
 * Exit code 0 always: the audit reports, it does not gate. Callers
 * that want a gate can diff the JSON report against a baseline.
 */
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createLogger } from './lib/logger.mjs'
import { assertSafeFetchUrlLiteral } from './lib/url-fetch-guard.mjs'

const log = createLogger('mission_freshness_audit')

/**
 * The catalog's install-mission directories, the default audit scope
 * since issue #4388 widened it from `fixes/cncf-install` alone: the
 * audit previously covered only that one directory while the second
 * install-mission directory (`fixes/platform-install`, 65 missions)
 * sat outside every freshness detector - no automated check compared
 * its pinned chart versions against the indexes its own `helm repo
 * add` steps name, so its six broken missions (pinned versions no
 * longer present in the chart index) were invisible until someone
 * noticed the drift by hand (#4375 was filed that way).
 *
 * Exported so the multi-directory coverage drift test can pin the
 * default set (the slo-prose-refresh-wiring-doc-drift shape: while
 * the workflow invokes only one directory, the script's default set
 * must still include both, so the pushable half carries the intended
 * scope).
 */
export const DEFAULT_FIXES_DIRS = ['fixes/cncf-install', 'fixes/platform-install']

/**
 * The reason string auditCatalog() stamps on a mission that carries no
 * version pin anywhere in its JSON (no helm `--version`, no
 * `metadata.projectVersion` with a `metadata.sourceUrls.repo`). Exported
 * so renderTierBody() can split the unknown tier's two populations on
 * the exact string the audit writes (never a copy of it) and the drift
 * suites can pin the coupling: this row is a catalog verdict (the
 * mission installs whatever its chart or repo serves at run time), not
 * an audit-side limitation, and no auth mode or retry reclassifies it
 * (issue #4458 - the widened #4388 scope made this population the
 * majority of the unknown tier: 38 of 89 rows on 2026-12-25, 36 of
 * them in fixes/platform-install, 82% of that directory's rows).
 */
export const UNPINNED_REASON = 'no helm pin and no repo/projectVersion'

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

/**
 * SSRF guard for the chart-index fetch (CWE-918, issue #4319): the URL is
 * contributor-controlled mission content (`helm repo add <name> <url>` in
 * any `fixes/cncf-install/*.json`), and the audit runs unattended on a
 * schedule with no human review between a PR merge and this fetch, so a
 * mission naming `http://169.254.169.254` or `http://10.0.0.5` would make
 * the runner probe that host. This is the same URL class
 * `lib/helm-sources.mjs`'s checkHelmRepoUrl guards for the generators
 * (#3668's fix); this third `${repoUrl}/index.yaml` fetch site was added
 * two months after that fix and bypassed it.
 *
 * The literal-only variant (`assertSafeFetchUrlLiteral`) is the right scope
 * here rather than the DNS-resolving `isSafeFetchUrl`: the fetch goes
 * through the caller's injectable `fetchImpl` (the test seam; the workflow
 * uses the global `fetch`), so the connection's own DNS resolution is not
 * one this module controls or pins - `safeFetch` cannot be threaded through
 * the seam without removing it. The literal check still rejects every
 * scheme other than http(s), `localhost`, and loopback/private/link-local/
 * metadata/cloud-CGNAT IP literals (bracketed IPv6 included), which is the
 * same boundary `mission-content-validation.mjs`'s curl probe draws for its
 * own injectable-fetch seam. A DNS-rebinding hostname (public name that
 * resolves privately at connect time) is the tracked residual gap the
 * generators' `safeFetch` closes on their own fetch path.
 *
 * A rejected URL returns null, which `auditCatalog` classifies as
 * `unknown` with a chart-index-unreachable reason - never `broken`, the
 * same polarity an unreachable public chart repo already carries: a
 * guard rejection is an audit-side refusal, not a catalog verdict.
 *
 * Exported so the guard's placement (before any network I/O) and its
 * rejection polarity are pinned by unit tests.
 *
 * @param {string} url - the repo URL from extractHelmPin
 * @returns {boolean} true when `${url}/index.yaml` may be fetched
 */
export function isSafeChartIndexUrl(url) {
  try {
    assertSafeFetchUrlLiteral(`${url}/index.yaml`)
    return true
  } catch {
    return false
  }
}

async function fetchChartIndex(url, fetchImpl) {
  if (!isSafeChartIndexUrl(url)) return null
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
 * Audit every mission in a fixes directory. Results carry the
 * directory they came from (`dir`) so a merged multi-directory report
 * can disambiguate the filename collisions the two install
 * directories share (#4388).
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
      results.push({ dir: fixesDir, file, tier: 'unknown', reason: 'unparseable json' })
      continue
    }
    const pin = extractHelmPin(mission)
    if (pin) {
      if (!pin.repoUrl) {
        results.push({ dir: fixesDir, file, tier: 'unknown', reason: 'helm install without helm repo add url' })
        continue
      }
      let body = indexCache.get(pin.repoUrl)
      if (body === undefined) {
        body = await fetchChartIndex(pin.repoUrl, fetchImpl)
        indexCache.set(pin.repoUrl, body)
      }
      if (body === null) {
        results.push({ dir: fixesDir, file, tier: 'unknown', reason: `chart index unreachable: ${pin.repoUrl}` })
        continue
      }
      const versions = chartVersionsFromIndexBody(body, pin.chart)
      if (versions.length === 0) {
        results.push({ dir: fixesDir, file, tier: 'unknown', reason: `chart not in index: ${pin.chart}` })
        continue
      }
      const top = latestStable(versions)
      if (!pinResolves(pin.pinned, versions)) {
        results.push({
          dir: fixesDir, file, tier: 'broken', chart: pin.chart, pinned: pin.pinned, latest: top,
          reason: 'pinned version not in chart index',
        })
        continue
      }
      const cmp = compareVersions(pin.pinned, top)
      if (cmp === 'stale') {
        results.push({ dir: fixesDir, file, tier: 'stale-chart', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else if (cmp === 'behind-prerelease') {
        results.push({ dir: fixesDir, file, tier: 'behind-prerelease', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else if (cmp === 'current') {
        results.push({ dir: fixesDir, file, tier: 'current', chart: pin.chart, pinned: pin.pinned, latest: top })
      } else {
        // A pin that exists but does not parse as a version (the
        // symbolic forms: `latest`, `redirect`, `server`, `main`).
        // Carries a reason since #4458 so the row is distinguishable
        // in the unknown tier's detail table from the unpinned and
        // audit-side populations instead of arriving reason-blank.
        results.push({
          dir: fixesDir,
          file,
          tier: 'unknown',
          reason: `pinned value not version-shaped: ${pin.pinned}`,
          chart: pin.chart,
          pinned: pin.pinned,
          latest: top,
        })
      }
      continue
    }

    // Non-Helm mission: compare metadata.projectVersion against the GitHub latest release.
    const repo = mission?.metadata?.sourceUrls?.repo?.replace('https://github.com/', '').replace(/\/+$/, '')
    const pv = mission?.metadata?.projectVersion
    if (!repo || !pv) {
      results.push({ dir: fixesDir, file, tier: 'unknown', reason: UNPINNED_REASON })
      continue
    }
    const tag = await latest(repo)
    if (!tag) {
      results.push({ dir: fixesDir, file, tier: 'unknown', reason: `no latest release for ${repo}` })
      continue
    }
    const cmp = compareVersions(pv, tag)
    if (cmp === 'stale') {
      results.push({ dir: fixesDir, file, tier: 'stale-app', pinned: pv, latest: tag, repo })
    } else if (cmp === 'behind-prerelease') {
      results.push({ dir: fixesDir, file, tier: 'behind-prerelease', pinned: pv, latest: tag, repo })
    } else if (cmp === 'unknown') {
      // Same #4458 reason-blank fix as the Helm arm: a projectVersion
      // that does not parse as a version is a row the responder must
      // be able to tell apart from a rate-limited lookup.
      results.push({
        dir: fixesDir,
        file,
        tier: 'unknown',
        reason: `projectVersion not version-shaped: ${pv}`,
        pinned: pv,
        latest: tag,
        repo,
      })
    } else {
      results.push({ dir: fixesDir, file, tier: cmp, pinned: pv, latest: tag, repo })
    }
  }

  const counts = {}
  for (const r of results) counts[r.tier] = (counts[r.tier] || 0) + 1
  return { generatedAt: now().toISOString(), ghAuth, counts, results }
}

/**
 * Audit every mission in a LIST of fixes directories and merge the
 * results into one report (issue #4388: the catalog has two
 * install-mission directories, and the weekly audit covered only
 * `fixes/cncf-install`, leaving `fixes/platform-install`'s 65 missions
 * with zero freshness coverage - six of them broken, pinned to chart
 * versions no longer present in their indexes).
 *
 * The merge is one report, not a list of reports, because the tracker
 * the workflow files from it is ONE deduplicated `Catalog freshness:`
 * issue: tier counts are summed across directories, every result row
 * carries the `dir` it came from (the two install directories share
 * filename collisions today - `README.md` and
 * `install-openeverest.json` - so the file name alone does not
 * identify a mission), and `fixesDirs` records the audited set so the
 * summary event and the report artifact both name the scope.
 *
 * The `now` and `ghAuth` values come from the FIRST directory's run
 * (one clock, one auth mode: the run is one process with one
 * GITHUB_TOKEN, and per-directory timestamps would imply per-directory
 * runs that never happened).
 *
 * Seams are the same as auditCatalog's, passed through unchanged.
 */
export async function auditCatalogs(
  fixesDirs,
  { fetchImpl = fetch, ghLatest = null, now = () => new Date(), env = process.env } = {}
) {
  const results = []
  let counts = {}
  let generatedAt = null
  let ghAuth = null
  for (const fixesDir of fixesDirs) {
    const report = await auditCatalog(fixesDir, { fetchImpl, ghLatest, now, env })
    if (generatedAt === null) {
      generatedAt = report.generatedAt
      ghAuth = report.ghAuth
    }
    results.push(...report.results)
    for (const [tier, count] of Object.entries(report.counts)) {
      counts[tier] = (counts[tier] || 0) + count
    }
  }
  return { generatedAt, ghAuth, fixesDirs, counts, results }
}

/**
 * Renders the markdown body for the catalog-freshness tracking
 * issue/comment from the JSON report the audit writes (--report-out).
 *
 * The rendering half of issue #3975's proposed action step 3 ("a weekly
 * workflow running the audit and filing one issue per tier when the
 * counts grow"): the workflow half (a step in
 * .github/workflows/mission-freshness-audit.yml that files or comments
 * on one deduplicated issue with this body) needs the GitHub App
 * workflows permission, so the renderer is landed here, testable and
 * ready, exactly the script-half-first shape the alert canary and the
 * startup-failure patrol took.
 *
 * Rendering rules:
 * - a Detail table (repository, detected, GitHub auth, audit run) so the
 *   reader can tell which run and which auth mode produced the counts
 *   (the ghAuth marker's whole point: an anonymous, rate-limited run
 *   reads very different counts at the same catalog state);
 * - an audited-directories line naming the report's `fixesDirs` (the
 *   #4388 multi-directory scope; a report that predates it or names no
 *   set renders the single cncf-install scope it was produced with);
 * - a per-tier counts table covering every tier the report names, so a
 *   tier shrinking to zero is visible, not just the tiers that grew;
 * - one detail table per action tier (broken, stale-chart, stale-app,
 *   behind-prerelease, unknown), mission-file rows (directory-qualified
 *   when the report carries `dir`, the collision-disambiguation #4388
 *   added) with pinned/latest
 *   columns; `current` gets no detail table (it is the healthy majority
 *   and its rows would bury the actionable ones);
 * - mission file names, chart names, reasons and repo slugs are escaped
 *   with mdEscapeTierField before interpolation: they are
 *   catalog-controlled strings rendered into an auto-filed issue, the
 *   same rule the patrol body and workflow-failure-notify bodies carry.
 *
 * Pure: no network, no filesystem, no clock - `now` is injectable and
 * defaults to the same UTC shape the sibling bodies use.
 *
 * @param {object} options
 * @param {object} options.report - the audit's JSON report (shape:
 *   { generatedAt, ghAuth, counts, results })
 * @param {string} options.repository - e.g. "kubestellar/console-kb"
 * @param {string} [options.now] - timestamp line, overridable by tests
 * @param {string} [options.auditRunUrl] - link to the audit run that
 *   produced the report, appended when set
 * @returns {string}
 */
export function renderTierBody({
  report,
  repository,
  now = new Date().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
  auditRunUrl = '',
} = {}) {
  const lines = [
    '## Catalog freshness audit',
    '',
    'The weekly Mission Freshness Audit compared every install mission’s pinned install version against the artifact it names. The action tiers below are the remediation work list.',
    '',
    `Audited directories: ${report.fixesDirs ? report.fixesDirs.map((d) => `\`${mdEscapeTierField(String(d))}\``).join(', ') : '`fixes/cncf-install`'}.`,
    '',
    '| Detail | Value |',
    '|--------|-------|',
    `| **Repository** | \`${mdEscapeTierField(repository)}\` |`,
    `| **Detected** | ${now} |`,
    `| **GitHub auth** | \`${mdEscapeTierField(String(report.ghAuth ?? 'unknown'))}\` |`,
  ]
  if (auditRunUrl) {
    lines.push(`| **Audit run** | ${auditRunUrl} |`)
  }
  lines.push('')

  const tiers = tierOrderForCounts(report.counts)
  lines.push('| Tier | Missions |', '|------|----------|')
  for (const tier of tiers) {
    lines.push(`| \`${tier}\` | ${report.counts[tier] ?? 0} |`)
  }
  lines.push('', `**${report.results.length} mission(s) audited.**`, '')

  const TIER_COLUMNS = {
    broken: ['Mission', 'Chart', 'Pinned', 'Latest'],
    'stale-chart': ['Mission', 'Chart', 'Pinned', 'Latest'],
    'stale-app': ['Mission', 'Repo', 'Pinned', 'Latest'],
    'behind-prerelease': ['Mission', 'Chart or repo', 'Pinned', 'Latest'],
    unknown: ['Mission', 'Reason'],
  }
  for (const tier of tiers) {
    const rows = report.results.filter((r) => r.tier === tier)
    if (tier === 'current' || rows.length === 0) continue
    lines.push(`### Tier: \`${tier}\` (${rows.length})`, '')
    if (tier === 'unknown') {
      // The unknown tier holds two populations the remediation line
      // below must not conflate (the #4458 finding): missions with no
      // version pin anywhere in their JSON (the reason
      // UNPINNED_REASON names - a structural property of the mission
      // that no amount of GitHub auth or chart-index reachability
      // fixes: the mission installs whatever the chart serves at run
      // time), and audit-side unknowns (rate-limited or dead lookups,
      // indexes that cannot be fetched, symbolic pins that do not
      // parse as versions). Splitting the detail table into the two
      // sub-sections keeps every row visible while making the split
      // the responder triages on explicit in the body itself, not
      // something to rediscover by reading 89 reason strings.
      const unpinnedRows = rows.filter((r) => r.reason === UNPINNED_REASON)
      const auditSideRows = rows.filter((r) => r.reason !== UNPINNED_REASON)
      lines.push(`#### Unpinned missions (${unpinnedRows.length})`, '')
      lines.push(
        'No version pin exists anywhere in the mission JSON - there is nothing to compare, so no auth mode or retry reclassifies these rows. Each one installs whatever its chart or repo serves at run time.',
        '',
      )
      pushUnknownRows(lines, unpinnedRows)
      lines.push(`#### Audit-side unknowns (${auditSideRows.length})`, '')
      pushUnknownRows(lines, auditSideRows)
      lines.push('')
      continue
    }
    const columns = TIER_COLUMNS[tier] ?? ['Mission', 'Reason']
    lines.push(`| ${columns.join(' | ')} |`)
    lines.push(`| ${columns.map(() => '---').join(' | ')} |`)
    for (const r of rows) {
      // The mission cell carries the directory it came from when the
      // report names one (#4388's merged multi-directory reports: the
      // two install directories share filename collisions - README.md
      // and install-openeverest.json today - so a bare file name does
      // not identify a mission). Old single-dir reports (no dir field)
      // render exactly as before.
      const file = r.dir ? `${r.dir}/${r.file}` : (r.file ?? '')
      const mission = `\`${mdEscapeTierField(file)}\``
      if (tier === 'unknown' || !TIER_COLUMNS[tier]) {
        lines.push(`| ${mission} | ${mdEscapeTierField(r.reason ?? '')} |`)
      } else if (tier === 'stale-app') {
        lines.push(
          `| ${mission} | ${mdEscapeTierField(r.repo ?? '')} | \`${mdEscapeTierField(r.pinned ?? '')}\` | \`${mdEscapeTierField(r.latest ?? '')}\` |`,
        )
      } else if (tier === 'behind-prerelease') {
        lines.push(
          `| ${mission} | ${mdEscapeTierField(r.chart ?? r.repo ?? '')} | \`${mdEscapeTierField(r.pinned ?? '')}\` | \`${mdEscapeTierField(r.latest ?? '')}\` |`,
        )
      } else {
        lines.push(
          `| ${mission} | ${mdEscapeTierField(r.chart ?? '')} | \`${mdEscapeTierField(r.pinned ?? '')}\` | \`${mdEscapeTierField(r.latest ?? '')}\` |`,
        )
      }
    }
    lines.push('')
  }

  lines.push(
    'Remediation follows the method of [issue #3975](https://github.com/kubestellar/console-kb/issues/3975): fix `broken` first (the install command does not run), then `stale-chart`/`stale-app` (pin to the current chart line or release, writing the sequential upgrade path where upstream requires it). The `unknown` tier holds two populations with opposite responses: the unpinned missions above are a catalog verdict (no version pin exists in the mission JSON, so the mission installs whatever its chart or repo serves at run time - auth mode and retries cannot reclassify them), while the audit-side unknowns are limitations of the run, not catalog verdicts - a rate-limited anonymous run classifies real drift as `unknown` (see the GitHub auth row above).',
    '',
    '---',
    '*This issue was automatically created by the Mission Freshness Audit workflow.*',
  )
  return `${lines.join('\n')}\n`
}

/**
 * Renders one unknown-population detail table (the two sub-sections
 * the unknown tier splits into since #4458). Shared by the unpinned
 * and audit-side sub-sections so the two tables cannot drift apart in
 * shape; `rows` is already filtered to one population by the caller.
 * @param {string[]} lines - the body lines accumulated so far (mutated)
 * @param {object[]} rows - the population's result rows
 * @returns {void}
 */
function pushUnknownRows(lines, rows) {
  lines.push('| Mission | Reason |', '| --- | --- |')
  for (const r of rows) {
    const file = r.dir ? `${r.dir}/${r.file}` : (r.file ?? '')
    lines.push(`| \`${mdEscapeTierField(file)}\` | ${mdEscapeTierField(r.reason ?? '')} |`)
  }
  lines.push('')
}

/**
 * The display order for the counts table: the action tiers the report
 * is filed for first, then `current` (the healthy majority), then any
 * tier name the report carries that the orderings above do not know
 * (a future tier added to auditCatalog renders instead of vanishing).
 * @param {object} counts
 * @returns {string[]}
 */
function tierOrderForCounts(counts) {
  const known = ['broken', 'stale-chart', 'stale-app', 'behind-prerelease', 'unknown', 'current']
  const order = known.filter((t) => Object.prototype.hasOwnProperty.call(counts, t))
  for (const t of Object.keys(counts)) {
    if (!order.includes(t)) order.push(t)
  }
  return order
}

/**
 * Escapes a value for interpolation into a markdown table cell. Local
 * twin of `mdEscapeField` in `scripts/lib/startup-failure-patrol.mjs`
 * (tap #836's hardening): catalog-controlled strings - mission file
 * names, chart names, reasons - are rendered into an auto-filed issue
 * and must not be able to break out of the inline-code span, split a
 * table row, or plant live link syntax. Escapes `& < > \` [ ]` as HTML
 * entities and `|` as `\|`.
 * @param {string} value
 * @returns {string}
 */
function mdEscapeTierField(value) {
  if (typeof value !== 'string') return ''
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('`', '&#96;')
    .replaceAll('[', '&#91;')
    .replaceAll(']', '&#93;')
    .replaceAll('|', '\\|')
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
 * (--fixes-dir, repeatable and comma-separated since #4388, and
 * --report-out), the broken/stale log loop, the
 * mission-freshness-audit-summary structured event (what
 * .github/workflows/mission-freshness-audit.yml pipes into
 * render-ci-step-summary.mjs), and the --report-out JSON write. Returns a
 * POSIX exit code (always 0: reporting tool, never fails the pipeline).
 *
 * The `tier-body` mode is the second CLI mode: it renders the tracking
 * issue/comment body from a report JSON file (--report, the artifact the
 * workflow already uploads) and writes it to stdout, for the workflow
 * half of #3975's step 3 to file. It reads REPOSITORY from the env
 * (required), NOW and AUDIT_RUN_URL optionally, exactly the env contract
 * workflow-failure-notify.mjs's body modes use. It spawns no processes
 * (so no new .github/exec-sites.txt entry) and never touches the
 * network. Exit 0 on success; 1 on a missing env var, a missing
 * --report path, or unparseable report JSON, so a broken render fails
 * the calling step instead of filing an empty issue.
 *
 * `argv`, `logger`, `writeFile`, `now` and `fetchImpl`/`ghLatest`/`env`
 * (passed through to auditCatalog) are injectable so tests can drive the
 * CLI path without spawning a process or touching the network.
 */
export async function runCli({
  argv = process.argv.slice(2),
  logger = log,
  writeFile = writeFileSync,
  readFile = readFileSync,
  stdout = process.stdout,
  now = () => new Date(),
  fetchImpl = fetch,
  ghLatest = null,
  env = process.env,
} = {}) {
  const mode = argv[0] ?? 'audit'
  if (mode === 'tier-body') {
    const repository = env.REPOSITORY
    if (!repository) {
      process.stderr.write('mission-freshness-audit.mjs: tier-body: missing required env var REPOSITORY\n')
      return 1
    }
    const reportPath = argValue(argv, '--report')
    if (!reportPath) {
      process.stderr.write('mission-freshness-audit.mjs: tier-body: missing --report <path>\n')
      return 1
    }
    let raw
    try {
      raw = readFile(reportPath, 'utf8')
    } catch (err) {
      process.stderr.write(`mission-freshness-audit.mjs: tier-body: cannot read report '${reportPath}': ${err instanceof Error ? err.message : String(err)}\n`)
      return 1
    }
    let report
    try {
      report = JSON.parse(raw)
    } catch (err) {
      process.stderr.write(`mission-freshness-audit.mjs: tier-body: report is not valid JSON: ${err instanceof Error ? err.message : String(err)}\n`)
      return 1
    }
    if (!report || typeof report !== 'object' || !Array.isArray(report.results) || typeof report.counts !== 'object') {
      process.stderr.write('mission-freshness-audit.mjs: tier-body: report is not an audit report (expected generatedAt/ghAuth/counts/results)\n')
      return 1
    }
    stdout.write(
      renderTierBody({
        report,
        repository,
        now: env.NOW || now().toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC'),
        auditRunUrl: env.AUDIT_RUN_URL || '',
      }),
    )
    return 0
  }

  const fixesDirs = argValues(argv, '--fixes-dir', DEFAULT_FIXES_DIRS)
  const reportOut = argValue(argv, '--report-out')
  const report = await auditCatalogs(fixesDirs, { fetchImpl, ghLatest, now, env })
  for (const r of report.results) {
    if (r.tier === 'broken') {
      logger.warn('broken pin', { file: r.file, chart: r.chart, pinned: r.pinned, latest: r.latest })
    } else if (r.tier === 'stale-chart' || r.tier === 'stale-app') {
      logger.info('stale pin', { file: r.file, pinned: r.pinned, latest: r.latest })
    }
  }
  logger.summary('mission-freshness-audit-summary', {
    fixesDirs: fixesDirs.join(','),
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

/**
 * Collects every value of a repeatable flag, each also accepting a
 * comma-separated list: `--fixes-dir a --fixes-dir b,c` audits
 * [a, b, c]. Returns the default set (#4388: both install-mission
 * directories) when the flag is absent. Repeated or comma-split
 * values are deduplicated, preserving first-seen order, so the same
 * directory named twice audits once.
 */
function argValues(args, name, defaults) {
  const dirs = []
  const seen = new Set()
  const add = (value) => {
    for (const part of String(value).split(',')) {
      const dir = part.trim()
      if (dir && !seen.has(dir)) {
        seen.add(dir)
        dirs.push(dir)
      }
    }
  }
  for (let i = 0; i < args.length - 1; i++) {
    if (args[i] === name) add(args[i + 1])
  }
  return dirs.length > 0 ? dirs : [...defaults]
}

if (import.meta.url === `file://${process.argv[1]}`) {
  runCli()
    .then((code) => {
      // The audit mode always exits 0 (reporting tool, never fails the
      // pipeline); tier-body returns 1 on a broken render input so a
      // workflow step filing the issue fails loudly instead of filing
      // an empty body.
      if (code !== 0) process.exit(code)
    })
    .catch((err) => {
      log.error('audit failed', { error: String(err && err.message ? err.message : err) })
      process.exit(0) // reporting tool: never fail the pipeline
    })
}

#!/usr/bin/env node
/**
 * Fetches the CNCF landscape.yml and regenerates cncf-projects.mjs
 * with all graduated, incubating, and sandbox projects.
 *
 * Usage: node scripts/fetch-cncf-landscape.mjs
 *
 * The whole main() pipeline (fetch -> parse -> filter -> render ->
 * write) sits behind `runCli`, exported for in-process testing (the
 * #3398 runCli convention every sibling CLI entry point carries): v8
 * does not attribute a spawned child process's execution back to the
 * parent module, so a suite that only spawns this script measures the
 * file as uncovered and the per-file `CLI_ENTRY_FLOORS` gate in
 * scripts/lib/ci-test-summary.mjs (#4149 option B) cannot see the
 * wiring it exists to hold. Every side effect is injectable - the
 * fetch, the output path, the write, stdout/stderr and the logger -
 * so the in-process suite drives the real pipeline deterministically
 * with no network and no writes outside a tmpdir.
 *
 * Regeneration wipes curated enrichment: the tracked
 * scripts/catalogs/cncf-projects.mjs carries hand-maintained
 * `sources:` blocks and `parentProject:` fields on ~40 entries (the
 * knowledge-source targeting sources/stackoverflow.mjs and
 * sources/reddit.mjs consume, and the catalog invariants suites pin),
 * none of which renderCncfProjectsModule emits. runCli's default
 * write target is therefore unchanged only in shape: a caller who
 * runs the CLI against the real catalog must re-apply the curation
 * the catalogs/README.md "do not hand-edit" line forbids by hand.
 * The in-process suite documents this by writing to a tmpdir, never
 * the real catalog.
 */
import { writeFileSync } from 'fs'
import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { createLogger } from './lib/logger.mjs'

const log = createLogger('fetch-cncf-landscape')
const __dirname = dirname(fileURLToPath(import.meta.url))
const LANDSCAPE_URL = 'https://raw.githubusercontent.com/cncf/landscape/master/landscape.yml'
const OUTPUT_PATH = join(__dirname, 'catalogs', 'cncf-projects.mjs')

export const CATEGORY_PATTERNS = [
  [/prometheus|grafana|jaeger|fluentd|thanos|cortex|opentelemetry|loki|tempo|pixie|skooner|headlamp|trickster|opencost|inspektor|kepler|parseable|perses/i, 'observability'],
  [/envoy|istio|linkerd|cilium|coredns|nats|grpc|contour|emissary|network|service.mesh|meshery|merbridge|aeraki|bfe|easegress|pipy|kuma|nighthawk|submariner|antrea|cni/i, 'networking'],
  [/falco|harbor|opa|spiffe|spire|cert.manager|kyverno|notary|sigstore|keycloak|open.?fga|paralus|confidential|curiefense|dex|guard|athenz|teller|hexa|kubewarden|in-toto|tuf|external.secrets/i, 'security'],
  [/rook|vitess|tikv|longhorn|ceph|cubefs|curve|hwameistor|piraeus|soda|vineyard|xline|openebs|pravega|strimzi/i, 'storage'],
  [/containerd|cri-o|kata|wasmcloud|wasmedge|wasmtime|youki|inclavare|krustlet|virtink|spin/i, 'runtime'],
  [/helm|argo|flux|crossplane|dapr|keda|knative|tekton|backstage|operator|buildpack|cdk8s|devfile|devstream|flagger|keptn|kubevela|kubevirt|kudo|nocalhost|openfunction|porter|sealer|serverless|telepresence|tilt/i, 'app-definition'],
  [/kubernetes|kubestellar|etcd|karmada|clusterpedia|k3s|k0s|minikube|volcano|fluid|litmus|chaos/i, 'orchestration'],
]

export function detectCategory(name, repo) {
  const text = `${name} ${repo}`
  for (const [pattern, category] of CATEGORY_PATTERNS) {
    if (pattern.test(text)) return category
  }
  return 'app-definition'
}

/**
 * Parse the raw landscape.yml text into a flat list of `{name, repo, project}`
 * items. Only items with both a `name:` and a `repo_url:` are emitted; items
 * without both are dropped so the caller can filter on `project` alone.
 * Exported for unit testing.
 */
export function parseLandscapeItems(text) {
  const projects = []
  const lines = text.split('\n')
  let currentItem = {}

  for (const line of lines) {
    if (/^\s+- item:\s*$/.test(line)) {
      if (currentItem.name && currentItem.repo) {
        projects.push({ ...currentItem })
      }
      currentItem = {}
      continue
    }

    const nm = line.match(/^\s+name:\s*(.+)/)
    if (nm) currentItem.name = nm[1].trim()

    const repo = line.match(/^\s+repo_url:\s*(.+)/)
    if (repo) currentItem.repo = repo[1].trim()

    const proj = line.match(/^\s+project:\s*(.+)/)
    if (proj) currentItem.project = proj[1].trim()
  }
  if (currentItem.name && currentItem.repo) {
    projects.push({ ...currentItem })
  }
  return projects
}

/**
 * Filter parsed landscape items to CNCF graduated/incubating/sandbox
 * projects, normalize the slug, extract `owner/repo` from the GitHub URL,
 * dedupe by repo, and sort by (maturity order, name).
 * Exported for unit testing.
 */
export function toCncfProjects(items) {
  const cncf = items
    .filter(p => p.project && ['graduated', 'incubating', 'sandbox'].includes(p.project))
    .map(p => {
      const m = p.repo.match(/github\.com\/([^/]+\/[^/]+)/)
      return m ? {
        name: p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        repo: m[1],
        maturity: p.project,
        category: detectCategory(p.name, m[1]),
      } : null
    })
    .filter(Boolean)

  const seen = new Set()
  const unique = cncf.filter(p => {
    if (seen.has(p.repo)) return false
    seen.add(p.repo)
    return true
  })

  const order = { graduated: 0, incubating: 1, sandbox: 2 }
  unique.sort((a, b) => (order[a.maturity] - order[b.maturity]) || a.name.localeCompare(b.name))
  return unique
}

/**
 * Render the cncf-projects.mjs source module from a deduped list produced
 * by `toCncfProjects()`. `generatedAt` is injected so tests can pin the
 * timestamp; production main() passes new Date().toISOString().
 * Exported for unit testing.
 */
export function renderCncfProjectsModule(unique, generatedAt) {
  const out = [
    '/**',
    ' * CNCF Graduated, Incubating, and Sandbox projects with their GitHub repos.',
    ' * Auto-generated from https://landscape.cncf.io',
    ` * Total: ${unique.length} projects`,
    ` * Generated: ${generatedAt}`,
    ' */',
    'export const CNCF_PROJECTS = [',
  ]

  let prevMaturity = ''
  for (const p of unique) {
    if (p.maturity !== prevMaturity) {
      out.push(`  // ${p.maturity.charAt(0).toUpperCase() + p.maturity.slice(1)}`)
      prevMaturity = p.maturity
    }
    out.push(`  { name: ${JSON.stringify(p.name)}, repo: ${JSON.stringify(p.repo)}, maturity: ${JSON.stringify(p.maturity)}, category: ${JSON.stringify(p.category)} },`)
  }

  out.push(']', '')
  out.push('/** Map category to console-kb fixes/ subdirectory */')
  out.push('export const CATEGORY_TO_DIR = {')
  out.push("  'orchestration': 'troubleshooting',")
  out.push("  'observability': 'observability',")
  out.push("  'networking': 'networking',")
  out.push("  'security': 'security',")
  out.push("  'storage': 'troubleshooting',")
  out.push("  'runtime': 'runtime',")
  out.push("  'app-definition': 'workloads',")
  out.push('}')
  out.push('')
  return out.join('\n')
}

/**
 * The main() pipeline, behind the #3398 runCli seam. Returns the
 * POSIX exit code instead of calling process.exit: 0 on a successful
 * fetch + write, 1 on a failed fetch or a thrown pipeline error
 * (after logging both - a dead fetch must never read as a clean run).
 *
 * `fetchImpl` replaces global fetch, `outputPath` redirects the write
 * (tests point it at a tmpdir), `writeFile` replaces the fs call, and
 * `stdout`/`stderr`/`logger` capture the human and structured output,
 * so the in-process suite drives the wiring the spawn suite's v8
 * attribution cannot measure. `now` injects the `generatedAt` clock
 * the render helper takes.
 */
export async function runCli({
  url = LANDSCAPE_URL,
  outputPath = OUTPUT_PATH,
  fetchImpl = fetch,
  writeFile = writeFileSync,
  stdout = console.log,
  stderr = console.error,
  logger = log,
  now = () => new Date(),
} = {}) {
  stdout(`Fetching CNCF landscape from ${url}...`)
  let resp
  try {
    resp = await fetchImpl(url)
  } catch (err) {
    logger.error('unhandled fatal error fetching cncf landscape', { error_kind: 'landscape_fetch_failed', error_message: err.message })
    stderr(err)
    return 1
  }
  if (!resp.ok) {
    logger.error('landscape fetch returned non-ok response', { error_kind: 'landscape_fetch_failed', http_status: resp.status })
    stderr(new Error(`HTTP ${resp.status}: ${resp.statusText}`))
    return 1
  }
  const text = await resp.text()

  const items = parseLandscapeItems(text)
  const unique = toCncfProjects(items)
  const rendered = renderCncfProjectsModule(unique, now().toISOString())

  writeFile(outputPath, rendered)
  stdout(`Written ${unique.length} projects to ${outputPath}`)
  const graduated = unique.filter(p => p.maturity === 'graduated').length
  const incubating = unique.filter(p => p.maturity === 'incubating').length
  const sandbox = unique.filter(p => p.maturity === 'sandbox').length
  stdout(`  Graduated: ${graduated}`)
  stdout(`  Incubating: ${incubating}`)
  stdout(`  Sandbox: ${sandbox}`)
  logger.info('landscape fetch summary', { total: unique.length, graduated, incubating, sandbox })
  return 0
}

// Only auto-run when invoked as a script, not when imported for unit tests.
const isMainModule = import.meta.url === `file://${process.argv[1]}`
if (isMainModule) {
  runCli().then(code => {
    if (code !== 0) process.exit(code)
  })
}

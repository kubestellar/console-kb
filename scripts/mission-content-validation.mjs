#!/usr/bin/env node
/**
 * mission-content-validation.mjs
 *
 * Standalone extraction of the two inline bash/python `run:` blocks in
 * `.github/workflows/mission-content-validation.yml` ("Validate mission
 * quality" and "Validate mission content"). Like
 * `.github/workflows/mission-safety-scan.yml` before PR #3374, this
 * workflow only prints `::error`/`::warning` annotations plus a final
 * "Errors: N / Warnings: N" text block to the raw step log — no
 * structured, parseable outcome, unlike `validate-schema.mjs` and
 * `mission-safety-scan.mjs`.
 *
 * This module ports every check from the inline bash/python 1:1 (same
 * regex patterns, same skip-list domains, same error/warning
 * classification) into pure, unit-tested functions, and additionally
 * emits one bounded structured JSON summary line via the shared
 * `scripts/lib/logger.mjs` `summary()` helper
 * (`mission-content-validation-summary`: `filesValidated`, `errors`,
 * `warnings`, `durationMs`), matching the convention already used by
 * `validate-schema.mjs` and `mission-safety-scan.mjs`.
 *
 * This is intentionally a STANDALONE, unit-tested script; the workflow
 * invokes it instead of carrying duplicate inline bash/python blocks:
 *
 *   - name: Validate mission content
 *     run: node scripts/mission-content-validation.mjs "$FILES"
 *
 * The network calls this module makes (Helm repo `index.yaml` HEAD/GET,
 * `crane digest` for container images, HTTP HEAD for doc URLs) are not
 * new — they are the same checks the workflow already performs today,
 * only ported so their outcome can be summarized. No new dependency, no
 * exporter, no secrets — only formats already-computed local counts for
 * the Actions step log / a future `$GITHUB_STEP_SUMMARY` consumer.
 */
import { isIP } from 'node:net'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { parse as parseYaml } from 'yaml'
import { createLogger } from './lib/logger.mjs'
import { isPrivateOrReservedIp, isSafeFetchUrlLiteral } from './lib/url-fetch-guard.mjs'

const log = createLogger('mission-content-validation')

/** Domains that are always considered reachable/known-good and skipped by URL checks. */
const SKIP_URL_SUBSTRINGS = ['github.com/kubestellar', 'kubernetes.io/docs', 'helm.sh/docs']

/** Domains excluded from the "only check non-standard hosts" URL filter. */
const KNOWN_HOST_SUBSTRINGS = [
  'github.com',
  'kubernetes.io',
  'google.com',
  'microsoft.com',
  'cloudflare.com',
  'docker.com',
  'docker.io',
  'quay.io',
  'ghcr.io',
  'gcr.io',
  'registry.k8s.io',
  'elastic.co',
  'grafana.com',
  'bitnami.com',
]

/** Maximum number of non-standard URLs spot-checked per file (matches original bash `head -10`). */
const MAX_URLS_PER_FILE = 10

/** Loads a mission file (JSON or YAML) into a plain object. */
export function loadMission(path) {
  const raw = readFileSync(path, 'utf8')
  if (path.endsWith('.yaml') || path.endsWith('.yml')) {
    return parseYaml(raw)
  }
  return JSON.parse(raw)
}

/**
 * Checks step-level content quality for an install mission (ported from
 * the "Validate mission quality" bash+python block, which only runs
 * against `fixes/cncf-install/install-*.{json,yaml,yml}`).
 */
export function checkMissionQuality(mission) {
  const errors = []
  const warnings = []
  const steps = mission?.mission?.steps ?? []

  steps.forEach((step, i) => {
    const desc = step?.description ?? ''
    const title = step?.title ?? '?'

    if (!desc.includes('```')) {
      errors.push(`Step ${i} ("${title}") has no code blocks — skeleton step`)
    }

    if (desc.includes('kubectl edit deployment')) {
      const hasOtherCommand = /kubectl\s+(apply|create|set|patch|rollout|scale)|helm\s+(install|upgrade)|docker\s+run|kustomize/.test(
        desc
      )
      if (!hasOtherCommand) {
        errors.push(`Step ${i} ("${title}") contains only kubectl edit deployment placeholder`)
      }
    }

    const localApplies = [...desc.matchAll(/kubectl apply -f\s+(\S+)/g)].map(m => m[1])
    for (const target of localApplies) {
      if (target.startsWith('http') || target === '-') continue
      if (desc.includes('<<') && desc.includes('EOF')) continue
      if (target.startsWith('$')) continue
      warnings.push(`Step ${i}: kubectl apply -f ${target} — local file not provided inline`)
    }
  })

  return { errors, warnings }
}

/**
 * Trailing punctuation a URL regex can pick up from surrounding prose.
 *
 * `[.,;)]` covers sentence punctuation, but a URL quoted with a trailing
 * apostrophe — `'…helm repo add kubestellar https://kubestellar.github.io/helm'`,
 * the shape runbook failureHandling text carries when it quotes a command in
 * single quotes — made the `helm repo add` capture end in `'`, so the reach
 * probe requested `…/helm'/index.yaml` and reported the live repo as
 * unreachable (HTTP 000, the #4549 validate-content red). A URL never ends
 * in `'` or `"`, so trimming them cannot drop a real character.
 */
const TRAILING_URL_PUNCTUATION = /[.,;)'"]+$/

/** Extracts non-oci:// Helm repo URLs referenced by a mission (ported from the python block). */
export function extractHelmRepos(mission) {
  const text = JSON.stringify(mission ?? {})
  const urls = new Set()
  for (const m of text.matchAll(/helm repo add \S+ (https?:\/\/[^\s"\\]+)/g)) {
    const url = m[1].replace(TRAILING_URL_PUNCTUATION, '')
    if (!url.startsWith('oci://')) urls.add(url)
  }
  const repo = mission?.metadata?.helmRepoUrl ?? ''
  if (repo && !repo.startsWith('oci://')) urls.add(repo)
  return [...urls]
}

/** Extracts container images referenced by mission metadata, skipping known placeholders. */
export function extractContainerImages(mission) {
  const images = mission?.metadata?.containerImages ?? []
  return images.filter(img => img && !img.includes('registry/org') && !img.includes('your-docker'))
}

/** Extracts non-standard-host URLs from a mission, up to `MAX_URLS_PER_FILE` (ported from the python block). */
export function extractUrls(mission) {
  const text = JSON.stringify(mission ?? {})
  const urls = []
  for (const m of text.matchAll(/https?:\/\/[^\s"\\]+/g)) {
    const url = m[0].replace(TRAILING_URL_PUNCTUATION, '')
    if (SKIP_URL_SUBSTRINGS.some(skip => url.includes(skip))) continue
    const isKnownHost = KNOWN_HOST_SUBSTRINGS.some(known => url.includes(known))
    if (url.includes('raw.githubusercontent.com') || !isKnownHost) {
      urls.push(url)
      if (urls.length >= MAX_URLS_PER_FILE) break
    }
  }
  return urls
}

/**
 * Validates a probe URL before it is passed to `curl` (SSRF guard,
 * CWE-918). The URLs reaching `defaultCheckUrl` come from PR-supplied
 * mission JSON (`metadata.helmRepoUrl` verbatim; `helm repo add` and
 * bare-URL regex extractions), so a PR author fully controls the string.
 * Without this gate the probe happily requests internal targets from the
 * GitHub-hosted runner — the cloud metadata endpoint
 * (`http://169.254.169.254/...`) among them — and the returned status
 * code lands in the PR-visible finding text, giving a fork PR an internal
 * reachability oracle.
 *
 * Reuses the single shared scheme/localhost/literal-IP implementation from
 * `lib/url-fetch-guard.mjs` (`assertSafeFetchUrlLiteral`) so this site
 * cannot drift from the generator-side guard. A hostname that only
 * resolves to a private address at connect time is the tracked
 * TOCTOU/DNS-rebinding class, out of scope for this literal check.
 *
 * An argv element beginning with `-` is also rejected: `curl` parses it as
 * an option rather than a URL (same named-validator pattern as
 * `validateContainerImageRef` for `crane`, #4007). A URL never begins
 * with `-`.
 *
 * Exported so the default-probe tests can exercise the gate directly.
 */
export function validateProbeUrl(url) {
  if (typeof url !== 'string' || url === '' || url.startsWith('-')) {
    return false
  }
  return isSafeFetchUrlLiteral(url)
}

/**
 * Default HTTP HEAD-style check (via `curl`) matching the original bash's
 * connect/timeout options. Exported so the fallback `'000'` branch (curl
 * absent or non-zero exit) can be exercised without real network I/O.
 * A URL rejected by `validateProbeUrl` returns `'000'` without invoking
 * curl at all, so the finding reports the URL as unreachable rather than
 * probing an internal target.
 */
export function defaultCheckUrl(url) {
  if (!validateProbeUrl(url)) {
    return '000'
  }
  try {
    // -L follows redirects, matching how `helm repo add` itself fetches
    // index.yaml: several chart repos (e.g. charts.external-secrets.io)
    // now serve their index via a 302 to the project domain. Without -L
    // the probe reported the redirect itself as unreachable and failed
    // otherwise-valid missions whose URL is the upstream-documented one.
    const code = execFileSync(
      'curl',
      ['-sfL', '-o', '/dev/null', '-w', '%{http_code}', '--connect-timeout', '5', '--max-time', '10', url],
      { encoding: 'utf8' }
    ).trim()
    return code
  } catch {
    return '000'
  }
}

/**
 * Returns the registry host component of an image reference, or `null`
 * when the reference carries no explicit registry (go-containerregistry's
 * `name` package then defaults to docker.io — the common `nginx:latest`
 * shape). The first path component is treated as a registry exactly when
 * it contains a `.`, a `:`, or equals `localhost`, mirroring the split
 * `crane` itself performs, so the check below cannot disagree with the
 * host actually dialed.
 */
function registryHostOfImageRef(img) {
  const firstSlash = img.indexOf('/')
  const firstComponent = firstSlash === -1 ? img : img.slice(0, firstSlash)
  if (firstComponent === 'localhost' || firstComponent.includes('.') || firstComponent.includes(':')) {
    return firstComponent
  }
  return null
}

/**
 * Validates a container image reference before it is placed into a
 * `crane digest` argv element (ruling on kubestellar/kubestellar-mcp#1399:
 * a user-controlled string must pass a named validator before it reaches a
 * subprocess argv position; this repo's instance is #4007).
 *
 * `metadata.containerImages[]` entries come from PR-supplied mission JSON,
 * so a PR author fully controls the string. An argv element beginning with
 * `-` is parsed by `crane` as a flag rather than an image reference —
 * `containerImages: ["--help"]` makes `crane digest --help` exit 0, so a
 * mission referencing a nonexistent image would pass the existence check.
 * Image references are `[registry/][namespace/]repo[:tag][@digest]` and
 * never begin with `-`; anything else is rejected before the exec.
 *
 * The registry host is attacker-chosen from the same PR-controlled JSON,
 * and `crane digest` opens a TCP+TLS connection to whatever registry the
 * ref names — so a ref whose first component is an IP literal or port
 * (`169.254.169.254:80/steal`, `10.0.0.1:5000/foo`, `localhost:5000/foo`)
 * makes the PR-triggered validation runner dial it (#4414, the SSRF class
 * #4008/#3668/#4319 already cover for URL-shaped probes). When the ref
 * names a registry, its host is checked with the same private/reserved-IP
 * table `lib/url-fetch-guard.mjs` uses for URL hosts (loopback, RFC 1918,
 * RFC 6598 CGNAT, link-local/cloud metadata, IPv6 ULA/link-local,
 * IPv4-mapped forms), `localhost` is rejected outright, and any literal IP
 * host is rejected regardless of range — the runner has no business
 * dialing a mission-named IP literal when every real mission registry is
 * a DNS name. Refs without an explicit registry default to docker.io and
 * pass.
 */
export function validateContainerImageRef(img) {
  if (typeof img !== 'string' || img === '' || img.startsWith('-')) {
    return false
  }
  const registry = registryHostOfImageRef(img)
  if (registry === null) {
    return true
  }
  // A registry may carry a port (`registry:5000/repo`) or an IPv6 literal
  // (`[::1]:5000/repo`); split both off before the host checks.
  let host = registry
  if (host.startsWith('[')) {
    const closeBracket = host.indexOf(']')
    host = closeBracket === -1 ? host : host.slice(1, closeBracket)
  } else {
    const colon = host.indexOf(':')
    if (colon !== -1) host = host.slice(0, colon)
  }
  if (host.toLowerCase() === 'localhost') {
    return false
  }
  if (isIP(host)) {
    // Any literal IP registry is rejected, private or not: real missions
    // reference DNS-named registries, and an IP literal at this position
    // exists only to steer the runner's connection somewhere specific
    // (the private/reserved table above names the worst of them).
    return false
  }
  return true
}

/**
 * Default container image existence check (via `crane digest`), matching
 * the original bash. Exported so the fallback `false` branch (crane
 * absent or non-zero exit) can be exercised without a real registry.
 * A reference rejected by `validateContainerImageRef` returns `false`
 * without invoking crane at all.
 */
export function defaultCheckImage(img) {
  if (!validateContainerImageRef(img)) {
    return false
  }
  try {
    execFileSync('crane', ['digest', img], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

/**
 * Validates the content of `files` (paths as produced by the workflow's
 * `git diff --name-only` step). `installFiles` should be the subset
 * matching `fixes/cncf-install/install-*.{json,yaml,yml}` (step-quality
 * checks only apply there, matching the original workflow's separate
 * glob). `checkUrl`/`checkImage` are injectable for unit testing without
 * real network calls; they default to the same `curl`/`crane` behavior
 * as the original bash.
 *
 * Exported for unit testing; does not call process.exit or console.log.
 */
export function runContentValidation(
  files,
  installFiles,
  { checkUrl = defaultCheckUrl, checkImage = defaultCheckImage } = {}
) {
  let errors = 0
  let warnings = 0
  let filesValidated = 0
  const findings = []

  const installSet = new Set(installFiles ?? [])

  for (const filePath of files) {
    let mission
    try {
      mission = loadMission(filePath)
    } catch {
      continue
    }
    filesValidated += 1

    if (installSet.has(filePath)) {
      const quality = checkMissionQuality(mission)
      for (const message of quality.errors) findings.push({ level: 'error', filePath, message })
      for (const message of quality.warnings) findings.push({ level: 'warning', filePath, message })
      errors += quality.errors.length
      warnings += quality.warnings.length
    }

    for (const repo of extractHelmRepos(mission)) {
      // A URL rejected by the named validator never reaches the (possibly
      // injected) probe: it is reported as unreachable rather than letting
      // the runner GET an internal target (#4008, SSRF).
      const code = validateProbeUrl(`${repo}/index.yaml`) ? checkUrl(`${repo}/index.yaml`) : '000'
      if (code !== '200') {
        findings.push({ level: 'error', filePath, message: `Helm repo URL unreachable or invalid: ${repo} (HTTP ${code})` })
        errors += 1
      }
    }

    for (const img of extractContainerImages(mission)) {
      // A reference rejected by the named validator never reaches the
      // (possibly injected) probe: it is reported as not found rather than
      // letting a flag-shaped argv element be probed at all (#4007).
      if (!validateContainerImageRef(img) || !checkImage(img)) {
        findings.push({ level: 'warning', filePath, message: `Container image not found in registry: ${img}` })
        warnings += 1
      }
    }

    for (const url of extractUrls(mission)) {
      // Same SSRF gate as the helm-repo probe (#4008).
      const code = validateProbeUrl(url) ? checkUrl(url) : '000'
      if (code === '000' || code === '404') {
        findings.push({ level: 'warning', filePath, message: `URL unreachable or 404: ${url}` })
        warnings += 1
      }
    }
  }

  return { filesValidated, errors, warnings, findings }
}

/**
 * CLI entry, exported for in-process testing (matches the runCli convention
 * of the sibling scripts refactored in PRs #3401 and #3402). Returns a POSIX
 * exit code; does not call process.exit directly. Every side-effect (argv,
 * clock, logger, stdout/stderr, network probes) is injectable.
 */
export function runCli({
  argv = process.argv,
  now = () => Date.now(),
  logger = log,
  stdout = console.log,
  stderr = console.error,
  checkUrl = defaultCheckUrl,
  checkImage = defaultCheckImage,
} = {}) {
  const startedAt = now()
  // Same wire as `scripts/mission-safety-scan.mjs`: the (planned) workflow
  // will pass `git diff --name-only` output as a single quoted argument, so
  // paths arrive newline-separated. Splitting on any whitespace (`/\s+/`)
  // silently breaks a mission path containing a space or tab into two
  // nonexistent paths, and the runContentValidation loop's readFile catch
  // then skips them without emitting a finding — same bypass class as
  // console-kb#3470 (safety scanner) and the earlier scan-pr.mjs fix in
  // #3280. Split on newline only so whitespace-in-path is preserved.
  const files = argv
    .slice(2)
    .flatMap(a => a.split(/\r?\n/))
    .filter(Boolean)
  const installFiles = files.filter(f => /fixes\/cncf-install\/install-.*\.(json|yaml|yml)$/.test(f))

  const { filesValidated, errors, warnings, findings } = runContentValidation(
    files,
    installFiles,
    { checkUrl, checkImage }
  )

  for (const { level, filePath, message } of findings) {
    stdout(`::${level} file=${filePath}::${message}`)
  }

  const durationMs = now() - startedAt

  logger.summary('mission-content-validation-summary', {
    level: errors > 0 ? 'error' : 'info',
    filesValidated,
    errors,
    warnings,
    durationMs,
  })

  stdout('')
  stdout('=== Validation Summary ===')
  stdout(`Errors: ${errors}`)
  stdout(`Warnings: ${warnings}`)

  if (errors > 0) {
    stderr(`::error::Found ${errors} validation errors. Fix before merging.`)
    return 1
  }

  stdout('Content validation passed')
  return 0
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  process.exit(runCli())
}

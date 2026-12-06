#!/usr/bin/env node
/**
 * check-issue-labels.mjs
 *
 * Pre-filled issue-label gate for this repository's scripts/ and workflows
 * (issue #4055; the reference implementation is kubestellar/console#25368's
 * scripts/check-issue-labels.sh, ported to this repo's Node layout the way
 * check-exec-sites-ledger.mjs ported kubestellar-mcp#1416).
 *
 * Repo-wide written policy (ruling option A on kubestellar/console#25365,
 * carried to this repository by the same ruling): a pre-filled GitHub issue
 * URL, a `gh issue create --label` call, or an API `labels: [...]` payload
 * may only name labels that exist in the target repository. GitHub drops an
 * unknown label silently: the issue arrives uncategorized and invisible to
 * whatever triage view the label was chosen for. The one-off fix for the
 * last instance (#4034) shipped a negative-list test that reads the same
 * hardcoded literal it claims to verify, so the NEXT nonexistent label
 * still ships green.
 *
 * What the check compares (offline, deterministic, no network):
 *
 *   LABEL SITES - every `labels=` parameter on an issues/new URL, every
 *                 `--label` / `--labels` argv on a `gh issue create` call,
 *                 and every `labels: [...]` array or comma string on a
 *                 GitHub API issue/PR-labels payload, in non-test .mjs
 *                 files under scripts/ and in .github/workflows/*.yml
 *                 (workflow files are read as text; their sites name this
 *                 repository via the REPOSITORY/GITHUB_REPOSITORY env).
 *   TARGETS     - the repository each site aims at: an owner/name string
 *                 literal or same-file constant in the surrounding text
 *                 (KB_REPO-style), or the repository an inline
 *                 `--repo <owner>/<name>` / `"repo": "<owner>/<name>"`
 *                 carries.
 *   ALLOWLIST   - .github/issue-labels-allowlist.txt, one
 *                 `<owner>/<repo> <label>` pair per line, seeded from the
 *                 live label list and hand-verified.
 *
 * Failure classes (mirroring the console gate):
 *
 *   L (hard under --strict): a label literal is not allowlisted for its
 *       target repository - the drop-silently bug this gate exists for.
 *   T (hard under --strict): a label-bearing site's target repository has
 *       no allowlist entry at all - a new cross-repo URL added without
 *       registering the target.
 *   S (hard under --strict): an allowlist entry no site names anymore -
 *       the ratchet only tightens; a stale entry hides rot.
 *
 * By default the script only reports (exit 0). Pass --strict (or set
 * STRICT=1) to exit non-zero on any L/T/S finding, so it can be wired into
 * CI as a hard gate. A `<dynamic>` label value (a variable the static
 * reader cannot resolve) is reported as class L: a label the gate cannot
 * read is a label the gate cannot verify.
 *
 * Usage:
 *   node scripts/check-issue-labels.mjs [allowlist] [root...] [--strict]
 *
 * Defaults: allowlist = .github/issue-labels-allowlist.txt, roots =
 * scripts/ and .github/workflows/.
 */
import { readFileSync, existsSync, appendFileSync } from 'node:fs'
import { execSync } from 'node:child_process'
import { parseGateArgs, collectGateFiles } from './lib/gate-helpers.mjs'
import { join, relative, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'

const log = createLogger('check-issue-labels')

const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_ROOT = join(SCRIPTS_DIR, '..')
const DEFAULT_ALLOWLIST = join(REPO_ROOT, '.github', 'issue-labels-allowlist.txt')
const DEFAULT_ROOTS = [SCRIPTS_DIR, join(REPO_ROOT, '.github', 'workflows')]

// The repository this checkout is: read from the origin remote URL (a local
// git-config read, no network). HIDE_ISSUE_LABELS_DEFAULT_REPO can override
// it for tests and detached trees.
function detectDefaultRepo() {
  const override = process.env.ISSUE_LABELS_DEFAULT_REPO
  if (override && REPO_PAIR_RE.test(override)) return override
  try {
    const url = execSync('git remote get-url origin', { cwd: REPO_ROOT, encoding: 'utf8' }).trim()
    const m = url.match(/[A-Za-z0-9_.-]+[\/:]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/)
    return m ? `${m[1]}/${m[2]}` : null
  } catch {
    return null
  }
}

// A GitHub owner/name pair.
const REPO_PAIR_RE = /[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+/

/** Parses --strict and positional args; returns { allowlist, roots, strict }. */
export function parseArgs(argv) {
  const { strict, positional } = parseGateArgs(argv)
  const allowlist = positional[0] ?? DEFAULT_ALLOWLIST
  const roots = positional.length > 1 ? positional.slice(1).map(toAbsolute) : DEFAULT_ROOTS
  return { allowlist, roots, strict }
}

function toAbsolute(p) {
  return isAbsolute(p) ? p : join(process.cwd(), p)
}

/**
 * Parses the allowlist into { pairs, byRepo, malformed }.
 * Each non-comment line must be "<owner>/<repo> <label>".
 */
export function parseAllowlist(content) {
  const pairs = new Set()
  const byRepo = new Map()
  const malformed = []
  content.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (line === '' || line.startsWith('#')) return
    const m = line.match(/^(\S+)\s+(\S+)$/)
    if (!m || !REPO_PAIR_RE.test(m[1])) {
      malformed.push({ line: raw, lineno: i + 1 })
      return
    }
    pairs.add(`${m[1]} ${m[2]}`)
    if (!byRepo.has(m[1])) byRepo.set(m[1], new Set())
    byRepo.get(m[1]).add(m[2])
  })
  return { pairs, byRepo, malformed }
}

/** Collects non-test .mjs/.mts files plus workflow .yml files under root. */
export function collectSourceFiles(root) {
  return collectGateFiles(root, name => {
    if (/\.test\./.test(name)) return false
    return /\.(mjs|mts)$/.test(name) || /\.ya?ml$/.test(name)
  })
}

/** Decodes URL-encoded label values (kind%2Fbug == kind/bug). */
function decodeLabel(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** True when the trimmed source line is a comment. */
function isCommentLine(trimmed) {
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('#')
}

// Same-file `const NAME = 'owner/repo'` constants (KB_REPO-style).
const CONST_REPO_RE = /(?:const|let)\s+([A-Za-z0-9_]+)\s*=\s*['"`]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)['"`]/g

/**
 * Extracts every label-bearing site from one source file's text.
 * Returns [{ target, label, where }]: target is an owner/repo string,
 * label is a label literal or "<dynamic>", where is a file:line citation.
 *
 * Three shapes are recognized:
 *   (a) `issues/new?...labels=a,b` template strings - the target is the
 *       github.com host read backward (literals or same-file constants);
 *   (b) `gh issue create ... --label "a,b"` (or --labels) - the target is
 *       an inline `--repo owner/name` on the same or adjacent lines;
 *   (c) `labels: ['a', 'b']` API payloads - the target is an owner/name
 *       pair in the same statement window (an inline repo/name literal,
 *       or the repository the surrounding call names).
 */
export function findLabelSites(roots, keyBase = REPO_ROOT, readFile = readFileSync, defaultRepo = null) {
  const sites = []
  const seenFiles = new Set()
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const file of collectSourceFiles(root)) {
      if (seenFiles.has(file)) continue
      seenFiles.add(file)
      let src
      try {
        src = readFile(file, 'utf8')
      } catch {
        continue
      }
      const rel = relative(keyBase, file)
      const lines = src.split('\n')

      // Same-file owner/name constants.
      const consts = new Map()
      for (const m of src.matchAll(CONST_REPO_RE)) consts.set(m[1], m[2])

      // Same-file SEPARATE owner/name const pairs (COPILOT_REPO_OWNER /
      // COPILOT_REPO_NAME style): an apiBase template
      // `.../repos/${OWNER}/${NAME}` names the repository every API call in
      // the file targets, so a labels payload with no nearer target resolves
      // to it.
      const apiFallback = findApiFallbackTarget(src, consts)

      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trimStart()
        if (isCommentLine(trimmed)) continue
        const line = lines[i]
        const where = `${rel}:${i + 1}`
        const isYaml = /\.ya?ml$/.test(file)

        // ---- Shape (a): issues/new URLs with a labels= parameter.
        for (const m of line.matchAll(/issues\/new/g)) {
          const fwd = line.slice(m.index + m.end - m.index - 1 + 1 > 0 ? m.index + m[0].length : m.index)
          const lm = fwd.match(/labels=([^&`'"\s]+)/)
          if (!lm) continue
          const back = line.slice(Math.max(0, m.index - 300), m.index)
          let target = resolveHostTarget(back, consts)
          if (!target) target = resolveHostTarget(line, consts)
          if (!target) continue
          for (const raw of decodeLabel(lm[1]).split(',')) {
            const label = raw.trim()
            if (label) sites.push({ target, label, where })
          }
        }

        // ---- Shape (b): gh issue create --label / --labels. The call may be
        // a shell line (`gh issue create ...`) or a JS argv array
        // (['gh', 'issue', 'create', ...]) with quotes between the tokens.
        const ghIssueCreate =
          /gh\s+issue\s+create/.test(line) ||
          /['\"]gh['\"]\s*,\s*['\"]issue['\"]\s*,\s*['\"]create['\"]/.test(line) ||
          (isYaml && /issue\s+create/.test(line))
        if (ghIssueCreate) {
          // The call may span several lines; read a window around it.
          const window = lines.slice(Math.max(0, i - 1), Math.min(lines.length, i + 12)).join('\n')
          // Shell form: --label "a,b" / --repo owner/name. JS argv form:
          // '--label', 'a,b' / '--repo', 'owner/name'.
          const lm =
            window.match(/--labels?\s+["']([^"']*)["']/) ||
            window.match(/--labels?['"]\s*,\s*['"]([^'"]+)['"]/) ||
            window.match(/--labels?\s+(\S+)/)
          if (!lm) continue
          const labelBlob = lm[1]
          const rm =
            window.match(/--repo\s+["']([^"']*)["']/) ||
            window.match(/--repo['"]\s*,\s*['"]([^'"]+)['"]/) ||
            window.match(/--repo\s+(\S+)/)
          let target = rm ? rm[1] : null
          const repoConst = target ? consts.get(target) : null
          target = repoConst ?? target
          // A workflow shell reference ("$REPOSITORY") or a ${{ github.repository }}
          // expression names the repository the workflow file lives in; resolve it
          // via the file's own env block or the check's default repo.
          if (isYaml && target && !REPO_PAIR_RE.test(target)) {
            const envTarget = resolveWorkflowRepoVar(src, target, defaultRepo)
            target = envTarget ?? null
          }
          if (!target || !REPO_PAIR_RE.test(target)) continue
          for (const raw of labelBlob.split(',')) {
            const label = raw.trim()
            if (label) sites.push({ target, label, where })
          }
        }

        // ---- Shape (c): API labels: [...] payloads (non-YAML only).
        if (!isYaml) {
          for (const m of line.matchAll(/\blabels\s*:\s*(\[[^\]]*\]|['"][^'"]+['"])/g)) {
            const blob = m[1]
            const window = lines.slice(Math.max(0, i - 6), Math.min(lines.length, i + 6)).join('\n')
            const target = resolveApiTarget(window, consts) ?? apiFallback
            if (!target) continue
            if (blob.startsWith('[')) {
              const inner = blob.slice(1, -1)
              let emitted = false
              for (const tok of splitTopLevel(inner)) {
                const t = tok.trim()
                const q = t.match(/^['"](.*)['"]$/)
                if (q) {
                  sites.push({ target, label: q[1], where })
                } else if (t && !emitted) {
                  sites.push({ target, label: `<dynamic:${t.slice(0, 40)}>`, where })
                  emitted = true
                }
              }
            } else {
              const q = blob.match(/^['"](.*)['"]$/)
              if (q) {
                for (const raw of q[1].split(',')) {
                  const label = raw.trim()
                  if (label) sites.push({ target, label, where })
                }
              }
            }
          }
        }

        // ---- YAML workflow shape: `--label "a,b,c"` on a gh issue create
        // already covered by (b); YAML `labels:` keys name repository
        // objects, not pre-filled issue labels, and are out of scope.
      }
    }
  }
  return sites.sort((a, b) =>
    a.target !== b.target ? (a.target < b.target ? -1 : 1) : a.label < b.label ? -1 : a.label > b.label ? 1 : 0
  )
}

/** Splits a comma list, ignoring commas inside nested brackets or quotes. */
function splitTopLevel(inner) {
  const out = []
  let depth = 0
  let quote = null
  let cur = ''
  for (const ch of inner) {
    if (quote) {
      cur += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      cur += ch
      continue
    }
    if (ch === '[' || ch === '(') depth++
    if (ch === ']' || ch === ')') depth--
    if (ch === ',' && depth === 0) {
      out.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim() !== '') out.push(cur)
  return out
}

/**
 * Resolves the owner/repo target of an `issues/new` URL from the text
 * before it: github.com/owner/repo with literals or ${CONST} slots that
 * resolve via the same file's constants.
 */
function resolveHostTarget(back, consts) {
  const m = back.match(
    /github\.com\/(?:\$\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))\/(?:\$\{([A-Za-z0-9_]+)\}|([A-Za-z0-9_.-]+))?\/?$/
  )
  if (!m) return null
  const [, oc, ol, rc, rl] = m
  if (oc && !rc && !rl) {
    // Single ${CONST} holding a full 'owner/repo' pair (KB_REPO-style).
    const pair = consts.get(oc)
    if (pair && REPO_PAIR_RE.test(pair)) return pair
    return null
  }
  const owner = oc ? consts.get(oc) : ol
  const repo = rc ? consts.get(rc) : rl
  if (!owner || !repo) return null
  if (!REPO_PAIR_RE.test(`${owner}/${repo}`)) return null
  return `${owner}/${repo}`
}

/**
 * Resolves a workflow shell variable reference used as --repo ("$REPOSITORY")
 * against the workflow file's own env block: `REPOSITORY: ${{ github.repository }}`
 * names the repository the file lives in, which an offline check resolves to
 * the DEFAULT_REPO the caller passes. Returns an owner/repo string or null.
 */
function resolveWorkflowRepoVar(src, ref, defaultRepo = null) {
  const m = ref.match(/\$([A-Za-z_][A-Za-z0-9_]*)/)
  if (!m) return null
  const name = m[1]
  const envLine = src.match(new RegExp(`${name}\\s*:\s*['\"]?([^'"\\n]+)['\"]?`))
  if (!envLine) return null
  const value = envLine[1].trim()
  // ${{ github.repository }} == this repository, which an offline check
  // resolves to the caller's default repo.
  if (/\$\{\{\s*github\.repository\s*\}\}/.test(value)) return defaultRepo
  // A literal owner/repo value in the env block resolves directly.
  if (REPO_PAIR_RE.test(value)) return value
  return null
}

/**
 * Finds the repository an apiBase template targets when a file defines the
 * owner and repo name as separate constants:
 *   const OWNER = ... || 'kubestellar'
 *   const NAME  = ... || 'console-kb'
 *   const apiBase = `https://api.github.com/repos/${OWNER}/${NAME}`
 * Returns the resolved 'owner/repo' pair, or null.
 */
function findApiFallbackTarget(src, consts) {
  // Template form: .../repos/${OWNER}/${NAME} with separate consts.
  const m = src.match(
    /api\.github\.com\/repos\/\$\{([A-Za-z0-9_]+)\}\/\$\{([A-Za-z0-9_]+)\}/
  )
  if (m) {
    const owner = consts.get(m[1]) ?? constStringFallback(src, m[1])
    const repo = consts.get(m[2]) ?? constStringFallback(src, m[2])
    if (owner && repo) {
      const pair = `${owner}/${repo}`
      if (REPO_PAIR_RE.test(pair)) return pair
    }
  }
  // Literal form: apiBase = '.../repos/owner/repo' (or any api.github.com
  // URL in the file): the repository every API call in the file targets.
  const lit = src.match(/api\.github\.com\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/)
  if (lit && REPO_PAIR_RE.test(lit[1])) return lit[1].replace(/\/$/, '')
  return null
}

/** Reads a const's `process.env.X || 'literal'` fallback string, or null. */
function constStringFallback(src, name) {
  const m = src.match(
    new RegExp(`const\\s+${name}\\s*=\\s*(?:process\\.env\\.[A-Za-z0-9_]+\\s*\\|\\|\\s*)?['\"]([^'\"]+)['\"]`)
  )
  return m ? m[1] : null
}

/**
 * Resolves the target repository of an API labels payload from its
 * surrounding window: an explicit 'owner/repo' literal, a
 * `"repo": "name"`/`repository: 'owner/name'` pair, or the value of a
 * same-file owner/name constant.
 */
function resolveApiTarget(window, consts) {
  // repository: owner/name (workflow-style) wins: it names a repo, never a
  // label. A bare 'owner/repo' pair literal in the window is NOT trusted on
  // its own, because a label like 'triage/accepted' has the same shape as
  // an owner/repo pair and a labels array would resolve to one of its own
  // labels. Only a pair inside a github.com URL is accepted.
  const rep = window.match(/repository:\s*['"`]?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)['"`]?/)
  if (rep) return rep[1]
  const apiPair = window.match(
    /api\.github\.com\/repos\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/
  )
  if (apiPair) return apiPair[1].replace(/\/$/, '')
  const urlPair = window.match(/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/)
  if (urlPair) {
    // A non-API github.com URL: strip a trailing path segment boundary and
    // reject api-host repos/ captures (handled above).
    if (urlPair[1].startsWith('repos/')) return null
    return urlPair[1].replace(/\/$/, '')
  }
  return null
}

/** Compares found sites against the allowlist; returns a report object. */
export function buildReport({ allowlist, sites }) {
  const { pairs, byRepo, malformed } = allowlist
  const sitePairs = new Set(sites.map(s => `${s.target} ${s.label}`))
  const errors = []

  // Class L: a site's label is not allowlisted for its target repo.
  for (const site of sites) {
    if (!pairs.has(`${site.target} ${site.label}`)) {
      const kind = site.label.startsWith('<dynamic')
 ? 'dynamic' : 'unknown'
      errors.push({ cls: 'L', site, kind })
    }
  }

  // Class T: a label-bearing site targets a repo the allowlist never lists.
  const sitedRepos = new Set(sites.map(s => s.target))
  for (const repo of sitedRepos) {
    if (!byRepo.has(repo)) {
      errors.push({ cls: 'T', repo })
    }
  }

  // Class S: an allowlist entry no site names anymore (ratchet only tightens).
  const stale = []
  for (const pair of pairs) {
    if (!sitePairs.has(pair)) stale.push(pair)
  }

  return { total: sites.length, errors, stale, malformed }
}

/**
 * The structured summary record: one bounded object for the log.summary()
 * JSON line and the step-summary table, following the #4023 convention
 * (a green run must leave evidence it ran).
 */
export function buildSummaryRecord(report) {
  return {
    event: 'issue-labels-summary',
    level: report.errors.length > 0 || report.stale.length > 0 || report.malformed.length > 0 ? 'error' : 'info',
    total: report.total,
    unknown: report.errors.filter(e => e.cls === 'L' && e.kind === 'unknown').length,
    dynamic: report.errors.filter(e => e.cls === 'L' && e.kind === 'dynamic').length,
    unregistered: report.errors.filter(e => e.cls === 'T').length,
    stale: report.stale.length,
    malformed: report.malformed.length,
  }
}

/** The ordered (label, value) rows for the step-summary table of a report. */
export function summaryTableRows(report) {
  const rec = buildSummaryRecord(report)
  return [
    ['Label sites found', rec.total],
    ['Unknown labels (L)', rec.unknown],
    ['Dynamic labels (L)', rec.dynamic],
    ['Unregistered targets (T)', rec.unregistered],
    ['Stale entries (S)', rec.stale],
    ['Malformed allowlist lines', rec.malformed],
  ]
}

/**
 * CLI entry, exported for in-process testing (the runCli convention of the
 * sibling scripts; see check-exec-sites-ledger.mjs). `argv`, `env`,
 * `stdout`, `stderr`, `appendFile`, `logger` and `findSites` are injectable
 * so tests drive the wiring without spawning a process. Returns a POSIX
 * exit code instead of calling process.exit.
 */
export function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  findSites = findLabelSites,
  readAllowlist = p => readFileSync(p, 'utf8'),
} = {}) {
  const { allowlist, roots, strict } = parseArgs(argv)
  if (!existsSync(allowlist)) {
    stderr(`Issue-label allowlist not found: ${allowlist}`)
    return 2
  }
  const allowlistData = parseAllowlist(readAllowlist(allowlist))
  if (allowlistData.malformed.length > 0) {
    stderr(`::error::${allowlistData.malformed.length} malformed allowlist line(s) (need '<owner>/<repo> <label>'):`)
    for (const m of allowlistData.malformed) stderr(`  - line ${m.lineno}: ${m.line.trim()}`)
    return 1
  }
  const sites = findSites(roots, undefined, undefined, detectDefaultRepo())
  const report = buildReport({ allowlist: allowlistData, sites })
  const record = buildSummaryRecord(report)

  stdout(
    `Issue-label allowlist: ${record.total} label site(s), ${record.unknown + record.dynamic} unknown/dynamic, ${record.unregistered} unregistered target(s), ${record.stale} stale, ${record.malformed} malformed.`
  )
  logger.summary('issue-labels-summary', record)
  appendStepSummaryTable('Issue-label allowlist', summaryTableRows(report), { env, appendFile })

  if (record.unknown + record.dynamic + record.unregistered + record.stale === 0) {
    const repos = [...new Set(sites.map(s => s.target))].join(', ')
    stdout(`All label sites (${repos}) are allowlisted in ${relative(REPO_ROOT, allowlist)}.`)
    return 0
  }

  for (const e of report.errors) {
    if (e.cls === 'L' && e.kind === 'unknown') {
      stderr(`::error::L ${e.site.target}: label '${e.site.label}' is not in the allowlist (cited by: ${e.site.where})`)
    } else if (e.cls === 'L' && e.kind === 'dynamic') {
      stderr(`::error::L ${e.site.target}: labels slot is not a string literal (${e.site.label}) - the gate cannot verify it (cited by: ${e.site.where})`)
    } else if (e.cls === 'T') {
      stderr(`::error::T ${e.repo}: label-bearing site targets a repository with NO allowlist entry - register the target's labels first`)
    }
  }
  for (const pair of report.stale) {
    stderr(`::error::S ${pair}: allowlist entry named by no site - stale entry, remove it`)
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFile(
      env.GITHUB_STEP_SUMMARY,
      [
        '## Issue-label allowlist',
        '',
        `**${record.unknown + record.dynamic}** unknown/dynamic labels, **${record.unregistered}** unregistered targets, **${record.stale}** stale entries:`,
        '',
        ...report.errors.filter(e => e.cls === 'L').map(e => `- ${e.site.target}: \`${e.site.label}\` (${e.site.where})`),
        ...report.errors.filter(e => e.cls === 'T').map(e => `- ${e.repo} has no allowlist entry`),
        ...report.stale.map(pair => `- stale \`${pair}\``),
      ].join('\n') + '\n'
    )
  }
  if (strict) {
    stderr(
      `::error::Issue-label allowlist check failed (${record.unknown + record.dynamic} L, ${record.unregistered} T, ${record.stale} S); fix the label literal or update ${relative(REPO_ROOT, allowlist)}.`
    )
    return 1
  }
  return 0
}

// Run runCli() only when invoked as a script; skip on import so the
// behavior tests can exercise the pure functions and the runCli wiring
// without spawning a process (mirrors check-exec-sites-ledger.mjs).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exit(runCli())
}

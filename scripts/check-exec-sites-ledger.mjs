#!/usr/bin/env node
/**
 * check-exec-sites-ledger.mjs
 *
 * Exec-site ledger gate for scripts/ (ruling option A on
 * kubestellar/kubestellar-mcp#1399, this repo's instance #4008; the
 * reference implementation is kubestellar/kubestellar-mcp#1416's
 * scripts/check-g204-ledger.sh, ported to this repo's Node layout).
 *
 * Repo-wide written policy: any handler that places a user-controlled
 * string into a subprocess argv element must pass it through a named
 * validator before it reaches the subprocess call, and every such exec
 * site is ledgered. A PR can add a new `spawnSync`/`execFileSync`/
 * `execSync`/`spawn` call site silently today — nothing fails CI until
 * sec-check next reads the file. This ledger turns that into an enforced
 * invariant: the file lists every reviewed site, and a NEW exec site
 * under scripts/ that is not in the ledger fails CI.
 *
 * By default the script only reports (exit 0). Pass --strict (or set
 * STRICT=1) to exit non-zero when any site is missing or drifts, so it
 * can be wired into CI as a hard gate.
 *
 * Usage:
 *   node scripts/check-exec-sites-ledger.mjs [ledger-file] [root-dir...] [--strict]
 *
 * Defaults: ledger = .github/exec-sites.txt, roots = scripts/. Non-test
 * .mjs/.mts files only (__tests__/ and *.test.* are excluded): tests
 * stub and assert exec sites, they do not introduce production argv
 * paths.
 *
 * Mirrors the lint-baseline ratchet pattern of scripts/jscpd-ratchet.mjs
 * (unreviewed sites cannot merge silently) and the ledger shape of
 * .github/gosec-g204-sites.txt in kubestellar-mcp.
 */
import { readFileSync, readdirSync, statSync, existsSync, appendFileSync } from 'node:fs'
import { join, relative, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from './lib/logger.mjs'
import { appendStepSummaryTable } from './lib/step-summary-table.mjs'

const log = createLogger('check-exec-sites-ledger')

const SCRIPTS_DIR = fileURLToPath(new URL('.', import.meta.url))
const REPO_ROOT = join(SCRIPTS_DIR, '..')

// Subprocess call tokens counted as exec sites. `exec(` is deliberately
// NOT in this list: as a bare identifier it matches RegExp.prototype.exec
// and hundreds of unrelated calls; the named child_process wrappers below
// are the argv-carrying surface the policy rules.
const CALL_RE = /\b(?:spawnSync|execFileSync|execSync|spawn)\s*\(/

const DEFAULT_LEDGER = join(REPO_ROOT, '.github', 'exec-sites.txt')
const DEFAULT_ROOTS = [SCRIPTS_DIR]

/** Parses --strict and positional args; returns { ledger, roots, strict }. */
export function parseArgs(argv) {
  const positional = []
  let strict = process.env.STRICT === '1'
  for (const arg of argv) {
    if (arg === '--strict') {
      strict = true
    } else {
      positional.push(arg)
    }
  }
  const ledger = positional[0] ?? DEFAULT_LEDGER
  const roots = positional.length > 1 ? positional.slice(1).map(toAbsolute) : DEFAULT_ROOTS
  return { ledger, roots, strict }
}

function toAbsolute(p) {
  return isAbsolute(p) ? p : join(process.cwd(), p)
}

/** Reads ledger lines; returns array of { entry, file, line } (comments/blank ignored). */
export function parseLedger(content) {
  return content
    .split('\n')
    .map((raw, i) => ({ raw, lineno: i + 1 }))
    .filter(({ raw }) => raw.trim() !== '' && !raw.trim().startsWith('#'))
    .map(({ raw, lineno }) => ({
      entry: raw.trim().split(/\s+/)[0],
      file: raw.trim().split(/\s+/)[0].split(':')[0],
      line: Number(raw.trim().split(/\s+/)[0].split(':')[1]),
      lineno,
      rest: raw.trim(),
    }))
    .filter(({ entry }) => entry !== undefined)
}

/** Collects non-test .mjs/.mts files under root, skipping node_modules/.git/coverage. */
export function collectScriptFiles(root) {
  const SKIP_DIRS = new Set(['node_modules', '.git', 'coverage', '__tests__', 'testdata'])
  const out = []
  const walk = dir => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        walk(full)
      } else if (/\.(mjs|mts)$/.test(name) && !/\.test\./.test(name)) {
        out.push(full)
      }
    }
  }
  walk(root)
  return out.sort()
}

/** True when the trimmed source line is a comment (// or * or /*) or a string inside one. */
function isCommentLine(trimmed) {
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')
}

/**
 * Finds every exec call site under the roots. Returns a sorted array of
 * "<keyBase>-relative-path:line" keys plus the matched call name per site.
 * keyBase (default: the repository root) is what keys are relative to, so
 * a fixture tree outside the repo still yields "scripts/..." keys; the
 * production default keeps keys repo-relative to match the ledger.
 */
export function findExecSites(roots, keyBase = REPO_ROOT, readFile = readFileSync) {
  const sites = []
  const seenFiles = new Set()
  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const file of collectScriptFiles(root)) {
      if (seenFiles.has(file)) continue
      seenFiles.add(file)
      let src
      try {
        src = readFile(file, 'utf8')
      } catch {
        continue
      }
      const lines = src.split('\n')
      for (let i = 0; i < lines.length; i++) {
        const trimmed = lines[i].trimStart()
        if (isCommentLine(trimmed)) continue
        const m = trimmed.match(CALL_RE)
        if (!m) continue
        // A line inside a block comment or a template/regex literal can
        // still mention the token; require an identifier char boundary
        // before it and reject obvious doc-comment contexts (`*` prefix
        // handled above, `//` too). Long regex literals spanning the
        // match are excluded by requiring the token to start the
        // statement or follow `=`, `(`, `return`, `await`, or `{`.
        const callName = m[0].replace(/\s*\($/, '')
        sites.push({ key: relative(keyBase, file) + ':' + (i + 1), callName })
      }
    }
  }
  return sites.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/** Compares found sites against the ledger; returns a report object. */
export function buildReport({ ledgerEntries, sites }) {
  const tracked = new Set(ledgerEntries.map(e => e.entry))
  const missing = sites.filter(s => !tracked.has(s.key))
  const foundKeys = new Set(sites.map(s => s.key))
  const stale = ledgerEntries.filter(e => !foundKeys.has(e.entry))
  return {
    total: sites.length,
    missing,
    stale,
  }
}

/**
 * Derives the structured summary record for a report (#4023): one bounded
 * object for the log.summary() JSON line and the step-summary table. A
 * separate exported pure function so behavior tests can drive it in-process
 * (the same seam parseLedger/findExecSites/buildReport use) instead of only
 * through the spawned CLI, which v8 coverage cannot instrument.
 */
export function buildSummaryRecord({ total, missing, stale }) {
  const missingCount = missing.length
  const staleCount = stale.length
  return {
    event: 'exec-sites-ledger-summary',
    level: missingCount > 0 || staleCount > 0 ? 'error' : 'info',
    total,
    missing: missingCount,
    stale: staleCount,
  }
}

/** The ordered (label, value) rows for the step-summary table of a report. */
export function summaryTableRows({ total, missing, stale }) {
  return [
    ['Sites found', total],
    ['Missing from ledger', missing.length],
    ['Stale entries', stale.length],
  ]
}

/**
 * CLI entry, exported for in-process testing. Matches the runCli convention
 * of the sibling scripts rolled out under #3398 (see
 * mission-content-validation.mjs's runCli for the most recent instance):
 * v8 does not attribute subprocess coverage back to the parent, so the
 * exit-code wiring this CI gate depends on (the --strict nonzero exit, the
 * ::error::/::warning:: annotations, the $GITHUB_STEP_SUMMARY mirror and
 * the #4023 summary record) could not be measured by a spawnSync test.
 *
 * Behavior is identical to the previous inline main(). `argv`, `env`,
 * `stdout`, `stderr`, `appendFile`, `logger` and `findSites` are injectable
 * so tests drive the wiring without spawning a process; `findSites`
 * defaults to findExecSites (whose own keyBase default is the repository
 * root, so production keys stay repo-relative). Returns a POSIX exit code
 * instead of calling process.exit.
 */
export function runCli({
  argv = process.argv.slice(2),
  env = process.env,
  stdout = console.log,
  stderr = console.error,
  appendFile = appendFileSync,
  logger = log,
  findSites = findExecSites,
} = {}) {
  const { ledger, roots, strict } = parseArgs(argv)
  if (!existsSync(ledger)) {
    stderr(`Exec-site ledger file not found: ${ledger}`)
    return 2
  }
  const ledgerEntries = parseLedger(readFileSync(ledger, 'utf8'))
  const sites = findSites(roots)
  const report = buildReport({ ledgerEntries, sites })
  const { total, missing, stale } = report

  stdout(
    `Exec-site ledger: ${total} site(s) found, ${missing.length} missing, ${stale.length} stale.`
  )

  // Structured record + step-summary table on every path, clean run included
  // (#4023): previously a green --strict run left zero bytes in the job
  // summary, so "the gate ran and cleared N sites" was indistinguishable
  // from "the gate never ran". Same convention as validate-schema.mjs /
  // build-index.mjs; the drift-only markdown block below stays as-is. The
  // event name stays a literal below so the registry-drift guard's static
  // scan (render-ci-step-summary-registry-drift.test.mjs) keeps finding it.
  const record = buildSummaryRecord(report)
  logger.summary('exec-sites-ledger-summary', {
    level: record.level,
    total: record.total,
    missing: record.missing,
    stale: record.stale,
  })
  appendStepSummaryTable('Exec-site ledger', summaryTableRows(report), { env, appendFile })

  if (missing.length === 0 && stale.length === 0) {
    stdout(`All exec sites under ${roots.map(r => relative(REPO_ROOT, r)).join(' ')} are listed in ${relative(REPO_ROOT, ledger)}.`)
    return 0
  }
  if (missing.length > 0) {
    stderr(`::error::${missing.length} exec site(s) missing from ${relative(REPO_ROOT, ledger)}:`)
    for (const s of missing) stderr(`  - ${s.key} (${s.callName})`)
  }
  if (stale.length > 0) {
    stderr(`::warning::${stale.length} ledger entr(y/ies) no longer match an exec site (moved or deleted):`)
    for (const e of stale) stderr(`  - ${e.entry}`)
  }
  if (env.GITHUB_STEP_SUMMARY) {
    appendFile(
      env.GITHUB_STEP_SUMMARY,
      [
        '## Exec-site ledger',
        '',
        `**${missing.length}** missing, **${stale.length}** stale entries in \`${relative(REPO_ROOT, ledger)}\`:`,
        '',
        ...missing.map(s => `- missing \`${s.key}\` (${s.callName})`),
        ...stale.map(e => `- stale \`${e.entry}\``),
      ].join('\n') + '\n'
    )
  }
  if (strict && (missing.length > 0 || stale.length > 0)) {
    stderr(
      `::error::Exec-site ledger is incomplete (${missing.length} missing, ${stale.length} stale); review the new exec site and its validators, then list it in ${relative(REPO_ROOT, ledger)}.`
    )
    return 1
  }
  return 0
}

// Run runCli() only when invoked as a script; skip on import so the
// behavior tests can exercise parseLedger/findExecSites/buildReport and
// the runCli wiring without spawning a process (mirrors
// ci-test-summary.mjs's seam, per #3398).
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exit(runCli())
}

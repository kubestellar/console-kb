/**
 * Pure helpers for mission-safety-catalog-scan.mjs, the catalog-wide
 * coherence check that backs the Scripts Tests drift suite
 * scripts/__tests__/mission-safety-catalog-scan.test.mjs.
 *
 * Mission Safety Scan (`scripts/mission-safety-scan.mjs`, the
 * `mission-safety-scan.yml` gate) runs only on the files a pull request
 * touches. A rule that errors on a file the catalog already ships has no
 * contributor-side fix — the file is on master, and only an automation PR
 * that re-touches it ever sees the red. Three instances of that class
 * landed already (#3969 step shape, #4202 vocabulary, #4204
 * step.commands): each false-errored shipped cncf-install missions the
 * moment any PR touched them, and each was found by reproduction, not by
 * a gate. The catalog-wide run closes the loop: it walks the same trees
 * the PR scan selects files from, runs the exact
 * `scanFileForSafetyIssues()` the workflow runs, and counts every
 * error the shipped catalog carries.
 *
 * Kept free of filesystem reads in the exported functions so the suite
 * can drive them in-process (the #4149 CLI floor gate: a spawned-only
 * CLI mode measures as uncovered under v8 coverage).
 */
import { scanFileForSafetyIssues } from './mission-safety-rules.mjs'

/** Trees the catalog scan covers; the PR scan's pathspec minus the
 *  trigger-only distinction (a rule must cohere with the whole catalog,
 *  not only with the files one PR happens to touch). */
export const CATALOG_ROOTS = ['fixes', 'runbooks']

/** The catalog roll-up build-index.mjs writes; never a mission file. */
export const EXCLUDED_FILENAMES = new Set(['index.json'])

const MISSION_EXTENSIONS = /\.(json|ya?ml)$/

/**
 * Collects every mission/runbook file path under `dirs` (recursive,
 * index.json excluded), using `readdir`/`stat` from `fs` injected so
 * tests can drive a virtual tree.
 *
 * @param {string[]} dirs - repo-relative roots to walk
 * @param {typeof import('node:fs')} fs - filesystem module
 * @param {string} [cwd] - absolute base the roots resolve against
 * @returns {string[]} repo-relative paths, deterministic order
 */
export function listCatalogFiles(dirs, fs, cwd = process.cwd()) {
  const out = []
  const walk = dir => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const full = `${dir}/${entry.name}`
      if (entry.isDirectory()) walk(full)
      else if (
        MISSION_EXTENSIONS.test(entry.name) &&
        !EXCLUDED_FILENAMES.has(entry.name)
      ) {
        out.push(full)
      }
    }
  }
  for (const dir of dirs) walk(`${cwd}/${dir}`)
  // The walker walks absolute paths (roots prefixed with cwd), so trim
  // the cwd prefix back off for repo-relative output.
  return out.map(f => (f.startsWith(`${cwd}/`) ? f.slice(cwd.length + 1) : f))
}

/**
 * The shared catalog walk both pass functions ride: reads each file,
 * skips unreadable ones (the same skip contract runSafetyScan carries),
 * counts scanned files, and folds the per-file findings the pass's own
 * visitor returns. Extracted when the second pass (#4322) arrived -
 * both passes walk identically, so the walk lives in one place.
 *
 * @param {string[]} files - repo-relative paths
 * @param {typeof import('node:fs')} fs - filesystem module
 * @param {string} cwd - absolute base the paths resolve against
 * @param {(filePath: string, content: string) => Array<object>} visit -
 *   the pass's own per-file rule evaluation, returning its findings
 * @returns {{filesScanned: number, findings: Array<object>}}
 */
function walkCatalog(files, fs, cwd, visit) {
  const findings = []
  let filesScanned = 0
  for (const filePath of files) {
    let content
    try {
      content = fs.readFileSync(cwd ? `${cwd}/${filePath}` : filePath, 'utf8')
    } catch {
      continue
    }
    filesScanned += 1
    findings.push(...visit(filePath, content))
  }
  return { filesScanned, findings }
}

/**
 * Runs the workflow's own safety rules over the shipped catalog.
 *
 * @param {string[]} files - repo-relative paths
 * @param {typeof import('node:fs')} fs - filesystem module
 * @param {string} cwd - absolute base the paths resolve against
 * @returns {{filesScanned: number, findings: Array<{filePath: string, message: string}>}}
 */
export function scanCatalog(files, fs, cwd = process.cwd()) {
  return walkCatalog(files, fs, cwd, (filePath, content) => {
    const { errors } = scanFileForSafetyIssues(filePath, content)
    return errors.map(message => ({ filePath, message }))
  })
}

/**
 * Classifies a measured catalog finding count against the committed
 * baseline: the same three-way ratchet jscpd-ratchet.mjs carries, so a
 * PR that fixes shipped findings lowers the baseline in the same PR and
 * a PR that adds one fails.
 *
 * @param {number} count
 * @param {number} baseline
 * @returns {'regression'|'ratchet-down'|'pass'}
 */
export function classifyCatalogBaseline(count, baseline) {
  if (count > baseline) return 'regression'
  if (count < baseline) return 'ratchet-down'
  return 'pass'
}

/**
 * The second PR-facing content gate's ruleset (issue #4322): the
 * `Scan Mission Files` gate (`.github/workflows/scan-missions.yml`)
 * drives `scanMissionFile()` from scripts/scanner/ through
 * scripts/scan-pr.mjs's `runScan()`, whose PR-mode failures include the
 * malicious/suspicious-command checks the safety rules do not carry.
 * Its allow-list is part of that ruleset, so the catalog pass applies
 * it too — the envoy entry keeps its meaning here exactly as it does
 * in the PR scan. Both seams are imported from their subdirectory
 * homes (never up through a root-level re-export shim), the layering
 * contract scripts/__tests__/import-direction-drift.test.mjs holds.
 */
import { scanMissionFile } from '../scanner/index.mjs'
import { isMaliciousAllowlisted } from './malicious-allowlist.mjs'

export { isMaliciousAllowlisted }

/**
 * Runs the Scan Mission Files gate's own rules over the shipped
 * catalog, PR-mode style: the malicious findings the PR scan reddens
 * on, after the allow-list suppression. Schema and parse failures are
 * the PR scan's own findings, not dormant-debt ones (the gate reddens
 * on them for any NEW file, and a shipped file that stops parsing has
 * its own CI), so this pass counts malicious findings only — the exact
 * surface the issue measured (55 files on master 951abec).
 *
 * @param {string[]} files - repo-relative paths
 * @param {typeof import('node:fs')} fs - filesystem module
 * @param {string} cwd - absolute base the paths resolve against
 * @returns {{filesScanned: number, findings: Array<{filePath: string, type: string, value: string}>}}
 */
export function scanCatalogMalicious(files, fs, cwd = process.cwd()) {
  return walkCatalog(files, fs, cwd, (filePath, content) => {
    const result = scanMissionFile(content)
    if (result.error) return []
    return (result.scan?.malicious?.findings ?? [])
      .filter(finding => !isMaliciousAllowlisted(filePath, finding))
      .map(finding => ({ filePath, type: finding.type, value: finding.value }))
  })
}

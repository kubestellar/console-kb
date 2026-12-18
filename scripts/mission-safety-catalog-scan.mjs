#!/usr/bin/env node
/**
 * Catalog-wide coherence check for Mission Safety Scan rules.
 *
 * `scripts/mission-safety-scan.mjs` (the `mission-safety-scan.yml` gate)
 * scans only the files a pull request touches, so a rule that errors on a
 * file the catalog already ships sits dormant until some later PR touches
 * that file — then it reddens a required check with an error that has no
 * contributor-side fix (the #3969/#4202/#4204 class; three instances).
 * This script closes that loop: it walks every `fixes/**` and
 * `runbooks/**` mission file, runs the exact `scanFileForSafetyIssues()`
 * the workflow runs, and compares the count against the committed
 * baseline `scripts/mission-safety-catalog-baseline.json`. Since
 * issue #4322 it runs a second pass over the same walk: the `Scan
 * Mission Files` gate's own PR-mode malicious ruleset
 * (`scanMissionFile()` with scan-pr's `MALICIOUS_ALLOWLIST` applied),
 * compared against its own baseline
 * `scripts/mission-safety-catalog-malicious-baseline.json` — that gate
 * was the other PR-facing content reader the catalog-wide check did
 * not cover, and it carries its own dormant false-error surface (55
 * shipped files on master 951abec) whose findings the weekly `--all`
 * run skips by design.
 *
 * Ratchet-shaped like `jscpd-baseline.json`: existing findings never fail
 * (the baseline is the accepted debt, one line per file); a PR that grows
 * the count fails here, and a PR that fixes shipped findings lowers the
 * baseline in the same PR. The drift suite
 * `scripts/__tests__/mission-safety-catalog-scan.test.mjs` runs this same
 * walk as a test, so the check rides the existing Scripts Tests battery —
 * no workflow file changes (this lane's token cannot push those).
 *
 * No network, no subprocess: filesystem reads plus the shared pure rules.
 */
import fs, { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from './lib/logger.mjs'
import {
  CATALOG_ROOTS,
  listCatalogFiles,
  scanCatalog,
  scanCatalogMalicious,
  classifyCatalogBaseline,
} from './lib/mission-safety-catalog-scan.mjs'

const log = createLogger('mission-safety-catalog-scan')

// The catalog trees live at the repository root; this script can be
// invoked from either the root (CONTRIBUTING's convention) or scripts/.
const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// Optional --root <dir> overrides the tree the scan walks (used by the
// CLI spawn suite to drive a temp repository without depending on the
// real catalog's contents).
export function resolveRoot(args, defaultRoot = REPO_ROOT) {
  const i = args.indexOf('--root')
  return i !== -1 && args[i + 1] ? args[i + 1] : defaultRoot
}

export function main() {
  const startedAt = Date.now()
  const root = resolveRoot(process.argv.slice(2))
  const files = listCatalogFiles(CATALOG_ROOTS, fs, root)
  const { filesScanned, findings } = scanCatalog(files, fs, root)
  const baseline = JSON.parse(
    readFileSync(new URL('./mission-safety-catalog-baseline.json', import.meta.url), 'utf8'),
  ).count
  const status = classifyCatalogBaseline(findings.length, baseline)

  // The second PR-facing gate's ruleset (issue #4322): the same walk,
  // the Scan Mission Files PR-mode malicious checks, its own baseline.
  // The ratchet counts FILES (the baseline's "one line per file"
  // semantic), not individual findings: a file's finding count moves
  // with upstream content regenerations without changing which files
  // carry dormant debt.
  const { findings: malicious } = scanCatalogMalicious(files, fs, root)
  const maliciousFiles = new Set(malicious.map(f => f.filePath)).size
  const maliciousBaseline = JSON.parse(
    readFileSync(new URL('./mission-safety-catalog-malicious-baseline.json', import.meta.url), 'utf8'),
  ).count
  const maliciousStatus = classifyCatalogBaseline(maliciousFiles, maliciousBaseline)

  for (const { filePath, message } of findings) {
    console.log(`::error file=${filePath}::${message}`)
  }
  for (const { filePath, type, value } of malicious) {
    console.log(`::error file=${filePath}::Scan Mission Files PR-mode: ${type}: ${value}`)
  }

  log.summary('mission-safety-catalog-scan-summary', {
    level: status === 'regression' || maliciousStatus === 'regression' ? 'error' : status === 'ratchet-down' || maliciousStatus === 'ratchet-down' ? 'warn' : 'info',
    filesScanned,
    findings: findings.length,
    baseline,
    status,
    maliciousFindings: malicious.length,
    maliciousFiles,
    maliciousBaseline,
    maliciousStatus,
    durationMs: Date.now() - startedAt,
  })

  if (status === 'regression') {
    console.error(
      `::error::Catalog safety findings grew: ${findings.length} > baseline ${baseline}. Fix the files or lower the baseline in the same PR.`,
    )
    process.exit(1)
  }
  if (maliciousStatus === 'regression') {
    console.error(
      `::error::Catalog Scan Mission Files PR-mode malicious offending files grew: ${maliciousFiles} > baseline ${maliciousBaseline}. Fix the files or lower scripts/mission-safety-catalog-malicious-baseline.json in the same PR.`,
    )
    process.exit(1)
  }
  if (status === 'ratchet-down') {
    console.log(
      `Catalog safety findings dropped below the baseline (${findings.length} < ${baseline}) — lower scripts/mission-safety-catalog-baseline.json in this PR.`,
    )
  }
  if (maliciousStatus === 'ratchet-down') {
    console.log(
      `Catalog Scan Mission Files PR-mode malicious offending files dropped below the baseline (${maliciousFiles} < ${maliciousBaseline}) — lower scripts/mission-safety-catalog-malicious-baseline.json in this PR.`,
    )
  }
  console.log(`Catalog safety coherence: ${findings.length} finding(s) at baseline ${baseline}`)
  console.log(`Catalog scan-pr coherence: ${maliciousFiles} offending file(s), ${malicious.length} finding(s), at baseline ${maliciousBaseline}`)
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  main()
}

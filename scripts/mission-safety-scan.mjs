#!/usr/bin/env node
/**
 * mission-safety-scan.mjs
 *
 * Standalone extraction of the dangerous-pattern checks currently inlined
 * as a bash `run:` block in `.github/workflows/mission-safety-scan.yml`.
 * The workflow only emits `::error`/`::warning` annotations per finding
 * and a final pass/fail exit code — unlike `validate-schema.mjs` and
 * `scan-pr.mjs`, it has no structured, parseable outcome (no count of
 * files scanned, no breakdown of errors vs. warnings), so a reviewer has
 * to open the raw log/Annotations tab to see what actually happened.
 *
 * This module ports every check from the inline bash 1:1 (same
 * patterns, same error/warning classification) into a pure, unit-tested
 * function, and additionally emits one bounded structured JSON summary
 * line via the shared `scripts/lib/logger.mjs` `summary()` helper
 * (`mission-safety-scan-summary`: `filesScanned`, `errors`, `warnings`,
 * `durationMs`), matching the convention already used by
 * `validate-schema.mjs` (`schema-validation-summary`) and
 * `fuzz-json-fixtures.mjs` (`fuzz-json-fixtures-summary`).
 *
 * This is intentionally a STANDALONE, unit-tested script — it does not
 * modify `.github/workflows/mission-safety-scan.yml`. Creating/updating a
 * workflow file requires the GitHub App `workflows` permission, which
 * this repo's telemetry automation does not hold (see PR #3311 for the
 * same constraint). A maintainer with that permission can replace the
 * inline bash step with:
 *
 *   - name: Scan for dangerous commands
 *     run: node scripts/mission-safety-scan.mjs "$FILES"
 *
 * No new dependency beyond the `yaml` package already used by
 * `build-index.mjs`, no network calls, no exporter — only formats
 * already-computed local counts for the Actions step log / a future
 * $GITHUB_STEP_SUMMARY consumer.
 *
 * The pure rule seam (`scanFileForSafetyIssues` plus its rule tables)
 * lives in `scripts/lib/mission-safety-rules.mjs` since issue #4248's
 * import-direction inversion: this CLI keeps the I/O and CLI layers
 * (runSafetyScan, parseCliFiles, runCli) and re-exports the seam so
 * existing imports keep working. `lib/mission-safety-catalog-scan.mjs`
 * (the catalog-wide coherence check, #4236) imports the seam from the
 * lib leaf too, not from this file — modules under `scripts/`
 * subdirectories must not import root-level orchestrators/CLIs (the
 * `scripts/__tests__/import-direction-drift.test.mjs` gate).
 */
import { readFileSync } from 'node:fs'
import { createLogger } from './lib/logger.mjs'
import { scanFileForSafetyIssues } from './lib/mission-safety-rules.mjs'

// Re-exported so existing imports of `scanFileForSafetyIssues` from this
// file (the unit-test suite) keep working after the pure rule seam moved
// down into lib/ (issue #4248) — the same import-plus-re-export shape the
// assertSafePath consolidation (#3134/#3333) used.
export { scanFileForSafetyIssues }

const log = createLogger('mission-safety-scan')

/**
 * Scans every file in `files` (paths, as produced by the workflow's
 * `git diff --name-only` step) and aggregates findings. Missing/unreadable
 * files are skipped (matching the original bash's `[ -f "$f" ] || continue`
 * guard). Exported for unit testing; does not call process.exit or
 * console.log/error.
 */
export function runSafetyScan(files) {
  let errorCount = 0
  let warningCount = 0
  let filesScanned = 0
  const findings = []

  for (const filePath of files) {
    let content
    try {
      content = readFileSync(filePath, 'utf8')
    } catch {
      continue
    }
    filesScanned += 1
    const { errors, warnings } = scanFileForSafetyIssues(filePath, content)
    errorCount += errors.length
    warningCount += warnings.length
    for (const message of errors) findings.push({ level: 'error', filePath, message })
    for (const message of warnings) findings.push({ level: 'warning', filePath, message })
  }

  return { filesScanned, errorCount, warningCount, findings }
}

/**
 * Splits the CLI arg vector into an array of paths.
 *
 * The upstream workflow (`.github/workflows/mission-safety-scan.yml`) passes
 * paths as a single quoted argument produced by `git diff --name-only …`,
 * which is newline-separated. Splitting on any whitespace (`/\s+/`) would
 * silently break a mission whose path contains a space or tab into two
 * nonexistent paths — the loop's `readFileSync` catch then skips them
 * without emitting a finding, so the scanner reports "Safety scan passed"
 * on a file it never actually opened (issue #3470, same class as the
 * `scan-pr.mjs` bypass fixed in #3280). Split on newline only so
 * whitespace-in-path is preserved end-to-end.
 */
export function parseCliFiles(rawArgs) {
  return rawArgs.flatMap(a => a.split(/\r?\n/)).filter(Boolean)
}

/**
 * CLI entry, exported for in-process testing. Matches the runCli
 * convention of the sibling scripts rolled out under #3398
 * (mission-freshness-audit and friends): v8 does not attribute
 * subprocess coverage back to the parent, so the CLI path (argv
 * parsing, the `::error`/`::warning` annotation loop, the
 * `mission-safety-scan-summary` structured event, the final exit
 * code) has to be importable and injectable before its lines can be
 * measured — the #4149 per-file floor gate exists because a
 * spawn-only CLI mode reads as uncovered.
 *
 * Behavior is identical to the previous inline main(): returns a
 * POSIX exit code (1 when any error-level finding fired, 0
 * otherwise) instead of calling process.exit, so the CLI guard and
 * the tests share one code path. `argv`, `logger`, `stdout` and
 * `now` are injectable so tests can drive the CLI without spawning
 * a process or touching the real clock.
 */
export function runCli({
  argv = process.argv.slice(2),
  logger = log,
  stdout = console,
  now = () => Date.now(),
} = {}) {
  const startedAt = now()
  const files = parseCliFiles(argv)

  const { filesScanned, errorCount, warningCount, findings } = runSafetyScan(files)

  for (const { level, filePath, message } of findings) {
    stdout.log(`::${level} file=${filePath}::${message}`)
  }

  const durationMs = now() - startedAt

  logger.summary('mission-safety-scan-summary', {
    level: errorCount > 0 ? 'error' : 'info',
    filesScanned,
    errors: errorCount,
    warnings: warningCount,
    durationMs,
  })

  if (errorCount > 0) {
    stdout.error(`::error::Found ${errorCount} safety issues. Fix before merging.`)
    return 1
  }

  stdout.log('Safety scan passed')
  return 0
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const exitCode = runCli()
  if (exitCode !== 0) process.exit(exitCode)
}

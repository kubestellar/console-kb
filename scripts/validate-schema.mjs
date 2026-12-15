#!/usr/bin/env node
import { readFileSync, existsSync } from 'fs';
import { resolve as resolvePath } from 'path';
import { parse as parseYaml } from 'yaml';
import { validateMissionExport } from './scanner.mjs';
import { createLogger } from './lib/logger.mjs';
import { discoverMissionFiles } from './lib/mission-discovery.mjs';

const log = createLogger('validate-schema');

/**
 * Directories scanned in `--all` mode. `runbooks/` holds the same
 * `kc-mission-v1` schema format as `fixes/` (see runbooks/README.md) but was
 * previously omitted here, leaving its mission files with no scheduled/push
 * schema-validation coverage.
 */
const ALL_MODE_DIRS = ['fixes', 'runbooks'];

/**
 * Runs schema validation over `files` and returns a result summary.
 * Exported for unit testing; does not call process.exit.
 */
export function runValidation(files) {
  let hasErrors = false;
  let validCount = 0;
  let invalidCount = 0;

  for (const file of files) {
    let content;
    try {
      content = readFileSync(file, 'utf8');
    } catch (err) {
      console.error(`❌ ${file}: Could not read file: ${err.message}`);
      hasErrors = true;
      invalidCount++;
      continue;
    }

    let data;
    try {
      if (file.endsWith('.json')) {
        data = JSON.parse(content);
      } else if (file.endsWith('.yaml') || file.endsWith('.yml')) {
        data = parseYaml(content);
      } else {
        // Try JSON first, then YAML
        try {
          data = JSON.parse(content);
        } catch {
          data = parseYaml(content);
        }
      }
    } catch (err) {
      console.error(`❌ ${file}: Parse error: ${err.message}`);
      hasErrors = true;
      invalidCount++;
      continue;
    }

    const result = validateMissionExport(data);

    if (result.valid) {
      console.log(`✅ ${file}: Valid kc-mission-v1`);
      validCount++;
    } else {
      console.error(`❌ ${file}:`);
      for (const error of result.errors) {
        console.error(`   - ${error}`);
      }
      hasErrors = true;
      invalidCount++;
    }
  }

  return { hasErrors, validCount, invalidCount, total: files.length };
}

/**
 * In-process CLI entry point, extracted from main() as an injectable
 * seam following the runCli convention issue #3398 established and its
 * landed precedents (fuzz-mission-scanner #3399, fuzz-json-fixtures
 * #3400, render-step-summary #3401, render-ci-step-summary #3402,
 * mission-content-validation #3406, mission-freshness-audit /
 * check-exec-sites-ledger via #4029, generate-cncf-missions via #4040,
 * generate-cncf-install-missions via #4058, generate-platform-missions
 * via #4083, and ci-test-summary's own main via #4226, issue #4244).
 * v8 coverage does not attribute a spawned child process's execution
 * back to this file, so the argv/discovery/summary wiring
 * .github/workflows/validate-schema.yml drives on every PR, push and
 * scheduled sweep read as uncovered (61.40% statements) even though
 * __tests__/validate-schema-main.test.mjs exercises the CLI shape
 * end-to-end via execFileSync.
 *
 * Behavior of the real CLI entry is unchanged: runCli() returns the
 * POSIX exit code instead of calling process.exit, and main() maps
 * that to process.exitCode. Every side effect is injectable (argv,
 * the clock, stdout/stderr, the logger, existsSync, and the mission
 * discovery walker) so in-process tests drive the whole wiring
 * deterministically against fixture directories without spawning.
 */
export function runCli({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  clock = Date.now,
  stdout = console.log,
  stderr = console.error,
  logger = log,
  existsImpl = existsSync,
  discoverFiles = discoverMissionFiles,
} = {}) {
  const trigger = argv.includes('--all') ? 'all' : 'changed-files';
  const startedAt = clock();

  let files;
  if (argv.includes('--all')) {
    // Discover all mission files under fixes/ and runbooks/ (used for
    // push/schedule/dispatch full sweeps). The dirs are resolved
    // against the injectable cwd (default process.cwd(), the repo root
    // the workflow runs from) so an in-process test can point the
    // sweep at a fixture tree without chdir.
    files = ALL_MODE_DIRS
      .map(dir => resolvePath(cwd, dir))
      .filter(dir => existsImpl(dir))
      .flatMap(dir => discoverFiles(dir));
    stdout(`Discovered ${files.length} mission files to validate.\n`);
  } else {
    // Each changed file is delivered as its own argv entry (see
    // validate-schema.yml, which uses `git diff -z ... | mapfile -d ''` to
    // build "${FILES[@]}"). Do NOT re-split on whitespace: a mission file
    // whose path contains a space or tab would otherwise be silently
    // broken into two nonexistent paths, causing the scan to no-op on it
    // (same class as #3280, #3470).
    files = argv.filter(Boolean);
  }

  if (files.length === 0) {
    stdout('No files to validate.');
    logger.summary('schema-validation-summary', {
      level: 'info',
      trigger,
      total: 0,
      validCount: 0,
      invalidCount: 0,
      durationMs: clock() - startedAt,
    });
    return 0;
  }

  const { hasErrors, validCount, invalidCount, total } = runValidation(files);
  const durationMs = clock() - startedAt;

  logger.summary('schema-validation-summary', {
    level: hasErrors ? 'error' : 'info',
    trigger,
    total,
    validCount,
    invalidCount,
    durationMs,
  });

  if (hasErrors) {
    stderr('\n❌ Schema validation failed.');
    return 1;
  }
  stdout('\n✅ All files passed schema validation.');
  return 0;
}

function main() {
  process.exitCode = runCli();
}

// CLI entry point
if (process.argv[1] && process.argv[1].endsWith('validate-schema.mjs')) {
  main();
}

import { defineConfig } from 'vitest/config';

// Vitest config for scripts/. Establishes:
//   - explicit test file discovery (__tests__/**/*.test.mjs)
//   - v8 coverage provider with text + lcov + json-summary reporters
//     (so CI can upload lcov + parse json-summary; developers see text)
//   - include/exclude that keeps node_modules and generated fixtures
//     out of the aggregate percentages
//   - coverage thresholds set a few points below current measured
//     values, so a real regression fails locally under
//     `npm test -- --coverage` while a small legitimate dip doesn't
//     cause churn. Ratchet upward in follow-up PRs.
//
// Refs #3299. The companion workflow change (`npm test` runs vitest
// with --coverage, and scripts-tests.yml uploads the lcov artifact)
// has already landed — see .github/workflows/scripts-tests.yml.
//
// Current measured baseline with the include/exclude below
// (2026-12-30, Scripts Tests on master 4cc3fd53, run 52789045175,
// job 163397189358, the third firing of the ratchet action issue
// #4123's staleness marker: `coverage_stale` carried lines/
// statements/branches (slack 2.9-3.05) on every green run since the
// 2026-12-22 re-baseline landed, with 48 test commits under
// scripts/__tests__/ in between):
//   Statements  97.01%
//   Branches    92.05%
//   Functions   95.75%
//   Lines       97.90%
//
// Thresholds are set 1-2 points below each of these so a legitimate
// small dip does not fail CI, but a real regression (a suite deleted,
// a whole file un-tested, a mocked-out helper) does. Ratchet upward
// in follow-up PRs.
//
// The ~2-point slack is itself ratcheted: scripts/lib/ci-test-summary.mjs's
// staleThresholdMetrics (issue #4123, warning-only for one release per
// the owner ruling, then enforced) names any metric whose measured total
// drifts more than 2 points above its threshold, so the gate cannot go
// stale again the way it did twice before (#3359, #3935: thresholds sat
// at 85/84/86/85 while the baseline had climbed to 93/89/91/94).
//
// v8 does not instrument subprocesses, so files that are exercised
// through `spawnSync` from a __tests__/ harness (e.g. validate-schema,
// scan-pr, test-kb-quality-ci, and the generate-cncf-* CLI entry
// points) will report low direct coverage even though they are
// covered end-to-end. That is a v8 limitation, not a coverage gap —
// the aggregate absorbs it and the thresholds are set with that in
// mind. Do not chase per-file 100% on those entry-point scripts.
//
// `catalogs/**/*.mjs` (added by #3638) was missing from `include` below
// until it was added here: the directory didn't exist when the
// install-gen/lib/sources/platform/scanner entries were first added, so
// a real regression in scripts/catalogs/*.mjs could not have failed this
// gate even though it is already exercised by __tests__/catalog-*.test.mjs
// and friends — the same "silent coverage gap" shape as install-gen's
// pre-#3516 exclusion.
export default defineConfig({
  test: {
    include: ['__tests__/**/*.test.mjs'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov', 'json-summary'],
      include: [
        '*.mjs',
        'lib/**/*.mjs',
        'sources/**/*.mjs',
        'platform/**/*.mjs',
        'scanner/**/*.mjs',
        'install-gen/**/*.mjs',
        'catalogs/**/*.mjs',
      ],
      exclude: [
        '__tests__/**',
        'node_modules/**',
        '**/*.config.*',
      ],
      thresholds: {
        lines: 96,
        statements: 96,
        functions: 94,
        branches: 91,
      },
    },
  },
});

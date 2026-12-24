/**
 * Unit tests for the CI-observability record builders and step-summary
 * table helper for the two weekly generator scripts:
 *
 *   - buildInstallGenerationSummaryRecord(report, batchIndex) and
 *     buildPlatformGenerationSummaryRecord(results, batchIndex) from
 *     scripts/lib/generation-run-summary.mjs (re-exported by the
 *     generator scripts so import paths stay stable)
 *   - appendGenerationSummaryTable(...) and the
 *     INSTALL/PLATFORM_GENERATION_SUMMARY_ROWS row specs from the same
 *     module, which render-ci-step-summary.mjs's KNOWN_EVENTS registry
 *     also consumes
 *
 * Before these exports landed, both generators ended their run with
 * free-text console.log output and a Markdown report file only — no
 * `log.summary()` structured line and no $GITHUB_STEP_SUMMARY table,
 * the exact gap class console-kb#3978/#3998 closed for the other
 * CI-invoked scripts that report script outcomes (validate-schema,
 * scan-pr, build-index, generate-cncf-missions, jscpd-ratchet,
 * check-exec-sites-ledger, ci-test-summary). mission-executor.mjs and
 * workflow-failure-notify.mjs are also workflow-invoked without a
 * log.summary() record, but surface their outcomes through the JSON
 * report the workflow parses and the rendered body they print,
 * respectively. A weekly run's published/draft/rejected counts
 * were readable only by opening the raw job log.
 *
 * The record builders are pure functions of their inputs, so these
 * tests pin the fixed key set, the bounded value types (no platform or
 * project names ever appear), the level rule, the -1 sentinel for an
 * unbatched run, and the table-row shape render-ci-step-summary.mjs's
 * KNOWN_EVENTS registry relies on. The registry side is pinned by
 * __tests__/render-ci-step-summary.test.mjs (rendering) and
 * __tests__/render-ci-step-summary-registry-drift.test.mjs (registry
 * membership), so this file covers only the builder side.
 */
import { describe, it, expect } from 'vitest'
import { writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  buildInstallGenerationSummaryRecord,
  appendGenerationSummaryTable,
  buildPlatformGenerationSummaryRecord,
  INSTALL_GENERATION_SUMMARY_ROWS,
  PLATFORM_GENERATION_SUMMARY_ROWS,
  CNCF_MISSION_GENERATION_SUMMARY_ROWS,
} from '../lib/generation-run-summary.mjs'
import { buildInstallGenerationSummaryRecord as buildInstallRecordFromScript } from '../generate-cncf-install-missions.mjs'
import { buildPlatformGenerationSummaryRecord as buildPlatformRecordFromScript } from '../generate-platform-missions.mjs'
import { createLogger } from '../lib/logger.mjs'
import { renderSummary } from '../render-ci-step-summary.mjs'

const INSTALL_KEYS = [
  'event',
  'level',
  'batchIndex',
  'published',
  'drafts',
  'rejected',
  'skipped',
  'errors',
  'avgScore',
]

const PLATFORM_KEYS = [
  'event',
  'level',
  'batchIndex',
  'platformsProcessed',
  'published',
  'drafted',
  'rejected',
  'skipped',
  'failed',
  'avgScore',
]

describe('buildInstallGenerationSummaryRecord', () => {
  it('builds the fixed nine-key record from a run report', () => {
    const record = buildInstallGenerationSummaryRecord(
      { published: 5, drafts: 2, rejected: 1, skipped: 3, errors: 0, avgScore: 72.4567 },
      2,
    )
    expect(Object.keys(record).sort()).toEqual([...INSTALL_KEYS].sort())
    expect(record).toMatchObject({
      event: 'cncf-install-generation-summary',
      level: 'info',
      batchIndex: 2,
      published: 5,
      drafts: 2,
      rejected: 1,
      skipped: 3,
      errors: 0,
    })
  })

  it('rounds avgScore to one decimal and floors a missing score at 0', () => {
    expect(
      buildInstallGenerationSummaryRecord({ avgScore: 72.4567 }, 0).avgScore,
    ).toBe(72.5)
    expect(
      buildInstallGenerationSummaryRecord({}, 0).avgScore,
    ).toBe(0)
  })

  it('marks the level error when the run recorded errors, and pass otherwise', () => {
    expect(
      buildInstallGenerationSummaryRecord({ errors: 3 }, 0).level,
    ).toBe('error')
    // Rejections are a quality-gate outcome, not a run failure.
    expect(
      buildInstallGenerationSummaryRecord({ rejected: 4, errors: 0 }, 0).level,
    ).toBe('info')
  })

  it('uses -1 as the batchIndex sentinel when the run was unbatched', () => {
    expect(
      buildInstallGenerationSummaryRecord({}, null).batchIndex,
    ).toBe(-1)
  })

  it('defaults every missing count to 0 (bounded numbers only, never undefined)', () => {
    const record = buildInstallGenerationSummaryRecord({}, 1)
    for (const key of ['published', 'drafts', 'rejected', 'skipped', 'errors']) {
      expect(record[key], `${key} must default to 0`).toBe(0)
    }
    expect(JSON.stringify(record)).not.toContain('undefined')
  })
})

describe('buildPlatformGenerationSummaryRecord', () => {
  const mixed = [
    { platform: 'eks', verdict: 'pass', score: 85 },
    { platform: 'gke', verdict: 'draft', score: 50 },
    { platform: 'aks', verdict: 'rejected', score: 20 },
    { platform: 'kind', verdict: 'skipped', score: 0 },
    { platform: 'minikube', verdict: 'failed', score: 0 },
  ]

  it('builds the fixed ten-key record from the results array', () => {
    const record = buildPlatformGenerationSummaryRecord(mixed, 1)
    expect(Object.keys(record).sort()).toEqual([...PLATFORM_KEYS].sort())
    expect(record).toMatchObject({
      event: 'platform-install-generation-summary',
      level: 'error',
      batchIndex: 1,
      platformsProcessed: 5,
      published: 1,
      drafted: 1,
      rejected: 1,
      skipped: 1,
      failed: 1,
    })
  })

  it('averages only the positive scores, rounded to one decimal', () => {
    // (85 + 50 + 20) / 3 = 51.666... → 51.7 — the 0-score skipped/failed
    // rows must not drag the average down (they never reached the gate).
    expect(buildPlatformGenerationSummaryRecord(mixed, 0).avgScore).toBe(51.7)
  })

  it('reports avgScore 0 when no result was scored', () => {
    const record = buildPlatformGenerationSummaryRecord(
      [{ verdict: 'skipped', score: 0 }],
      0,
    )
    expect(record.avgScore).toBe(0)
  })

  it('marks the level error only on failed verdicts; rejections stay info', () => {
    expect(
      buildPlatformGenerationSummaryRecord(
        [{ verdict: 'rejected', score: 10 }],
        0,
      ).level,
    ).toBe('info')
    expect(
      buildPlatformGenerationSummaryRecord(
        [{ verdict: 'failed', score: 0 }],
        0,
      ).level,
    ).toBe('error')
  })

  it('emits no platform names anywhere in the record (bounded cardinality)', () => {
    const record = buildPlatformGenerationSummaryRecord(mixed, 0)
    expect(JSON.stringify(record)).not.toContain('eks')
    expect(JSON.stringify(record)).not.toContain('minikube')
  })
})

describe('appendGenerationSummaryTable', () => {
  // Files live inside a private mkdtempSync() directory that is removed
  // in the finally block — never written directly into os.tmpdir(),
  // where a predictable name could collide with another process's file.
  function makeStepSummaryPath() {
    const dir = mkdtempSync(join(tmpdir(), 'gen-summary-'))
    const stepSummaryPath = join(dir, 'step-summary.md')
    writeFileSync(stepSummaryPath, '')
    return stepSummaryPath
  }

  function runInstallAppend(record) {
    const stepSummaryPath = makeStepSummaryPath()
    const prev = process.env.GITHUB_STEP_SUMMARY
    process.env.GITHUB_STEP_SUMMARY = stepSummaryPath
    try {
      appendGenerationSummaryTable({
        title: '🌱 CNCF Install Generation Summary',
        rows: INSTALL_GENERATION_SUMMARY_ROWS,
        record,
      })
      return readFileSync(stepSummaryPath, 'utf8')
    } finally {
      if (prev === undefined) delete process.env.GITHUB_STEP_SUMMARY
      else process.env.GITHUB_STEP_SUMMARY = prev
      rmSync(dirname(stepSummaryPath), { recursive: true, force: true })
    }
  }

  it('appends the two-column markdown table for the install record', () => {
    const record = buildInstallGenerationSummaryRecord(
      { published: 4, drafts: 1, rejected: 0, skipped: 2, errors: 0, avgScore: 71.2 },
      0,
    )
    const table = runInstallAppend(record)

    expect(table).toContain('## 🌱 CNCF Install Generation Summary')
    expect(table).toContain('| Metric | Value |')
    expect(table).toContain('| Batch | 0 |')
    expect(table).toContain('| Published | 4 |')
    expect(table).toContain('| Errors | 0 |')
    expect(table).toContain('| Average score | 71.2 |')
    // Every row value is a primitive count, never a name or undefined.
    for (const line of table.split('\n')) {
      if (line.startsWith('| ') && !line.includes('---')) {
        expect(line).not.toContain('undefined')
      }
    }
  })

  it('appends the platform table for the platform record', () => {
    const record = buildPlatformGenerationSummaryRecord(
      [
        { verdict: 'pass', score: 90 },
        { verdict: 'failed', score: 0 },
      ],
      1,
    )
    const stepSummaryPath = makeStepSummaryPath()
    const prev = process.env.GITHUB_STEP_SUMMARY
    process.env.GITHUB_STEP_SUMMARY = stepSummaryPath
    try {
      appendGenerationSummaryTable({
        title: '🌱 Platform Install Generation Summary',
        rows: PLATFORM_GENERATION_SUMMARY_ROWS,
        record,
      })
      const table = readFileSync(stepSummaryPath, 'utf8')
      expect(table).toContain('| Batch | 1 |')
      expect(table).toContain('| Platforms processed | 2 |')
      expect(table).toContain('| Failed | 1 |')
    } finally {
      if (prev === undefined) delete process.env.GITHUB_STEP_SUMMARY
      else process.env.GITHUB_STEP_SUMMARY = prev
      rmSync(dirname(stepSummaryPath), { recursive: true, force: true })
    }
  })

  it('is a no-op when GITHUB_STEP_SUMMARY is unset (local runs)', () => {
    const prev = process.env.GITHUB_STEP_SUMMARY
    delete process.env.GITHUB_STEP_SUMMARY
    try {
      expect(() =>
        appendGenerationSummaryTable({
          title: '🌱 Platform Install Generation Summary',
          rows: PLATFORM_GENERATION_SUMMARY_ROWS,
          record: buildPlatformGenerationSummaryRecord([], null),
        }),
      ).not.toThrow()
    } finally {
      if (prev !== undefined) process.env.GITHUB_STEP_SUMMARY = prev
    }
  })
})

describe('script re-exports keep the import paths stable', () => {
  it('generate-cncf-install-missions.mjs re-exports buildInstallGenerationSummaryRecord', () => {
    expect(buildInstallRecordFromScript).toBe(buildInstallGenerationSummaryRecord)
  })

  it('generate-platform-missions.mjs re-exports buildPlatformGenerationSummaryRecord', () => {
    expect(buildPlatformRecordFromScript).toBe(buildPlatformGenerationSummaryRecord)
  })

  it('CNCF_MISSION_GENERATION_SUMMARY_ROWS is the exact field set generate-cncf-missions.mjs records (issue #4450)', () => {
    // The original generator's record has no builder function (its
    // emission sites build the record inline), so the row spec is
    // pinned directly against the field list both its emission sites
    // carry: a new record field that misses the rows, or a row that
    // names a field neither site emits, fails here first.
    expect(CNCF_MISSION_GENERATION_SUMMARY_ROWS.map(([key]) => key)).toEqual([
      'batchIndex',
      'projectsProcessed',
      'generated',
      'skipped',
      'errors',
      'durationMs',
    ])
    // The renderer's KNOWN_EVENTS entry consumes the same array (one
    // shape, one home): importing it here would re-pin the renderer's
    // membership, which registry-drift already owns, so this only
    // asserts the label set the renderer's own rendering tests read.
    expect(CNCF_MISSION_GENERATION_SUMMARY_ROWS.map(([, label]) => label)).toEqual([
      'Batch',
      'Projects processed',
      'Mission PRs created',
      'Skipped',
      'Errors',
      'Duration (ms)',
    ])
  })

  it('a real createLogger() summary() line carries the record verbatim (the generators literal-call shape)', () => {
    const record = buildPlatformGenerationSummaryRecord(
      [{ verdict: 'pass', score: 90 }],
      null,
    )
    // createLogger().summary() writes to process.stdout; capture it to
    // assert the line is real JSON and identical to the record — the
    // same shape the generators emit via their literal summary() call.
    const originalWrite = process.stdout.write.bind(process.stdout)
    const captured = []
    process.stdout.write = (chunk) => {
      captured.push(String(chunk))
      return true
    }
    try {
      createLogger('test-generator').summary('platform-install-generation-summary', record)
    } finally {
      process.stdout.write = originalWrite
    }
    const line = captured.find(l => l.includes('platform-install-generation-summary'))
    expect(line).toBeTruthy()
    expect(JSON.parse(line)).toEqual(record)
  })
})

describe('both records render through render-ci-step-summary.mjs', () => {
  it('renders cncf-install-generation-summary as a table with a pass result', () => {
    const record = buildInstallGenerationSummaryRecord(
      { published: 4, drafts: 1, rejected: 0, skipped: 2, errors: 0, avgScore: 71.2 },
      0,
    )
    const out = renderSummary(JSON.stringify(record))
    expect(out).toContain('| Batch | 0 |')
    expect(out).toContain('| Published | 4 |')
    expect(out).toContain('| Errors | 0 |')
    expect(out).toContain('| Average score | 71.2 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders cncf-install-generation-summary with errors as a fail', () => {
    const record = buildInstallGenerationSummaryRecord(
      { published: 0, drafts: 0, rejected: 0, skipped: 1, errors: 2, avgScore: 0 },
      1,
    )
    const out = renderSummary(JSON.stringify(record))
    expect(out).toContain('| Errors | 2 |')
    expect(out).toContain('| Result | ❌ fail |')
  })

  it('renders platform-install-generation-summary as a table with a pass result', () => {
    const record = buildPlatformGenerationSummaryRecord(
      [
        { verdict: 'pass', score: 80 },
        { verdict: 'draft', score: 55 },
        { verdict: 'rejected', score: 25 },
        { verdict: 'skipped', score: 0 },
      ],
      2,
    )
    const out = renderSummary(JSON.stringify(record))
    expect(out).toContain('| Batch | 2 |')
    expect(out).toContain('| Platforms processed | 4 |')
    expect(out).toContain('| Rejected | 1 |')
    expect(out).toContain('| Result | ✅ pass |')
  })

  it('renders platform-install-generation-summary with failures as a fail', () => {
    const record = buildPlatformGenerationSummaryRecord(
      [{ verdict: 'failed', score: 0 }],
      0,
    )
    const out = renderSummary(JSON.stringify(record))
    expect(out).toContain('| Failed | 1 |')
    expect(out).toContain('| Result | ❌ fail |')
  })
})

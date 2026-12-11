/**
 * cncf-mission-gen-artifact-naming-drift.test.mjs
 *
 * Drift guard for the workflow half of the search-state wipe fix
 * (kubestellar/console-kb#4176; the script half is PR #4177).
 *
 * The verified cause of the recurring ledger wipe (48 recorded incidents,
 * most recently 2026-12-11 losing 571 processedIds): every `generate`
 * batch job wrote its updated ledger to the SAME `search-state.json`
 * filename, `cncf-mission-gen.yml`'s `Upload artifacts` step packed that
 * one file into every `report-batch-<N>` artifact, and the collect job's
 * `download-artifact` with `merge-multiple: true` extracted all batch
 * artifacts concurrently onto that one path. The torn interleaved result
 * (two JSON documents concatenated) is what `merge-search-state.mjs`'s
 * corrupt-base self-heal then turned into a committed empty ledger.
 *
 * The fix has two workflow sides, and both are pinned here against a
 * silent regression (a workflow edit that reintroduces the bare
 * `search-state.json` upload path would re-arm the race while every
 * scripts/ test stays green — the same file-blind drift shape the
 * spec-home suites guard):
 *
 *   1. a `Stage batch-numbered search state` step must exist in the
 *      generate job, copy the batch's `search-state.json` to
 *      `search-state-${{ matrix.batch }}.json` (the exact name the merge
 *      script's batch glob `^search-state-\d+\.json$` has always read),
 *      and be skipped in dry runs;
 *   2. the upload `path` list must carry the batch-numbered state
 *      (`search-state-*.json`, hyphenated) and must NOT name the bare
 *      `search-state.json`, so no two artifacts ever extract onto one
 *      path. The hyphen is load-bearing: the staging step's `cp` leaves
 *      the flat `search-state.json` in the working directory, and the
 *      hyphenless `search-state*.json` glob still matches it (`*`
 *      matches the empty string), which would re-arm the collision;
 *   3. the collect job's merge invocation stays wired to
 *      `scripts/merge-search-state.mjs` (the step the batch-numbered
 *      files finally feed), and the download step keeps extracting all
 *      batch artifacts into one directory — the pairing the staging
 *      step exists to make safe.
 *
 * Pure filesystem reads of `.github/workflows/cncf-mission-gen.yml`; no
 * network, no workflow execution. Runs inside the existing Scripts Tests
 * job, so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const WORKFLOW = join(
  __dirname,
  '..',
  '..',
  '.github',
  'workflows',
  'cncf-mission-gen.yml',
)

describe('cncf-mission-gen.yml batch artifact naming drift guards (#4176)', () => {
  const workflow = readFileSync(WORKFLOW, 'utf8')

  it("stages each batch's search state under its batch-numbered name", () => {
    // The step must exist and copy to the batch-numbered filename the
    // merge script globs for. The copy (not a move) keeps the runner-local
    // search-state.json in place for the batch's own report step.
    const stageIdx = workflow.indexOf('- name: Stage batch-numbered search state')
    expect(
      stageIdx,
      'the "Stage batch-numbered search state" step must exist in the generate job',
    ).toBeGreaterThan(-1)
    const stepEnd = workflow.indexOf('\n      - name:', stageIdx + 10)
    const stepBlock = workflow.slice(stageIdx, stepEnd === -1 ? undefined : stepEnd)
    expect(
      stepBlock,
      'the staging step must copy search-state.json to search-state-${{ matrix.batch }}.json (the merge glob)',
    ).toContain('cp search-state.json "search-state-${{ matrix.batch }}.json"')
    expect(
      stepBlock,
      'the staging step must be guarded to runs where a state was actually written',
    ).toContain('if [ -f search-state.json ]')
  })

  it("skips the staging step in dry runs, like the collect job's own guard", () => {
    const stageIdx = workflow.indexOf('- name: Stage batch-numbered search state')
    expect(stageIdx).toBeGreaterThan(-1)
    const stepEnd = workflow.indexOf('\n      - name:', stageIdx + 10)
    const stepBlock = workflow.slice(stageIdx, stepEnd === -1 ? undefined : stepEnd)
    expect(
      stepBlock,
      'the staging step must carry the dry-run guard the collect job keys on',
    ).toContain("if: needs.plan.outputs.dry_run != 'true'")
  })

  it('uploads the batch-numbered search state and not the bare filename', () => {
    // The upload path block: the `path: |` list of the Upload artifacts
    // step, extracted so the assertion sees only the uploaded names.
    const uploadIdx = workflow.indexOf('- name: Upload artifacts')
    expect(uploadIdx).toBeGreaterThan(-1)
    // Line-anchored scan, no backtracking-prone nested repetition: find
    // the `path: |` line, then take the indented lines that follow until
    // the first non-indented continuation key (CodeQL flagged the
    // original regex's `(\s+.+\n)+?` as exponential on crafted inputs).
    const uploadSection = workflow.slice(uploadIdx)
    const pathHeader = uploadSection.match(/path: \|\n/)
    expect(
      pathHeader,
      'the Upload artifacts step must carry a path list',
    ).toBeTruthy()
    const pathLines = []
    for (const line of uploadSection.slice(pathHeader.index + pathHeader[0].length).split('\n')) {
      if (!/^\s+\S/.test(line)) break
      pathLines.push(line)
    }
    const pathList = pathLines.join('\n') + '\n'
    expect(
      pathList,
      'the upload path must list the hyphenated search-state-*.json: the staging step\'s cp leaves the flat search-state.json in the working directory, and the hyphenless search-state*.json glob still matches it, re-arming the 14-writer collision (#4179)',
    ).toMatch(/search-state-\*\.json/)
    expect(
      pathList,
      'the upload path must NOT name the hyphenless search-state*.json glob: a * matches the empty string, so it matches the flat search-state.json the cp leaves behind (#4179)',
    ).not.toMatch(/search-state\*\.json/)
    expect(
      pathList,
      'the upload path must NOT name bare search-state.json: with merge-multiple extraction, two artifacts carrying it tear the file (#4176)',
    ).not.toMatch(/search-state\.json/)
  })

  it('keeps the collect job merging through scripts/merge-search-state.mjs', () => {
    // The batch-numbered files are only useful because this step reads
    // them; a rewrite that bypasses the merge script orphans the staging
    // step's output the same way the pre-fix glob was orphaned.
    expect(workflow).toContain('node scripts/merge-search-state.mjs')
  })

  it('keeps the download step extracting all batch artifacts into one directory', () => {
    // The staging step exists precisely because this step merges
    // multiple artifacts onto shared paths; a future "fix" that removes
    // merge-multiple must keep the batch-numbered names or re-arm the
    // race by another route, so pin the pairing.
    expect(workflow).toContain('merge-multiple: true')
    expect(workflow).toContain('pattern: report-batch-*')
  })
})

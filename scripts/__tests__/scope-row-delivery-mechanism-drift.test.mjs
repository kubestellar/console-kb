import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * scope-row-delivery-mechanism-drift.test.mjs
 *
 * Drift guard for the delivery-mechanism claims in the scheduled-fleet
 * runbook's Scope table and docs/slo.md (issue #4398).
 *
 * The Scope table's Role column tells an on-call responder what a red
 * run of each workflow DID to the published catalog: whether it wrote
 * `master` directly (the blast-radius half of triage - the artifact is
 * already live, recovery is the index-publish-failure runbook's
 * rollback path) or landed its content through a PR (nothing is live
 * until a merge; recovery is close the PR). The table is also the
 * fleet inventory the scheduled-fleet-inventory-drift suite pins by
 * name, so a responder who just read a `Workflow failure: Generate
 * Platform Install Missions` issue trusts the row to say which of the
 * two situations they are in.
 *
 * What #4398 found: the platform-install-gen row claimed it "writes
 * `fixes/platform-install/**` and `fixes/index.json` directly to
 * `master`" while every version of the workflow since its birth
 * (#294) has pushed a dated branch and opened a PR
 * (`git push origin "$BRANCH"` then `gh pr create`) - the same
 * PR-delivery shape cncf-install-gen.yml carries, and the shape
 * Prevention spec 20 already documents for it ("that workflow lands
 * its missions through a PR rather than a direct push"). The false
 * claim was born in #3180 (2026-09-03), before the alert existed, and
 * survived three fleet-inventory landings (#4021, #4031, #4379)
 * because every one of those pins is keyed on workflow NAMES, never
 * on the Role column's mechanism text: the row was wrong on the day
 * it was written, and no gate could see it. docs/slo.md's alert-watch
 * paragraph carried the same sentence ("platform-install-gen.yml,
 * which writes directly to ..."), so two hand-maintained inventories
 * agreed with each other and both disagreed with the repository - the
 * #4024/#4027 shape, on a column no suite read.
 *
 * What this suite pins (pure filesystem reads, no network):
 *
 *   1. The platform-install-gen row must STATE its PR delivery (the
 *      row that lied may not go silent on the mechanism) and must not
 *      claim a direct master write - in both directions, with the
 *      delivery shape DERIVED from the workflow file at test time
 *      (never pasted), so a future mechanism change fails the pin
 *      until the row follows it.
 *   2. docs/slo.md must not carry the platform-install-gen
 *      direct-write claim.
 *   3. Fleet-wide, no Scope row may claim a direct master write
 *      unless the workflow it names actually pushes `master` (derived
 *      from the workflow's own `git push` lines) - the recurrence
 *      guard, so the wrong sentence cannot arrive by copy-paste into
 *      another row the way it survived three inventory landings.
 *
 * The pin is scoped to mechanism claims, not full sentences: the Role
 * column is free to describe anything else about the workflow.
 */
const __dirname = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = join(__dirname, '..', '..')
const WORKFLOWS_DIR = join(REPO_ROOT, '.github', 'workflows')
const SCOPE_PART = join(
  REPO_ROOT,
  'runbooks',
  'incident-response-scheduled-workflow-failure',
  'scope-and-incident-classes.md',
)
const SLO = join(REPO_ROOT, 'docs', 'slo.md')

/** Reads a workflow file's body (accepts a bare name or a repo path). */
function workflowBody(file) {
  return readFileSync(join(WORKFLOWS_DIR, file.replace(/^.*\//, '')), 'utf8')
}

/**
 * The Scope table rows, parsed into { name, file, schedule, role }.
 * Row shape: | `Name` (`.github/workflows/file.yml`) | schedule | role |
 */
function scopeTableRows() {
  const part = readFileSync(SCOPE_PART, 'utf8')
  return [
    ...part.matchAll(
      /^\|\s*`([^`]+)`\s*\(`([^)]+)`\)\s*\|\s*([^|]+)\|\s*([^|]+)\|/gm,
    ),
  ].map((m) => ({
    name: m[1],
    file: m[2],
    schedule: m[3].trim(),
    role: m[4].trim(),
  }))
}

/** True when the workflow opens a PR for its generated content. */
function isPrDelivered(file) {
  return /gh pr create/.test(workflowBody(file))
}

/**
 * True when the workflow pushes `master` directly. Derived from its
 * own `git push` lines: a push to a `$BRANCH` variable is the
 * PR-delivery half (the branch the `gh pr create` below it opens),
 * any other `git push` (`git push`, `git push origin master`) writes
 * a branch the checkout pins - `master` in every workflow here that
 * carries one. Workflows with no `git push` at all are not direct
 * pushers.
 */
function directPushesMaster(file) {
  const body = workflowBody(file)
  const pushLines = body
    .split('\n')
    .filter((line) => /^\s*(if )?git push/.test(line))
  return pushLines.length > 0 && pushLines.some((line) => !line.includes('$BRANCH'))
}

/** The docs' claim vocabulary for a direct master write, inside one table cell. */
const DIRECT_MASTER_CLAIM = /(?:writes|publishes|pushes)[^\n|]*directly to `?master`?/i

describe('Scope table delivery-mechanism drift guards (issue #4398)', () => {
  const rows = scopeTableRows()
  const slo = readFileSync(SLO, 'utf8')

  it('the Scope table parses into workflow rows (the mechanism pins have a subject)', () => {
    // The arms below find rows by workflow file; a reformat that
    // breaks the row pattern must fail here loudly rather than let
    // the mechanism pins pass vacuously on a table whose rows never
    // parsed (every find() would return undefined and skip).
    expect(
      rows.length,
      'the Scope table in scope-and-incident-classes.md has no workflow rows; update scopeTableRows() when the table moves or changes shape',
    ).toBeGreaterThan(0)
  })

  it('the platform-install-gen row states its PR delivery, not a direct master write (issue #4398)', () => {
    // The finding itself: the row claimed a direct master write while
    // the workflow pushes a dated branch and opens a PR - wrong since
    // the row's birth in #3180, invisible to every name-keyed pin.
    // Both halves are pinned: the PR claim must be present (so the
    // row cannot go silent on the mechanism) and the direct-master
    // claim must be absent (so it cannot repeat the false one).
    const row = rows.find((r) => r.file === '.github/workflows/platform-install-gen.yml')
    expect(
      row,
      'the Scope table has no platform-install-gen.yml row; the fleet inventory requires one (the scheduled-fleet-inventory-drift suite pins the name)',
    ).toBeDefined()
    expect(
      isPrDelivered('.github/workflows/platform-install-gen.yml'),
      'platform-install-gen.yml no longer opens a PR for its generated content (no `gh pr create` in its run blocks); this suite pins the row to the workflow, so update the row AND this derivation in the same PR that changes the delivery mechanism',
    ).toBe(true)
    expect(
      /PR|pull request/i.test(row.role),
      `the platform-install-gen row's Role column does not state the PR delivery the workflow actually uses ("${row.role.slice(0, 80)}"); a responder reading it to size blast radius concludes the artifact is already live on master when nothing merged (issue #4398)`,
    ).toBe(true)
    expect(
      DIRECT_MASTER_CLAIM.test(row.role),
      `the platform-install-gen row's Role column claims a direct master write while the workflow opens a PR - the false blast-radius claim filed as #4398; state the PR delivery instead`,
    ).toBe(false)
  })

  it('docs/slo.md does not carry the platform-install-gen direct-write claim (issue #4398)', () => {
    // slo.md's alert-watch paragraph carried the same false sentence
    // ("platform-install-gen.yml, which writes directly to
    // fixes/platform-install/** and fixes/index.json at the highest
    // cadence..."), so the SLO doc's blast-radius context agreed with
    // the runbook and both disagreed with the repository. The cadence
    // claim may stay; the direct-write claim may not.
    expect(
      /platform-install-gen\.yml[^\n]{0,120}writes directly to/.test(slo),
      'docs/slo.md still claims platform-install-gen.yml "writes directly to" the catalog; the workflow opens a PR (issue #4398). The cadence claim may stay, the direct-write claim may not.',
    ).toBe(false)
  })

  it('no Scope row claims a direct master write its workflow does not perform', () => {
    // The inverse direction, fleet-wide: the direct-push fleet is
    // build-index.yml (the bare `git push` of its auto-index commit)
    // and cncf-mission-gen.yml (`git push origin master` for
    // search-state.json). A row for any other workflow claiming a
    // direct master write is the #4398 class arriving by copy-paste:
    // the sentence survived three inventory landings because no gate
    // read the Role column. The mechanism is DERIVED from the
    // workflow file, never pasted, so a workflow that genuinely
    // changes shape updates the verdict with it.
    for (const row of rows) {
      if (!DIRECT_MASTER_CLAIM.test(row.role)) continue
      expect(
        directPushesMaster(row.file),
        `the Scope row for ${row.name} (${row.file}) claims a direct master write, but the workflow carries no master push (only branch pushes or none at all) - either the row is wrong (the #4398 class) or the workflow changed delivery shape and the row must follow it in the same PR`,
      ).toBe(true)
    }
  })
})

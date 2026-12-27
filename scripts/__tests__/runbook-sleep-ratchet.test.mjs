/**
 * Ratchet for `sleep` commands in the shipped runbooks/ catalog
 * (console-kb#4298).
 *
 * runbooks/README.md's quality bar has said "No `sleep` commands" since
 * 2026-04-25 (commit 6cf3c5c9), but 4 of the 11 shipped runbooks carry
 * 7 bounded `sleep` commands (three of the four were added AFTER the bar
 * landed), and no gate enforced the rule: a `sleep 99` command passes
 * validate-schema.mjs, test-kb-quality-ci.mjs and mission-safety-scan.mjs
 * (verified in the issue). The bar was prose only, and prose that
 * contradicts the shipped catalog is worse than no bar — a contributor
 * whose runbook is rejected for a `sleep` can point at four merged
 * runbooks doing the same thing.
 *
 * This suite is the ratchet half of the fix: the existing sites are
 * baselined (modernizing them is welcome but was never a merge blocker,
 * per the README's grandfathered note), and any NEW `sleep` site — in any
 * runbook, including the four grandfathered ones — fails CI. When a
 * grandfathered site is modernized, remove it from the baseline in the
 * same PR; the baseline can only shrink.
 *
 * Detection mirrors the issue's own measurement: walk every string field
 * of every runbooks/*.json and match `sleep N` in command position —
 * the start of a line, after a `&&`/`;`, or after a newline. A prose
 * mention inside a description field that never forms a command line
 * still matches only in command position, the same rule the scanner
 * families use.
 *
 * Pure filesystem reads; no network, no build. Runs inside the existing
 * Scripts Tests job, so no workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const RUNBOOKS_DIR = join(__dirname, '..', '..', 'runbooks')

/** A `sleep N` in command position: line start, after &&, or after ;. */
const SLEEP_COMMAND_RE = /(^|\n|&&|;)\s*sleep\s+\d+/g

/**
 * The grandfathered baseline: the per-file count of runbook-sleep sites
 * that existed on master 55d8e920 when the ratchet landed (issue #4298's
 * measurement — 7 commands across 4 runbooks). A count may only be
 * lowered (sites modernized away), never raised, and a file may only be
 * removed from the map, never added.
 */
const GRANDFATHERED = new Map([
  // sleep 12 + sleep 30 (etcd static-pod stop/restart reconciliation)
  ['disaster-recovery.json', 2],
  // sleep 15 + sleep 30 (etcd static-pod stop/restart reconciliation)
  ['restore-etcd-snapshot.json', 2],
  // sleep 5 x2 (stability-guard pacing between API-server probes)
  ['install-kubestellar-controller.json', 2],
  // sleep 5 (poll-loop iteration inside the 40-minute bounded restore wait)
  ['verify-cnpg-backup.json', 1],
])

/** Recursively collects every string value in a parsed JSON structure. */
function deepStrings(value, out = []) {
  if (typeof value === 'string') {
    out.push(value)
  } else if (Array.isArray(value)) {
    for (const item of value) deepStrings(item, out)
  } else if (value && typeof value === 'object') {
    for (const item of Object.values(value)) deepStrings(item, out)
  }
  return out
}

/** Counts command-position `sleep N` occurrences across all string fields. */
function countSleepSites(runbookPath) {
  const parsed = JSON.parse(readFileSync(runbookPath, 'utf8'))
  let count = 0
  for (const text of deepStrings(parsed)) {
    const matches = text.match(SLEEP_COMMAND_RE)
    if (matches) count += matches.length
  }
  return count
}

/** Every shipped runbook file (json members of runbooks/, in name order). */
function runbookFiles() {
  return readdirSync(RUNBOOKS_DIR)
    .filter((f) => f.endsWith('.json'))
    .sort()
}

describe('runbooks/ sleep ratchet (#4298)', { timeout: 30_000 }, () => {
  it('no runbook gains a sleep site beyond the grandfathered baseline', () => {
    const offenders = []
    for (const file of runbookFiles()) {
      const total = countSleepSites(join(RUNBOOKS_DIR, file))
      const allowed = GRANDFATHERED.get(file) ?? 0
      if (total > allowed) {
        offenders.push(`${file}: ${total} sleep site(s), baseline allows ${allowed}`)
      }
    }
    expect(
      offenders,
      `runbooks carrying sleep commands beyond the grandfathered baseline (replace with kubectl wait or a bounded poll loop, or — if modernizing a grandfathered site — shrink the baseline in the same PR): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it('every grandfathered entry still names real sites (the baseline cannot go stale)', () => {
    const stale = []
    for (const [file, allowed] of GRANDFATHERED) {
      const total = countSleepSites(join(RUNBOOKS_DIR, file))
      // A baseline count above the measured total means a site was
      // modernized away without shrinking the baseline: the ratchet
      // would keep allowing a site that no longer exists.
      if (allowed > total) stale.push(`${file}: baseline ${allowed} > measured ${total}`)
    }
    expect(
      stale,
      `grandfathered baseline entries larger than the measured sites (shrink them so the ratchet tightens): ${stale.join('; ')}`,
    ).toEqual([])
  })

  it('the ratchet sees a new sleep site (red-first sanity: detection, not vacuity)', () => {
    const text = 'kubectl get nodes\nsleep 99\necho done'
    expect(text.match(SLEEP_COMMAND_RE)).not.toBeNull()
    const inline = 'kubectl get pods && sleep 5'
    expect(inline.match(SLEEP_COMMAND_RE)).not.toBeNull()
    // A prose mention with no command-position form does not match.
    const prose = 'avoid sleep here, use kubectl wait'
    expect(prose.match(SLEEP_COMMAND_RE)).toBeNull()
  })

  it('the README quality bar scopes the rule and names the grandfathered set', () => {
    const readme = readFileSync(join(RUNBOOKS_DIR, 'README.md'), 'utf8')
    // The bar must scope to new submissions and name the ratchet, so the
    // prose cannot silently return to claiming an unenforced absolute.
    expect(readme).toContain('No new `sleep` commands')
    expect(readme).toContain('bounded poll loop')
    expect(readme).toContain('runbook-sleep-ratchet.test.mjs')
    expect(readme).toContain('Grandfathered `sleep` sites')
    // The "What Are Runbooks" bullet must stay scoped (prefer, not the
    // absolute form that contradicted the catalog) and point at the note.
    const bullet = readme
      .split('\n')
      .find((l) => l.includes('`kubectl wait` over `sleep`'))
    expect(bullet).toBeTruthy()
    expect(bullet).toContain('legacy exceptions')
    expect(bullet).toContain('ratchet')
  })
})

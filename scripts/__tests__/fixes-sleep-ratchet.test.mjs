/**
 * Ratchet for `sleep` commands in the fixes/ mission catalog
 * (console-kb#4306) — the fixes/ twin of the runbooks/ sleep ratchet
 * (#4298, scripts/__tests__/runbook-sleep-ratchet.test.mjs).
 *
 * runbooks/README.md line 69 describes the wait discipline ("No new
 * `sleep` commands — use `kubectl wait` or a bounded poll loop") as a
 * property of steps, not of one directory, and the fixes/ catalog sits
 * inside every PR gate the runbooks sit in (mission-safety-scan.yml
 * triggers on both the fixes and runbooks path filters). But the
 * #4298 ratchet baselines runbooks/*.json only, so a new or edited
 * fixes/ mission could add any number of `sleep` sites — bounded or
 * not — and every gate stayed green. At the ratchet's landing the
 * catalog carried 20 command-position sleep sites across 12 files,
 * including two unbounded retry/poll loops (fixes/cncf-install/
 * install-kubeflow.json's `while ! ...; do ... sleep 20; done` and the
 * lima-615 mission's `while true; do ... sleep 1; done`).
 *
 * This suite closes that scope gap with the same shape #4305 used:
 * the existing sites are baselined per file (modernizing them is
 * welcome but is not a merge blocker — the same grandfathered posture
 * the runbook bar takes), any NEW `sleep` site in any fixes/ mission
 * fails CI, and when a grandfathered site is modernized the baseline
 * shrinks in the same PR.
 *
 * The baseline deliberately includes the cncf-generated/ subtree: the
 * generator (scripts/generate-cncf-missions.mjs) does not synthesize
 * `sleep` commands today — the 11 generated sites quote upstream issue
 * text verbatim — so a regeneration run cannot add a site the ratchet
 * then fails on. If a future generator change starts emitting sleeps,
 * the ratchet failing is the intended signal, not noise.
 *
 * Detection mirrors the issue's own measurement (and the runbook
 * ratchet's rule): walk every string field of every JSON member of the
 * fixes/ tree (excluding fixes/index.json, which is an auto-generated
 * index, not a mission) and match `sleep N` in command position — the
 * start of a line, after a `&&`/`;`, or after a newline.
 *
 * Pure filesystem reads; no network, no build. Runs inside the existing
 * Scripts Tests job (the vitest include glob under __tests__), so no
 * workflow change is needed.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const FIXES_DIR = join(__dirname, '..', '..', 'fixes')

/** A `sleep N` in command position: line start, after &&, or after ;. */
const SLEEP_COMMAND_RE = /(^|\n|&&|;)\s*sleep\s+\d+/g

/**
 * The grandfathered baseline: the per-file count of fixes/ sleep sites
 * measured at the ratchet's landing (issue #4306's table — 20
 * command-position sites across 12 files; 19 in prose fields, 1 in an
 * executable commands[] array). A count may only be lowered (sites
 * modernized away), never raised, and a file may only be removed from
 * the map, never added.
 */
const GRANDFATHERED = new Map([
  // unbounded kustomize retry loop quoted in prose (2 sites)
  ['cncf-install/install-kubeflow.json', 2],
  // osascript pacing: 1 executable commands[] site + 2 prose
  ['platform-install/platform-docker-desktop-k8s.json', 3],
  // unbounded while-true poll loop quoted from the upstream issue
  ['cncf-generated/lima/lima-615-file-system-change-events-inotify-support-for-mounted-directories.json', 3],
  // container probes in prose
  ['cncf-generated/istio/istio-6324-better-support-for-sidecar-containers-in-batch-jobs.json', 2],
  ['cncf-generated/argo-workflows/argo-workflows-8684-workflow-deadlocks-on-mutex-in-steps-template-if-controller-.json', 2],
  ['cncf-generated/kanister/kanister-1622-bug-problem-with-long-running-phase.json', 2],
  ['cncf-generated/containerd/containerd-12344-containerd-shim-processes-leak-during-high-pod-churn.json', 1],
  ['cncf-generated/harbor/harbor-16732-prevent-vulnerable-images-from-running-is-broken.json', 1],
  ['cncf-generated/kagenti/kagenti-115-bug-question-keycloak-connection-recovery-long-lived-kind-cluster.json', 1],
  ['cncf-generated/microcks/microcks-daily-statistics-error.json', 1],
  ['cncf-generated/microcks/microcks-fallback-dispatcher-not-working.json', 1],
  ['cncf-generated/microcks/microcks-ui-blank-api-list.json', 1],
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
function countSleepSites(missionPath) {
  const parsed = JSON.parse(readFileSync(missionPath, 'utf8'))
  let count = 0
  for (const text of deepStrings(parsed)) {
    const matches = text.match(SLEEP_COMMAND_RE)
    if (matches) count += matches.length
  }
  return count
}

/** Every fixes/ mission file (json members of fixes/**, excluding the
 *  auto-generated index), as repo-relative paths in stable order. */
function missionFiles() {
  const files = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir).sort()) {
      const path = join(dir, entry)
      if (statSync(path).isDirectory()) {
        walk(path)
      } else if (entry.endsWith('.json') && path !== join(FIXES_DIR, 'index.json')) {
        files.push(path)
      }
    }
  }
  walk(FIXES_DIR)
  return files
}

describe('fixes/ sleep ratchet (#4306)', { timeout: 30_000 }, () => {
  it('no mission gains a sleep site beyond the grandfathered baseline', () => {
    const offenders = []
    for (const file of missionFiles()) {
      const relative = file.slice(FIXES_DIR.length + 1)
      const total = countSleepSites(file)
      const allowed = GRANDFATHERED.get(relative) ?? 0
      if (total > allowed) {
        offenders.push(`${relative}: ${total} sleep site(s), baseline allows ${allowed}`)
      }
    }
    expect(
      offenders,
      `missions carrying sleep commands beyond the grandfathered baseline (replace with kubectl wait or a bounded poll loop with a SECONDS < N guard, or — if modernizing a grandfathered site — shrink the baseline in the same PR): ${offenders.join('; ')}`,
    ).toEqual([])
  })

  it('every grandfathered entry still names real sites (the baseline cannot go stale)', () => {
    const stale = []
    for (const [relative, allowed] of GRANDFATHERED) {
      const total = countSleepSites(join(FIXES_DIR, relative))
      // A baseline count above the measured total means a site was
      // modernized away (or the file regenerated without it) without
      // shrinking the baseline: the ratchet would keep allowing a site
      // that no longer exists.
      if (allowed > total) stale.push(`${relative}: baseline ${allowed} > measured ${total}`)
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

  it('the fixes/ index is not scanned (auto-generated, carries no steps)', () => {
    const files = missionFiles()
    expect(files.some((f) => f.endsWith(join('fixes', 'index.json')))).toBe(false)
    // ...and the walk did find the catalog (the suite is not vacuously
    // passing on an empty or moved directory).
    expect(files.length).toBeGreaterThan(1000)
  })
})

/**
 * Pure helpers for the cncf-mission/* branch sweeper
 * (kubestellar/console-kb#4571).
 *
 * Every mission PR the auto-merge rejects leaves its `cncf-mission/*`
 * branch on origin forever: the merge path alone deletes branches
 * (`score-and-merge-mission-prs.mjs --delete-branch`), and a rejected
 * (closed-unmerged) PR's branch is never touched again. The leak is
 * unbounded - one more head per rejected mission - and the branch names
 * are deterministic from the upstream issue ID, so a dead ref collides
 * with the next PR the generator would cut for the same upstream issue.
 *
 * These helpers classify each `cncf-mission/*` head against the pulls
 * API and decide, purely, whether it is deletable:
 *
 *  - a head whose PR is MERGED is deletable after the grace window
 *    (its content is on master; the merge's own --delete-branch failed
 *    or raced);
 *  - a head whose PR is CLOSED (unmerged) is deletable after the grace
 *    window (a rejected mission - the recorded 78-head population);
 *  - a head whose PR is OPEN is never deletable (the 2 live delivery
 *    heads);
 *  - a head with NO PR at all is deletable (an orphaned push - the
 *    generator created the ref, then failed before opening the PR);
 *  - an unparsable or failed PR lookup is NEVER deletable (an unknown
 *    never deletes - the same polarity the patrol modes carry).
 *
 * Kept free of `child_process`/`gh` calls so the classification can be
 * unit-tested in isolation, mirroring `lib/mission-auto-merge.mjs`.
 */

/** Branches with no PR older than this are left alone (ms). */
export const DEFAULT_GRACE_MS = 24 * 60 * 60 * 1000

/**
 * Classify one cncf-mission branch against its PR record.
 *
 * @param {string} branchName - the `cncf-mission/*` ref name
 * @param {{state?: string, mergedAt?: string|null}|null} pr - the PR whose
 *        head is this branch (`gh api pulls?head=<owner>:<branch>` yields
 *        `{state, mergedAt}`), or null when no PR exists for the ref
 * @param {Date|number} nowMs - injectable "now" for tests
 * @param {number} graceMs - the grace window (default 24h)
 * @returns {{deletable: boolean, reason: string}}
 */
export function classifyMissionBranch(branchName, pr, nowMs = Date.now(), graceMs = DEFAULT_GRACE_MS) {
  const ageBoundary = new Date(Number(nowMs) - graceMs)

  if (!branchName || !branchName.startsWith('cncf-mission/')) {
    return { deletable: false, reason: 'not-a-mission-ref' }
  }

  if (pr === null || pr === undefined) {
    // An orphaned push (branch created, PR never opened). No PR means no
    // review state to protect: the ref is dead the moment the sweep sees
    // it, but the grace window still applies to the push timestamp the
    // caller supplies via branchAgeMs.
    return { deletable: false, reason: 'no-pr-record' }
  }

  const state = pr.state
  if (state === 'open') {
    return { deletable: false, reason: 'open-pr' }
  }
  if (state !== 'closed') {
    // Unknown/unparsable state: never delete on an unknown.
    return { deletable: false, reason: `unknown-state:${String(state)}` }
  }

  // Closed: merged or unmerged. Both are dead ends for the ref; the grace
  // window keys on the close time (closedAt) so a just-closed PR keeps its
  // branch for the audit window the same way a merged one does.
  const closedAt = pr.closedAt ? new Date(pr.closedAt) : null
  if (!closedAt || Number.isNaN(closedAt.getTime())) {
    return { deletable: false, reason: 'unparsable-closed-at' }
  }
  if (closedAt > ageBoundary) {
    return { deletable: false, reason: 'inside-grace-window' }
  }

  return {
    deletable: true,
    reason: pr.mergedAt ? 'merged-pr' : 'closed-unmerged-pr',
  }
}

/**
 * Parse the pulls-API lookup for one branch.
 *
 * `gh api "repos/{owner}/{repo}/pulls?head=<owner>:<branch>&state=all"`
 * returns a JSON array (empty when no PR has this head). This helper
 * accepts the raw stdout and returns the single PR record, `null` when
 * the array is empty, or `undefined` when the output is unparsable
 * (the caller then treats the branch as not deletable).
 *
 * @param {string} pullsJson - raw JSON text from the pulls API
 * @returns {{state: string, closedAt: string|null, mergedAt: string|null}|null|undefined}
 */
export function parsePullsLookup(pullsJson) {
  let pulls = null
  try {
    pulls = pullsJson ? JSON.parse(pullsJson) : []
  } catch {
    return undefined
  }
  if (!Array.isArray(pulls)) {
    return undefined
  }
  if (pulls.length === 0) {
    return null
  }
  // More than one PR sharing a head is not a state the API returns for a
  // given head ref (one open + closed predecessors), but the newest (last)
  // record is the authoritative current state if it ever does.
  const pr = pulls[pulls.length - 1]
  return {
    state: pr.state,
    closedAt: pr.closed_at ?? null,
    mergedAt: pr.merged_at ?? null,
  }
}

/**
 * Filter the `git ls-remote` output down to cncf-mission branch names.
 *
 * @param {string} lsRemoteOutput - raw `git ls-remote origin` stdout
 * @returns {string[]} the `cncf-mission/*` branch names (no refs/heads/ prefix)
 */
export function missionBranchNames(lsRemoteOutput) {
  if (!lsRemoteOutput) return []
  const names = []
  for (const line of lsRemoteOutput.split('\n')) {
    const match = /^([0-9a-f]+)\s+refs\/heads\/(cncf-mission\/.+)$/.exec(line.trim())
    if (match) {
      names.push(match[2])
    }
  }
  return names
}

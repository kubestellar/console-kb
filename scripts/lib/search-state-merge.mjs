/**
 * Pure deep-merge logic for CNCF mission search-state batch artifacts.
 *
 * Extracted from the "Merge search state files" step of
 * .github/workflows/cncf-mission-gen.yml (see kubestellar/console-kb#3197)
 * so the merge algorithm can be unit-tested without shelling out to `node -e`.
 */

/**
 * Deep-merge one batch's `projects` map into an accumulator, combining
 * per-source `processedIds` (deduped) and taking the most recent
 * `lastSearched`/`cursor` values present in the batch.
 *
 * @param {object} merged - accumulator with a `projects` map (mutated and returned)
 * @param {object} batch - parsed batch search-state.json contents
 * @returns {object} the same `merged` object, updated in place
 */
export function mergeProjectsInto(merged, batch) {
  for (const [repo, sources] of Object.entries(batch.projects || {})) {
    if (!merged.projects[repo]) merged.projects[repo] = {}
    for (const [srcId, srcData] of Object.entries(sources)) {
      const existing = merged.projects[repo][srcId] || { processedIds: [] }
      if (Object.prototype.hasOwnProperty.call(srcData, 'lastSearched')) {
        existing.lastSearched = srcData.lastSearched
      }
      if (Object.prototype.hasOwnProperty.call(srcData, 'cursor')) {
        existing.cursor = srcData.cursor
      }
      const ids = new Set([...(existing.processedIds || []), ...(srcData.processedIds || [])])
      existing.processedIds = [...ids]
      merged.projects[repo][srcId] = existing
    }
  }
  return merged
}

/**
 * Minimum number of distinct projects a corrupt base must carry before the
 * self-heal refuses to erase it (issue kubestellar/console-kb#4176).
 *
 * The corrupt-base self-heal (landed #3568, replacing #3541's hard fail)
 * exists so a wedge-shaped corrupt read cannot permanently stop the daily
 * scheduled run. But the wipe direction is real too: the base is the ONLY
 * copy of the dedup ledger in the collect job (the per-batch
 * search-state-<N>.json files never exist — every batch artifact carries
 * the same flat filename — so mergeSearchStates(baseState, batches) has
 * nothing to rebuild from). A self-heal on a ledger of any size therefore
 * erases the whole processed-Ids memory and the "Commit search state" step
 * pushes the empty state to master. That wipe has fired 48 times in the
 * ledger's history (most recently 2026-12-11: 60 projects / 571
 * processedIds -> 0 in commit 47ed64f5).
 *
 * The guard: a corrupt base carrying at least this many distinct projects
 * is treated as a real ledger, and the CLI exits 1 instead of self-healing,
 * so a torn read stops the run for triage instead of silently erasing the
 * ledger. A corrupt base below the threshold (0 or 1 projects — a fresh
 * ledger, or the not-yet-initialized shape) keeps the self-heal, preserving
 * the #3568 wedge fix for the only case where the self-heal loses nothing.
 *
 * Counting distinct PROJECTS (not processedIds): the wipe event's observable
 * shape is the projects count collapsing, the same number the CLI's summary
 * line reports, and a threshold of 1 keeps every historical empty-or-trivial
 * base on the self-heal path.
 */
export const CORRUPT_BASE_MIN_PROJECTS = 2

/**
 * Count the distinct projects in a search-state object, tolerating the
 * shapes a corrupt-but-partially-parsed state can take (missing `projects`,
 * non-object `projects`). Pure: used by the CLI's corrupt-base guard to
 * decide between self-heal and fail-loud (issue #4176).
 *
 * @param {object|null} state - a search-state object (may be null/absent)
 * @returns {number} the count of distinct keys under `projects`, 0 on any
 *   non-object shape
 */
export function countProjects(state) {
  if (!state || typeof state !== 'object') return 0
  const projects = state.projects
  if (!projects || typeof projects !== 'object') return 0
  return Object.keys(projects).length
}

/**
 * Decide what the CLI does with a corrupt base (issue #4176).
 *
 * @param {object|null} state - the parsed base state (null when the base is
 *   ABSENT — the no-inputs case, which is a self-heal, not a guard case)
 * @param {number} [minProjects] - the ledger threshold (default
 *   CORRUPT_BASE_MIN_PROJECTS); injectable so tests pin the decision, not
 *   the constant
 * @returns {{selfHeal: boolean, projects: number, reason: string}} the
 *   decision: selfHeal=true continues with an empty base (the #3568 wedge
 *   fix), selfHeal=false means the caller must exit 1 so the run stops
 *   instead of erasing the ledger
 */
export function corruptBaseDecision(state, minProjects = CORRUPT_BASE_MIN_PROJECTS) {
  const projects = countProjects(state)
  const selfHeal = projects < minProjects
  const reason = selfHeal
    ? `corrupt base carries ${projects} project(s), below the ${minProjects}-project ledger threshold — self-healing (nothing to erase; the #3568 wedge fix stands)`
    : `corrupt base carries ${projects} projects (>= ${minProjects}), a real dedup ledger — refusing to self-heal (a torn read must stop the run for triage, not erase ${projects} projects; issue #4176)`
  return { selfHeal, projects, reason }
}

/**
 * Merge a base search-state object with any number of batch search-state
 * objects, returning a fresh merged state (does not mutate inputs).
 *
 * @param {object|null} baseState - existing search-state.json contents, or null
 * @param {object[]} batchStates - parsed batch-*.json contents, in any order
 * @param {() => string} [now] - injectable clock for `lastUpdated`, for tests
 * @returns {object} merged state: { version, lastUpdated, projects }
 */
export function mergeSearchStates(baseState, batchStates, now = () => new Date().toISOString()) {
  const merged = { version: 1, lastUpdated: now(), projects: {} }
  if (baseState && typeof baseState === 'object') {
    Object.assign(merged, structuredClone(baseState))
    merged.projects = merged.projects || {}
  }
  for (const batch of batchStates) {
    if (batch && typeof batch === 'object') {
      mergeProjectsInto(merged, batch)
    }
  }
  merged.lastUpdated = now()
  return merged
}

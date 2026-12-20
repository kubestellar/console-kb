/**
 * slo-prose-refresh.mjs (lib half)
 *
 * Pure helpers for refreshing the ONE number in docs/slo.md that
 * automation, not a human, moves: the generated-mission count the
 * adoption-signals section quotes from fixes/index.json (issue
 * #4363).
 *
 * The race: `build-index.yml` re-commits `fixes/index.json` after
 * every mission merge and `platform-install-gen.yml` regenerates it
 * 4x daily, while the prose number in docs/slo.md line 46 is
 * refreshed by hand. Between an auto-ingest merge and the next hand
 * refresh, the drift pin
 * (`scripts/__tests__/slo-ga4-adoption-signals-drift.test.mjs`)
 * reddens every mission-adding PR's Scripts Tests and Fuzzing runs
 * on a lag the PR author cannot fix from their own branch without
 * being stranded by the next auto-ingest (measured on #4361/#4362,
 * Dec 19-20 2026: prose 1,712, index 1,713). The fix direction the
 * issue decided: the same automation that updates the index
 * refreshes the prose in the same commit, so the two can never
 * diverge past one auto-commit.
 *
 * This module holds the pure half so tests can drive it in-process
 * (the #4149 CLI floor gate): count the generated missions an index
 * carries, find the one prose occurrence of `<N> generated ones`,
 * and splice a new number in. The thin CLI in
 * `scripts/slo-prose-refresh.mjs` holds the file I/O.
 *
 * Kept free of filesystem reads and writes in every exported
 * function (the layering contract scripts/__tests__/
 * import-direction-drift.test.mjs pins: this module sits under
 * scripts/lib/ and must not import from any root-level scripts/*.mjs).
 */
/**
 * build-index.mjs's default author for mission files that carry no
 * author field; the generated missions all land under it. Mirrors
 * the `data.author || 'KubeStellar Bot'` default in
 * scripts/build-index.mjs and GENERATED_AUTHOR_DEFAULT in the drift
 * pin, so all three homes name the same identity.
 */
export const GENERATED_AUTHOR = 'KubeStellar Bot'

/**
 * The prose fragment the adoption-signals section quotes the count
 * through: `1,713 generated ones`. Exported so the drift pin, this
 * rewriter, and any future reader agree on the exact anchor; a
 * reworded doc must update the pin and this module in the same
 * change (the pin's own toContain assertions force that already).
 */
export const GENERATED_ONES_ANCHOR = 'generated ones'

/**
 * The (record key, table label) pairs the renderer's KNOWN_EVENTS
 * entry and any step-summary table this record surfaces read, kept
 * here next to the record builder so the two cannot drift apart (the
 * SCAN_SUMMARY_ROWS / ALERT_ISSUE_SUMMARY_ROWS convention).
 */
export const SLO_PROSE_REFRESH_ROWS = [
  ['status', 'Outcome'],
  ['generated', 'Generated missions'],
  ['generated_formatted', 'Generated (formatted)'],
  ['from', 'Prose said'],
  ['to', 'Index says'],
  ['wrote', 'Doc rewritten'],
]

/**
 * Counts the generated missions an index object carries: the
 * missions whose `author` field is (or defaults to) the generated
 * identity. The same counting rule the drift pin applies
 * (`m.author ?? GENERATED_AUTHOR_DEFAULT`), never a re-walk of the
 * tree (the index is the artifact the automation commits; the prose
 * quotes the index).
 *
 * @param {{missions?: Array<{author?: string}>}} index - a parsed
 *   fixes/index.json document
 * @returns {number} the generated-mission count
 */
export function countGeneratedMissions(index) {
  const missions = Array.isArray(index?.missions) ? index.missions : []
  return missions.filter(
    (m) => (m?.author ?? GENERATED_AUTHOR) === GENERATED_AUTHOR,
  ).length
}

/**
 * Formats a count the way the drift pin's toContain assertion reads
 * it: en-US thousands separators (`1713` -> `1,713`), the same
 * `n.toLocaleString('en-US')` shape the pin and the doc share.
 *
 * @param {number} count
 * @returns {string}
 */
export function formatGeneratedCount(count) {
  return count.toLocaleString('en-US')
}

/**
 * The splice contract, one shape for every outcome:
 *   - 'updated' - exactly one occurrence was rewritten, `text` is
 *     the new document
 *   - 'current' - the prose already quotes the count; `text` is the
 *     document unchanged (idempotent: re-running a committed refresh
 *     is a no-op)
 *   - 'absent'  - the anchor does not appear; `text` is the document
 *     unchanged. The rewriter must never insert a sentence the doc
 *     does not carry: the adoption-signals section's shape belongs
 *     to the drift pin, and a missing anchor is a reworded doc the
 *     pin (not this tool) must catch.
 *
 * @typedef {'updated'|'current'|'absent'} RefreshOutcome
 */

/**
 * Rewrites the `<N> generated ones` count in the adoption-signals
 * prose to `count`. Matches ONLY a number immediately followed by
 * the anchor word with a single space, and only when the whole
 * repository text carries exactly one such occurrence (a second
 * occurrence means the doc grew a new site the pin does not know
 * about; splicing blind could pick the wrong one, so the function
 * reports 'absent' rather than guessing).
 *
 * @param {string} text - the full docs/slo.md document
 * @param {number} count - the generated-mission count to write
 * @returns {{outcome: RefreshOutcome, text: string, from?: string,
 *   to?: string}} the outcome plus the (possibly rewritten) document
 */
export function refreshGeneratedCount(text, count) {
  const to = formatGeneratedCount(count)
  const pattern = /(\d[\d,]*) generated ones/g
  const matches = [...String(text).matchAll(pattern)]
  if (matches.length === 0) return { outcome: 'absent', text }
  if (matches.length > 1) return { outcome: 'absent', text }
  const [match] = matches
  if (match[1] === to) return { outcome: 'current', text }
  const from = match[1]
  const index = match.index ?? 0
  const rewritten =
    text.slice(0, index) +
    `${to} ${GENERATED_ONES_ANCHOR}` +
    text.slice(index + match[0].length)
  return { outcome: 'updated', text: rewritten, from, to }
}

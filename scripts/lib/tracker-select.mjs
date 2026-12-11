/**
 * tracker-select.mjs (lib half)
 *
 * Pure helpers for the `select-tracker` mode of
 * scripts/workflow-failure-notify.mjs: the dedup selection the
 * alerting workflows' five sites each pasted inline
 * (`scheduled-workflow-failure-issue.yml`'s open-issue check,
 * `alert-canary.yml`'s alert-liveness and patrol-liveness legs, and
 * `startup-failure-patrol.yml`'s open-issue check and clean-window
 * comment step), extracted per the accepted ruling on
 * kubestellar/console-marketplace#1245 (Option A: extract the mode
 * now + land the copy-identity drift gate). This is the console-kb
 * instance of that class, issue #4156.
 *
 * The class has fired in four sibling repositories
 * (console-marketplace #1244: four copies drifted between the two
 * commits of one PR; homebrew-tap's #577/#912 lineage; console's
 * five-site #25598; kubestellar-mcp's four-site #1543), and this
 * repository's two variants carry exactly the divergence the class
 * produces: one repo, two jq shapes for the same selection, one of
 * them (the canary's) interpolating the title into the jq program
 * text - the shell-injection shape console's #13720 fix hardened
 * away for this same query.
 *
 * Contract (the same one every sibling port carries):
 *   - the selected issue number on stdout, nothing on no match;
 *   - a multi-match reduced to the OLDEST open tracker (the lowest
 *     number; the listing is exact-title filtered so a "match" is a
 *     same-titled sibling, and a same-titled pair reaching a comment
 *     step breaks its single-issue assumption) with a `::warning::`
 *     on stderr naming every match;
 *   - exit 1 on a dead or unparsable query so a broken dedup never
 *     reads as no-open-issue (the polarity rule canary-run-count and
 *     the patrol's list-runs already carry: a false all-clear is the
 *     failure mode every detector here exists to prevent).
 *
 * The jq program binds the title through `env.SEARCH_TITLE`, never
 * `--arg`: gh's embedded `--jq` rejects the external jq binary's
 * `--arg` flag (the docs#7861 porting rule), and the env form is the
 * shell-injection hardening console's #13720 fix established for
 * this same query shape.
 *
 * No exporter, metrics backend, or off-box data flow: the caller
 * prints stdout only. The argv helper builds the `gh issue list`
 * invocation; the caller decides how to run it (the CLI uses
 * `execFileSync`, overridable for tests).
 */

/**
 * The label the alerting workflows filter their tracker listings by.
 * Exported so tests and the runbook can pin the one default the five
 * sites shared (both inline variants filter by `workflow-failure`).
 */
export const DEFAULT_LABEL = 'workflow-failure'

/**
 * The server-side `gh issue list --jq` projection: the exact-title
 * select plus the reduce-to-oldest, emitting a `[number, warning]`
 * pair on a multi-match (warning names every match so a responder
 * sees the sibling the selection did not act on), a bare `[number]`
 * on a single match, and `[]` on no match. The projection is
 * load-bearing server-side for the same reason LISTING_JQ is in the
 * close audit: a raw listing page for this repository's tracker line
 * is past `execFileSync`'s 1 MiB default `maxBuffer` on burst days.
 */
export const SELECT_JQ = [
  '[.[] | select(.title == env.SEARCH_TITLE) | {number, title}]',
  '| if length > 1 then',
  '  [ (sort_by(.number) | .[0].number),',
  '    ("::warning::title dedup matched " + (length | tostring)',
  '    + " open issues (" + (sort_by(.number) | map(.number | tostring) | join(", "))',
  '    + "); acting on the oldest only - a second open tracker splits the alert record") ]',
  'elif length == 1 then [ .[0].number ]',
  'else [] end',
].join(' ')

/**
 * Builds the `gh issue list` argv for the selection. Env-bounded
 * (REPOSITORY and LABEL from the environment, the title crossing via
 * `env.SEARCH_TITLE` inside the jq program, never an interpolated
 * argv element): the whole argv is either constants or values the
 * ledgered exec site's validators already bound, and the title can
 * interpolate workflow names (repo-controlled text), so it must not
 * ride an argv element at all.
 *
 * @param {string} repository - e.g. "kubestellar/console-kb"
 * @param {string} [label] - the label filter; defaults to
 *        DEFAULT_LABEL
 * @returns {string[]} the full argv, argv[0] being 'gh'
 */
export function buildSelectArgv(repository, label = DEFAULT_LABEL) {
  return [
    'gh',
    'issue',
    'list',
    '--repo',
    repository,
    '--state',
    'open',
    '--label',
    label,
    '--json',
    'number,title',
    '--jq',
    SELECT_JQ,
  ]
}

/**
 * Split the projection's output into its `{ number, warning }`
 * result. Pure: takes the stdout text the projection produced, not
 * the query itself.
 *
 * An unparsable shape (a bare number, an object, a plain error string
 * - anything the projection on the other side of a broken pipe could
 * emit) is an error, not an empty selection: the caller exits 1 so a
 * corrupt response can never read as no-open-issue (the same
 * total-parser contract canary-run-count's `/^\\d+$/` check carries).
 *
 * @param {string} stdoutText - the gh child's stdout
 * @returns {{ number: string | null, warning: string | null }} the
 *        selected issue number (null on no match) and the multi-match
 *        warning (null unless a multi-match was reduced)
 * @throws {Error} on a shape the projection does not produce
 */
export function parseSelectResult(stdoutText) {
  let parsed
  try {
    parsed = JSON.parse(stdoutText)
  } catch (err) {
    throw new Error(
      `parseSelectResult: gh issue list result is not JSON (${err instanceof Error ? err.message : String(err)})`,
    )
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      `parseSelectResult: expected an array, got ${JSON.stringify(parsed).slice(0, 80)}`,
    )
  }
  if (parsed.length === 0) return { number: null, warning: null }
  if (parsed.length === 1 && (typeof parsed[0] === 'number' || typeof parsed[0] === 'string')) {
    return { number: String(parsed[0]), warning: null }
  }
  if (
    parsed.length === 2 &&
    (typeof parsed[0] === 'number' || typeof parsed[0] === 'string') &&
    typeof parsed[1] === 'string' &&
    parsed[1].startsWith('::warning::')
  ) {
    return { number: String(parsed[0]), warning: parsed[1].slice('::warning::'.length) }
  }
  throw new Error(
    `parseSelectResult: unexpected select result shape ${JSON.stringify(parsed).slice(0, 80)}`,
  )
}

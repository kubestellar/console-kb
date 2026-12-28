# shellcheck shell=bash
# shellcheck disable=SC2034
# The library's globals (REPO_ROOT_DIR, now, lookback_hours,
# CLEAN_WINDOW_HEADING and the helper functions) are consumed by the
# mode files the dispatcher sources after this file; shellcheck cannot
# see use across a source boundary.
# patrol_lib.sh - the shared half of the startup-failure patrol
# (issue #1382, the per-mode split of startup_failure_patrol.sh).
#
# Sourced by every scripts/patrol-modes/<mode>.sh and by the
# scripts/startup_failure_patrol.sh dispatcher BEFORE the mode
# dispatch, so a mode body runs with exactly the environment the
# pre-split monolith gave it: the same option flags, the same
# required-var/exit helpers, the same markdown/JSON escaping and the
# same step-summary writer. Nothing here dispatches; nothing here
# prints. A mode file must never re-set these - the dispatcher owns
# the mode argument, this library owns everything the mode inherits.
#
# The split is mechanical (issue #1382): every mode body moved
# verbatim from the monolith's case arm, so this library carries the
# helpers and globals those bodies reference. The mode-registry
# derivation gate (tests/patrol-mode-registry-drift.test.mjs, landed
# with #1379) still derives the arm set from the dispatcher and pins
# the unknown-mode error string and the per-mode suite coverage to
# it in both directions, so the three lockstep sites stay held
# together through the split.
# shellcheck disable=SC2016  # literal backtick/markdown strings in single quotes, not variable expansion
set -uo pipefail

# Repo root (the directory containing this script's parent's parent),
# used by check-issue-urls to find registry.json by default. This file
# sits in scripts/patrol-modes/, one level deeper than the monolith
# whose body moved here, so the climb is two directories: the
# single-`..` form the #1382 split carried over verbatim resolved to
# scripts/ and the default registry path to scripts/registry.json,
# which does not exist - the 2026-12-16 patrol run's
# "registry not found" failure (issue #1396).
# The dispatcher owns the mode argument (${1}); the library only
# prepares the shared environment the mode bodies inherit. `now` and
# `lookback_hours` keep their monolith defaults so a mode body reads
# them exactly as before the split.
REPO_ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

now="${NOW:-$(date -u '+%Y-%m-%d %H:%M UTC')}"
lookback_hours="${LOOKBACK_HOURS:-26}"

# The stable title the patrol files under (the dedup key select-tracker
# searches for and the close audit selects closed trackers by).

# classify_unvalidated_candidate <run_head_sha> <rows...> - the
# merged-fork-unvalidated-count head-comparison verdict (issue #1361,
# the docs #7953 / console-kb #4213 port): whether a zero-job
# `failure` run counts as the merged-without-validation class.
#
# Input rows are TSV lines from either PR-resolution query
# (commits/<sha>/pulls or pulls?head=...&state=all), each
# `number<TAB>head.sha<TAB>merged_at`:
#   - `final_head_zero_jobs` - the run sits at the PR's current head,
#     so no later head exists and the zero-job failure at this head
#     is the record the merge left. COUNTS.
#   - `superseded_head` - the PR's current head differs from the
#     run's head, so a later head exists (the approval and the green
#     runs it produced); the merged content was validated at that
#     head. Does NOT count.
#   - `closed_unmerged` - the PR never merged (an empty merged_at):
#     its content did not land, so nothing landed unvalidated. Does
#     NOT count; checked FIRST so it wins over final_head at any head
#     - a PR that never merged cannot leave unvalidated merged
#     content whatever head the run sat at.
#   - `unresolved` - no usable row: the polarity contract keeps the
#     COUNT (a dead lookup must never read as an exclusion, the same
#     rule the mode's fatal-query stages carry).
# The verdict is printed on stdout; the caller counts on
# final_head_zero_jobs and unresolved.
#
# The rows are split into fields with pure bash (issue #1481): the
# pre-batch shape forked up to three awk processes per PR row (one
# awk per row per verdict pass), and the verdict passes below only
# ever COMPARE the pre-split fields, so the field extraction is
# hoisted out of the passes entirely. The verdict priority order is
# unchanged and pinned by
# scripts/patrol-suite/merged-fork-unvalidated-count.test.sh:
# pass 1 closed_unmerged at any head, pass 2 exact-head
# final_head_zero_jobs, pass 3 superseded_head. The splitting uses
# parameter expansion, NOT `IFS=$'\t' read`: the shell's read
# collapses consecutive tabs (tab is in IFS's whitespace class), so
# a row with an EMPTY head.sha field would shift merged_at into the
# head slot; the expansion form reproduces awk -F'\t' exact column
# semantics, including the empty-field cases (a trailing tab is an
# empty third field - the closed-unmerged signature - and a row
# with fewer than three columns has empty second and third fields).
classify_unvalidated_candidate() {
  local run_head_sha="$1"
  shift
  local row pr_head_sha merged_at rest_after_1
  # Pre-split every row once: head.sha ($2) and merged_at ($3), the
  # two columns the verdict passes compare, in row order.
  local -a row_head_shas=() row_merged_ats=()
  local idx
  for row in "$@"; do
    rest_after_1="${row#*$'\t'}"
    if [ "$rest_after_1" = "$row" ]; then
      # No tab at all: awk reads $2 and $3 as empty.
      row_head_shas+=("")
      row_merged_ats+=("")
      continue
    fi
    pr_head_sha="${rest_after_1%%$'\t'*}"
    if [[ "$rest_after_1" != *$'\t'* ]]; then
      # One tab only: $3 is empty, $2 is the tail.
      row_head_shas+=("$pr_head_sha")
      row_merged_ats+=("")
      continue
    fi
    merged_at="${rest_after_1#*$'\t'}"
    merged_at="${merged_at%%$'\t'*}"
    row_head_shas+=("$pr_head_sha")
    row_merged_ats+=("$merged_at")
  done
  # Pass 1: closed-unmerged wins at any head.
  for idx in "${!row_merged_ats[@]}"; do
    merged_at="${row_merged_ats[$idx]}"
    if [ "$merged_at" = "" ]; then
      printf 'closed_unmerged\n'
      return 0
    fi
  done
  # Pass 2: a row whose head equals the run's head is the final head.
  for idx in "${!row_head_shas[@]}"; do
    pr_head_sha="${row_head_shas[$idx]}"
    if [ -n "$pr_head_sha" ] && [ "$pr_head_sha" = "$run_head_sha" ]; then
      printf 'final_head_zero_jobs\n'
      return 0
    fi
  done
  # Pass 3: a row whose head differs is a superseded head.
  for idx in "${!row_head_shas[@]}"; do
    pr_head_sha="${row_head_shas[$idx]}"
    if [ -n "$pr_head_sha" ] && [ "$pr_head_sha" != "$run_head_sha" ]; then
      printf 'superseded_head\n'
      return 0
    fi
  done
  printf 'unresolved\n'
}

BURST_TRACKER_TITLE="Workflow failure: pull_request_target startup_failure burst"

# The heading the clean-window-body mode renders as the first line of
# the all-clear comment. Only a comment whose body starts with this
# heading counts as the all-clear the close audit accepts, so prose
# describing the close condition cannot satisfy the contract (the
# console-kb/tap #897 lesson, kept identical in the port).
CLEAN_WINDOW_HEADING="## Clean window: pull_request_target startup_failure burst"

# The burst class the patrol scopes to (the cutoff's event).
PATROL_EVENT="pull_request_target"

# The retired Unit Tests workflow the badge ratchet watches (issue
# #1334): the workflow_dispatch-only no-op restored by PR #767. The
# runs API's workflow endpoint takes a workflow ID or FILE NAME, not
# the display name, so the file is the query key (the same rule
# WATCHED_SCHED's check-liveness leg follows).
BADGE_RATCHET_WORKFLOW_FILE="unit-tests.yml"
# The committed red-run baseline (issue #1334's ruling: "record the
# baseline now, fail only on increases"): the retired workflow's run
# census at the ratchet's landing held exactly one `failure`
# conclusion, the 2026-05-30 run 26688602838 (#766's stuck badge).
# A maintainer dispatch that records a passing run lowers the count
# to zero; lower this constant in the same change (the jscpd-baseline
# ratchet-down move).
BADGE_RATCHET_BASELINE_DEFAULT=1
# The ruling's one-release grace period (the #1200 WARNING_ONLY
# shape): while true an increase logs a ::warning:: and exits 0. The
# grace period closed 2026-12-22, when the enforcement flip landed
# with its evidence recorded (the #1200 precedent recorded 13 green
# runs; this flip's evidence is ten consecutive green patrol runs
# carrying the ratchet at the unchanged baseline, the nine-day span
# since the landing, and the no-releases reading of "one release"
# the SLO 19 note established - the closed record lives in the
# runbook's detector-classes triage section, the ruled date). The
# b5/b6 regression cases pin both sides of the flip.
BADGE_RATCHET_WARNING_ONLY_DEFAULT=false
# The committed settled-violation census for the close audit (issue
# #1365, the #1334 ratchet shape applied to the audit's own record):
# the count of finally-closed burst trackers whose close violated the
# contract and can never be remediated (the all-clear the contract
# demands can only be posted on an OPEN tracker, so a finally-closed
# bot close without an all-clear is a violation forever). At the
# constant's landing the census held exactly two: #1171 (closed
# 2026-12-07T23:40:54Z) and #1185 (closed 2026-12-08T01:56:56Z), both
# bot closes from the 2026-12-07/08 collateral-close war. The audit
# reports the breach leg beside this census leg, so a NEW uncontracted
# close - the event the mode exists to catch - is distinguishable from
# the settled war debt in the summary record. A census below the
# constant (a reopened-then-human-closed tracker re-auditing OK, or a
# recount after GitHub prunes a closed issue) is the recorded state
# getting better: lower this constant in the same change (the
# badge-ratchet's ratchet-down note).
AUDIT_BASELINE_VIOLATIONS_DEFAULT=2
# The action-leg vocabularies (the fold on #1375, the kb #4238 class
# port): every <JOB>_ACTION env a summary record's action leg reads is
# validated against the set of values the workflow's own steps write
# for it, the same refusal arm every status leg carries - a bound
# value outside the vocabulary maps to query_error, level error, and
# exits 1 after the record is emitted, so a typo'd workflow binding
# fails the step instead of emitting a record nothing can interpret.
# The stuck arm's action leg already carried this shape inline
# (issue #1335); these constants hold the run-wide and sibling-job
# legs to the same contract. Every vocabulary keeps `unknown` (the
# unset/absent-measurement word) and `query_error` (the refusal word
# the guard itself maps to); the vocabulary members are exactly the
# values the corresponding workflow steps write plus those two.
#   PATROL_ACTION: none|comment|issue|clean_window|unknown - the
#     burst arm's four writes (the two filing branches, the
#     clean-window resolution branch, the no-open-tracker branch).
#   LIVENESS_ACTION: none|comment|issue|unknown - the liveness job's
#     clean branch and its two filing branches.
#   FUNNEL_ACTION: none|comment|issue|unknown - the funnel job's two
#     filing branches plus `none`, the clean-branch write the workflow
#     landed with #1380's workflow half (the check step's stale=false
#     branch writes FUNNEL_ACTION=none), so a measured-clean window
#     records `none`; `unknown` is the by-hand run's absent binding,
#     which the vocabulary and the coherence rule both accept - the
#     honest absent-measurement reading, never a refusal.
#   UNVALIDATED_ACTION: none|comment|issue|unknown - the unvalidated
#     arm's action leg (issue #1400, the docs #7929 sibling's shape):
#     the merged-without-validation step's two filing branches plus
#     `none` for the measured-clean branch, whose workflow-side write
#     landed with issue #1400's wiring (the summary step moved after
#     the unvalidated step); `unknown` is the by-hand run's
#     absent binding, which the vocabulary and the coherence rule
#     both accept - the honest absent-measurement reading, never a
#     refusal.
PATROL_ACTION_VOCABULARY='none comment issue clean_window unknown query_error'
LIVENESS_ACTION_VOCABULARY='none comment issue unknown query_error'
FUNNEL_ACTION_VOCABULARY='none comment issue unknown query_error'
UNVALIDATED_ACTION_VOCABULARY='none comment issue unknown query_error'
# The event-caller arm's action vocabulary (the fold on #1426, the kb
# #4311 port, the #1400 shape one window over): the unvalidated arm's
# closed set on the fourth window - the two filing branches the
# event-caller alarm step writes plus `none` for the measured-clean
# branch. `unknown` is the by-hand run's absent binding, which the
# vocabulary and the coherence rule both accept - the honest
# absent-measurement reading, never a refusal (the same polarity the
# stuck and unvalidated action legs carry).
EVENT_CALLER_ACTION_VOCABULARY='none comment issue unknown query_error'
# The stuck-inprogress arm's action vocabulary (issue #1544's workflow
# half, the #1400 shape on the fifth window): the event-caller arm's
# closed set one window over - the two filing branches the
# stuck-inprogress alarm step writes plus `none` for the measured-clean
# branch. `unknown` is the by-hand run's absent binding, which the
# vocabulary and the coherence rule both accept - the honest
# absent-measurement reading, never a refusal (the same polarity every
# action leg carries).
STUCK_INPROGRESS_ACTION_VOCABULARY='none comment issue unknown query_error'
# The watch table for the event-caller-failure-count mode (the fold
# on #1426, the kb #4311 / console #26039 / mcp #1712 sibling class):
# the five event-triggered workflows that delegate their entire job
# body to kubestellar/infra reusables at pinned SHA 220beeeb and sit
# outside every startup-failure detector this repository runs. Two
# columns, both load-bearing:
#   file - the .github/workflows/<file> the drift suite joins on
#          (a deleted workflow file leaves a stale entry);
#   name - the workflow's top-level `name:` value, the field the
#          Actions API's runs endpoint reports and the mode's --jq
#          projection filters on (NOT the file name: the projection
#          keys on API names, the same split the burst class's
#          server-side event filter established; `?workflow_id=`
#          would need one call per watched workflow).
# Why these seven and not the pure pull_request_target caller
# (copilot-automation) or the scheduled callers (stale, scorecard):
# a pull_request_target-ONLY trigger puts the workflow entirely
# inside the patrol's burst projection (every run it can ever
# produce is a pull_request_target run, which list-runs' --jq
# select keeps), and a `schedule:` trigger puts it inside the
# liveness job's WATCHED_SCHED staleness set. The burst projection's
# cover is EVENT-scoped, not FILE-scoped: list-runs queries
# `status=startup_failure` with no `event=` server-side filter and
# selects `.event == "pull_request_target"` inside the --jq
# projection, so a workflow that ALSO fires on `issues` (greetings,
# ai-fix) has those runs dropped by the projection exactly like the
# pure event callers - its pull_request_target cover is real for
# those runs only (the mcp #1715 class boundary correction).
# greetings and ai-fix are therefore in the table, and the drift
# suite holds them there: the class's recorded instance IS
# greetings' five `issues`-event runs (#355, 28.6 hours
# undetected), so excluding the workflow that produced the incident
# from the incident class's detector would be the gap re-opened one
# file over. These seven fire on `issues`, `issue_comment` and/or
# `pull_request` events, so the burst projection drops at least one
# of their event types and the liveness table has no cadence to read
# them against - the exact blindness the fold on #1426 files. Pinned
# in BOTH directions by the drift suite
# tests/event-caller-watch-table-drift.test.mjs: an entry whose file
# or name no longer matches the workflow tree fails, and an eighth
# event-triggered infra-delegating caller that no other detector
# covers lands un-enumerated.
EVENT_CALLER_WATCH_TABLE="add-help-wanted.yml|Add Help Wanted Label
ai-fix.yml|AI Fix with Copilot
assignment-helper.yml|Assignment Helper
copilot-dco.yml|Copilot DCO
feedback.yml|Feedback Wanted
greetings.yml|Greetings
label-helper.yml|Label Helper"

# The watch table's name column as a jq JSON array literal, built
# from the table itself (not hand-copied) so the projection's
# membership set cannot drift from the table the drift suite pins.
# The mode inlines this literal into its --jq projection.
EVENT_CALLER_WATCH_NAMES_JQ="$(printf '%s\n' "$EVENT_CALLER_WATCH_TABLE" | awk -F'|' '{printf "%s\"%s\"", (NR>1 ? "," : ""), $2}' | sed 's/^/[/; s/$/]/')"
# Fallback burst cutoff (ISO-8601, whole seconds UTC), used only when
# neither the repository's Actions policy API nor POLICY_CUTOFF yields
# an instant: the earliest activation instant recorded for the fleet's
# "Allow pull_request_target for PR automation workflows" policies
# (2026-12-09T15:27:20Z; this repository's own policy is 28093,
# applied 15:38Z), so a run created before the remediation can never
# re-file a settled burst even on a runner whose token cannot read the
# policies endpoint (the repository GITHUB_TOKEN lacks the
# admin-scoped read the endpoint needs, which is why the fallback is
# loud, not silent).
DEFAULT_POLICY_CUTOFF_ISO="2026-12-09T15:27:20Z"

# policy_cutoff_epoch_ms <gh_bin> <repository>
# Resolves the burst cutoff, in epoch seconds, that list-runs filters
# the window against (the console #25668 canonical fix, ported to this
# shell copy the same way kubestellar-mcp's #1553 port did). Resolution
# order:
#   1. Policy activation (primary): read
#      repos/<owner>/<repo>/actions/policies, then each policy's detail
#      for its allowed_events, and take the EARLIEST created_at among
#      active policies that allow $PATROL_EVENT. Earliest, not latest,
#      so a later enabling policy cannot push the cutoff past genuine
#      post-activation failures.
#   2. POLICY_CUTOFF env (fallback 1): an ISO-8601 instant. A malformed
#      value fails the patrol (exit 1) instead of widening the window -
#      reading it as "no cutoff" would re-open the re-filing bug, the
#      same contract LOOKBACK_HOURS carries.
#   3. DEFAULT_POLICY_CUTOFF_ISO (fallback 2), logged on stderr because
#      a silent fallback would hide a token-permission change that
#      quietly pins the cutoff to the built-in default.
# The policy lookup is best-effort BY DESIGN: the policies endpoint is
# not readable by the repository token the patrol runs with (a 403 is
# the expected live shape), so a failed lookup falls back loudly and
# the patrol still runs with the recorded instant - it never widens
# the window and never dies on the 403.
policy_cutoff_epoch_ms() {
  local gh_bin="$1" repository="$2" policy_ids detail_tsv earliest_ms ms
  earliest_ms=""
  # The list projection emits one line per policy: `id\tcreated_at`.
  # A failed or unparsable lookup is NOT fatal here (the policies
  # endpoint needs an admin-scoped read the repository token lacks, so
  # a 403 is the expected live shape on the runner): the fallbacks
  # below carry the window, loudly.
  if policy_ids="$("$gh_bin" api "repos/${repository}/actions/policies" \
      --jq '(.policies // []) | map([(.id | tostring), (.created_at // "")] | @tsv) | .[]' 2>/dev/null)"; then
    # Walk each policy's detail for its allowed_events (the list
    # endpoint omits the rules array, where the allow-list lives). The
    # detail projection emits exactly one
    # `created_at<TAB>enforcement<TAB>allows` line, where the third
    # field is the event name ONLY when a restrict_action_events
    # rule's allow-list names it (the collected stream is empty
    # otherwise, and join of an empty array is the empty string), so a
    # policy that does not allow the event still yields a parseable
    # line with an empty third field.
    while IFS="$(printf '\t')" read -r policy_id _list_created; do
      [ -n "$policy_id" ] || continue
      detail_tsv="$("$gh_bin" api \
        "repos/${repository}/actions/policies/${policy_id}" \
        --jq "[.created_at, .enforcement, ([(.rules // []) | map(select(.type == \"restrict_action_events\") | (.parameters.allowed_events // []) | .[]) | .[] | select(. == \"${PATROL_EVENT}\")] | join(\"\"))] | @tsv" 2>/dev/null || true)"
      if [ -n "$detail_tsv" ]; then
        local pol_created pol_enforcement allows
        pol_created="$(printf '%s' "$detail_tsv" | cut -f1)"
        pol_enforcement="$(printf '%s' "$detail_tsv" | cut -f2)"
        allows="$(printf '%s' "$detail_tsv" | cut -f3)"
        if [ "$pol_enforcement" = "active" ] && [ "$allows" = "$PATROL_EVENT" ]; then
          ms="$(date -u -d "$pol_created" +%s 2>/dev/null)" || ms=""
          if [ -n "$ms" ] && [ "$ms" -gt 0 ] 2>/dev/null; then
            if [ -z "$earliest_ms" ] || [ "$ms" -lt "$earliest_ms" ]; then
              earliest_ms="$ms"
            fi
          fi
        fi
      fi
    done <<EOF3
$(printf '%s\n' "$policy_ids")
EOF3
  else
    echo "startup_failure_patrol.sh: list-runs: policy lookup failed for repo=${repository}; falling back to POLICY_CUTOFF / ${DEFAULT_POLICY_CUTOFF_ISO}" >&2
  fi
  if [ -n "$earliest_ms" ]; then
    printf '%s\n' "$earliest_ms"
    return 0
  fi
  # Loud in both fallback arms: a silent one would hide a token change
  # or a policy edit that quietly pins the cutoff to the fallback.
  if [ -z "${POLICY_CUTOFF:-}" ]; then
    echo "startup_failure_patrol.sh: list-runs: no active policy allows ${PATROL_EVENT} in repo=${repository}; using the recorded activation instant ${DEFAULT_POLICY_CUTOFF_ISO}" >&2
  else
    echo "startup_failure_patrol.sh: list-runs: no active policy allows ${PATROL_EVENT} in repo=${repository}; falling back to POLICY_CUTOFF / ${DEFAULT_POLICY_CUTOFF_ISO}" >&2
  fi
  if [ -n "${POLICY_CUTOFF:-}" ]; then
    # A parse failure is the only invalid shape: epoch 0 (1970-01-01) is
    # a legitimate "disable the cutoff" value the window-filter tests
    # use, so emptiness (not smallness) is the refusal condition.
    ms="$(date -u -d "${POLICY_CUTOFF}" +%s 2>/dev/null)" || ms=""
    case "$ms" in
      ''|*[!0-9]*)
        echo "startup_failure_patrol.sh: invalid POLICY_CUTOFF '${POLICY_CUTOFF}' (expected an ISO-8601 instant)" >&2
        printf 'invalid\n'
        return 0
        ;;
    esac
    printf '%s\n' "$ms"
    return 0
  fi
  date -u -d "${DEFAULT_POLICY_CUTOFF_ISO}" +%s
}

require() {
  local var_name="$1"
  if [ -z "${!var_name:-}" ]; then
    echo "startup_failure_patrol.sh: missing required env var $var_name" >&2
    exit 1
  fi
}

# validate_action_leg <env var name> <vocabulary> - the action-leg
# vocabulary guard (the fold on #1375, the kb #4238 class port; the
# stuck arm's #1335 arm generalized). Writes the validated value for
# the caller's record to stdout; the caller captures it into its own
# variable (the shellcheck-clean indirection: an indirect printf -v
# here hides the assignment from SC2154 at every call site). A bound
# value outside the vocabulary yields query_error; unset yields
# unknown (the absent-measurement word, never a refusal: by-hand runs
# bind nothing and must never fail). The vocabulary string is
# space-separated and includes both unknown and query_error so the
# mapped value re-validates.
validate_action_leg() {
  local env_name="$1" vocabulary="$2" value
  value="${!env_name:-unknown}"
  case " ${vocabulary} " in
    *" ${value} "*) ;;
    *) value='query_error' ;;
  esac
  printf '%s' "$value"
}

# write_step_summary <markdown> - the shared $GITHUB_STEP_SUMMARY append
# rule this repository's CI summary scripts follow
# (scripts/step_summary_io.py's write_step_summary): append when the
# variable is set (the Actions runner sets it for every job step), else
# print, so local and test runs still see the table.
write_step_summary() {
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n' "$1" >> "$GITHUB_STEP_SUMMARY"
  else
    printf '%s\n' "$1"
  fi
}

# json_escape <string> - render <string> as a JSON string literal body.
# The summary records interpolate REPOSITORY and PATROL_ACTION (runner
# and workflow plumbing, not PR-controlled), but the escape keeps the
# one-line JSON record well-formed whatever lands in them - a broken
# record line is unreadable to every grep that reads it.
json_escape() {
  printf '%s' "$1" | python3 -c 'import json,sys; print(json.dumps(sys.stdin.read())[1:-1])'
}

# md_escape_field <string> - render <string> as inert markdown table-cell
# content (the rule homebrew-tap#836 established after the same patrol
# there was found to interpolate unescaped fields). The patrol body
# interpolates Actions-API fields into a GitHub issue; the run's
# head_branch comes from a pull request's source branch, which an
# outside PR author chooses freely (Git ref-name rules still allow
# backticks, pipes, brackets, <, > and &), and the workflow name is
# repo-maintained but untrusted input all the same. Unescaped,
# a branch name like `ev`il|[b](https://evil.example/x)` breaks out of
# the inline-code span, splits the table row and plants a live link in
# an auto-filed issue an on-call maintainer reads mid-incident.
#
# Escapes: & < > ` [ ] as HTML entities (they render as literal
# characters on GitHub, so the reader still sees the original branch
# name), and | as \| so a cell cannot break the table layout. Pure
# bash ${var//pat/repl} expansions rather than a sed pipeline (issue
# #1481): the burst report calls this twice per run row, and a sed
# fork per call made the render's cost linear in forks, not in work,
# once pagination (#1153) multiplied the walk to 1000 rows.
#
# patsub_replacement (bash 5.2, on by default) makes a lone & in a
# ${var//pat/repl} replacement reuse the matched text, so the entity
# replacements below would emit `<lt;` for `<` (the & reuses the
# matched `<`). The option is therefore turned OFF for the duration
# of the expansions and restored after, so the output is byte-
# identical to the previous sed chain (verified on the suite's
# hostile battery, including the &-bearing `ev`il|[b](url)` branch)
# whatever the caller's shell state; on bash < 5.2, where no such
# option exists and & is never special in a replacement, the guard
# is a no-op.
md_escape_field() {
  local r="$1" restore_patsub=0
  if shopt -q patsub_replacement 2>/dev/null; then
    shopt -u patsub_replacement
    restore_patsub=1
  fi
  r="${r//&/&amp;}"; r="${r//</&lt;}"; r="${r//>/&gt;}"
  r="${r//\`/&#96;}"; r="${r//[/&#91;}"; r="${r//]/&#93;}"; r="${r//|/\\|}"
  if [ "$restore_patsub" -eq 1 ]; then
    shopt -s patsub_replacement
  fi
  printf '%s' "$r"
}

# print_liveness_header - the markdown preamble printed once, before the
# first late-workflow line check-liveness emits. Kept as a function so
# the mode's loop stays readable: the header belongs to the output's
# shape, not to any single row. The link is the runbook's
# never-started-class anchor (added in the same change as this mode);
# a reader landing on the auto-filed issue needs the runbook's
# manual-detection and recovery steps, not just the alarm.
# print_tracker_header - the markdown preamble printed once, before the
# first stale-tracker line check-issue-urls emits, mirroring
# print_liveness_header's shape so the auto-filed issue a maintainer
# reads carries the repository, the detection timestamp and the class
# explanation rather than a bare list of dead links.
print_tracker_header() {
  printf '## Marketplace Contribute funnel: stale tracker links\n\n'
  printf 'The help-wanted registry entries below point at issues that are not open. Every Contribute button the console Marketplace UI renders opens the entry issueUrl directly, so each of these dead-ends the contributor funnel at a closed tracker. This class has been hand-fixed twice (#1121, #1194); this check is the guard that holds those fixes (#1202).\n\n'
  printf '| Detail | Value |\n'
  printf '|--------|-------|\n'
  printf '| **Repository** | `%s` |\n' "$REPOSITORY"
  printf '| **Detected** | %s |\n' "${NOW:-$(date -u '+%Y-%m-%d %H:%M UTC')}"
  if [ -n "${PATROL_RUN_URL:-}" ]; then
    printf '| **Patrol run** | %s |\n' "$PATROL_RUN_URL"
  fi
  printf '\n'
}

print_liveness_header() {
  printf '## Scheduled workflow not running (liveness)\n\n'
  printf 'The scheduled-workflow liveness check found scheduled workflows whose newest run is older than their cron period plus grace. A workflow that stops triggering entirely (GitHub 60-day repo-inactivity auto-disable, a `schedule:` block dropped in a refactor, or a manual disable in the Actions UI) produces no `workflow_run` event, so the event-driven alert layers cannot see it; this check is the only detector for that class.\n\n'
  printf '| Detail | Value |\n'
  printf '|--------|-------|\n'
  printf '| **Repository** | `%s` |\n' "$REPOSITORY"
  printf '| **Detected** | %s |\n' "${NOW:-$(date -u '+%Y-%m-%d %H:%M UTC')}"
  if [ -n "${PATROL_RUN_URL:-}" ]; then
    printf '| **Patrol run** | %s |\n' "$PATROL_RUN_URL"
  fi
  printf '\n'
}

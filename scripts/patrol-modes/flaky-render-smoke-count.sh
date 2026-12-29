# flaky-render-smoke-count mode - one arm of the startup-failure patrol,
# split from the monolith's `case "$mode"` dispatch shape by the #1382
# per-mode split (a new mode lands as its own file here, one dispatch arm
# in scripts/startup_failure_patrol.sh, one name in the unknown-mode
# error string and one suite section - the lockstep sites the
# mode-registry derivation gate holds). The dispatcher
# (scripts/startup_failure_patrol.sh) sources scripts/patrol-modes/patrol_lib.sh
# and then this file; a mode must never be executed standalone without
# that prelude, and must not redeclare what the library already sets.
# The masked-flaky observer: counts how many of the most recent
# completed `console-render-smoke.yml` runs carry
# `tests_flaky >= 1` in their RENDER_SMOKE_SUMMARY record, counted
# CONSECUTIVELY from the newest run back (a streak, not a census). The
# class it hunts is a green run whose first-attempt test failure is
# erased by Playwright's CI retry (retries: 1 in console's pinned
# playwright.config.ts), recorded only in the tests_flaky leg of the
# record no alert reads: the workflow's own conclusion stays success,
# so SLO 13's watch (which fires only on conclusion == 'failure') can
# never see it, the record family's fixed-key contract has no consumer
# for the leg, and the runbook documents the key only as a count
# definition. A one-run flake is normal CI noise; a STREAK is a real
# defect wearing green, and nothing in this repository distinguishes
# the two today. The class is proven real, not hypothetical: the
# dashboard "nodes-overview" render test has failed its first attempt
# with the identical React error #311 (a Rules-of-Hooks violation in
# the pinned console's node_status unified-card path) on 26
# consecutive green runs from 2026-12-23T08:06Z (run 51282757542)
# through 2026-12-29 (run 52448552310), every one recorded
# tests_flaky: 1, every one concluding success - measured 2026-12-29
# by walking the same job-log reads this mode performs. The walk is
# bounded by FLAKY_RUNS_TO_READ (default 26, the measured live
# streak, so a recurrence at the recorded depth is fully visible and
# a longer one reads as the cap with the count still climbing to it);
# a bound above 100 is refused, not clamped: the Actions runs
# endpoint caps per_page at 100, so a larger value would silently
# under-walk (the refusal carries the exit-1 contract below). A
# failed run-list query, a failed job lookup, or an unparsable log
# read is fatal (exit 1) so a dead walk can never read as a clean
# streak, the same false-all-clear refusal every query mode carries;
# a completed run whose job never started (a cancelled PR-leg run or
# a zero-job failure run - status=completed carries no conclusion
# filter) breaks the streak instead: it has no log to read, and
# treating absent evidence as either flaky or clean would fabricate
# the streak in both directions.
# A run whose log carries no RENDER_SMOKE_SUMMARY line (a run older
# than the 2026-12-05 record wiring, or a build that failed before
# the summary step) ends the streak honestly: it is not evidence of
# a flaky run, and treating absent evidence as either flaky or clean
# would fabricate the streak in both directions.
# shellcheck shell=bash
# shellcheck disable=SC2154  # now/lookback_hours/REPOSITORY and the helper
# functions come from scripts/patrol-modes/patrol_lib.sh, sourced by
# the dispatcher before this file; a mode body cannot be linted standalone.
require REPOSITORY
# A non-numeric FLAKY_RUNS_TO_READ would make the walk bound
# unparsable and the mode could report a streak it never fully
# walked - the exact false all-clear the exit-1 contract exists to
# prevent (the malformed-STUCK_THRESHOLD_HOURS refusal, applied here
# the same way).
flaky_runs_to_read="${FLAKY_RUNS_TO_READ:-26}"
case "$flaky_runs_to_read" in
  ''|*[!0-9]*)
    echo "startup_failure_patrol.sh: flaky-render-smoke-count: FLAKY_RUNS_TO_READ must be a positive integer (got '${flaky_runs_to_read}')" >&2
    exit 1
    ;;
esac
if [ "$flaky_runs_to_read" -eq 0 ]; then
  echo "startup_failure_patrol.sh: flaky-render-smoke-count: FLAKY_RUNS_TO_READ must be a positive integer (got '0')" >&2
  exit 1
fi
# The Actions runs endpoint clamps per_page at 100 (verified live: a
# per_page=150 request returns exactly 100 runs), so an override above
# 100 would SILENTLY walk only the newest 100 while claiming to read
# more - a longer streak would read as the clamp, a window deeper than
# 100 as fully walked. The default (26) never hits this; an operator
# raising the bound past the API's page ceiling is refused loudly
# rather than under-walked (the same refusal shape the malformed bound
# carries: a walk that reads less than its bound must not report a
# clean streak).
if [ "$flaky_runs_to_read" -gt 100 ]; then
  echo "startup_failure_patrol.sh: flaky-render-smoke-count: FLAKY_RUNS_TO_READ must be at most 100 (got '${flaky_runs_to_read}'): the Actions runs endpoint clamps per_page at 100, so a larger bound would silently walk only the newest 100 runs" >&2
  exit 1
fi
gh_bin="${GH:-gh}"
gh_stderr="$(mktemp)"
trap 'rm -f "$gh_stderr"' EXIT
# The completed runs of the watched workflow, newest first, bounded by
# the walk size server-side (per_page): the streak only ever reads the
# newest N completed runs, so a workflow with a long history walks
# exactly its window and no further. A failed query is fatal: a dead
# query must never read as a clean streak.
if ! runs_json="$("$gh_bin" api \
  "repos/${REPOSITORY}/actions/workflows/console-render-smoke.yml/runs?status=completed&per_page=${flaky_runs_to_read}" \
  --jq '[.workflow_runs[].id]' 2>"$gh_stderr")"; then
  echo "startup_failure_patrol.sh: flaky-render-smoke-count: gh api failed for repo=${REPOSITORY} workflow=console-render-smoke.yml status=completed: $(cat "$gh_stderr")" >&2
  exit 1
fi
if [ -s "$gh_stderr" ]; then
  cat "$gh_stderr" >&2
fi
# An unparsable run list must not read as an empty one: the projection
# is a JSON array of numbers, so anything that is not bracketed JSON
# (or jq's literal null for a zero-run response) fails loudly rather
# than walking zero runs and reporting a clean streak.
case "$runs_json" in
  '['*']') : ;;
  'null')
    runs_json='[]'
    ;;
  *)
    echo "startup_failure_patrol.sh: flaky-render-smoke-count: unparsable run list for repo=${REPOSITORY} workflow=console-render-smoke.yml (got '${runs_json}')" >&2
    exit 1
    ;;
esac
flaky_streak=0
for run_id in $(printf '%s\n' "$runs_json" | jq -r '.[]'); do
  # The run's first job id (this workflow holds exactly one job,
  # render-smoke; .jobs[0].id is that job whatever its name), with the
  # zero-job shape discriminated INSIDE the projection: `status=
  # completed` carries no conclusion filter, so the walk can meet a run
  # whose job never started - a cancelled PR-leg run (the concurrency
  # group's cancel-in-progress) or a zero-job failure run (the
  # merged-without-validation class) - and those runs have an EMPTY
  # jobs array. A bare `.jobs[0].id` projects jq's null, gh exits 0,
  # and the numeric guard below would kill the walk as an unparsable
  # record leg: exit 1 during every PR-heavy window, the class's only
  # detector down for exactly the runs that crowd the window. The
  # projection instead prints the sentinel ZERO_JOBS when the array is
  # empty, so the guard can distinguish "this run has no job to read"
  # (a streak-break: a run that never reached the test step is not
  # evidence of a flaky run, the same absent-evidence rule a
  # record-less log carries) from "the record does not parse" (fatal:
  # a corrupt response must never read as either flaky or clean). A
  # failed lookup is still fatal per the walk contract above.
  if ! job_id="$("$gh_bin" api \
    "repos/${REPOSITORY}/actions/runs/${run_id}/jobs" \
    --jq 'if (.jobs | type) == "array" and (.jobs | length) == 0 then "ZERO_JOBS" else (.jobs[0].id | tostring) end' 2>"$gh_stderr")"; then
    echo "startup_failure_patrol.sh: flaky-render-smoke-count: gh api failed for repo=${REPOSITORY} run=${run_id} jobs lookup: $(cat "$gh_stderr")" >&2
    exit 1
  fi
  if [ -s "$gh_stderr" ]; then
    cat "$gh_stderr" >&2
  fi
  case "$job_id" in
    ZERO_JOBS)
      # A run with no jobs has no log to read: end the streak honestly,
      # exactly the record-less-log break (absent evidence is neither
      # flaky nor clean), never an exit-1 leg.
      break
      ;;
    ''|*[!0-9]*)
      echo "startup_failure_patrol.sh: flaky-render-smoke-count: unparsable job id for repo=${REPOSITORY} run=${run_id} (got '${job_id}')" >&2
      exit 1
      ;;
  esac
  # The job's log holds the RENDER_SMOKE_SUMMARY line the summary step
  # writes (if: always(), so every completed run that reached the test
  # step carries it). A failed log fetch is fatal: a dead fetch must
  # never read as the streak's end.
  if ! log_text="$("$gh_bin" api \
    "repos/${REPOSITORY}/actions/jobs/${job_id}/logs" \
    --allow-escape-sequences 2>"$gh_stderr")"; then
    echo "startup_failure_patrol.sh: flaky-render-smoke-count: gh api failed for repo=${REPOSITORY} job=${job_id} log fetch: $(cat "$gh_stderr")" >&2
    exit 1
  fi
  if [ -s "$gh_stderr" ]; then
    cat "$gh_stderr" >&2
  fi
  # The one record line per run, then its tests_flaky leg. A run with
  # no record line (pre-wiring history, or a build that died before
  # the test step) ends the streak honestly: absent evidence is
  # neither flaky nor clean, and the streak is the count of runs that
  # ARE evidenced flaky, walking from the newest.
  flaky_line="$(printf '%s\n' "$log_text" | grep -m1 'RENDER_SMOKE_SUMMARY:')" || true
  if [ -z "$flaky_line" ]; then
    break
  fi
  flaky_count="$(printf '%s\n' "$flaky_line" | grep -oE '"tests_flaky": *[0-9]+' | grep -oE '[0-9]+')" || true
  case "$flaky_count" in
    ''|*[!0-9]*)
      # A record line whose flaky leg does not parse is a corrupt or
      # stub-drifted record: fail loudly rather than reading the run
      # as either flaky or clean.
      echo "startup_failure_patrol.sh: flaky-render-smoke-count: unparsable tests_flaky leg for repo=${REPOSITORY} run=${run_id} (line: ${flaky_line})" >&2
      exit 1
      ;;
  esac
  if [ "$flaky_count" -ge 1 ]; then
    flaky_streak=$((flaky_streak + 1))
  else
    break
  fi
done
# A non-zero streak is the DETECTED state and still exits 0: the alarm
# branch (filing the masked-flaky tracker) belongs to the caller - the
# same polarity stuck-queued-count, stuck-inprogress-count,
# merged-fork-unvalidated-count and event-caller-failure-count carry
# for their windows. The streak line rides beside the status line so
# the two-line stdout contract cannot read a detected window as an
# ambiguous bare number.
printf 'flaky_streak=%s\n' "$flaky_streak"
if [ "$flaky_streak" -gt 0 ]; then
  printf 'status=detected\n'
else
  printf 'status=clean\n'
fi

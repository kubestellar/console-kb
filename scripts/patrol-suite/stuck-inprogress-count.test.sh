# stuck-inprogress-count section of the startup-failure patrol regression
# suite, added with the mode itself (issue #1544, the finished-jobs
# residue class: runs still `in_progress` whose jobs ran and completed
# while the run-level record never closed - the sibling of the
# stuck-queued class whose org instance is console's Label Helper run
# 30165202220, stuck since 2026-07-25 while console's own patrol stayed
# green, console #26612).
# SOURCED by the harness in scripts/test_startup_failure_patrol.sh:
# it shares the harness's accumulator (record_pass/record_fail), its
# stub helpers (make_stub_gh and friends) and its work_dir cleanup
# trap; it must never be executed standalone. The stub gh records
# argv to gh.argv so the query shape is assertable; the TSV parameter
# it prints is the raw count the mode must parse (a number, or garbage
# for the unparsable cases).
# shellcheck shell=bash
# shellcheck disable=SC2154  # work_dir, SCRIPT, REPO_ROOT, the record_*
# and assert_* helpers and the make_*_stub_gh factories come from
# scripts/test_startup_failure_patrol.sh, which sources this file; a
# part cannot be linted or run standalone.

# --- si1. the live instance's shape: a non-zero count is the detected
# state, not a failure, and the status line says detected ---
stub_si="$work_dir/stub_si"
make_stub_gh "$stub_si" "5" 0
output=$(GH="$stub_si/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress non-zero count is not a failure" 0 "$code"
assert_contains "stuck-inprogress non-zero count line" "run_count=5" "$output"
assert_contains "stuck-inprogress detected status line" "status=detected" "$output"

si_argv="$(cat "$stub_si/gh.argv")"
# The endpoint must keep the STATUS FILTER SERVER-SIDE, the closed
# window and the server-computed total_count shape - the exact
# three-part contract console #26612 filed: console's own patrol
# queried the runs endpoint without `status=` and so only ever
# inspected the newest 30 runs (the default page, sorted created_at
# desc), while a run stuck in_progress by definition stops producing
# newer entries and sinks below that fold within hours. Dropping the
# filter here re-opens the same structural blindness one repo over;
# per_page=1 reads the API's own total_count so no page cap can
# undercount the residue.
assert_contains "stuck-inprogress argv api endpoint" "repos/kubestellar/console-marketplace/actions/runs?status=in_progress&created=*.." "$si_argv"
assert_contains "stuck-inprogress argv page size" "per_page=1" "$si_argv"
assert_contains "stuck-inprogress argv reads total_count" '.total_count' "$si_argv"
assert_not_contains "stuck-inprogress argv never the unfiltered endpoint" "actions/runs&" "$si_argv"
assert_not_contains "stuck-inprogress argv never a client-side status select" 'select(.status' "$si_argv"

# --- si2. stdout alone is exactly the two contract lines; the
# combined-capture check below pins that gh's stderr cannot enter
# either line (the multi-line-total trap stuck-queued s2 records). ---
stub_si_lines="$work_dir/stub_si_lines"
make_stub_gh "$stub_si_lines" "7" 0
raw_stdout=$(GH="$stub_si_lines/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>/dev/null)
si_line_count="$(printf '%s' "$raw_stdout" | grep -c . || true)"
if [ "$si_line_count" -eq 2 ]; then
  record_pass "stuck-inprogress two-line stdout contract"
else
  record_fail "stuck-inprogress two-line stdout contract" "expected exactly two stdout lines (run_count + status), got $si_line_count: $raw_stdout"
fi

# --- si3. a zero count is a clean window: exit 0, status=clean ---
stub_si_clean="$work_dir/stub_si_clean"
make_stub_gh "$stub_si_clean" "0" 0
output=$(GH="$stub_si_clean/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress zero-count exit" 0 "$code"
assert_contains "stuck-inprogress zero-count line" "run_count=0" "$output"
assert_contains "stuck-inprogress zero-count status" "status=clean" "$output"

# --- si4. a failed query is fatal, prints NO count line, and the
# diagnostic names the repo, the status filter and the window. ---
stub_si_dead="$work_dir/stub_si_dead"
make_stub_gh "$stub_si_dead" "gh: authentication failed" 1
output=$(GH="$stub_si_dead/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress failed-query exit" 1 "$code"
assert_contains "stuck-inprogress failed-query diagnostic names the repo" "repo=kubestellar/console-marketplace" "$output"
assert_contains "stuck-inprogress failed-query diagnostic names the status filter" "status=in_progress" "$output"
assert_contains "stuck-inprogress failed-query diagnostic names the window" "window=*.." "$output"
assert_not_contains "stuck-inprogress failed-query prints no count line" "run_count=" "$output"

# --- si5. an unparsable total_count (the null a broken --jq returns,
# or a stub-drifted string) is fatal, never a count. ---
stub_si_badjson="$work_dir/stub_si_badjson"
make_stub_gh "$stub_si_badjson" "null" 0
output=$(GH="$stub_si_badjson/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress unparsable-total exit" 1 "$code"
assert_contains "stuck-inprogress unparsable-total diagnostic" "unparsable total_count" "$output"
assert_not_contains "stuck-inprogress unparsable-total prints no count line" "run_count=" "$output"

# --- si6. a non-numeric STUCK_INPROGRESS_THRESHOLD_HOURS refuses
# loudly instead of letting `date -u -d` fail into an empty-window
# false all-clear. ---
output=$(GH="$stub_si/gh" REPOSITORY="kubestellar/console-marketplace" \
  STUCK_INPROGRESS_THRESHOLD_HOURS="six" "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress non-numeric-threshold exit" 1 "$code"
assert_contains "stuck-inprogress non-numeric-threshold message" "STUCK_INPROGRESS_THRESHOLD_HOURS must be a positive integer" "$output"
assert_not_contains "stuck-inprogress non-numeric-threshold prints no count line" "run_count=" "$output"

# --- si7. missing REPOSITORY is the required-env-var refusal. ---
output=$(GH="$stub_si/gh" "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress missing-env exit" 1 "$code"
assert_contains "stuck-inprogress missing-env message" "missing required env var REPOSITORY" "$output"

# --- si8. the threshold override reaches the query - the window moves
# earlier than the 6h default (the same discrimination the
# stuck-queued s9 case applies to its own mode). ---
stub_si_win="$work_dir/stub_si_win"
make_stub_gh "$stub_si_win" "0" 0
output=$(GH="$stub_si_win/gh" REPOSITORY="kubestellar/console-marketplace" \
  STUCK_INPROGRESS_THRESHOLD_HOURS=48 "$SCRIPT" stuck-inprogress-count 2>&1)
code=$?
assert_exit_code "stuck-inprogress threshold-override exit" 0 "$code"
assert_contains "stuck-inprogress threshold override reaches the query" \
  "created=*.." "$(cat "$stub_si_win/gh.argv")"
si_win_default="$(sed -n 's/.*created=\*\.\.\([^ ]*\).*/\1/p' "$stub_si/gh.argv")"
si_win_overridden="$(sed -n 's/.*created=\*\.\.\([^ ]*\).*/\1/p' "$stub_si_win/gh.argv")"
if [ -n "$si_win_default" ] && [ -n "$si_win_overridden" ] && [ "$si_win_overridden" != "$si_win_default" ]; then
  record_pass "stuck-inprogress threshold override changes the window"
else
  record_fail "stuck-inprogress threshold override changes the window" \
    "expected distinct windows, got default='$si_win_default' overridden='$si_win_overridden'"
fi

# --- si9. a gh that succeeds while warning on stderr keeps stdout
# exactly the two contract lines and passes the warning through to
# stderr (the stuck-queued s10 trap, discriminated: the stub prints a
# warning line to stderr and the count to stdout). ---
stub_si_warn="$work_dir/stub_si_warn"
mkdir -p "$stub_si_warn"
cat > "$stub_si_warn/gh" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" > "$stub_si_warn/gh.argv"
if [ "\$1" != "api" ]; then
  echo "unexpected gh invocation: \$*" >&2
  exit 99
fi
echo "gh: warning: rate limit advice" >&2
printf '3'
exit 0
STUB
chmod +x "$stub_si_warn/gh"
si_stdout=$(GH="$stub_si_warn/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>/dev/null)
si_stderr=$(GH="$stub_si_warn/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" stuck-inprogress-count 2>&1 >/dev/null)
if [ "$si_stdout" = "run_count=3
status=detected" ]; then
  record_pass "stuck-inprogress warn-on-stderr keeps stdout exactly the two contract lines"
else
  record_fail "stuck-inprogress warn-on-stderr keeps stdout exactly the two contract lines" "stdout was '$si_stdout'"
fi
assert_contains "stuck-inprogress warn-on-stderr passes the warning through" \
  "rate limit advice" "$si_stderr"

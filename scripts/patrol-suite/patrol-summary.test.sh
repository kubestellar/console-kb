# patrol-summary section of the startup-failure patrol regression suite,
# split from scripts/test_startup_failure_patrol.sh by issue #1382 (the
# #1379 Option A follow-up). SOURCED by the harness in
# scripts/test_startup_failure_patrol.sh: it shares the harness's
# accumulator (record_pass/record_fail), its stub helpers
# (make_stub_gh and friends) and its work_dir cleanup trap; it must
# never be executed standalone. The assertions below moved verbatim.
# --- patrol-summary (the #1238 folded finding, console-kb spec 8 port) ---
# The structured outcome record every patrol run leaves behind: the
# one-line STARTUP_FAILURE_PATROL_SUMMARY JSON record on stdout plus
# the $GITHUB_STEP_SUMMARY table when that variable is set. PATROL_STATUS
# keys the record; a query_error exits 1 AFTER the record is emitted, so
# a dead query can never read as a clean window.

# The pass record: level info, the run count and window echoed, and the
# table written to $GITHUB_STEP_SUMMARY (not stdout).
# shellcheck shell=bash
# shellcheck disable=SC2154  # work_dir, SCRIPT, REPO_ROOT, the record_*
# and assert_* helpers and the make_*_stub_gh factories come from
# scripts/test_startup_failure_patrol.sh, which sources this file; a
# part cannot be linted or run standalone.
ps_summary_file="$work_dir/patrol-summary.md"
rm -f "$ps_summary_file"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" PATROL_ACTION="clean_window" GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary pass exit" 0 "$code"
assert_contains "patrol-summary pass record" 'STARTUP_FAILURE_PATROL_SUMMARY: {"level":"info","status":"pass","run_count":"0","stuck_status":"unknown","stuck_run_count":"unknown","stuck_action":"unknown","unvalidated_status":"unknown","unvalidated_run_count":"unknown","unvalidated_action":"unknown","event_caller_status":"unknown","event_caller_run_count":"unknown","event_caller_action":"unknown","stuck_inprogress_status":"unknown","stuck_inprogress_run_count":"unknown","stuck_inprogress_action":"unknown","lookback_hours":"26","action":"clean_window","repository":"kubestellar/console-marketplace"}' "$output"
assert_not_contains "patrol-summary pass table not on stdout" "## Startup Failure Patrol" "$output"
assert_contains "patrol-summary table written to step summary" "## Startup Failure Patrol" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table status row" "| Status | pass |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table runs row" "| Runs in window | 0 |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table stuck status row" "| Stuck-queued status | unknown |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table stuck count row" "| Runs stuck queued | unknown |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table action row" "| Action | clean_window |" "$(cat "$ps_summary_file")"

# The burst record: level info, status burst, exit 0 (a detected burst
# marks the incident, not a patrol failure).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="burst" RUN_COUNT="7" PATROL_ACTION="comment" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary burst exit" 0 "$code"
assert_contains "patrol-summary burst record" '"status":"burst"' "$output"
assert_contains "patrol-summary burst run count" '"run_count":"7"' "$output"
assert_contains "patrol-summary burst action" '"action":"comment"' "$output"

# Without GITHUB_STEP_SUMMARY the table falls back to stdout (the
# step_summary_io.py write_step_summary rule). The Actions runner sets
# the variable for every step, so the test unsets it explicitly - the
# local-run behavior the fallback exists for.
output=$(env -u GITHUB_STEP_SUMMARY REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="burst" RUN_COUNT="7" PATROL_ACTION="issue" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary no-step-summary exit" 0 "$code"
assert_contains "patrol-summary table on stdout without env" "## Startup Failure Patrol" "$output"

# The query_error record: emitted first, then exit 1, with the literal
# unknown run count so the record can never be read as a clean zero.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="query_error" RUN_COUNT="unknown" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary query_error exit" 1 "$code"
assert_contains "patrol-summary query_error record" '"level":"error","status":"query_error"' "$output"
assert_contains "patrol-summary query_error unknown count" '"run_count":"unknown"' "$output"

# An unexpected status value is treated as query_error, never as pass.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="weird" RUN_COUNT="3" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary bad status exit" 1 "$code"
assert_contains "patrol-summary bad status reads as query_error" '"status":"query_error"' "$output"

# PATROL_ACTION defaults to unknown.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" RUN_COUNT="0" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary default action exit" 0 "$code"
assert_contains "patrol-summary default action" '"action":"unknown"' "$output"

# --- the run-wide action leg's vocabulary and coherence arms (the
# fold on #1375, the kb #4238 class port; the stuck arm's #1335 arms
# generalized to the run-wide leg) ---
# A typo'd binding (a value no workflow step writes) maps to
# query_error: the record is emitted with level error and the action
# leg reading query_error, then the step exits 1 naming the pair.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" RUN_COUNT="0" \
  PATROL_ACTION="comet" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary typo action exit" 1 "$code"
assert_contains "patrol-summary typo action record" '"level":"error","status":"pass"' "$output"
assert_contains "patrol-summary typo action maps to query_error" '"action":"query_error"' "$output"
assert_contains "patrol-summary typo action refusal names the pair" \
  "a pass status requires PATROL_ACTION none, clean_window or unknown (got 'query_error')" "$output"

# A pass window refuses the filing actions: the burst arm's clean
# window only reaches the clean_window/none branches, so a filing
# action paired with pass is a crossed pair (a broken hand-off
# between the workflow's branches, not a state any wired run
# produces).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" RUN_COUNT="0" \
  PATROL_ACTION="issue" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary pass+filing refused exit" 1 "$code"
assert_contains "patrol-summary pass+issue refused" \
  "a pass status requires PATROL_ACTION none, clean_window or unknown (got 'issue')" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" RUN_COUNT="0" \
  PATROL_ACTION="comment" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary pass+comment refused exit" 1 "$code"
assert_contains "patrol-summary pass+comment refused" \
  "a pass status requires PATROL_ACTION none, clean_window or unknown (got 'comment')" "$output"

# A burst window refuses none: the arm that measured a burst always
# files (comment on the existing tracker or issue for a new one -
# there is no third branch), so burst+none is the invisible-filing
# shape #1335 filed for the stuck arm, on the run-wide leg.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="burst" RUN_COUNT="3" \
  PATROL_ACTION="none" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary burst+none refused exit" 1 "$code"
assert_contains "patrol-summary burst+none refused" \
  "a burst status requires a filing PATROL_ACTION, not none (got 'none')" "$output"

# A query_error status refuses a measured action: the dead list
# query cannot have filed.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="query_error" RUN_COUNT="unknown" \
  PATROL_ACTION="issue" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary query_error+measured refused exit" 1 "$code"
assert_contains "patrol-summary query_error+measured refused" \
  "a query_error status requires PATROL_ACTION unknown or query_error, never a measured action (got 'issue')" "$output"

# The accepted pairs stay accepted: every pair the burst arm's step
# gating produces exits 0 (pass+none, pass+clean_window, burst+comment,
# burst+issue; unknown keeps every status).
for pair in "pass none" "pass clean_window" "pass unknown" "burst comment" "burst issue" "burst unknown"; do
  set -- $pair
  output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="$1" RUN_COUNT="0" \
    PATROL_ACTION="$2" "$SCRIPT" patrol-summary 2>&1)
  code=$?
  assert_exit_code "patrol-summary accepted pair $1+$2 exit" 0 "$code"
done

# Missing required env vars exit 1 with the required-env-var message.
output=$(REPOSITORY="kubestellar/console-marketplace" RUN_COUNT="0" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary missing status exit" 1 "$code"
assert_contains "patrol-summary missing status message" "missing required env var PATROL_STATUS" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary missing count exit" 1 "$code"
assert_contains "patrol-summary missing count message" "missing required env var RUN_COUNT" "$output"

# The two-leg record (issue #1317, the console #25736 class): one patrol
# run measures BOTH windows - the burst window (list-runs) and the
# run-that-never-starts window (the stuck step) - so the record carries
# the stuck legs too, and a detected stuck window can never read as a
# passing patrol in the one grep-able line.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="clean" STUCK_RUN_COUNT="0" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-clean exit" 0 "$code"
assert_contains "patrol-summary stuck-clean status leg" '"stuck_status":"clean"' "$output"
assert_contains "patrol-summary stuck-clean count leg" '"stuck_run_count":"0"' "$output"
# The stuck legs sit after run_count and before lookback_hours: burst
# window first, stuck window second.
assert_contains "patrol-summary stuck legs ordered after run_count" \
  '"run_count":"0","stuck_status":"clean","stuck_run_count":"0","stuck_action":"unknown","unvalidated_status"' "$output"
# The stuck action leg sits inside the same stuck block, after
# stuck_run_count and before lookback_hours: measurement legs first,
# action last, the same order the burst window's status/count/action
# triple carries.
assert_contains "patrol-summary stuck action ordered after the stuck legs" \
  '"stuck_status":"clean","stuck_run_count":"0","stuck_action":"unknown","unvalidated_status"' "$output"

# The absent-measurement default: a caller binding no stuck env gets
# unknown/unknown, never clean/0. This is the arm that keeps a future
# workflow edit dropping the stuck bindings from silently reading as an
# all-clear.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary absent stuck status defaults unknown" '"stuck_status":"unknown"' "$output"
assert_contains "patrol-summary absent stuck count defaults unknown" '"stuck_run_count":"unknown"' "$output"
assert_not_contains "patrol-summary absent stuck env never reads clean" '"stuck_status":"clean"' "$output"

# The additive-only exact field set: a caller binding no stuck env gets
# the previous exact record plus the two unknown defaults - the byte-level
# pin that no other field moved.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" PATROL_ACTION="clean_window" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary additive record keeps every previous field" \
  'STARTUP_FAILURE_PATROL_SUMMARY: {"level":"info","status":"pass","run_count":"0","stuck_status":"unknown","stuck_run_count":"unknown","stuck_action":"unknown","unvalidated_status":"unknown","unvalidated_run_count":"unknown","unvalidated_action":"unknown","event_caller_status":"unknown","event_caller_run_count":"unknown","event_caller_action":"unknown","stuck_inprogress_status":"unknown","stuck_inprogress_run_count":"unknown","stuck_inprogress_action":"unknown","lookback_hours":"26","action":"clean_window","repository":"kubestellar/console-marketplace"}' "$output"

# A detected stuck window: status stuck is an info-level incident marker
# that exits 0 - the alarm exit belongs to the stuck step that filed the
# tracker, the same polarity a detected burst carries.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="3" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary detected-stuck exit" 0 "$code"
assert_contains "patrol-summary detected-stuck is info level" '"level":"info"' "$output"
assert_contains "patrol-summary detected-stuck status leg" '"stuck_status":"stuck"' "$output"
assert_contains "patrol-summary detected-stuck count leg" '"stuck_run_count":"3"' "$output"

# A stuck query_error: the record level goes error and the mode exits 1,
# so the if: always() summary step never washes the stuck step's red out.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="query_error" STUCK_RUN_COUNT="unknown" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck query_error exit" 1 "$code"
assert_contains "patrol-summary stuck query_error level" '"level":"error"' "$output"
assert_contains "patrol-summary stuck query_error status leg" '"stuck_status":"query_error"' "$output"

# An invalid stuck vocabulary is refused as query_error, never as pass.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="weird" STUCK_RUN_COUNT="2" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid stuck status exit" 1 "$code"
assert_contains "patrol-summary invalid stuck status reads as query_error" '"stuck_status":"query_error"' "$output"
assert_contains "patrol-summary invalid stuck status level" '"level":"error"' "$output"

# Both new table rows, following Runs in window.
ps_summary_file="$work_dir/patrol-summary-stuck.md"
rm -f "$ps_summary_file"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="4" GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary table stuck status row bound" "| Stuck-queued status | stuck |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table stuck count row bound" "| Runs stuck queued | 4 |" "$(cat "$ps_summary_file")"

# The stuck arm's action leg (issue #1335, the console #25766 class):
# the burst arm's PATROL_ACTION cannot speak for the stuck arm, whose
# steps in the workflow write no action, so a run that detected a
# zombie and filed or commented on the stuck tracker recorded action
# "none" one second after doing it. STUCK_ACTION names what the stuck
# arm's own branch did, exactly as the console sibling's landed
# stuck_action leg does (console #25766, landed through #25765).

# The filing is recorded: a stuck window with a bound STUCK_ACTION
# comment carries that action on its own leg, at info level, exit 0 -
# the whole point of the leg. Before the leg existed this run recorded
# action "none" while its own comment sat on the tracker.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="2" STUCK_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-filing exit" 0 "$code"
assert_contains "patrol-summary stuck-filing is info level" '"level":"info"' "$output"
assert_contains "patrol-summary stuck-filing action leg" '"stuck_action":"comment"' "$output"
assert_contains "patrol-summary stuck-filing keeps the burst action leg" '"action":"unknown"' "$output"

# The issue filing arm: the create branch records "issue", the same
# vocabulary the burst arm's PATROL_ACTION uses for its create branch.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="2" STUCK_ACTION="issue" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-issue-filing exit" 0 "$code"
assert_contains "patrol-summary stuck-issue-filing action leg" '"stuck_action":"issue"' "$output"

# The measured-clean arm: the stuck step that found zero zombies and
# filed nothing records "none", a measured did-nothing - distinct from
# the absent binding's "unknown" below.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="clean" STUCK_RUN_COUNT="0" STUCK_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-clean-action exit" 0 "$code"
assert_contains "patrol-summary stuck-clean-action leg" '"stuck_action":"none"' "$output"
assert_contains "patrol-summary stuck-clean-action is info level" '"level":"info"' "$output"

# The absent-measurement default: no STUCK_ACTION bound means the
# literal "unknown", never "none" - an absent binding cannot read as a
# measured did-nothing (the same absent-measurement polarity the other
# stuck legs carry). This is the arm the existing absent-stuck-env case
# already exercises for the status/count legs; it holds for the action
# leg too.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="1" \
  "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary absent stuck action defaults unknown" '"stuck_action":"unknown"' "$output"
assert_not_contains "patrol-summary absent stuck action never reads none" '"stuck_action":"none"' "$output"

# An invalid vocabulary is refused as query_error, never recorded as a
# pass: a typo'd workflow binding fails the step instead of emitting a
# record nothing can interpret (the same refusal arm every status leg
# carries).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="1" STUCK_ACTION="filed" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid stuck action exit" 1 "$code"
assert_contains "patrol-summary invalid stuck action reads as query_error" '"stuck_action":"query_error"' "$output"
assert_contains "patrol-summary invalid stuck action level" '"level":"error"' "$output"

# The table row: the Summary-tab table carries the stuck arm's action
# beside its measurement legs, so a reader of the rendered summary sees
# what the run did about the stuck window, not only what it measured.
ps_summary_file="$work_dir/patrol-summary-stuck-action.md"
rm -f "$ps_summary_file"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="2" STUCK_ACTION="comment" \
  GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary table stuck action row bound" "| Stuck arm action | comment |" "$(cat "$ps_summary_file")"

# The status/action pair coherence (issue #1335's option-A gate, the
# mcp #1595 shape): a measured stuck_status pins what its arm's action
# leg may say, because the workflow writes stuck_action on the exit
# path its measurement selected. Each refusal fires only when both
# legs are bound, so an unknown status or action never trips one - and
# the record is still emitted before the exit, so the rejected pair
# stays grep-able (the emit-first contract every refusal arm carries).

# A clean window cannot carry a filing action: the clean branch only
# reaches the arm that filed nothing.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="clean" STUCK_RUN_COUNT="0" STUCK_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary clean-with-filing-action exit" 1 "$code"
assert_contains "patrol-summary clean-with-filing-action record still emitted" \
  '"stuck_status":"clean","stuck_run_count":"0","stuck_action":"comment"' "$output"
assert_contains "patrol-summary clean-with-filing-action refusal" \
  "a clean STUCK_STATUS requires STUCK_ACTION none or unknown (got 'comment')" "$output"

# A stuck window cannot carry none: the arm that measured a zombie
# always files (the invisible-action shape this record exists to
# prevent is exactly a stuck window recorded as a did-nothing).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="stuck" STUCK_RUN_COUNT="2" STUCK_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-with-none-action exit" 1 "$code"
assert_contains "patrol-summary stuck-with-none-action refusal" \
  "a stuck STUCK_STATUS requires a filing STUCK_ACTION, not none (got 'none')" "$output"

# A dead stuck query cannot have filed: the workflow's outcome mapping
# produces query_error on the failed-before-publishing arm, and that
# arm never reaches a filing branch, so a measured action beside a
# query_error status is a broken hand-off.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="query_error" STUCK_RUN_COUNT="unknown" STUCK_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary query-error-with-measured-action exit" 1 "$code"
assert_contains "patrol-summary query-error-with-measured-action refusal" \
  "a query_error STUCK_STATUS requires STUCK_ACTION unknown or query_error, never a measured action (got 'comment')" "$output"

# The coherent pairs all still pass: the clean/none, stuck/comment,
# stuck/issue, and query_error/query_error pairs the workflow's real
# branches produce, plus the unknown-status fallback keeping any
# action (the unbound-measurement case).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="clean" STUCK_RUN_COUNT="0" STUCK_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent clean/none exit" 0 "$code"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="query_error" STUCK_RUN_COUNT="unknown" STUCK_ACTION="query_error" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent query_error/query_error exit" 1 "$code"
assert_not_contains "patrol-summary coherent query_error pair does not fire the coherence refusal" \
  "never a measured action (got 'query_error')" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_STATUS="unknown" STUCK_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unknown status keeps any action exit" 0 "$code"

# The three-leg record (issue #1400, the docs #7929 sibling's shape,
# the stuck legs' own contract): one patrol run measures a THIRD
# window - the merged-without-validation residue the SLO 22 alarm
# step counts - so the record carries the unvalidated legs too, and
# a detected unvalidated window can never read as a passing patrol
# in the one grep-able line (the #1317 shape the stuck legs closed
# for the second window). The workflow half that binds these env
# legs landed with issue #1400's wiring (the summary step moved
# after the unvalidated step); the absent-binding cases below stay
# the by-hand run's honest unknown, never clean/0/none.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="clean" UNVALIDATED_RUN_COUNT="0" \
  UNVALIDATED_ACTION="none" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unvalidated-clean exit" 0 "$code"
assert_contains "patrol-summary unvalidated-clean status leg" '"unvalidated_status":"clean"' "$output"
assert_contains "patrol-summary unvalidated-clean count leg" '"unvalidated_run_count":"0"' "$output"
assert_contains "patrol-summary unvalidated-clean action leg" '"unvalidated_action":"none"' "$output"
# The unvalidated legs sit after the stuck block and before
# lookback_hours: burst window first, stuck window second,
# unvalidated window third - the order the docs sibling's
# PATROL_SUMMARY_ROWS renders and the patrol job's steps measure.
assert_contains "patrol-summary unvalidated legs ordered after the stuck block" \
  '"stuck_action":"unknown","unvalidated_status":"clean","unvalidated_run_count":"0","unvalidated_action":"none","event_caller_status"' "$output"

# The absent-measurement default: a caller binding no unvalidated env
# gets unknown/unknown/unknown, never clean/0/none. This is the arm
# that keeps a future workflow edit dropping the bindings (or the
# not-yet-landed workflow half) from silently reading as an
# all-clear for the unvalidated class.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary absent unvalidated status defaults unknown" '"unvalidated_status":"unknown"' "$output"
assert_contains "patrol-summary absent unvalidated count defaults unknown" '"unvalidated_run_count":"unknown"' "$output"
assert_contains "patrol-summary absent unvalidated action defaults unknown" '"unvalidated_action":"unknown"' "$output"
assert_not_contains "patrol-summary absent unvalidated env never reads clean" '"unvalidated_status":"clean"' "$output"

# The additive-only exact field set: a caller binding no stuck and no
# unvalidated env gets the previous exact record plus the three
# unknown defaults - the byte-level pin that no other field moved.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" PATROL_ACTION="clean_window" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary additive record keeps every previous field" \
  'STARTUP_FAILURE_PATROL_SUMMARY: {"level":"info","status":"pass","run_count":"0","stuck_status":"unknown","stuck_run_count":"unknown","stuck_action":"unknown","unvalidated_status":"unknown","unvalidated_run_count":"unknown","unvalidated_action":"unknown","event_caller_status":"unknown","event_caller_run_count":"unknown","event_caller_action":"unknown","stuck_inprogress_status":"unknown","stuck_inprogress_run_count":"unknown","stuck_inprogress_action":"unknown","lookback_hours":"26","action":"clean_window","repository":"kubestellar/console-marketplace"}' "$output"

# A detected unvalidated window: status detected is an info-level
# incident marker that exits 0 - the alarm exit belongs to the
# unvalidated step that files the tracker, the same polarity a
# detected burst and a detected stuck window carry.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="detected" UNVALIDATED_RUN_COUNT="6" \
  UNVALIDATED_ACTION="comment" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary detected-unvalidated exit" 0 "$code"
assert_contains "patrol-summary detected-unvalidated is info level" '"level":"info"' "$output"
assert_contains "patrol-summary detected-unvalidated status leg" '"unvalidated_status":"detected"' "$output"
assert_contains "patrol-summary detected-unvalidated count leg" '"unvalidated_run_count":"6"' "$output"
assert_contains "patrol-summary detected-unvalidated action leg" '"unvalidated_action":"comment"' "$output"

# An unvalidated query_error: the record level goes error and the
# mode exits 1, so the if: always() summary step never washes the
# unvalidated step's red out.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="query_error" UNVALIDATED_RUN_COUNT="unknown" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unvalidated query_error exit" 1 "$code"
assert_contains "patrol-summary unvalidated query_error level" '"level":"error"' "$output"
assert_contains "patrol-summary unvalidated query_error status leg" '"unvalidated_status":"query_error"' "$output"

# An invalid unvalidated vocabulary is refused as query_error, never
# as pass.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="weird" UNVALIDATED_RUN_COUNT="2" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid unvalidated status exit" 1 "$code"
assert_contains "patrol-summary invalid unvalidated status reads as query_error" '"unvalidated_status":"query_error"' "$output"
assert_contains "patrol-summary invalid unvalidated status level" '"level":"error"' "$output"

# An invalid unvalidated action vocabulary is refused as query_error
# through the shared validate_action_leg guard (the fold on #1375
# contract), never emitted verbatim.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="detected" UNVALIDATED_RUN_COUNT="1" \
  UNVALIDATED_ACTION="filed" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid unvalidated action exit" 1 "$code"
assert_contains "patrol-summary invalid unvalidated action reads as query_error" '"unvalidated_action":"query_error"' "$output"
assert_contains "patrol-summary invalid unvalidated action level" '"level":"error"' "$output"

# All three new table rows, following the stuck arm's action row.
ps_summary_file="$work_dir/patrol-summary-unvalidated.md"
rm -f "$ps_summary_file"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="detected" UNVALIDATED_RUN_COUNT="6" \
  UNVALIDATED_ACTION="issue" GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary table unvalidated status row bound" "| Unvalidated-merge status | detected |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table unvalidated count row bound" "| Runs merged unvalidated | 6 |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table unvalidated action row bound" "| Unvalidated arm action | issue |" "$(cat "$ps_summary_file")"

# The unvalidated arm's pair coherence (issue #1400's option-A gate,
# the stuck pairs' own shape): a measured unvalidated_status pins
# what its arm's action leg may say. Each refusal fires only when
# both legs are bound, and the record is still emitted before the
# exit, so the rejected pair stays grep-able.

# A clean window cannot carry a filing action.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="clean" UNVALIDATED_RUN_COUNT="0" UNVALIDATED_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unvalidated clean-with-filing-action exit" 1 "$code"
assert_contains "patrol-summary unvalidated clean-with-filing-action record still emitted" \
  '"unvalidated_status":"clean","unvalidated_run_count":"0","unvalidated_action":"comment"' "$output"
assert_contains "patrol-summary unvalidated clean-with-filing-action refusal" \
  "a clean UNVALIDATED_STATUS requires UNVALIDATED_ACTION none or unknown (got 'comment')" "$output"

# A detected window cannot carry none: the arm that measured an
# unvalidated window always files (the invisible-action shape this
# record exists to prevent).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="detected" UNVALIDATED_RUN_COUNT="2" UNVALIDATED_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unvalidated detected-with-none-action exit" 1 "$code"
assert_contains "patrol-summary unvalidated detected-with-none-action refusal" \
  "a detected UNVALIDATED_STATUS requires a filing UNVALIDATED_ACTION, not none (got 'none')" "$output"

# A dead unvalidated query cannot have filed.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="query_error" UNVALIDATED_RUN_COUNT="unknown" UNVALIDATED_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unvalidated query-error-with-measured-action exit" 1 "$code"
assert_contains "patrol-summary unvalidated query-error-with-measured-action refusal" \
  "a query_error UNVALIDATED_STATUS requires UNVALIDATED_ACTION unknown or query_error, never a measured action (got 'comment')" "$output"

# The coherent pairs all still pass, plus the unknown-status fallback
# keeping any action (the unbound-measurement case).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="clean" UNVALIDATED_RUN_COUNT="0" UNVALIDATED_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent unvalidated clean/none exit" 0 "$code"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="query_error" UNVALIDATED_RUN_COUNT="unknown" UNVALIDATED_ACTION="query_error" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent unvalidated query_error/query_error exit" 1 "$code"
assert_not_contains "patrol-summary coherent unvalidated query_error pair does not fire the coherence refusal" \
  "never a measured action (got 'query_error')" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" UNVALIDATED_STATUS="unknown" UNVALIDATED_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unknown unvalidated status keeps any action exit" 0 "$code"

# --- the event-caller window's legs (the fold on #1426, the kb
# #4311 port, the #1400 shape on the fourth window): absent means
# unknown, a measured detected pair rides at info level, a dead
# query re-reds the summary step after emitting, and the same
# option-A pair coherence the stuck and unvalidated arms carry
# rejects the broken hand-offs ---

# The three new table rows, following the unvalidated arm's action
# row.
ps_summary_file="$work_dir/patrol-summary-event-caller.md"
rm -f "$ps_summary_file"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="detected" EVENT_CALLER_RUN_COUNT="4" \
  EVENT_CALLER_ACTION="issue" GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller detected exit" 0 "$code"
assert_contains "patrol-summary event-caller detected legs" \
  '"event_caller_status":"detected","event_caller_run_count":"4","event_caller_action":"issue"' "$output"
assert_contains "patrol-summary table event-caller status row bound" "| Event-caller status | detected |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table event-caller count row bound" "| Runs failing at startup | 4 |" "$(cat "$ps_summary_file")"
assert_contains "patrol-summary table event-caller action row bound" "| Event-caller arm action | issue |" "$(cat "$ps_summary_file")"

# A clean measured pair rides at info level too.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="clean" EVENT_CALLER_RUN_COUNT="0" \
  EVENT_CALLER_ACTION="none" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller clean exit" 0 "$code"
assert_contains "patrol-summary event-caller clean legs" \
  '"event_caller_status":"clean","event_caller_run_count":"0","event_caller_action":"none"' "$output"

# An invalid event-caller status vocabulary is refused as
# query_error, never as pass.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="weird" EVENT_CALLER_RUN_COUNT="2" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid event-caller status exit" 1 "$code"
assert_contains "patrol-summary invalid event-caller status reads as query_error" '"event_caller_status":"query_error"' "$output"
assert_contains "patrol-summary invalid event-caller status level" '"level":"error"' "$output"

# An invalid event-caller action vocabulary is refused as
# query_error through the shared validate_action_leg guard (the
# fold on #1375 contract), never emitted verbatim.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="detected" EVENT_CALLER_RUN_COUNT="1" \
  EVENT_CALLER_ACTION="filed" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary invalid event-caller action exit" 1 "$code"
assert_contains "patrol-summary invalid event-caller action reads as query_error" '"event_caller_action":"query_error"' "$output"
assert_contains "patrol-summary invalid event-caller action level" '"level":"error"' "$output"

# A query_error status emits the record first, then exits 1: the
# if: always() summary step must not wash the event-caller step's
# own red out.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="query_error" EVENT_CALLER_RUN_COUNT="unknown" \
  EVENT_CALLER_ACTION="unknown" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller query_error exit" 1 "$code"
assert_contains "patrol-summary event-caller query_error record" '"event_caller_status":"query_error"' "$output"
assert_contains "patrol-summary event-caller query_error count never a zero" '"event_caller_run_count":"unknown"' "$output"

# The event-caller arm's pair coherence (the fold on #1426, the
# option-A gate the stuck and unvalidated pairs carry): a measured
# event_caller_status pins what its arm's action leg may say.

# A clean window cannot carry a filing action.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="clean" EVENT_CALLER_RUN_COUNT="0" EVENT_CALLER_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller clean-with-filing-action exit" 1 "$code"
assert_contains "patrol-summary event-caller clean-with-filing-action record still emitted" \
  '"event_caller_status":"clean","event_caller_run_count":"0","event_caller_action":"comment"' "$output"
assert_contains "patrol-summary event-caller clean-with-filing-action refusal" \
  "a clean EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION none or unknown (got 'comment')" "$output"

# A detected window cannot carry none: the arm that measured an
# event-caller window always files (the invisible-action shape this
# record exists to prevent).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="detected" EVENT_CALLER_RUN_COUNT="2" EVENT_CALLER_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller detected-with-none-action exit" 1 "$code"
assert_contains "patrol-summary event-caller detected-with-none-action refusal" \
  "a detected EVENT_CALLER_STATUS requires a filing EVENT_CALLER_ACTION, not none (got 'none')" "$output"

# A dead event-caller query cannot have filed.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="query_error" EVENT_CALLER_RUN_COUNT="unknown" EVENT_CALLER_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary event-caller query-error-with-measured-action exit" 1 "$code"
assert_contains "patrol-summary event-caller query-error-with-measured-action refusal" \
  "a query_error EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION unknown or query_error, never a measured action (got 'comment')" "$output"

# The coherent query_error/query_error pair does not fire the
# coherence refusal.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="query_error" EVENT_CALLER_RUN_COUNT="unknown" EVENT_CALLER_ACTION="query_error" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent event-caller query_error/query_error exit" 1 "$code"
assert_not_contains "patrol-summary coherent event-caller query_error pair does not fire the coherence refusal" \
  "never a measured action (got 'query_error')" "$output"

# An unknown status keeps any action (the unbound-measurement case
# the fallback arms deliver).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" EVENT_CALLER_STATUS="unknown" EVENT_CALLER_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unknown event-caller status keeps any action exit" 0 "$code"

# --- patrol-summary: the stuck-inprogress window's legs (issue #1544's
# workflow half, the #1400 shape on the fifth window): the patrol job
# measures a FIFTH window - the finished-jobs residue class - and the
# record must carry its status/count/action legs with the same
# vocabulary, absent-measurement and pair-coherence polarity the
# stuck, unvalidated and event-caller legs carry. ---
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="detected" STUCK_INPROGRESS_RUN_COUNT="4" \
  STUCK_INPROGRESS_ACTION="issue" GITHUB_STEP_SUMMARY="$ps_summary_file" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-inprogress detected exit" 0 "$code"
assert_contains "patrol-summary stuck-inprogress detected record" \
  '"stuck_inprogress_status":"detected","stuck_inprogress_run_count":"4","stuck_inprogress_action":"issue"' "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="clean" STUCK_INPROGRESS_RUN_COUNT="0" \
  STUCK_INPROGRESS_ACTION="none" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-inprogress clean exit" 0 "$code"
assert_contains "patrol-summary stuck-inprogress clean record" \
  '"stuck_inprogress_status":"clean","stuck_inprogress_run_count":"0","stuck_inprogress_action":"none"' "$output"
# An absent binding reads unknown on all three legs, never clean/0/none
# (the absent-measurement polarity).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary stuck-inprogress absent legs read unknown" \
  '"stuck_inprogress_status":"unknown","stuck_inprogress_run_count":"unknown","stuck_inprogress_action":"unknown"' "$output"
# An off-vocabulary status reads query_error.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="weird" STUCK_INPROGRESS_RUN_COUNT="2" \
  "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary invalid stuck-inprogress status reads as query_error" '"stuck_inprogress_status":"query_error"' "$output"
# An off-vocabulary action reads query_error (the vocabulary guard).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="detected" STUCK_INPROGRESS_RUN_COUNT="1" \
  STUCK_INPROGRESS_ACTION="filed" "$SCRIPT" patrol-summary 2>&1)
assert_contains "patrol-summary invalid stuck-inprogress action reads as query_error" '"stuck_inprogress_action":"query_error"' "$output"
# The dead-query arm: status query_error, count never a zero.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="query_error" STUCK_INPROGRESS_RUN_COUNT="unknown" \
  STUCK_INPROGRESS_ACTION="unknown" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary stuck-inprogress query_error exit" 1 "$code"
assert_contains "patrol-summary stuck-inprogress query_error record" '"stuck_inprogress_status":"query_error"' "$output"
assert_contains "patrol-summary stuck-inprogress query_error count never a zero" '"stuck_inprogress_run_count":"unknown"' "$output"
# stuck_inprogress_status pins what its arm's action leg may say (the
# pair-coherence refusals, one per arm shape).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="clean" STUCK_INPROGRESS_RUN_COUNT="0" STUCK_INPROGRESS_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary clean stuck-inprogress with filing action exit" 1 "$code"
assert_contains "patrol-summary clean stuck-inprogress coherence refusal" \
  "a clean STUCK_INPROGRESS_STATUS requires STUCK_INPROGRESS_ACTION none or unknown (got 'comment')" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="detected" STUCK_INPROGRESS_RUN_COUNT="2" STUCK_INPROGRESS_ACTION="none" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary detected stuck-inprogress with none action exit" 1 "$code"
assert_contains "patrol-summary detected stuck-inprogress coherence refusal" \
  "a detected STUCK_INPROGRESS_STATUS requires a filing STUCK_INPROGRESS_ACTION, not none (got 'none')" "$output"
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="query_error" STUCK_INPROGRESS_RUN_COUNT="unknown" STUCK_INPROGRESS_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary query_error stuck-inprogress with measured action exit" 1 "$code"
assert_contains "patrol-summary query_error stuck-inprogress coherence refusal" \
  "a query_error STUCK_INPROGRESS_STATUS requires STUCK_INPROGRESS_ACTION unknown or query_error, never a measured action (got 'comment')" "$output"
# The coherent query_error/query_error pair does not fire the refusal.
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="query_error" STUCK_INPROGRESS_RUN_COUNT="unknown" STUCK_INPROGRESS_ACTION="query_error" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary coherent stuck-inprogress query_error/query_error exit" 1 "$code"
assert_not_contains "patrol-summary coherent stuck-inprogress query_error pair does not fire the coherence refusal" \
  "never a measured action (got 'query_error')" "$output"
# An unknown status keeps any action (the unbound-measurement case
# the fallback arms deliver).
output=$(REPOSITORY="kubestellar/console-marketplace" PATROL_STATUS="pass" \
  RUN_COUNT="0" STUCK_INPROGRESS_STATUS="unknown" STUCK_INPROGRESS_ACTION="comment" \
  "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary unknown stuck-inprogress status keeps any action exit" 0 "$code"

# --- patrol-summary: the record line stays well-formed JSON under a
# hostile repository string (the JSON half of the #1178 render-escape
# class; see liveness-summary's hostile-repository section for the
# rationale - the shared json_escape in patrol_lib.sh, this mode's
# STARTUP_FAILURE_PATROL_SUMMARY record, the widest record surface: it
# interpolates fourteen json_escape legs, so a dropped escape breaks the
# patrol job's own outcome record) ---
ps_hostile_repo='ev"il [b](https://evil.example/x)&<i>'
output=$(REPOSITORY="$ps_hostile_repo" PATROL_STATUS="pass" \
  RUN_COUNT="0" PATROL_ACTION="clean_window" "$SCRIPT" patrol-summary 2>&1)
code=$?
assert_exit_code "patrol-summary hostile-repository exit" 0 "$code"
ps_record_line="$(printf '%s\n' "$output" | grep '^STARTUP_FAILURE_PATROL_SUMMARY: ')"
assert_contains "patrol-summary hostile record still emitted" 'STARTUP_FAILURE_PATROL_SUMMARY: ' "$ps_record_line"
ps_payload="${ps_record_line#STARTUP_FAILURE_PATROL_SUMMARY: }"
if printf '%s' "$ps_payload" | python3 -c 'import json,sys; json.loads(sys.stdin.read())' 2>/dev/null; then
  record_pass "patrol-summary hostile record parses as JSON"
else
  record_fail "patrol-summary hostile record parses as JSON" "the record payload does not parse as JSON under a hostile repository string (json_escape regressed): $ps_payload"
fi
assert_contains "patrol-summary hostile repository backslash-escaped" '"repository":"ev\"il' "$output"
assert_not_contains "patrol-summary hostile no raw quote inside record" '"repository":"ev"il' "$output"

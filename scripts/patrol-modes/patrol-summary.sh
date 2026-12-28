# patrol-summary mode - one arm of the startup-failure patrol, split from the
# monolith's `case "$mode"` dispatch by issue #1382 (the #1379 Option A
# follow-up). The body below moved VERBATIM: same queries, same exit
# contracts, same stdout records. The dispatcher
# (scripts/startup_failure_patrol.sh) sources scripts/patrol-modes/patrol_lib.sh
# and then this file; a mode must never be executed standalone without
# that prelude, and must not redeclare what the library already sets.
# The structured outcome record (the console-kb spec 8 port), keyed
# on PATROL_STATUS not the count alone: the count cannot
# distinguish a clean window from a dead query, and keying on the
# count is exactly how a failed query reads as clean. The record is
# emitted first (so a failure is still grep-able), then the exit
# status carries it to the job conclusion for an if: always() step.
# shellcheck shell=bash
# shellcheck disable=SC2154  # now/lookback_hours/REPOSITORY and the helper
# functions come from scripts/patrol-modes/patrol_lib.sh, sourced by the
# dispatcher before this file; a mode body cannot be linted standalone.
require REPOSITORY
require PATROL_STATUS
require RUN_COUNT
status="${PATROL_STATUS}"
case "$status" in
  pass|burst) level='info' ;;
  query_error) level='error' ;;
  *) level='error'; status='query_error' ;;
esac
# The stuck window's legs (issue #1317, the console #25736 class):
# one patrol run measures TWO windows, so the record must describe
# both. Absent means the literal "unknown", never "clean"/"0": a
# future workflow edit that drops the stuck env bindings must not
# silently convert every patrol run into an all-clear for the stuck
# class (the absent-measurement rule the console sibling landed).
# A bound value outside the vocabulary is query_error, never pass -
# the same arm the burst status takes above.
stuck_status="${STUCK_STATUS:-unknown}"
case "$stuck_status" in
  clean|stuck) ;;
  query_error) level='error' ;;
  unknown) ;;
  *) stuck_status='query_error'; level='error' ;;
esac
if [ "$stuck_status" = "query_error" ]; then
  level='error'
fi
stuck_run_count="${STUCK_RUN_COUNT:-unknown}"
# The stuck arm's action leg (issue #1335, the console #25766
# class): the burst arm's PATROL_ACTION cannot speak for the stuck
# arm, whose steps write no action, so a run that detected a
# zombie and filed or commented on the stuck tracker recorded
# action "none" one second after doing it - the run's own filing
# invisible in the one grep-able outcome line. STUCK_ACTION names
# what the stuck arm's own branch did. Unset or empty means no
# stuck action was bound in this run's wiring and the record
# carries "unknown" - never "none" - so an absent binding cannot
# read as a measured did-nothing (the same absent-measurement
# polarity the other stuck legs carry). A bound value outside the
# vocabulary is query_error, the same refusal arm every status leg
# carries: a typo'd workflow binding fails the step instead of
# emitting a record nothing can interpret.
stuck_action="${STUCK_ACTION:-unknown}"
case "$stuck_action" in
  none|issue|comment|unknown) ;;
  *) stuck_action='query_error'; level='error' ;;
esac
if [ "$stuck_action" = "query_error" ]; then
  level='error'
fi
# The unvalidated window's legs (issue #1400, the docs #7929
# sibling's shape, the stuck legs' own contract): the patrol job
# measures a THIRD window - the merged-without-validation residue
# the SLO 22 alarm step counts - and until these legs the record
# described only the first two, so a detected unvalidated window
# that exited 1 after filing left the run-level record reading
# status pass while its own filing sat in the raw step log.
# Absent means the literal "unknown", never "clean"/"0": the
# workflow half that binds UNVALIDATED_STATUS/UNVALIDATED_RUN_COUNT
# landed with issue #1400's wiring (the summary step moved after the
# unvalidated step), and an absent binding now means the step was
# skipped, not measured - the same absent-measurement rule the stuck
# legs landed with. A
# bound value outside the vocabulary is query_error, never pass -
# the same arm the burst and stuck statuses take above. detected
# is the measured alarm state (info-level, exit 0: the alarm exit
# belongs to the unvalidated step), clean is the measured
# quiet window, query_error is the dead-query state.
unvalidated_status="${UNVALIDATED_STATUS:-unknown}"
case "$unvalidated_status" in
  clean|detected) ;;
  query_error) level='error' ;;
  unknown) ;;
  *) unvalidated_status='query_error'; level='error' ;;
esac
if [ "$unvalidated_status" = "query_error" ]; then
  level='error'
fi
unvalidated_run_count="${UNVALIDATED_RUN_COUNT:-unknown}"
# The unvalidated arm's action leg (issue #1400, the #1335 shape on
# the third window): the burst arm's PATROL_ACTION cannot speak for
# the unvalidated arm either, so a run that detected an unvalidated
# merge and filed or commented on its tracker needs its own leg or
# its filing is invisible in the one grep-able outcome line. Unset
# or empty means the literal "unknown" - never "none" - and a bound
# value outside the vocabulary is query_error, the same refusal arm
# every action leg carries (routed through UNVALIDATED_ACTION_
# VOCABULARY, the fold-on-#1375 contract). The workflow half landed
# with issue #1400's wiring: the summary step runs after the
# unvalidated step and binds this leg from its action output, so a
# measured window carries its branch's action, never a silent
# unknown.
unvalidated_action="$(validate_action_leg UNVALIDATED_ACTION "$UNVALIDATED_ACTION_VOCABULARY")"
if [ "$unvalidated_action" = "query_error" ]; then
  level='error'
fi
# The event-caller window's legs (the fold on #1426, the kb #4311
# port, the #1400 shape on the fourth window): the patrol job
# measures a FOURTH window - the event-triggered reusable-caller
# startup failures the event-caller alarm step counts - and until
# these legs the record described only the first three, so a
# detected event-caller window that exited 1 after filing left the
# run-level record reading status pass while its own filing sat in
# the raw step log. Absent means the literal "unknown", never
# "clean"/"0": the workflow half that binds
# EVENT_CALLER_STATUS/EVENT_CALLER_RUN_COUNT lands with this
# change, and an absent binding means the step was skipped, not
# measured - the same absent-measurement rule the stuck and
# unvalidated legs landed with. A bound value outside the
# vocabulary is query_error, never pass - the same arm the burst,
# stuck and unvalidated statuses take above. detected is the
# measured alarm state (info-level, exit 0: the alarm exit belongs
# to the event-caller step), clean is the measured quiet window,
# query_error is the dead-query state.
event_caller_status="${EVENT_CALLER_STATUS:-unknown}"
case "$event_caller_status" in
  clean|detected) ;;
  query_error) level='error' ;;
  unknown) ;;
  *) event_caller_status='query_error'; level='error' ;;
esac
if [ "$event_caller_status" = "query_error" ]; then
  level='error'
fi
event_caller_run_count="${EVENT_CALLER_RUN_COUNT:-unknown}"
# The event-caller arm's action leg (the fold on #1426, the #1400
# shape on the fourth window): the burst arm's PATROL_ACTION
# cannot speak for the event-caller arm either, so a run that
# detected an event-caller window and filed or commented on its
# tracker needs its own leg or its filing is invisible in the one
# grep-able outcome line. Unset or empty means the literal
# "unknown" - never "none" - and a bound value outside the
# vocabulary is query_error, the same refusal arm every action leg
# carries (routed through EVENT_CALLER_ACTION_VOCABULARY, the
# fold-on-#1375 contract).
event_caller_action="$(validate_action_leg EVENT_CALLER_ACTION "$EVENT_CALLER_ACTION_VOCABULARY")"
if [ "$event_caller_action" = "query_error" ]; then
  level='error'
fi
# The stuck-inprogress window's legs (issue #1544's workflow half, the
# #1400 shape on the fifth window): the patrol job measures a FIFTH
# window - the finished-jobs residue the stuck-inprogress alarm step
# counts - and until these legs the record described only the first
# four, so a detected stuck-inprogress window that filed left the
# run-level record reading status pass while its own filing sat in
# the raw step log. Absent means the literal "unknown", never
# "clean"/"0": the workflow half that binds
# STUCK_INPROGRESS_STATUS/STUCK_INPROGRESS_RUN_COUNT lands with this
# change, and an absent binding means the step was skipped, not
# measured - the same absent-measurement rule the stuck,
# unvalidated and event-caller legs landed with. A bound value
# outside the vocabulary is query_error, never pass - the same arm
# the burst, stuck, unvalidated and event-caller statuses take above.
# detected is the measured alarm state (info-level, exit 0: the
# alarm exit belongs to the stuck-inprogress step), clean is the
# measured quiet window, query_error is the dead-query state.
stuck_inprogress_status="${STUCK_INPROGRESS_STATUS:-unknown}"
case "$stuck_inprogress_status" in
  clean|detected) ;;
  query_error) level='error' ;;
  unknown) ;;
  *) stuck_inprogress_status='query_error'; level='error' ;;
esac
if [ "$stuck_inprogress_status" = "query_error" ]; then
  level='error'
fi
stuck_inprogress_run_count="${STUCK_INPROGRESS_RUN_COUNT:-unknown}"
# The stuck-inprogress arm's action leg (issue #1544's spec, the
# #1335 shape on the fifth window): the burst arm's PATROL_ACTION
# cannot speak for the stuck-inprogress arm either, so a run that
# detected a stuck-inprogress window and filed or commented on its
# tracker needs its own leg or its filing is invisible in the one
# grep-able outcome line. Unset or empty means the literal
# "unknown" - never "none" - and a bound value outside the
# vocabulary is query_error, the same refusal arm every action leg
# carries (routed through STUCK_INPROGRESS_ACTION_VOCABULARY, the
# fold-on-#1375 contract).
stuck_inprogress_action="$(validate_action_leg STUCK_INPROGRESS_ACTION "$STUCK_INPROGRESS_ACTION_VOCABULARY")"
if [ "$stuck_inprogress_action" = "query_error" ]; then
  level='error'
fi
# The status/action pair coherence (issue #1335's option-A gate,
# the mcp #1595 shape): a measured stuck_status pins what its
# arm's action leg may say, because the workflow writes
# stuck_action on the exit path its measurement selected - a
# clean window only reaches the branch that filed nothing
# (none), and a stuck window always reaches a filing branch
# (never none: the arm that measured a stuck window and did
# nothing about it is the invisible-action shape this record
# exists to prevent). An unknown status keeps any action (the
# unbound-measurement case the fallback arms deliver), the same
# one-sided rule every fallback leg carries. A query_error
# status (the dead-query arm the workflow's outcome mapping
# produces) pairs with unknown or query_error, never with a
# measured action: the dead query cannot have filed. The refusal
# lands after the record is emitted (the same emit-first contract
# the other refusal arms carry), so the rejected pair stays
# grep-able.
# The run-wide action leg's vocabulary guard (the fold on #1375,
# the kb #4238 class port): the burst arm's steps write
# none/comment/issue/clean_window, and a bound value outside that
# set is a typo'd workflow binding - query_error, level error, exit
# 1 after the record is emitted (the same refusal arm every status
# leg carries). Unset stays unknown, never a refusal.
action="$(validate_action_leg PATROL_ACTION "$PATROL_ACTION_VOCABULARY")"
if [ "$action" = "query_error" ]; then
  level='error'
fi
printf 'STARTUP_FAILURE_PATROL_SUMMARY: {"level":"%s","status":"%s","run_count":"%s","stuck_status":"%s","stuck_run_count":"%s","stuck_action":"%s","unvalidated_status":"%s","unvalidated_run_count":"%s","unvalidated_action":"%s","event_caller_status":"%s","event_caller_run_count":"%s","event_caller_action":"%s","stuck_inprogress_status":"%s","stuck_inprogress_run_count":"%s","stuck_inprogress_action":"%s","lookback_hours":"%s","action":"%s","repository":"%s"}\n' \
  "$level" "$status" "$(json_escape "$RUN_COUNT")" \
  "$(json_escape "$stuck_status")" "$(json_escape "$stuck_run_count")" \
  "$(json_escape "$stuck_action")" \
  "$(json_escape "$unvalidated_status")" "$(json_escape "$unvalidated_run_count")" \
  "$(json_escape "$unvalidated_action")" \
  "$(json_escape "$event_caller_status")" "$(json_escape "$event_caller_run_count")" \
  "$(json_escape "$event_caller_action")" \
  "$(json_escape "$stuck_inprogress_status")" "$(json_escape "$stuck_inprogress_run_count")" \
  "$(json_escape "$stuck_inprogress_action")" \
  "$(json_escape "$lookback_hours")" "$(json_escape "$action")" \
  "$(json_escape "$REPOSITORY")"
summary_table="## Startup Failure Patrol

| Metric | Value |
|--------|-------|
| Status | ${status} |
| Runs in window | ${RUN_COUNT} |
| Stuck-queued status | ${stuck_status} |
| Runs stuck queued | ${stuck_run_count} |
| Stuck arm action | ${stuck_action} |
| Unvalidated-merge status | ${unvalidated_status} |
| Runs merged unvalidated | ${unvalidated_run_count} |
| Unvalidated arm action | ${unvalidated_action} |
| Event-caller status | ${event_caller_status} |
| Runs failing at startup | ${event_caller_run_count} |
| Event-caller arm action | ${event_caller_action} |
| Stuck-inprogress status | ${stuck_inprogress_status} |
| Runs stuck in_progress | ${stuck_inprogress_run_count} |
| Stuck-inprogress arm action | ${stuck_inprogress_action} |
| Lookback (h) | ${lookback_hours} |
| Action | ${action} |"
write_step_summary "$summary_table"
# The pair-coherence refusals (the arms the comment block above
# the record describes): each fires only when its measurement leg
# is bound, so an unknown status or action never trips one. They
# run before the bare status/action query_error exits so the
# refusal message names the broken pair, not only the dead leg.
if [ "$stuck_status" = "clean" ] && [ "$stuck_action" != "unknown" ] && [ "$stuck_action" != "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a clean STUCK_STATUS requires STUCK_ACTION none or unknown (got '${stuck_action}')" >&2
  exit 1
fi
if [ "$stuck_status" = "stuck" ] && [ "$stuck_action" = "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a stuck STUCK_STATUS requires a filing STUCK_ACTION, not none (got '${stuck_action}')" >&2
  exit 1
fi
if [ "$stuck_status" = "query_error" ] && [ "$stuck_action" != "unknown" ] && [ "$stuck_action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a query_error STUCK_STATUS requires STUCK_ACTION unknown or query_error, never a measured action (got '${stuck_action}')" >&2
  exit 1
fi
# The unvalidated arm's pair coherence (issue #1400, the same
# option-A gate the stuck pairs carry): a measured
# unvalidated_status pins what its arm's action leg may say,
# because the workflow writes unvalidated_action on the exit path
# its measurement selected - a clean window only reaches the branch
# that filed nothing (none), and a detected window always reaches a
# filing branch (never none: the arm that measured an unvalidated
# window and did nothing about it is the invisible-action shape
# this record exists to prevent). An unknown status keeps any
# action (the unbound-measurement case the fallback arms deliver),
# and a query_error status pairs with unknown or query_error, never
# with a measured action: the dead query cannot have filed.
if [ "$unvalidated_status" = "clean" ] && [ "$unvalidated_action" != "unknown" ] && [ "$unvalidated_action" != "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a clean UNVALIDATED_STATUS requires UNVALIDATED_ACTION none or unknown (got '${unvalidated_action}')" >&2
  exit 1
fi
if [ "$unvalidated_status" = "detected" ] && [ "$unvalidated_action" = "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a detected UNVALIDATED_STATUS requires a filing UNVALIDATED_ACTION, not none (got '${unvalidated_action}')" >&2
  exit 1
fi
if [ "$unvalidated_status" = "query_error" ] && [ "$unvalidated_action" != "unknown" ] && [ "$unvalidated_action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a query_error UNVALIDATED_STATUS requires UNVALIDATED_ACTION unknown or query_error, never a measured action (got '${unvalidated_action}')" >&2
  exit 1
fi
# The event-caller arm's pair coherence (the fold on #1426, the same
# option-A gate the stuck and unvalidated pairs carry): a measured
# event_caller_status pins what its arm's action leg may say,
# because the workflow writes event_caller_action on the exit path
# its measurement selected - a clean window only reaches the branch
# that filed nothing (none), and a detected window always reaches a
# filing branch (never none: the arm that measured an event-caller
# window and did nothing about it is the invisible-action shape
# this record exists to prevent). An unknown status keeps any
# action (the unbound-measurement case the fallback arms deliver),
# and a query_error status pairs with unknown or query_error, never
# with a measured action: the dead query cannot have filed.
if [ "$event_caller_status" = "clean" ] && [ "$event_caller_action" != "unknown" ] && [ "$event_caller_action" != "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a clean EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION none or unknown (got '${event_caller_action}')" >&2
  exit 1
fi
if [ "$event_caller_status" = "detected" ] && [ "$event_caller_action" = "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a detected EVENT_CALLER_STATUS requires a filing EVENT_CALLER_ACTION, not none (got '${event_caller_action}')" >&2
  exit 1
fi
if [ "$event_caller_status" = "query_error" ] && [ "$event_caller_action" != "unknown" ] && [ "$event_caller_action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a query_error EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION unknown or query_error, never a measured action (got '${event_caller_action}')" >&2
  exit 1
fi
# The stuck-inprogress arm's pair coherence (issue #1544's workflow
# half, the same option-A gate the stuck, unvalidated and
# event-caller pairs carry): a measured stuck_inprogress_status pins
# what its arm's action leg may say, because the workflow writes
# stuck_inprogress_action on the exit path its measurement selected -
# a clean window only reaches the branch that filed nothing (none),
# and a detected window always reaches a filing branch (never none:
# the arm that measured a stuck-inprogress window and did nothing
# about it is the invisible-action shape this record exists to
# prevent). An unknown status keeps any action (the unbound-measurement
# case the fallback arms deliver), and a query_error status pairs
# with unknown or query_error, never with a measured action: the
# dead query cannot have filed.
if [ "$stuck_inprogress_status" = "clean" ] && [ "$stuck_inprogress_action" != "unknown" ] && [ "$stuck_inprogress_action" != "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a clean STUCK_INPROGRESS_STATUS requires STUCK_INPROGRESS_ACTION none or unknown (got '${stuck_inprogress_action}')" >&2
  exit 1
fi
if [ "$stuck_inprogress_status" = "detected" ] && [ "$stuck_inprogress_action" = "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a detected STUCK_INPROGRESS_STATUS requires a filing STUCK_INPROGRESS_ACTION, not none (got '${stuck_inprogress_action}')" >&2
  exit 1
fi
if [ "$stuck_inprogress_status" = "query_error" ] && [ "$stuck_inprogress_action" != "unknown" ] && [ "$stuck_inprogress_action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a query_error STUCK_INPROGRESS_STATUS requires STUCK_INPROGRESS_ACTION unknown or query_error, never a measured action (got '${stuck_inprogress_action}')" >&2
  exit 1
fi
# The run-wide status/action pair coherence (the fold on #1375,
# the kb #4238 class port, keyed on the burst arm's own step
# gating the same way the stuck pairs above key on the stuck
# step's): a clean window only reaches the two clean-window
# branches (clean_window when an open tracker was resolved, none
# when no tracker was open), a burst window only reaches the
# filing branches (comment on the existing tracker, issue for a
# new one - there is no third branch, so a burst recorded as none
# is the invisible-filing shape #1335 filed), and a dead list
# query cannot have filed. An unknown action keeps every status -
# the one-sided rule the stuck pairs carry, so a by-hand run that
# binds nothing is never refused.
if [ "$status" = "pass" ] && [ "$action" != "unknown" ] && [ "$action" != "none" ] && [ "$action" != "clean_window" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a pass status requires PATROL_ACTION none, clean_window or unknown (got '${action}')" >&2
  exit 1
fi
if [ "$status" = "burst" ] && [ "$action" = "none" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a burst status requires a filing PATROL_ACTION, not none (got '${action}')" >&2
  exit 1
fi
if [ "$status" = "query_error" ] && [ "$action" != "unknown" ] && [ "$action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: patrol-summary: a query_error status requires PATROL_ACTION unknown or query_error, never a measured action (got '${action}')" >&2
  exit 1
fi
if [ "$status" != "pass" ] && [ "$status" != "burst" ]; then
  exit 1
fi
if [ "$stuck_status" = "query_error" ]; then
  exit 1
fi
if [ "$stuck_action" = "query_error" ]; then
  exit 1
fi
if [ "$unvalidated_status" = "query_error" ]; then
  exit 1
fi
if [ "$unvalidated_action" = "query_error" ]; then
  exit 1
fi
if [ "$event_caller_status" = "query_error" ]; then
  exit 1
fi
if [ "$event_caller_action" = "query_error" ]; then
  exit 1
fi
# The stuck-inprogress legs' dead-query exits (issue #1544's workflow
# half, the same polarity every status/action leg carries): the record
# is already emitted above, so the refusal stays grep-able.
if [ "$stuck_inprogress_status" = "query_error" ]; then
  exit 1
fi
if [ "$stuck_inprogress_action" = "query_error" ]; then
  exit 1
fi
if [ "$action" = "query_error" ]; then
  exit 1
fi

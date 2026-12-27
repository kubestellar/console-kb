# funnel-summary mode - one arm of the startup-failure patrol, split from the
# monolith's `case "$mode"` dispatch by issue #1382 (the #1379 Option A
# follow-up). The body below moved VERBATIM: same queries, same exit
# contracts, same stdout records. The dispatcher
# (scripts/startup_failure_patrol.sh) sources scripts/patrol-modes/patrol_lib.sh
# and then this file; a mode must never be executed standalone without
# that prelude, and must not redeclare what the library already sets.
# The structured outcome record for the funnel job (issue #1287's
# script half, the liveness-summary shape), keyed on FUNNEL_STATUS
# not the stale count alone: the count cannot distinguish a clean
# window from a dead query, and keying on the count is exactly how
# a failed query reads as clean. The record is emitted first (so a
# failure is still grep-able), then the exit status carries it to
# the job conclusion for an if: always() step - the same contract
# patrol-summary holds for the patrol job and liveness-summary for
# the liveness job. "stale" exits 0: a stale help-wanted tracker is
# the mode's detected state (the alarm branch belongs to the
# workflow's issue/comment steps, the same distinction
# patrol-summary draws for burst and liveness-summary for late),
# not a funnel-job failure.
#
# The selection-scope leg (issue #1529, the scope-blind
# all-clear class): the record also carries checked_count, the
# number of help-wanted entries the check step actually queried
# (the check step's own checked_count=<n> output line, exported
# through FUNNEL_CHECKED_COUNT - the exact mechanism the step
# already uses for FUNNEL_ACTION). Since 2026-12-13 the registry
# has held zero help-wanted entries, so the record's
# stale_count:"0" pass was byte-identical to a measured-clean
# window over live trackers AND to a silently-broken selection;
# the scope leg names the difference. Absent means the literal
# "unknown", never "0" (the absent-measurement rule every
# measurement leg carries): the workflow half that exports the
# binding landed with issue #1538, so absent now means only a
# dead check step (which exits before its export) or a by-hand
# run that binds nothing - the same fallback reading
# STUCK_ACTION carries (issue #1335).
# shellcheck shell=bash
# shellcheck disable=SC2154  # now/lookback_hours/REPOSITORY and the helper
# functions come from scripts/patrol-modes/patrol_lib.sh, sourced by the
# dispatcher before this file; a mode body cannot be linted standalone.
require REPOSITORY
require FUNNEL_STATUS
require STALE_COUNT
status="${FUNNEL_STATUS}"
case "$status" in
  pass|stale) level='info' ;;
  query_error) level='error' ;;
  *) level='error'; status='query_error' ;;
esac
# The selection-scope leg (issue #1529, the scope-blind
# all-clear class): the check step's own measurement of what the
# window selected - the count of help-wanted entries it actually
# queried - read from the optional FUNNEL_CHECKED_COUNT the
# workflow's check step exports (the exact mechanism the step
# already uses for FUNNEL_ACTION, proven to reach this if: always()
# step on every exit path). Absent means the literal "unknown",
# never "0": the workflow half that exports the binding landed
# with issue #1538, so a live run records the measured count and
# the absent word reaches the record only through the fallback - a
# check step that died before its export, or a by-hand
# funnel-summary run that binds nothing - so the record can
# never read a clean zero it did not measure.
checked_count="${FUNNEL_CHECKED_COUNT:-unknown}"
# The action leg's vocabulary guard (the fold on #1375, the kb
# #4238 class port): the funnel job's filing steps write
# comment/issue, and `none` is the clean-branch write the workflow
# landed with #1380's workflow half (the check step's stale=false
# branch writes FUNNEL_ACTION=none to GITHUB_ENV, the liveness
# job's own clean-branch write verbatim), so a measured-clean
# window records what the job did on that leg instead of unknown
# by absence. A bound value outside the set is a typo'd binding:
# query_error, level error, exit 1 after the record is emitted.
# Unset stays unknown (the by-hand run that binds nothing), so
# the coherence rule below still accepts pass+unknown rather than
# refusing the honest absent-measurement reading.
action="$(validate_action_leg FUNNEL_ACTION "$FUNNEL_ACTION_VOCABULARY")"
if [ "$action" = "query_error" ]; then
  level='error'
fi
printf 'FUNNEL_SUMMARY: {"level":"%s","status":"%s","stale_count":"%s","checked_count":"%s","action":"%s","repository":"%s"}\n' \
  "$level" "$status" "$(json_escape "$STALE_COUNT")" \
  "$(json_escape "$checked_count")" \
  "$(json_escape "$action")" "$(json_escape "$REPOSITORY")"
summary_table="## Marketplace Contribute Funnel

| Metric | Value |
|--------|-------|
| Status | ${status} |
| Stale trackers | ${STALE_COUNT} |
| Checked trackers | ${checked_count} |
| Action | ${action} |"
write_step_summary "$summary_table"
# The status/action pair coherence (the fold on #1375), keyed on
# the funnel job's own step gating: only a stale window reaches
# the two filing branches (comment on the existing tracker, issue
# for a new one), and the dead query cannot have filed. A pass
# window accepts none (the landed clean-branch write, #1380's
# workflow half) AND unknown (the by-hand run that binds
# nothing) - both honest readings for a measured-clean window.
# An unknown action keeps every status (the one-sided rule).
if [ "$status" = "pass" ] && [ "$action" != "unknown" ] && [ "$action" != "none" ]; then
  echo "startup_failure_patrol.sh: funnel-summary: a pass FUNNEL_STATUS requires FUNNEL_ACTION none or unknown (got '${action}')" >&2
  exit 1
fi
if [ "$status" = "stale" ] && [ "$action" = "none" ]; then
  echo "startup_failure_patrol.sh: funnel-summary: a stale FUNNEL_STATUS requires a filing FUNNEL_ACTION, not none (got '${action}')" >&2
  exit 1
fi
if [ "$status" = "query_error" ] && [ "$action" != "unknown" ] && [ "$action" != "query_error" ]; then
  echo "startup_failure_patrol.sh: funnel-summary: a query_error FUNNEL_STATUS requires FUNNEL_ACTION unknown or query_error, never a measured action (got '${action}')" >&2
  exit 1
fi
if [ "$status" != "pass" ] && [ "$status" != "stale" ]; then
  exit 1
fi
if [ "$action" = "query_error" ]; then
  exit 1
fi

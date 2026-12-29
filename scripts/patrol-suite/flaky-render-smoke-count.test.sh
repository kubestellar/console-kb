# flaky-render-smoke-count section of the startup-failure patrol
# regression suite, added with the mode itself (the masked-flaky
# class: green console-render-smoke runs whose first-attempt test
# failure Playwright's CI retry erases, recorded only in the
# tests_flaky leg of the RENDER_SMOKE_SUMMARY record no alert reads;
# the live instance is the dashboard "nodes-overview" render test's
# 26-run React-error-#311 streak from 2026-12-23 through 2026-12-29,
# every run green, every run tests_flaky 1).
# SOURCED by the harness in scripts/test_startup_failure_patrol.sh:
# it shares the harness's accumulator (record_pass/record_fail), its
# stub helpers (make_stub_gh and friends) and its work_dir cleanup
# trap; it must never be executed standalone. The stub gh records
# argv to gh.argv so the query shape is assertable; the multi-call
# walk stub below serves the run list, the job lookups and the job
# logs from fixed JSON so the streak walk is assertable end to end.
# shellcheck shell=bash
# shellcheck disable=SC2154  # work_dir, SCRIPT, REPO_ROOT, the record_*
# and assert_* helpers and the make_*_stub_gh factories come from
# scripts/test_startup_failure_patrol.sh, which sources this file; a
# part cannot be linted or run standalone.

# make_flaky_walk_stub_gh <dir> <runs_json> <jobs_map> <logs_map>
# A stub gh that serves the three endpoints the walk reads, from
# fixed JSON: the workflow run list (repos/.../actions/workflows/
# console-render-smoke.yml/runs), the per-run jobs lookup
# (repos/.../actions/runs/<id>/jobs) and the per-job log fetch
# (repos/.../actions/jobs/<id>/logs). jobs_map and logs_map are
# files the caller writes, holding '<run_id> <job_id>' and
# '<job_id> <logfile>' lines respectively; every lookup the mode
# makes that is not in the map is the stub's failure (exit 99), so a
# walk that queries an id the fixture never named cannot silently
# pass. The run list serves <runs_json> verbatim (the caller passes
# the --jq projection's OUTPUT, an array of ids, because the walk's
# jq expression must be exercised by the real jq in the mode, not
# re-implemented by the stub).
make_flaky_walk_stub_gh() {
  local dir="$1" runs_json="$2" jobs_map="$3" logs_map="$4"
  mkdir -p "$dir"
  cat > "$dir/gh" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$dir/gh.argv"
if [ "\$1" != "api" ]; then
  echo "unexpected gh invocation: \$*" >&2
  exit 99
fi
url=""
prev=""
for a in "\$@"; do
  case "\$a" in
    repos/*) url="\$a" ;;
  esac
  prev="\$a"
done
case "\$url" in
  repos/kubestellar/console-marketplace/actions/workflows/console-render-smoke.yml/runs*)
    printf '%s' "$runs_json"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/runs/*/jobs)
    run_id="\${url#repos/kubestellar/console-marketplace/actions/runs/}"
    run_id="\${run_id%/jobs}"
    job_id="\$(awk -v r="\$run_id" '\$1 == r { print \$2; exit }' "$jobs_map")"
    if [ -z "\$job_id" ]; then
      echo "stub gh: jobs lookup for unmapped run \$run_id" >&2
      exit 99
    fi
    printf '%s' "\$job_id"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/jobs/*/logs)
    job_id="\${url#repos/kubestellar/console-marketplace/actions/jobs/}"
    job_id="\${job_id%/logs}"
    log_file="\$(awk -v j="\$job_id" '\$1 == j { print \$2; exit }' "$logs_map")"
    if [ -z "\$log_file" ]; then
      echo "stub gh: log fetch for unmapped job \$job_id" >&2
      exit 99
    fi
    cat "\$log_file"
    exit 0 ;;
esac
echo "unexpected gh invocation: \$*" >&2
exit 99
STUB
  chmod +x "$dir/gh"
}

# make_flaky_walk_stub_gh_zero_jobs <dir> <runs_json> <jobs_map> <logs_map> <zero_job_run_id>
# The fr13 shape: identical to make_flaky_walk_stub_gh except ONE run
# (the named zero_job_run_id) whose jobs lookup answers the sentinel
# the mode's projection prints for an EMPTY jobs array (ZERO_JOBS) -
# the cancelled-run / zero-job-failure-run shape the status=completed
# walk meets because it carries no conclusion filter. The run must NOT
# appear in jobs_map: a jobless run has no job to map, and a log fetch
# for it is the stub's failure (the mode must break the streak before
# fetching any log for it).
make_flaky_walk_stub_gh_zero_jobs() {
  local dir="$1" runs_json="$2" jobs_map="$3" logs_map="$4" zero_run="$5"
  mkdir -p "$dir"
  cat > "$dir/gh" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$dir/gh.argv"
if [ "\$1" != "api" ]; then
  echo "unexpected gh invocation: \$*" >&2
  exit 99
fi
url=""
for a in "\$@"; do
  case "\$a" in
    repos/*) url="\$a" ;;
  esac
done
case "\$url" in
  repos/kubestellar/console-marketplace/actions/workflows/console-render-smoke.yml/runs*)
    printf '%s' "$runs_json"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/runs/$zero_run/jobs)
    printf 'ZERO_JOBS'
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/runs/*/jobs)
    run_id="\${url#repos/kubestellar/console-marketplace/actions/runs/}"
    run_id="\${run_id%/jobs}"
    job_id="\$(awk -v r="\$run_id" '\$1 == r { print \$2; exit }' "$jobs_map")"
    if [ -z "\$job_id" ]; then
      echo "stub gh: jobs lookup for unmapped run \$run_id" >&2
      exit 99
    fi
    printf '%s' "\$job_id"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/jobs/*/logs)
    job_id="\${url#repos/kubestellar/console-marketplace/actions/jobs/}"
    job_id="\${job_id%/logs}"
    log_file="\$(awk -v j="\$job_id" '\$1 == j { print \$2; exit }' "$logs_map")"
    if [ -z "\$log_file" ]; then
      echo "stub gh: log fetch for unmapped job \$job_id" >&2
      exit 99
    fi
    cat "\$log_file"
    exit 0 ;;
esac
echo "unexpected gh invocation: \$*" >&2
exit 99
STUB
  chmod +x "$dir/gh"
}

# make_flaky_walk_stub_gh_raw_jobs <dir> <runs_json> <jobs_map> <logs_map> <raw_answer>
# The fr14 shape: identical to make_flaky_walk_stub_gh except the ONE
# run's jobs lookup answers a fixed raw string (not the numeric id the
# maps hold) - 'null' for a response whose jobs array holds an entry
# with no id, so the sentinel discrimination cannot quietly widen into
# a tolerance of any non-numeric projection.
make_flaky_walk_stub_gh_raw_jobs() {
  local dir="$1" runs_json="$2" jobs_map="$3" logs_map="$4" raw="$5"
  mkdir -p "$dir"
  cat > "$dir/gh" <<STUB
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$dir/gh.argv"
if [ "\$1" != "api" ]; then
  echo "unexpected gh invocation: \$*" >&2
  exit 99
fi
url=""
for a in "\$@"; do
  case "\$a" in
    repos/*) url="\$a" ;;
  esac
done
case "\$url" in
  repos/kubestellar/console-marketplace/actions/workflows/console-render-smoke.yml/runs*)
    printf '%s' "$runs_json"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/runs/*/jobs)
    printf '%s' "$raw"
    exit 0 ;;
  repos/kubestellar/console-marketplace/actions/jobs/*/logs)
    job_id="\${url#repos/kubestellar/console-marketplace/actions/jobs/}"
    job_id="\${job_id%/logs}"
    log_file="\$(awk -v j="\$job_id" '\$1 == j { print \$2; exit }' "$logs_map")"
    if [ -z "\$log_file" ]; then
      echo "stub gh: log fetch for unmapped job \$job_id" >&2
      exit 99
    fi
    cat "\$log_file"
    exit 0 ;;
esac
echo "unexpected gh invocation: \$*" >&2
exit 99
STUB
  chmod +x "$dir/gh"
}

# make_flaky_log <file> <flaky_count_or_empty>
# One job log shaped like the real render-smoke job's: the summary
# step's single record line, with tests_flaky set to the count. An
# empty <flaky_count_or_empty> writes a log with NO record line at
# all (the pre-wiring / died-before-the-test-step shape).
make_flaky_log() {
  local file="$1" flaky="$2"
  if [ -z "$flaky" ]; then
    printf '%s\n' "2026-12-05T08:00:00.0000000Z ##[group]Run npm run build" > "$file"
    return 0
  fi
  printf '%s\n' "2026-12-29T08:11:12.7549400Z RENDER_SMOKE_SUMMARY: {\"sample_dashboards\": 6, \"sample_card_presets\": 72, \"sample_themes\": 2, \"sample_total\": 80, \"registry_entries_total\": 80, \"registry_coverage_pct\": 100.0, \"tests_passed\": 79, \"tests_failed\": 0, \"tests_flaky\": ${flaky}, \"tests_skipped\": 0, \"test_status\": \"pass\", \"overall_status\": \"pass\"}" > "$file"
}

# --- fr1. the live instance's shape: a non-zero streak is the detected
# state, not a failure, and the status line says detected ---
fr_dir="$work_dir/fr1"
fr_runs='[52448552310,52443146377,51006837793]'
fr_jobs="$work_dir/fr1.jobs"
fr_logs="$work_dir/fr1.logs"
printf '%s\n' "52448552310 101" "52443146377 102" "51006837793 103" > "$fr_jobs"
make_flaky_log "$work_dir/fr1-log-101" 1
make_flaky_log "$work_dir/fr1-log-102" 1
make_flaky_log "$work_dir/fr1-log-103" 0
printf '%s\n' "101 $work_dir/fr1-log-101" "102 $work_dir/fr1-log-102" "103 $work_dir/fr1-log-103" > "$fr_logs"
make_flaky_walk_stub_gh "$fr_dir" "$fr_runs" "$fr_jobs" "$fr_logs"
fr_output="$(GH="$fr_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr_code=$?
assert_exit_code "flaky non-zero streak is not a failure" 0 "$fr_code"
assert_contains "flaky streak count line" "flaky_streak=2" "$fr_output"
assert_contains "flaky detected status line" "status=detected" "$fr_output"

# --- fr2. the walk's query shape: the run list is bounded server-side
# by the walk size and names the watched workflow; the log fetch uses
# the jobs API, never a re-listing ---
fr_argv="$(cat "$fr_dir/gh.argv")"
assert_contains "flaky argv names the watched workflow" "actions/workflows/console-render-smoke.yml/runs" "$fr_argv"
assert_contains "flaky argv bounds the walk server-side" "per_page=26" "$fr_argv"
assert_contains "flaky argv reads completed runs only" "status=completed" "$fr_argv"

# --- fr3. a clean window: the newest run is not flaky, so the streak
# is zero and the status line says clean ---
fr3_dir="$work_dir/fr3"
fr3_runs='[51006837793,50757119057]'
fr3_jobs="$work_dir/fr3.jobs"
fr3_logs="$work_dir/fr3.logs"
printf '%s\n' "51006837793 201" "50757119057 202" > "$fr3_jobs"
make_flaky_log "$work_dir/fr3-log-201" 0
make_flaky_log "$work_dir/fr3-log-202" 1
printf '%s\n' "201 $work_dir/fr3-log-201" "202 $work_dir/fr3-log-202" > "$fr3_logs"
make_flaky_walk_stub_gh "$fr3_dir" "$fr3_runs" "$fr3_jobs" "$fr3_logs"
fr3_output="$(GH="$fr3_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr3_code=$?
assert_exit_code "flaky clean window exits 0" 0 "$fr3_code"
assert_contains "flaky clean streak is zero" "flaky_streak=0" "$fr3_output"
assert_contains "flaky clean status line" "status=clean" "$fr3_output"

# --- fr4. a run with no record line ends the streak honestly: the
# streak counts only evidenced-flaky runs and exits 0 (absent
# evidence is neither flaky nor clean) ---
fr4_dir="$work_dir/fr4"
fr4_runs='[51282757542,49008969361,49007642387]'
fr4_jobs="$work_dir/fr4.jobs"
fr4_logs="$work_dir/fr4.logs"
printf '%s\n' "51282757542 301" "49008969361 302" "49007642387 303" > "$fr4_jobs"
make_flaky_log "$work_dir/fr4-log-301" 1
make_flaky_log "$work_dir/fr4-log-302" ""
make_flaky_log "$work_dir/fr4-log-303" 1
printf '%s\n' "301 $work_dir/fr4-log-301" "302 $work_dir/fr4-log-302" "303 $work_dir/fr4-log-303" > "$fr4_logs"
make_flaky_walk_stub_gh "$fr4_dir" "$fr4_runs" "$fr4_jobs" "$fr4_logs"
fr4_output="$(GH="$fr4_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr4_code=$?
assert_exit_code "flaky absent-evidence run ends the streak, exits 0" 0 "$fr4_code"
assert_contains "flaky streak stops at the record-less run" "flaky_streak=1" "$fr4_output"
assert_contains "flaky absent-evidence status stays detected" "status=detected" "$fr4_output"

# --- fr5. a dead run-list query is fatal: a dead walk must never read
# as a clean streak (the exit-1 contract every query mode carries) ---
fr5_dir="$work_dir/fr5"
make_stub_gh "$fr5_dir" "gh: Resource not accessible by integration (HTTP 403)" 1
fr5_output="$(GH="$fr5_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr5_code=$?
assert_exit_code "flaky dead run-list query exits 1" 1 "$fr5_code"
assert_contains "flaky dead query names the mode" "flaky-render-smoke-count: gh api failed" "$fr5_output"

# --- fr6. a non-numeric FLAKY_RUNS_TO_READ is refused: a walk whose
# bound does not parse must not read as a clean streak (the
# malformed-STUCK_THRESHOLD_HOURS refusal shape) ---
fr6_dir="$work_dir/fr6"
make_stub_gh "$fr6_dir" "[]" 0
fr6_output="$(GH="$fr6_dir/gh" FLAKY_RUNS_TO_READ="six" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr6_code=$?
assert_exit_code "flaky malformed walk bound exits 1" 1 "$fr6_code"
assert_contains "flaky malformed bound names the env var" "FLAKY_RUNS_TO_READ must be a positive integer (got 'six')" "$fr6_output"

# --- fr7. a zero FLAKY_RUNS_TO_READ is refused the same way: a walk
# of zero runs would report a clean streak it never measured ---
fr7_output="$(GH="$fr6_dir/gh" FLAKY_RUNS_TO_READ="0" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr7_code=$?
assert_exit_code "flaky zero walk bound exits 1" 1 "$fr7_code"
assert_contains "flaky zero bound names the env var" "FLAKY_RUNS_TO_READ must be a positive integer (got '0')" "$fr7_output"

# --- fr8. an unparsable run list is fatal: a stub-drifted or corrupt
# response must not read as an empty (clean) walk ---
fr8_dir="$work_dir/fr8"
make_stub_gh "$fr8_dir" "not json at all" 0
fr8_output="$(GH="$fr8_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr8_code=$?
assert_exit_code "flaky unparsable run list exits 1" 1 "$fr8_code"
assert_contains "flaky unparsable list names the mode" "flaky-render-smoke-count: unparsable run list" "$fr8_output"

# --- fr9. an unparsable tests_flaky leg is fatal: a corrupt record
# line must not read the run as either flaky or clean ---
fr9_dir="$work_dir/fr9"
fr9_runs='[51282757542]'
fr9_jobs="$work_dir/fr9.jobs"
fr9_logs="$work_dir/fr9.logs"
printf '%s\n' "51282757542 401" > "$fr9_jobs"
printf '%s\n' "2026-12-29T08:11:12.7549400Z RENDER_SMOKE_SUMMARY: {\"tests_flaky\": \"many\"}" > "$work_dir/fr9-log-401"
printf '%s\n' "401 $work_dir/fr9-log-401" > "$fr9_logs"
make_flaky_walk_stub_gh "$fr9_dir" "$fr9_runs" "$fr9_jobs" "$fr9_logs"
fr9_output="$(GH="$fr9_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr9_code=$?
assert_exit_code "flaky unparsable flaky leg exits 1" 1 "$fr9_code"
assert_contains "flaky unparsable leg names the run" "unparsable tests_flaky leg for repo=kubestellar/console-marketplace run=51282757542" "$fr9_output"

# --- fr10. missing REPOSITORY exits 1 with the required-env-var
# message (the every-mode contract) ---
fr10_output="$(GH="$fr6_dir/gh" "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr10_code=$?
assert_exit_code "flaky missing REPOSITORY exits 1" 1 "$fr10_code"
assert_contains "flaky missing env var message" "missing required env var REPOSITORY" "$fr10_output"

# --- fr11. the walk bound overrides: FLAKY_RUNS_TO_READ bounds the
# server-side page, so a smaller walk reads a smaller window ---
fr11_dir="$work_dir/fr11"
fr11_runs='[52448552310,52443146377]'
fr11_jobs="$work_dir/fr11.jobs"
fr11_logs="$work_dir/fr11.logs"
printf '%s\n' "52448552310 501" "52443146377 502" > "$fr11_jobs"
make_flaky_log "$work_dir/fr11-log-501" 1
make_flaky_log "$work_dir/fr11-log-502" 1
printf '%s\n' "501 $work_dir/fr11-log-501" "502 $work_dir/fr11-log-502" > "$fr11_logs"
make_flaky_walk_stub_gh "$fr11_dir" "$fr11_runs" "$fr11_jobs" "$fr11_logs"
fr11_output="$(GH="$fr11_dir/gh" FLAKY_RUNS_TO_READ=2 REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr11_code=$?
assert_exit_code "flaky overridden walk bound exits 0" 0 "$fr11_code"
assert_contains "flaky overridden bound reads the full window" "flaky_streak=2" "$fr11_output"
fr11_argv="$(cat "$fr11_dir/gh.argv")"
assert_contains "flaky overridden bound reaches the query" "per_page=2" "$fr11_argv"

# --- fr12. stdout alone is exactly the two contract lines; gh's
# stderr cannot enter either line (the multi-line trap the
# stuck-queued s2 and stuck-inprogress si2 cases record) ---
# Reuse the fr3 fixtures (a clean newest run) through the fr12 stub.
fr12_dir2="$work_dir/fr12"
make_flaky_walk_stub_gh "$fr12_dir2" '[51006837793]' "$fr3_jobs" "$fr3_logs"
fr12_raw="$(GH="$fr12_dir2/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>/dev/null)"
fr12_line_count="$(printf '%s' "$fr12_raw" | grep -c . || true)"
if [ "$fr12_line_count" -eq 2 ]; then
  record_pass "flaky two-line stdout contract"
else
  record_fail "flaky two-line stdout contract" "expected exactly two stdout lines (flaky_streak + status), got $fr12_line_count: $fr12_raw"
fi

# --- fr13. a completed run with ZERO jobs ends the streak, exits 0,
# never the unparsable-job-id exit 1: status=completed carries no
# conclusion filter, so the walk meets cancelled PR-leg runs (the
# concurrency group's cancel-in-progress) and zero-job failure runs
# (the merged-without-validation class) whose jobs array is EMPTY - a
# bare .jobs[0].id projects jq's null, gh exits 0, and the numeric
# guard would kill the class's only detector during PR-heavy windows
# (the review finding on the fr1-fr12 landing: a cancelled run whose
# job never started read as an unparsable record leg) ---
fr13_dir="$work_dir/fr13"
fr13_runs='[52448552310,52075029671,51006837793]'
fr13_jobs="$work_dir/fr13.jobs"
fr13_logs="$work_dir/fr13.logs"
printf '%s\n' "52448552310 601" "51006837793 603" > "$fr13_jobs"
make_flaky_log "$work_dir/fr13-log-601" 1
make_flaky_log "$work_dir/fr13-log-603" 1
printf '%s\n' "601 $work_dir/fr13-log-601" "603 $work_dir/fr13-log-603" > "$fr13_logs"
make_flaky_walk_stub_gh_zero_jobs "$fr13_dir" "$fr13_runs" "$fr13_jobs" "$fr13_logs" "52075029671"
fr13_output="$(GH="$fr13_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr13_code=$?
assert_exit_code "flaky zero-job run ends the streak, exits 0" 0 "$fr13_code"
assert_contains "flaky zero-job streak stops before the jobless run" "flaky_streak=1" "$fr13_output"
assert_contains "flaky zero-job status stays detected" "status=detected" "$fr13_output"

# --- fr13b. the zero-job break is the absent-evidence rule, not an
# exclusion: a jobless NEWEST run makes the streak zero and the window
# clean (a jobless run is not evidence of a flaky run) ---
fr13b_dir="$work_dir/fr13b"
fr13b_runs='[52075029671,52448552310]'
fr13b_jobs="$work_dir/fr13b.jobs"
fr13b_logs="$work_dir/fr13b.logs"
printf '%s\n' "52448552310 611" > "$fr13b_jobs"
make_flaky_log "$work_dir/fr13b-log-611" 1
printf '%s\n' "611 $work_dir/fr13b-log-611" > "$fr13b_logs"
make_flaky_walk_stub_gh_zero_jobs "$fr13b_dir" "$fr13b_runs" "$fr13b_jobs" "$fr13b_logs" "52075029671"
fr13b_output="$(GH="$fr13b_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr13b_code=$?
assert_exit_code "flaky jobless newest run exits 0" 0 "$fr13b_code"
assert_contains "flaky jobless newest run reads a clean streak" "flaky_streak=0" "$fr13b_output"
assert_contains "flaky jobless newest run status is clean" "status=clean" "$fr13b_output"

# --- fr14. a jobs array holding a NON-numeric id (jq's null for a
# response whose first job carries no id) is STILL the fatal
# unparsable leg: the zero-job sentinel must not widen into a general
# tolerance of garbage ---
fr14_dir="$work_dir/fr14"
fr14_runs='[52448552310]'
fr14_jobs="$work_dir/fr14.jobs"
fr14_logs="$work_dir/fr14.logs"
printf '%s\n' "52448552310 621" > "$fr14_jobs"
printf '%s\n' "2026-12-29T08:11:12.7549400Z RENDER_SMOKE_SUMMARY: {\"tests_flaky\": 1}" > "$work_dir/fr14-log-621"
printf '%s\n' "621 $work_dir/fr14-log-621" > "$fr14_logs"
make_flaky_walk_stub_gh_raw_jobs "$fr14_dir" "$fr14_runs" "$fr14_jobs" "$fr14_logs" "null"
fr14_output="$(GH="$fr14_dir/gh" REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr14_code=$?
assert_exit_code "flaky non-numeric job id still exits 1" 1 "$fr14_code"
assert_contains "flaky non-numeric job id names the run" "unparsable job id for repo=kubestellar/console-marketplace run=52448552310" "$fr14_output"

# --- fr15. FLAKY_RUNS_TO_READ above 100 is refused: the Actions runs
# endpoint clamps per_page at 100 (verified live: per_page=150 returns
# exactly 100 runs), so a larger bound would silently walk only the
# newest 100 while claiming more - the under-walk the review finding
# records; the default 26 never hits the clamp, and the ceiling itself
# (100) is accepted ---
fr15_dir="$work_dir/fr15"
make_stub_gh "$fr15_dir" "[]" 0
fr15_output="$(GH="$fr15_dir/gh" FLAKY_RUNS_TO_READ=150 REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr15_code=$?
assert_exit_code "flaky over-ceiling walk bound exits 1" 1 "$fr15_code"
assert_contains "flaky over-ceiling bound names the clamp" "FLAKY_RUNS_TO_READ must be at most 100 (got '150')" "$fr15_output"
fr15_argv="$(cat "$fr15_dir/gh.argv" 2>/dev/null || true)"
if [ -z "$fr15_argv" ]; then
  record_pass "flaky over-ceiling bound refuses before any query"
else
  record_fail "flaky over-ceiling bound refuses before any query" "the walk queried gh before refusing: $fr15_argv"
fi

# --- fr15b. the ceiling value itself walks: per_page=100 is exactly
# what the endpoint serves, so the bound is accepted, reaches the
# query and reads the window (one evidenced-flaky run) ---
fr15b_dir="$work_dir/fr15b"
make_flaky_walk_stub_gh "$fr15b_dir" '[52448552310]' "$fr13_jobs" "$fr13_logs"
fr15b_output="$(GH="$fr15b_dir/gh" FLAKY_RUNS_TO_READ=100 REPOSITORY="kubestellar/console-marketplace" \
  "$SCRIPT" flaky-render-smoke-count 2>&1)"
fr15b_code=$?
assert_exit_code "flaky ceiling walk bound exits 0" 0 "$fr15b_code"
assert_contains "flaky ceiling bound walks the window" "flaky_streak=1" "$fr15b_output"
fr15b_argv="$(cat "$fr15b_dir/gh.argv")"
assert_contains "flaky ceiling bound reaches the query" "per_page=100" "$fr15b_argv"

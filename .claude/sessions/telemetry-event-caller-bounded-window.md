# Session note: telemetry/event-caller-bounded-window (console-kb)

Date: 2026-12-17 (evening UTC). Rotation: console-kb was this lane's
least-recently-covered repo (last telemetry merges were PR #4304 Dec
17 03:06 UTC and the spec-12 runbook PR 8af+ merged Dec 17 08:27 UTC;
docs got telemetry PR #8053 Dec 17, mcp #1705 Dec 17, marketplace
#1427/#1430/#1431 Dec 17, console #26048 Dec 17, tap #1095 Dec 17).
Clone: /tmp/console-kb (existing, refreshed).

## The finding (defect in the just-merged #4311 mode)

The prior telemetry session's live verification of the merged
`event-caller-failure-count` mode found the defect and reported it on
the dedupe tracker #4296 at 21:24 UTC (the relay folded the filing
there instead of a standalone issue). This session verified it live
again and shipped the fix:

- `buildEventCallerFailureUrl` queried `created=<since>..*`
  (open-ended upper bound) and the mode's case arm made exactly ONE
  `fetchActions` call. Verified live: on the founding Aug 24-29
  window (`NOW=2026-08-29T12:00:00Z`, `EVENT_CALLER_WINDOW_HOURS=120`)
  the OLD form prints `run_count=0, status=clean` while the window
  actually holds 94 startup_failure runs, 91 of them watched names
  (Label Helper 41, Feedback Wanted 36, Add Help Wanted 14, Stale
  Issues 3). An open-ended page serves the repository's NEWEST
  matching runs; the repository holds 735 startup_failure runs after
  2026-08-27, so page 1 of a historical query is always December's
  runs, never the window's.
- With `per_page=100` and no walk, a live window holding 100+
  startup_failure runs serves only the newest 100: the Dec 4 burst
  day window (203 runs) needs 3 pages; the console twin (PR #26048)
  measured the same class live (June window counted 0 open-ended vs
  225 after the fix).
- The console PR's diff was the reference implementation; the kb
  port had landed the spec text as written, including the open-ended
  form.

## The fix (branch telemetry/event-caller-bounded-window)

- `scripts/lib/startup-failure-patrol.mjs`:
  `buildEventCallerFailureUrl(repository, sinceIso, page=1, untilIso=null)`
  gains the page parameter and the upper bound (open-ended stays the
  default for no-clock callers only); `EVENT_CALLER_FAILURE_COUNT_JQ`
  (the single-call array-length projection) is REPLACED by
  `buildEventCallerPageJq(names)` - the RUNS_JQ marker-plus-select
  shape: `# page_runs <n>` raw-count marker (BEFORE the name filter,
  the early-stop truncation guard) plus one id line per watched-name
  run, deliberately NO window_total marker (the response's
  server-computed total is repository-wide across ALL names).
  `EVENT_CALLER_MAX_PAGES` (10, = MAX_PAGES) added as its own
  constant.
- `scripts/startup-failure-patrol.mjs`: the mode's case arm becomes
  a page walk - untilIso = the walk's own NOW floored to the second,
  pages keyed on `pageRunCount` (RAW count), stop on the first
  partial page, unparsable id line fails loudly with the page named,
  cap-exhausted walk is FATAL (refuses to report a partial count),
  dead query exits 1 with the bounded window in the diagnostic.
- `.github/exec-sites.txt`: the notify line renumbered 758 -> 760
  (the walk shifted fetchActions's line; validator refs unchanged).
- Docs: slo.md's seventh-blind-spot entry, the runbook's
  detection-and-response.md event-caller section (including the
  by-hand gh api command, now BOTH-bounded), and prevention-specs.md
  spec 18's EVENT_CALLER_WINDOW_HOURS note all now describe the
  bounded walk.

## Tests (red-first verified)

- `startup-failure-patrol.test.mjs`: the stubbed-gh suite's stub now
  serves two fixed pages and records each call's URL + jq on one
  line; tests rewritten for the walk (partial page, full page walks
  page 2, mixed-page raw-count keying, both window bounds, page-cap
  refusal) - 12 arms fail on pristine master, all pass with the fix.
- `startup-failure-patrol-main.test.mjs`: the in-process seam arms
  rewritten for the marker/id-line output; added the page-cap-exhausted
  and unparsable-id arms; two existing arms (dead query, missing
  REPOSITORY) now throw the exit sentinel because the mocked
  process.exit returns undefined and the walk would crash on the
  unassigned pageOutput otherwise.
- Lib helper arms: bounded URL with page param, open-ended default
  kept for no-clock callers, buildEventCallerPageJq membership and
  marker shape, EVENT_CALLER_MAX_PAGES.

## Gates

Full battery 249 files / 3660 tests green (+1 expected fail, the
suite's own); coverage 95.23 S / 90.6 B / 94.43 F / 96.09 L
(thresholds 92/87/90/93), edited files: CLI 96.26 S / 91.85 B /
100 F / 96.29 L, lib 99.28 S / 92.8 B / 100 F / 100 L; jscpd 5
clones at baseline 5 (the pre-existing lib clone vs
mission-freshness-audit.mjs unchanged); exec-sites ledger 14/14
after the renumber; doc-cited-paths, watch-table drift, patrol
doc-drift, sleep ratchet, mode-registry, coverage floors all green.

## Live verification

- Founding window (Aug 24-29, 120h): OLD form run_count=0 clean;
  corrected form run_count=91 detected (94 total, 91 watched).
- Dec 4 burst day window (24h, 203 runs): the walk made exactly 3 gh
  calls (pages 1-3, page 3 partial with 3 runs), run_count=0 clean
  (none of the 203 were watched names - the burst was PR Verifier /
  Copilot PR Automation / AI Fix / Greetings, all pull_request_target
  class, the burst window's own detector's).
- Current window: run_count=0 clean.

## Follow-ups

- The folded finding on #4296 stands corrected by this PR: the
  by-hand re-read now counts the window it names.
- No workflow files touched; the patrol step's wiring is unchanged
  (it reads the mode's two output lines, which keep their shape).

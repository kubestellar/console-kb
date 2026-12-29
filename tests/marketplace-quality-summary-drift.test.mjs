import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

// Guards the marketplace-quality summary record contract (issue #1425, the
// SLO 28 row): `scripts/validate_marketplace_lib/results.py`'s
// `Results.summary_line()` has emitted the bounded
// `MARKETPLACE_QUALITY_SUMMARY: {...}` line on every
// `validate_marketplace.py` run since PR #612 (2026-09-08, closing issue
// #611) - this repository's FIRST summary record, the pattern every
// sibling record cites - and the record is the only one that reports
// whether the validator ITSELF completed (its exit_code/pass_count/mode
// legs) rather than what the run found. Until this suite and its rows
// landed, NO documentation surface named the record as its own row: no
// runbook, no SLO row, no README Operational Runbooks row, no drift pin
// (verified at filing: grep -rn MARKETPLACE_QUALITY_SUMMARY over
// runbooks/ README.md returns only pattern citations in other records'
// runbooks), while every sibling record (SLOs 7, 8, 9, 15, 16, 17, 24,
// 25, 27) was indexed on at least the SLO table and the README table
// with a drift suite holding it there. The #1376 filing's own peer table
// listed this record first ("pre-#1110") without noticing it had no
// docs, and #1419's status note said "this repo's second summary record
// after MARKETPLACE_QUALITY_SUMMARY" without asking where the first
// one's row was.
//
// The record's reach splits by path, and the pins below follow that
// split: both `marketplace-quality.yml` jobs invoke the CLI WITHOUT
// --json, so the record lands on stdout in their step logs (verified on
// run 49930965864, both jobs); the nightly `marketplace-auto-qa.yml`
// path invokes the CLI WITH `--json ... 2>/tmp/scan-log.txt`, and since
// PR #595 the --json mode prints the record to STDERR - which that
// redirect sends into a file the workflow never echoes, uploads or
// names (verified zero record matches on run 49990474998 while the same
// job's AUTO_QA_SUMMARY line is present). The workflow-side fix is
// parked for a workflows-permission lane (the runbook's nightly-path
// section carries the exact replacement), so these pins hold the
// PR-gated wiring (the two non-json invocations) and pin the nightly
// hole's DOCUMENTED state: the runbook must keep saying the nightly
// path discards the record while the redirect is present, and must stop
// saying it the moment a lane removes the redirect.
//
// These pins hold the script half, the docs and the workflow wiring
// state together in BOTH directions (the card-test-coverage /
// lint-summary / scan-summary shape): the PR-gated jobs must keep
// invoking the CLI (a step that stops calling it kills the record while
// every doc surface still claims it fires), and no doc surface may
// claim the record is unwired while the invocations are present - the
// mirror of the pre-landing shape.
const results = readFileSync(new URL('../scripts/validate_marketplace_lib/results.py', import.meta.url), 'utf8');
const cli = readFileSync(new URL('../scripts/validate_marketplace.py', import.meta.url), 'utf8');
const cliLib = readFileSync(new URL('../scripts/validate_marketplace_lib/cli.py', import.meta.url), 'utf8');
const runbook = readFileSync(new URL('../runbooks/marketplace-quality-ci-summary-gap.md', import.meta.url), 'utf8');
const slo = readFileSync(new URL('../runbooks/SLO.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const qualityWorkflow = readFileSync(new URL('../.github/workflows/marketplace-quality.yml', import.meta.url), 'utf8');
const autoQaWorkflow = readFileSync(new URL('../.github/workflows/marketplace-auto-qa.yml', import.meta.url), 'utf8');
const testsCore = readFileSync(new URL('../tests/test_validate_marketplace_core.py', import.meta.url), 'utf8');
const testsMain = readFileSync(new URL('../tests/test_validate_marketplace_main.py', import.meta.url), 'utf8');

// An executed (non-comment) region of a workflow: a comment mentioning
// the script does not wire it (the family's standard keying, from the
// scan-summary and card-test-coverage suites), and neither does the
// auto-qa workflow's issue-body prose ("Run locally:
// `python3 scripts/validate_marketplace.py ...`" is a double-quoted
// string inside a JS block, not a shell invocation). Both validators'
// invocations are multi-line YAML run blocks (`python3 scripts/
// validate_marketplace.py \` with the mode and redirect flags on
// continuation lines), so every invocation arm below reads the
// workflow's executed lines JOINED as one text, never a single line.
function executedText(workflowText) {
  return workflowText
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .join('\n');
}

// The two PR-gated jobs' invocation blocks, split by job name so each
// arm can name the job whose invocation it pins (a workflow that drops
// one job fails the matching arm with the job's name, not a bare
// count).
function jobBlock(workflowText, jobName) {
  const start = workflowText.indexOf(`  ${jobName}:`);
  if (start < 0) return '';
  // The next top-level two-space job key ends the block (jobs are
  // indented exactly two spaces in this repo's workflows).
  const rest = workflowText.slice(start + jobName.length + 3);
  const next = rest.search(/^  [a-z][a-z0-9_-]*:$/m);
  return next < 0 ? rest : rest.slice(0, next);
}

const staticJob = executedText(jobBlock(qualityWorkflow, 'static-validation'));
const crossRepoJob = executedText(jobBlock(qualityWorkflow, 'card-quality-gate'));
const nightlyScanStep = executedText(jobBlock(autoQaWorkflow, 'nightly-scan'));
// The nightly scan's --json invocation (stderr leg discarded by the
// redirect): the nightly-path arms below key on this exact shape.
const nightlyJsonInvocation =
  nightlyScanStep.includes('validate_marketplace.py') && nightlyScanStep.includes('--json');

// ── The script half stays shipped and shaped ──

test('the record builder keeps its prefix constant and single f-string shape', () => {
  // results.py routes the prefix through its SUMMARY_PREFIX constant and
  // summary_line() builds the line from _counts() plus mode; pin both
  // halves so a reshaped record cannot satisfy a loosened match (the
  // card-test-coverage suite's byte-pinning convention).
  assert.match(results, /SUMMARY_PREFIX = "MARKETPLACE_QUALITY_SUMMARY:"/);
  assert.match(
    results,
    /summary = \{"mode": mode, \*\*self\._counts\(\)\}/,
  );
  assert.match(results, /return f"\{SUMMARY_PREFIX\} \{json\.dumps\(summary, sort_keys=True\)\}"/);
});

test('the record stays bounded: only fixed counts and enums in _counts', () => {
  // _counts() must keep building from fixed keys only - no free-text
  // messages, no per-finding data - so the line stays constant-size
  // regardless of registry size (the bounding contract every sibling
  // record documents). If _counts() grows a message key, this breaks.
  assert.match(
    results,
    /"error_count": len\(self\.errors\),\s*\n\s*"warning_count": len\(self\.warnings\),\s*\n\s*"info_count": len\(self\.info\),\s*\n\s*"pass_count": len\(self\.passes\),\s*\n\s*"total_duration_seconds": round\(self\.total_duration, 3\),\s*\n\s*"exit_code": self\.exit_code,/,
  );
});

test('print_summary keeps no private record copy (the #1132 single-record ruling)', () => {
  // print_summary() is the free-text human view only; the single
  // MARKETPLACE_QUALITY_SUMMARY line is printed once per run by the CLI
  // via summary_line(). The #1132 class: a mode-less second copy under
  // the CLI's line made every non-json run emit two records.
  assert.match(results, /# NOTE: no machine-readable record here\./);
});

test('the CLI shim still forwards to the lib that builds the record', () => {
  // The shim re-exports the lib modules and main() forwards through
  // validate_marketplace_lib.cli; if the CLI stopped calling
  // summary_line() in its output stage, the record died while every doc
  // surface (this suite's other arms) still claims it fires.
  assert.match(cliLib, /results\.summary_line\(args\.mode\)/);
  assert.match(cliLib, /results\.summary_line\(args\.mode\), file=sys\.stderr\)/);
});

test('both output modes carry the record exactly once', () => {
  // Human mode: stdout after print_summary. --json mode: stderr so
  // stdout stays clean JSON. The two arms below pin the split the
  // nightly-path hole lives on: the --json branch is the one
  // marketplace-auto-qa.yml exercises.
  assert.match(
    cliLib,
    /results\.print_summary\(\)\s*\n\s*print\(results\.summary_line\(args\.mode\)\)/,
  );
  assert.match(
    cliLib,
    /print\(results\.summary_line\(args\.mode\), file=sys\.stderr\)/,
  );
});

// ── The unit-test suites exist and cover the record's polarity arms ──

test('the unit-test suites exist and assert the record shape and both modes', () => {
  assert.ok(existsSync(new URL('../tests/test_validate_marketplace_core.py', import.meta.url)));
  assert.ok(existsSync(new URL('../tests/test_validate_marketplace_main.py', import.meta.url)));
  assert.match(testsCore, /test_summary_line_emits_grep_friendly_json_record_with_mode/);
  assert.match(testsCore, /test_print_summary_emits_no_json_record/);
  assert.match(testsMain, /class TestSingleSummaryRecordPerRun:/);
  assert.match(testsMain, /test_static_mode_stdout_has_exactly_one_record_with_mode/);
  assert.match(testsMain, /test_json_mode_record_goes_to_stderr_only/);
});

// ── The runbook documents the record and its keys ──

test('the runbook documents the record and names its keys', () => {
  assert.match(runbook, /MARKETPLACE_QUALITY_SUMMARY: \{\.\.\.\}/);
  for (const key of ['mode', 'error_count', 'warning_count', 'info_count', 'pass_count', 'total_duration_seconds', 'exit_code']) {
    assert.ok(runbook.includes(`\`${key}\``), `runbook must document the ${key} key`);
  }
  assert.match(runbook, /## What the record contains/);
});

test('the runbook documents the per-path landing table and the nightly-path section', () => {
  // The load-bearing why of this row: the record's reach splits by
  // path, and the nightly path's stderr leg is part of the row's own
  // contract. The section header carries the wiring state: "parked
  // workflow half" while no echo lands, "landed workflow half" once
  // the workflow echoes the scan log (issue #1496) - one of the two
  // must always be present, so a header rewrite cannot orphan the
  // nightly-path section this row points readers at.
  assert.match(runbook, /## Where the record lands, per path/);
  assert.match(runbook, /scan-log\.txt/);
  const headerStates = [
    /## The nightly path: the stderr leg \(parked workflow half\)/,
    /## The nightly path: the stderr leg \(landed workflow half\)/,
  ];
  assert.ok(
    headerStates.some((re) => re.test(runbook)),
    'the runbook must carry the nightly-path section header in one of its two wiring states (parked or landed); a header rewrite must flip the nightly-path keying arm in the same change',
  );
});

test('the runbook carries the grep command and the by-hand re-run', () => {
  // The two commands a triager needs: read a past run's verdict by
  // grep, and re-derive it from any checkout between runs.
  assert.match(runbook, /grep 'MARKETPLACE_QUALITY_SUMMARY:'/);
  assert.match(runbook, /validate_marketplace\.py --mode static/);
});

// ── SLO 28 and the README index row ──

test('SLO 28 tracks the marketplace-quality record and states its met status', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 28 |'));
  assert.ok(
    row,
    'runbooks/SLO.md has no row 28 for the MARKETPLACE_QUALITY_SUMMARY record: every sibling record carries its row (fuzz 7, validate-json 8, unit tests 9, render-smoke 15, auto-qa 16, registry-drift 17, lint 24, scan 25, card-test-coverage 27); add the row in the same change that indexes this record (issue #1425)',
  );
  assert.match(row, /marketplace-quality-ci-summary-gap\.md/, 'SLO 28 must link the runbook');
  assert.match(row, /MARKETPLACE_QUALITY_SUMMARY/, 'SLO 28 must name the record in its detection-mechanism column');
  assert.match(row, /met since 2026-09-08/, 'SLO 28 must state its landed date (PR #612): the row is a wiring-state claim and the date is the falsifiable half of it');
});

test('README links the marketplace-quality runbook with the record', () => {
  // The lookup is scoped to table rows: the Repository Structure tree
  // also names the runbook (its membership is pinned by
  // readme-inventory-counts-drift), and a bare .find() on any line
  // containing the name would hit the tree line first (issue #1394).
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('|') && line.includes('marketplace-quality-ci-summary-gap.md'));
  assert.ok(row, 'the README Operational Runbooks row for the marketplace-quality record must stay findable');
  assert.match(row, /MARKETPLACE_QUALITY_SUMMARY/, 'the README row must name the record');
});

// ── The wiring state stays honest in both directions (PR-gated path) ──

test('both marketplace-quality jobs keep invoking the validator without --json', () => {
  // The record needs the CLI call to keep existing, and on the
  // PR-gated path it needs the invocation WITHOUT --json: a job that
  // adds --json moves the record to stderr (still visible in the step
  // log, but no longer on stdout where this row's SLO column points),
  // and a job that stops calling the validator kills the record while
  // every doc surface still claims it fires. The two jobs run
  // --mode static and --mode pr respectively (the card-quality-gate job
  // adopted the two network arms, issue #1510); each job's invocation
  // block is pinned by name.
  assert.ok(
    staticJob.includes('validate_marketplace.py'),
    'marketplace-quality.yml\'s static-validation job no longer invokes validate_marketplace.py: the MARKETPLACE_QUALITY_SUMMARY record stopped being emitted on the static job. Restore the invocation or flip the runbook/SLO 28/README rows back in the same change',
  );
  assert.ok(
    staticJob.includes('--mode') && staticJob.includes('static'),
    'the static-validation job must keep its --mode static invocation of validate_marketplace.py',
  );
  assert.ok(
    crossRepoJob.includes('validate_marketplace.py'),
    'marketplace-quality.yml\'s card-quality-gate job no longer invokes validate_marketplace.py: the MARKETPLACE_QUALITY_SUMMARY record stopped being emitted on the cross-repo job. Restore the invocation or flip the runbook/SLO 28/README rows back in the same change',
  );
  assert.ok(
    crossRepoJob.includes('--mode') && crossRepoJob.includes('pr'),
    'the card-quality-gate job must keep its --mode pr invocation of validate_marketplace.py (issue #1510 moved the downloadUrl and installability arms into the PR gate)',
  );
  assert.ok(
    !staticJob.includes('--json') && !crossRepoJob.includes('--json'),
    'a marketplace-quality.yml invocation gained --json: the record would move from the step log stdout to stderr there; flip the runbook\'s per-path table, SLO 28\'s detection column and this pin together',
  );
});

// ── The nightly-path hole stays honestly documented (both directions) ──

test('the nightly --json invocation keeps discarding the record, and the runbook keeps saying so', () => {
  // While the redirect is present WITHOUT an echo of the log file, the
  // nightly path discards the stderr leg: the runbook's Current Status
  // and nightly-path section must keep documenting that state (a docs
  // sweep cannot silently claim the nightly path is greppable), and the
  // runbook must carry the exact replacement a workflows-permission
  // lane applies. The workflow half landed 2026-12-23 (issue #1496) as
  // the runbook's chosen shape - keep the --json invocation (stdout
  // stays clean JSON for auto_qa_report.py) and echo the discarded log
  // after the report call - so the arm now has THREE states keyed on
  // the executed nightly-scan lines: no --json, --json without the
  // echo (the hole), --json with the echo (landed).
  const nightlyEchoesLog = nightlyScanStep.includes('cat /tmp/scan-log.txt');
  if (!nightlyJsonInvocation || nightlyEchoesLog) {
    // The stderr leg reaches the step log: either the --json invocation
    // is gone entirely, or the workflow echoes the log file it lands in
    // (issue #1496's landing). Either way the runbook must have flipped
    // with it - no surface may still claim the nightly path discards
    // the record.
    assert.doesNotMatch(
      runbook,
      /discarded by `marketplace-auto-qa\.yml`/,
      'the nightly stderr leg reaches the step log (the --json invocation is gone, or the workflow echoes /tmp/scan-log.txt per issue #1496) but the runbook still says the record is discarded there: flip the runbook\'s Current Status and nightly-path section in the same change that landed the workflow half',
    );
    return;
  }
  assert.match(
    runbook,
    /discarded by `marketplace-auto-qa\.yml`/,
    'the nightly --json invocation still redirects the record\'s stderr leg into a file the workflow never surfaces, but the runbook no longer documents the hole: restore the Current Status nightly-path paragraph (issue #1425)',
  );
  assert.match(
    runbook,
    /2>\/tmp\/scan-log\.txt/,
    'the runbook\'s nightly-path section must name the redirect (2>/tmp/scan-log.txt) it documents',
  );
});

// ── The auto-qa runbook's record enumeration names this record ──

test('the auto-qa runbook\'s record enumeration indexes this record', () => {
  // The "same CI-observability contract every other workflow in this
  // repo already has" enumeration in runbooks/auto-qa-pipeline-failure.md
  // cited MARKETPLACE_QUALITY_SUMMARY as the family's pattern without
  // noting it was the family's unindexed member (issue #1425's
  // prose-gap half, the #1419 shape): the citation must now carry the
  // SLO 28 index annotation.
  const autoQaRunbook = readFileSync(new URL('../runbooks/auto-qa-pipeline-failure.md', import.meta.url), 'utf8');
  assert.match(
    autoQaRunbook,
    /MARKETPLACE_QUALITY_SUMMARY:` \(the family's first\s*\nrecord, PR\s*\n\[#612\]/,
    'runbooks/auto-qa-pipeline-failure.md\'s "every other workflow" record enumeration cites MARKETPLACE_QUALITY_SUMMARY without its SLO 28 index annotation; keep the annotation (issue #1425) so the completeness claim stays honest',
  );
});

// ── The runbook's unit-test count is derived from the files (the #1410
// incident class, the card-test-coverage suite's count arm) ──
//
// The record's tests live in TWO files (tests/test_validate_marketplace_core.py
// with the Results tests, and tests/test_validate_marketplace_main.py with
// the CLI-level both-modes arms), both carrying tests in unittest-style
// classes, so the count is the class-indented defs of both - the same
// count pytest collects.
const validatorTestCount =
  (testsCore.match(/^ {4}def test/gm) ?? []).length +
  (testsMain.match(/^ {4}def test/gm) ?? []).length;
const verificationSection = runbook
  .split('## Verification', 2)[1]
  ?.split('\n## ', 1)[0] ?? '';

test('the runbook states the unit-test count the test files actually carry', () => {
  // A count claim exists in the Verification section; pin its form so
  // the section cannot drift into prose with no number at all. The
  // number is derived from both files at test time, so adding a test
  // without touching the runbook reddens the next run, and so does
  // deleting one (the #1410 incident class).
  assert.match(
    verificationSection,
    new RegExp(`\\b${validatorTestCount} tests\\b`),
    `tests/test_validate_marketplace_{core,main}.py carry ${validatorTestCount} tests but the runbook's Verification section does not state that count: recompute the number from the files (the source-driven count shape, PR #1395) whenever the suites grow (issue #1425)`,
  );
});

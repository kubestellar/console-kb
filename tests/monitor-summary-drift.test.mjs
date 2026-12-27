// Guards the monitor-summary record contract (issue #1428, SLO 29):
// workflow-failure-issue.yml ("Open Issue on Workflow Failure") and
// workflow-failure-watcher.yml ("Workflow Failure Watcher") are the alert
// layer behind SLOs 5, 6, 10, 11, 13 and 14 - and, at filing, the only
// workflows in that layer whose runs leave no bounded, machine-readable
// record (verified on runs 49752723586 / 49880723549 / 47733124144:
// zero structured lines in each; the monitor's skipped runs, 55 of its
// last 100, produce zero log lines at all, so "correctly did nothing"
// and "the gate broke" read identically from the Actions tab).
//
// These pins hold the script half, the docs and the workflow wiring state
// together in BOTH directions (the lint-summary-drift /
// scan-summary-wiring-drift shape). The workflow half (one
// `Emit CI-observability summary` job on the monitor, one `if: always()`
// step on the watcher) needs a workflows-capable lane, so while no
// executed workflow line invokes the script, the runbook must keep the
// not-yet wording anchored to `MONITOR_SUMMARY:`; the moment a step
// lands, the wording must flip in the same PR.
//
// The wiring state is only "wired" when BOTH workflows invoke the script
// (the three-workflow lesson from the scan suite): a partial landing -
// one of two - keeps the pending wording, because the claim "every run
// leaves a record" is false for the other workflow.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../scripts/monitor_summary.py', import.meta.url), 'utf8');
const testsPy = readFileSync(new URL('../tests/test_monitor_summary.py', import.meta.url), 'utf8');
const runbook = readFileSync(new URL('../runbooks/monitor-ci-summary-gap.md', import.meta.url), 'utf8');
const monitor = readFileSync(new URL('../.github/workflows/workflow-failure-issue.yml', import.meta.url), 'utf8');
const watcher = readFileSync(new URL('../.github/workflows/workflow-failure-watcher.yml', import.meta.url), 'utf8');
const slo = readFileSync(new URL('../runbooks/SLO.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');

// A non-comment executed invocation of the script in a workflow: a
// comment mentioning the script does not wire it (the family's standard
// keying).
const wiredIn = (workflowText) =>
  workflowText
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes('monitor_summary.py'));

const wiredWorkflows = [
  ['workflow-failure-issue.yml', wiredIn(monitor)],
  ['workflow-failure-watcher.yml', wiredIn(watcher)],
];
const wiredCount = wiredWorkflows.filter(([, wired]) => wired).length;
const allWired = wiredCount === wiredWorkflows.length;

// ── The script half stays shipped and shaped ──

test('the script emits the documented single-line record prefix', () => {
  assert.match(script, /SUMMARY_PREFIX = "MONITOR_SUMMARY:"/);
  assert.match(script, /f"\{SUMMARY_PREFIX\} \{json\.dumps\(record, sort_keys=True\)\}"/);
});

test('the script reuses the shared step-summary writer and escaper, not private copies', () => {
  // The bounded import span keeps a private copy defined later in the file
  // from satisfying the match (the render-smoke drift suite's regression
  // case).
  const fromImport = /from step_summary_io import(?:(?!^from |^import )[\s\S])*/m;
  assert.match(script, new RegExp(fromImport.source + 'write_step_summary', 'm'));
  assert.match(script, new RegExp(fromImport.source + 'md_escape', 'm'));
  assert.match(script, new RegExp(fromImport.source + 'validate_status_choices', 'm'));
});

test('the job leg carries the env-default re-validation guard too', () => {
  // Issue #1407's class: --job's default is env-sourced (JOB), so
  // argparse's choices check never sees a typo'd env value or the
  // documented "unknown" default; the call pin (not just the import) is
  // what holds the guard on this leg.
  assert.match(script, /validate_choices_default\(\s*parser,\s*"--job",\s*args\.job,\s*"JOB",\s*sorted\(JOB_SPECS\)/);
});

test('the action leg carries its own env-default re-validation guard', () => {
  // The action leg is the record's meaning (what the pair DID): a typo'd
  // MONITOR_ACTION env value must refuse cleanly, never flow into the
  // record. The pin is the call, not the import, because the status and
  // job legs' calls already satisfy the import.
  assert.match(
    script,
    /validate_choices_default\(\s*parser,\s*"--action",\s*args\.action,\s*"MONITOR_ACTION",\s*list\(ACTION_CHOICES\)/,
  );
});

test('the watched_count leg is derived from the tree, not pasted', () => {
  // The #810 lesson: an arm with no counter reports a stale count
  // forever. The count must come from the workflow's own watch list at
  // run time.
  assert.match(script, /count_watched_workflows/);
  assert.match(script, /JOB_SPECS/);
  assert.doesNotMatch(script, /"watched_count":\s*\d/);
});

test('the action vocabulary is the closed set the issue names', () => {
  // file / comment / close / none / unknown - one closed vocabulary for
  // both halves of the pair (the jobs' gates are mutually exclusive by
  // their own conclusion tests). A vocabulary edit is a record-shape
  // change: the runbook's key table and the unit tests' vocabulary arm
  // must ride in the same PR.
  assert.match(script, /ACTION_CHOICES = \("file", "comment", "close", "none", "unknown"\)/);
});

test('the exit contract carries the verdict after the record is emitted', () => {
  // Emit-before-exit (the patrol-summary contract): an unmeasured or
  // failing leg must not read as a green step either.
  assert.match(script, /return 0 if args\.status == "pass" else 1/);
  assert.match(script, /print\(f"\{SUMMARY_PREFIX\}/);
});

test('the unit-test suite exists and covers the polarity arms', () => {
  assert.ok(existsSync(new URL('../tests/test_monitor_summary.py', import.meta.url)));
  assert.match(testsPy, /test_an_unknown_status_emits_the_record_then_exits_nonzero/);
  assert.match(testsPy, /test_an_env_sourced_typo_status_is_refused/);
  assert.match(testsPy, /test_a_missing_workflow_file_maps_to_zero_never_a_crash/);
  assert.match(testsPy, /test_an_unknown_action_never_maps_to_none/);
  assert.match(testsPy, /test_every_action_vocabulary_word_reaches_the_record/);
});

// ── The runbook documents the record and its keys ──

test('the runbook documents the record and names its keys', () => {
  assert.match(runbook, /MONITOR_SUMMARY: \{\.\.\.\}/);
  for (const key of ['job', 'status', 'action', 'watched_count', 'overall_status']) {
    assert.ok(runbook.includes(`\`${key}\``), `runbook must document the ${key} key`);
  }
  assert.match(runbook, /## What the record contains/);
});

test('the runbook documents the skipped-run blindness', () => {
  // The load-bearing "why" of the record: a skipped monitor run produces
  // zero log lines, so the checked-nothing class is indistinguishable
  // from a broken gate. Pin it so the runbook cannot degrade into a
  // generic stub.
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(flattened, /skipped/);
});

test('the runbook carries the exact workflow step spec for the applying lane', () => {
  // The Applying-the-Fix section is the workflows lane's spec (this lane's
  // token cannot push .github/workflows/**): both workflows' step text
  // must stay there so the landing PR is mechanical.
  assert.match(runbook, /## Applying the Fix/);
  assert.match(runbook, /--job monitor/);
  assert.match(runbook, /--job watcher/);
});

// ── The wiring state stays honest in both directions ──

test('while any workflow is unwired, the runbook keeps the not-yet wording', () => {
  // Both directions: while a step is absent, the runbook's Current Status
  // must say the workflow half is not yet wired (the manual command is
  // the only way to get a record); once both steps land, the wording must
  // drop in the same change.
  if (!allWired) {
    const missing = wiredWorkflows.filter(([, wired]) => !wired).map(([name]) => name);
    assert.match(
      runbook,
      /The workflow half is not yet wired/,
      `the workflow half is unwired (${missing.join(', ')}) but the runbook does not say so; the Current Status must keep the not-yet wording anchored to the MONITOR_SUMMARY record`,
    );
  } else {
    assert.doesNotMatch(
      runbook,
      /The workflow half is not yet wired/,
      'both workflows invoke monitor_summary.py but the runbook still says the workflow half is unwired; flip the Current Status in the same PR',
    );
  }
});

test('a partial wiring keeps the pending wording', () => {
  // The pair's own case: a landing of one of the two steps must keep the
  // pending wording, because the claim ("every run leaves a record") is
  // false for the unwired workflow.
  if (wiredCount > 0 && wiredCount < wiredWorkflows.length) {
    assert.match(
      runbook,
      /The workflow half is not yet wired/,
      `the monitor-summary wiring landed on only ${wiredCount} of ${wiredWorkflows.length} workflows, so the runbook must keep the pending wording until the last step lands`,
    );
  }
});

test('the wired state, when complete, keeps the step in both workflows', () => {
  // The mirror arm: once both invoke the script (this test is what holds
  // them there), a workflow that drops its step fails here first while
  // the runbook says the record is wired.
  if (allWired) {
    for (const [name, text] of Object.entries({ monitor, watcher })) {
      assert.ok(
        text.split('\n').some((line) => !line.trim().startsWith('#') && line.includes('monitor_summary.py')),
        `${name} lost the monitor_summary.py invocation while the wiring state is complete; restore it or flip the runbook back to the unwired state in the same change`,
      );
    }
  }
});

// ── The #1465 incident's two defect pins (the fail-on-green chain and the
// watcher's missing checkout) ──
//
// PR #1459's wiring took the pair down on its first both-arms-skipped run
// (2026-12-19T02:11:58Z, run 50430073390) and put it in a regenerating
// monitor-watcher red-run loop: the monitor's --status chain read `fail`
// for every correctly-gated-out run (a green source run skips BOTH filing
// arms by their mutually exclusive conclusion gates, and `success ||
// success` is false), so monitor_summary.py exited 1 per its own contract
// and every green-source monitor run concluded failure - which the watcher
// (watching the monitor with no conclusion restriction) filed as
// monitor-down, which re-triggered the monitor, which re-failed its
// summary... The watcher's own summary step, meanwhile, died on every
// firing run with "No such file or directory" (no checkout in the watch
// job). These pins hold the corrected shapes in place so neither defect
// can silently return.

// The executed (non-comment) run: lines of the monitor workflow.
const monitorRunLines = monitor
  .split('\n')
  .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));

test('the monitor summary job passes the both-arms-skipped class (the #1465 defect 1 fix)', () => {
  // The arms' gates are mutually exclusive by construction (open-issue:
  // source `failure`; close-on-recovery: source `success`), so on the
  // majority class - a green source run - both arms are `skipped`, and a
  // two-state chain reads `fail` for every correctly-gated-out run. The
  // chain must carry the third state: both `skipped` is a pass (correct
  // gating, not a failure), while a real red arm still reads `fail`.
  const line = monitorRunLines.find((l) => l.includes('--job monitor'));
  assert.ok(line, 'workflow-failure-issue.yml lost its --job monitor summary invocation');
  assert.ok(
    line.includes("--status \"${{ (needs.open-issue.result == 'success' || needs.close-on-recovery.result == 'success') && 'pass' || (needs.open-issue.result == 'skipped' && needs.close-on-recovery.result == 'skipped' && 'pass' || 'fail') }}\""),
    'the monitor summary --status chain lost its both-skipped-is-pass arm (issue #1465 defect 1): a green source run skips both filing arms, and without the third state the chain reads fail for every correctly-gated-out run, taking the workflow red on a green source and re-arming the monitor-watcher regeneration loop',
  );
  // The parentheses around the fallback are load-bearing: unparenthesized,
  // the outer `|| 'fail'` binds to the inner comparison and evaluates
  // wrong (the issue\'s own note). Pin the parenthesized form exactly.
  assert.ok(
    !line.includes("&& 'pass' || needs.open-issue.result == 'skipped'"),
    'the monitor summary --status fallback lost its parentheses (issue #1465: unparenthesized, the outer || fail binds to the inner comparison and the chain evaluates wrong)',
  );
});

test('the monitor summary job still fails a real red arm (the #1465 fix keeps the failure signal)', () => {
  // The mirror arm: the both-skipped state was added as a pass, but a
  // genuine arm failure (e.g. the gh issue comment 403 class) must still
  // read `fail` - the chain\'s terminal fallback stays the literal fail,
  // so monitor_summary.py still exits 1 and the watcher still fires on a
  // real monitor break.
  const line = monitorRunLines.find((l) => l.includes('--job monitor'));
  assert.ok(line, 'workflow-failure-issue.yml lost its --job monitor summary invocation');
  assert.match(
    line,
    /'skipped' && 'pass' \|\| 'fail'\)/,
    "the monitor summary --status chain no longer ends in the literal 'fail' fallback: the failure signal (a real red arm exits 1, the watcher fires) must survive the both-skipped fix (issue #1465's repair, not its removal)",
  );
});

test('the watcher watch job checks out the repository before its summary step (the #1465 defect 2 fix)', () => {
  // The watcher's summary step runs scripts/monitor_summary.py from the
  // tree; the watch job that contains it never checked out the
  // repository, so the step died "No such file or directory" (exit 2) on
  // every firing run since #1459 landed the wiring - the record the step
  // exists to emit never existed at all. The checkout must precede the
  // summary step in the same job.
  const watchJob = watcher.split('  watch:', 2)[1] ?? watcher;
  const checkoutIdx = watchJob
    .split('\n')
    .findIndex((line) => line.trim().startsWith('- name: Checkout repository'));
  const summaryIdx = watchJob
    .split('\n')
    .findIndex((line) => line.trim().startsWith('- name: Emit CI-observability summary'));
  assert.ok(
    checkoutIdx >= 0,
    'workflow-failure-watcher.yml lost the watch job\'s Checkout repository step (issue #1465 defect 2): the summary step reads scripts/monitor_summary.py from the tree and exits 2 without it',
  );
  assert.ok(
    summaryIdx >= 0,
    'workflow-failure-watcher.yml lost its Emit CI-observability summary step; restore it per runbooks/monitor-ci-summary-gap.md',
  );
  assert.ok(
    checkoutIdx < summaryIdx,
    'the watcher\'s checkout must precede its summary step (issue #1465 defect 2): a summary step before the checkout still reads no tree',
  );
  assert.ok(
    watchJob.includes('actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'),
    'the watcher\'s checkout must use the same pinned actions/checkout SHA every sibling step uses (the repo-wide pin discipline)',
  );
});

test('the watcher watch job grants its checkout contents: read (the #1465 defect 2 permission shape)', () => {
  // The watch job carries its own permissions map (issues: write), which
  // REPLACES the workflow-level read-all for that job - a job-level map
  // removes every permission it does not list. The checkout needs
  // contents: read named explicitly in the same map, not left to the
  // public-repo unauthenticated-fetch accident.
  const watchJobBlock = watcher.split('  watch:', 2)[1]?.split('\n\n  ', 2)[0] ?? '';
  const permMatch = watchJobBlock.match(/permissions:\n((?:\s+\w+:.*\n?)+)/);
  assert.ok(permMatch, 'the watch job must carry its own permissions map');
  const perms = permMatch[1];
  assert.match(perms, /issues:\s*write/, 'the watch job must keep its issues: write grant for the filing step');
  assert.match(
    perms,
    /contents:\s*read/,
    'the watch job\'s permissions map must name contents: read for the checkout (issue #1465 defect 2): a job-level permissions map removes every permission it does not list, and the checkout must not depend on the public-repo unauthenticated-fetch accident',
  );
});

// ── The SLO table and the README index row ──

test('SLO 29 tracks the monitor-summary record', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 29 |'));
  assert.ok(row, 'runbooks/SLO.md lost its row 29 for the monitor-summary record');
  assert.match(row, /monitor-ci-summary-gap\.md/, 'SLO 29 must link the runbook');
  assert.match(row, /MONITOR_SUMMARY/, 'SLO 29 must name the record');
});

test('README links the monitor-summary runbook', () => {
  // The lookup is scoped to table rows: the Repository Structure tree
  // also names the runbook (its membership is pinned by
  // readme-inventory-counts-drift), and a bare .find() on any line
  // containing the name would hit the tree line first (issue #1394).
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('|') && line.includes('monitor-ci-summary-gap.md'));
  assert.ok(row, 'the README Operational Runbooks row must stay findable');
  assert.match(row, /MONITOR_SUMMARY/, 'the README row must name the record');
});

// ── The runbook's unit-test count is derived from the file (the #1405
// shape; the scan suite's #1410 incident lesson) ──

const testPyCount = (testsPy.match(/^def test/gm) ?? []).length;
const verificationSection = runbook
  .split('## Verification', 2)[1]
  ?.split('\n## ', 1)[0] ?? '';

test('the runbook states the unit-test count the test file actually carries', () => {
  // A count claim exists as a fact about the tree ("what unit-tested
  // means"); pin its form so the section cannot drift into prose with no
  // number at all (the #1410 finding's sibling, caught only by audit).
  assert.match(
    verificationSection,
    new RegExp(`\\b${testPyCount} tests\\b`),
    `tests/test_monitor_summary.py carries ${testPyCount} tests but the runbook's Verification section does not state that count: recompute the number from the file (the source-driven count shape, PR #1406, the #1410 incident class) whenever the suite grows`,
  );
});

// ── The record's reach is scoped to the workflows' own gates (the
// #1468-repair doc-truth arms, issue-1465 follow-up) ──
//
// The #1459 wiring and the #1468 repair between them left four doc
// surfaces asserting pre-repair or over-broad state: the Current
// Status claimed "every completed run of both workflows" emits the
// record (the watcher's green-source runs skip the whole gated watch
// job, record and all), and the Verification section still taught the
// pre-repair no-checkout watcher ("the honest 0-with-status-carried
// fallback") that the #1468 defect-2 repair retired - the exact
// rationalization the postmortem names as the defect's own cover
// story. Presence-keyed pins could not see either: the wiring exists,
// the docs exist, but neither said what the workflows now do. These
// arms hold the corrected claims in both directions, keyed to the
// workflows' real gates so a future gate edit flips them in the same
// change.

// The watcher's watch-job gate, derived from the workflow text (a
// job-level `if:` that names the conclusion test): the gate decides
// which watcher runs can emit a record at all.
const watchJobBlock = watcher.split('  watch:', 2)[1] ?? '';
const watchGateGatesOnFailure = /conclusion == 'failure'/.test(watchJobBlock)
  && /conclusion == 'startup_failure'/.test(watchJobBlock);
const watchGateExists = /^\s*if:/.test(watchJobBlock.split('\n').find((l) => l.trim().startsWith('if:')) ?? '');

test('the runbook scopes the record reach to the workflows\' own gates (no every-run-of-both overclaim)', () => {
  // While the watch job keeps its conclusion gate, the runbook's
  // Current Status must NOT claim the record covers every completed
  // run of both workflows: the green-source watcher run skips the
  // whole job. The claim is falsifiable from the Actions tab (every
  // skipped watcher run), so a reader who trusted it would grep a
  // green-source watcher run, find no record, and file the monitor
  // broken.
  if (watchGateGatesOnFailure && watchGateExists) {
    assert.doesNotMatch(
      runbook,
      /every completed run of both workflows/i,
      'the watch job gates on the monitor concluding failure/startup_failure, so green-source watcher runs skip the whole job and emit no record: the Current Status must not claim "every completed run of both workflows" (the watcher\'s green-source class is the monitor\'s close-on-recovery record\'s territory, not a missing watcher record)',
    );
    const currentStatus = runbook.split('## Current Status', 2)[1]?.split('\n## ', 1)[0] ?? '';
    assert.match(
      currentStatus,
      /FIRING watcher run/i,
      'the Current Status must name the watcher\'s FIRING class as the record\'s reach on that workflow (the gate is the reach; the wording must say so)',
    );
    assert.match(
      currentStatus,
      /green-source class is outside the record's reach/i,
      'the Current Status must state the watcher\'s green-source class is outside the record\'s reach (the scoping sentence the overclaim replaced)',
    );
  }
});

test('the runbook names which class the watcher gate excludes', () => {
  // The mirror arm: if a future edit removes the watch job's
  // conclusion gate (the watcher firing on every monitor completion),
  // the scoping wording above would go stale the other way - the
  // record would then cover every completed run of both workflows.
  // Flip the wording in the same change as the gate edit.
  if (!watchGateGatesOnFailure) {
    assert.doesNotMatch(
      runbook,
      /green-source class is outside the record's reach/i,
      'the watch job no longer gates on the monitor concluding failure/startup_failure, so the record now covers every completed watcher run: drop the green-source-exclusion scoping from the Current Status in the same change as the gate edit',
    );
  }
});

test('the Verification section teaches the post-repair checkout truth, not the pre-repair no-checkout rationalization', () => {
  // The #1459 wiring's Verification bullet rationalized the missing
  // checkout as an "honest 0-with-status-carried fallback"; #1468's
  // repair added the checkout and the postmortem named that rationale
  // the defect's own cover story. The runbook must not teach the
  // pre-repair behavior as current (presence-not-truth: the section
  // exists on both trees; only its claim about the tree differs).
  assert.doesNotMatch(
    runbook,
    /wired\s+watcher step runs without a checkout/,
    'the Verification section still teaches the pre-repair no-checkout watcher as current: #1468\'s defect-2 repair added the checkout (the drift suite\'s own checkout-ordering pin holds it there), so the section must describe the post-repair state - both jobs check out before their summary steps and both record legs read their derived counts on the workflow path',
  );
  assert.match(
    verificationSection,
    /Both jobs now check out the repository before their summary steps/,
    'the Verification section must state the post-repair checkout truth (#1468 defect 2): both jobs check out before their summary steps, so both record legs read their derived counts on the workflow path too',
  );
});

test('SLO 29\'s measurement column scopes the watcher half to its firing class', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 29 |'));
  assert.ok(row, 'runbooks/SLO.md lost its row 29 for the monitor-summary record');
  if (watchGateGatesOnFailure && watchGateExists) {
    assert.doesNotMatch(
      row,
      /^\| 29 \|.*\| Every run's step log contains the `MONITOR_SUMMARY:` line and its Summary tab shows the table \|/s,
      'SLO 29\'s measurement claims "Every run\'s step log" while the watcher\'s watch job gates on the monitor concluding failure/startup_failure: green-source watcher runs skip the whole job, so the row must scope the watcher half to its firing class (the monitor\'s close-on-recovery record is the green-source observable)',
    );
    assert.match(
      row,
      /FIRING watcher run/i,
      'SLO 29\'s measurement must name the watcher\'s FIRING class as that half\'s reach',
    );
  }
});

test('the README row scopes the pair\'s reach the same way', () => {
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('|') && line.includes('monitor-ci-summary-gap.md'));
  assert.ok(row, 'the README Operational Runbooks row must stay findable');
  if (watchGateGatesOnFailure && watchGateExists) {
    assert.doesNotMatch(
      row,
      /every completed run of the pair/i,
      'the README row claims "every completed run of the pair" leaves the record while the watcher\'s green-source runs skip the whole gated job: scope the row to the monitor\'s every-completed-run class and the watcher\'s firing class',
    );
    assert.match(
      row,
      /FIRING watcher run/i,
      'the README row must name the watcher\'s FIRING class',
    );
  }
});

test('the record-scope arms stay non-vacuous: the gate shape they key on exists', () => {
  // The guard on the guard (the family convention): if the watch job's
  // gate shape changed such that watchGateGatesOnFailure reads false,
  // the scoping arms above would vacuously pass while the docs still
  // carry the exclusion wording. The watch job must keep a job-level
  // gate at all while its steps carry if: always() (the recorded
  // #1465 defect-1 class: a gateless summary job runs on every
  // watched-workflow completion).
  assert.ok(
    watchGateExists,
    'the watcher watch job lost its job-level if: gate: the record-scope arms key on it (either restore the gate or re-scope the wording and these arms in the same change)',
  );
});

// ── The incident window's own log record (the 2026-12-19 first-firing
// doc-truth arms; the folded finding on tracker #1426) ──
//
// The #1476 correction recorded the pair's first live firing with the
// sentence "the one firing-class run whose log survives (50448596283)",
// but all 21 firing runs' logs are retrievable (the exit-2 line greps on
// every one; 50448596283 is simply the window's last run, not its only
// legible one). The never-fired claim family on SLO 11's surfaces is
// retired by the same finding in tests/workflow-failure-issue-doc-drift
// .test.mjs; these arms hold this runbook's own log-state sentence so it
// cannot drift back into a single-surviving-log framing.

test('the runbook records the incident window\'s logs as surviving on every firing run, not one', () => {
  // The defect this replaces: "the one firing-class run whose log
  // survives" named 50448596283 as uniquely legible when every firing
  // run's log carries the exit-2 line. The corrected sentence must
  // state the all-21 shape and keep the run ID as the window's last
  // run, not as the only surviving log.
  assert.doesNotMatch(
    runbook,
    /one firing-class run whose log survives/,
    'the runbook still frames 50448596283 as the only firing-class run with a surviving log: all 21 firing runs\' logs are retrievable (the exit-2 line greps on every one) - keep the window-wide record, citing the last run as the first to check, not the only one',
  );
  assert.match(
    runbook,
    /every firing run's log survives/i,
    'the runbook must state that every firing run\'s log survives (verified live: the exit-2 line is grep-able on all 21 runs of the 2026-12-19 window)',
  );
});

// ── The action leg's close conflation (measured 2026-12-27; the #1516
// close-day audit) ──
//
// The workflow's --action chain maps the close-on-recovery job's success
// to `close`, but the job has two success branches: it closes the
// matching open tracker, or it finds none and prints "No open issue
// titled: ... - nothing to close". Measured on 2026-12-27: fifteen
// monitor runs emitted action: close and exactly one of them (run
// 52072661713) closed an issue (#1516, on the green 07:04:21Z Console
// Registry Drift run); since the wiring's 2026-12-18 landing the job has
// closed five trackers total (#1449, #1452, #1470, #1521, #1516). A
// reader auditing closes from the records alone would count the word
// `close` and be off by an order of magnitude. These arms hold the
// runbook's record of that conflation so it cannot silently disappear
// while the records still carry the conflated word, and so the
// nothing-to-close class stays a documented measurement rather than an
// undocumented surprise.

test('the runbook records the close word\'s conflation with the nothing-to-close success', () => {
  // The measured shape: the paragraph must exist, name the majority
  // class with its own log line, and state the split (one real close in
  // fifteen close-branch successes on the measurement day).
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(
    flattened,
    /action leg's known conflation/i,
    'the runbook no longer records that the action word `close` conflates a real close with the nothing-to-close success branch (measured 2026-12-27: one real close in fifteen `close` records); restore the record before a reader audits closes from the records alone',
  );
  assert.match(
    flattened,
    /No open issue titled/,
    'the conflation record must name the close job\'s own nothing-to-close log line, the evidence a reader greps to tell the branches apart',
  );
  assert.match(
    flattened,
    /does NOT mean an issue was closed/i,
    'the conflation record must state the reading rule outright: `close` on a monitor record does not mean an issue was closed',
  );
});

test('the conflation record names the split mechanism and its workflow-file dependency', () => {
  // The fix half: the paragraph must name what splitting the two
  // branches takes (the close job publishing which branch ran), so the
  // conflation is recorded as a pending workflow-file change, not as an
  // unknowable property.
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(
    flattened,
    /close job to publish which branch ran/i,
    'the conflation record no longer names the split mechanism (the close job publishing a which-branch output the summary job reads): keep it so the fix is a named change, not a mystery',
  );
  assert.match(
    flattened,
    /workflow-file change/i,
    'the conflation record must state that splitting the branches needs a workflow-file change (this lane\'s own token cannot push it); a reader must not expect a docs-only fix',
  );
});

test('the conflation record cites the close evidence that does hold: the closing comment and the closed-set audit', () => {
  // The reader-facing half: while the word conflates, the paragraph must
  // point at the evidence that does distinguish a real close (the
  // tracker's closing comment naming the green run) and name the suite
  // that audits the closed set - the same shape the #1516 close-day
  // record established.
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(
    flattened,
    /closing comment/i,
    'the conflation record must point readers at the tracker\'s closing comment as the real-close evidence while the action word conflates the branches',
  );
  assert.match(
    flattened,
    /workflow-failure-tracker-close-state\.test\.mjs/,
    'the conflation record must name tests/workflow-failure-tracker-close-state.test.mjs as the closed-set audit that reads the closing evidence',
  );
  assert.match(
    flattened,
    /52072661713/,
    'the conflation record must cite run 52072661713, the measured day\'s one real close (issue #1516), so the measurement stays reproducible',
  );
});

test('SLO 29 carries the conflation in its evidence cell', () => {
  // The row is the cross-index a reader hits before the runbook: it must
  // state that the close word conflates the branches (with the measured
  // split) and point at the runbook paragraph that carries the record,
  // the same both-surfaces shape every other SLO 29 claim keeps.
  const row = slo.split('\n').find((line) => line.startsWith('| 29 |'));
  assert.ok(row, 'runbooks/SLO.md lost its row 29 for the monitor-summary record');
  assert.match(
    row,
    /conflates a real close with the nothing-to-close success branch/,
    'SLO 29\'s evidence cell no longer states the action leg\'s close conflation; the row must carry it beside the runbook pointer so the cross-index does not read the close word as a close count',
  );
  assert.match(
    row,
    /monitor-ci-summary-gap\.md/,
    'SLO 29\'s conflation note must still point at the runbook that carries the full record',
  );
});

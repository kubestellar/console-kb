// Guards the filing-arm record contract (issue #1542, the re-file of
// the telemetry fold stranded on the dedupe checklist #1507): the
// nightly scan's "Create issues for findings" step is the record
// family's last nightly-workflow surface with no record - its actions
// (issues created/updated, duplicates skipped, ruled stubs suppressed,
// findings dropped past MAX_ISSUES_PER_RUN, Copilot assignments that
// failed) are SLO 1's detection leg landing, and on the finding's live
// instance (run 52067528815, 2026-12-27) all of them read only as
// free-text core.info/core.warning lines while the job log's two
// structured records both come from the scan step. The gated-out class
// is invisible entirely (clean-scan run 51907846252: no evidence the
// arm was evaluated - the #1428 skipped-class shape).
//
// These pins hold the script half, the docs and the workflow wiring
// state together in BOTH directions (the node-unit-summary-drift /
// funnel-checked-count-drift shape). The workflow half (one `if:
// always()` summary step after the filing step, reading the filing
// step's own counter outputs) needs a workflows-capable lane, so while
// no executed workflow line invokes the script, the runbook must keep
// the pending wording anchored to `AUTO_QA_FILING_SUMMARY:`; the
// moment the step lands, the wording must flip in the same PR.
//
// The wiring state is only "wired" when the workflow invokes the
// script AND the filing step publishes the counter outputs the record
// reads: a landing of the summary step without the counters records
// every count leg `unknown` on every run (the #1529 scope-blind class
// one layer deeper), so the counter-output arm keys on the filing
// step's own `core.setOutput` lines.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../scripts/auto_qa_filing_summary.py', import.meta.url), 'utf8');
const testsPy = readFileSync(new URL('../tests/test_auto_qa_filing_summary.py', import.meta.url), 'utf8');
const runbook = readFileSync(new URL('../runbooks/auto-qa-pipeline-failure.md', import.meta.url), 'utf8');
const slo = readFileSync(new URL('../runbooks/SLO.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
const workflow = readFileSync(new URL('../.github/workflows/marketplace-auto-qa.yml', import.meta.url), 'utf8');

// A non-comment executed invocation of the script in the workflow: a
// comment mentioning the script does not wire it (the family's standard
// keying).
const wiredIn = (workflowText) =>
  workflowText
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes('auto_qa_filing_summary.py'));

const wired = wiredIn(workflow);

// The filing step's counter outputs: the record's count legs are only
// as live as the outputs they read. A summary step landed without
// these records `unknown` on every leg of every run (the #1529
// scope-blind class), so the wiring state is complete only when both
// halves carry their side.
const filingStepPublishesCounts = (workflowText) =>
  ['created_count', 'updated_count', 'duplicate_count', 'ruled_stub_count', 'cap_dropped_count', 'assign_failed_count']
    .every((key) => workflowText.includes(`core.setOutput('${key}'`));

// ── The script half stays shipped and shaped ──

test('the script emits the documented single-line record prefix', () => {
  assert.match(script, /SUMMARY_PREFIX = "AUTO_QA_FILING_SUMMARY:"/);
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
  // argparse's choices check never sees a typo'd env value; the call pin
  // (not just the import) is what holds the guard on this leg.
  assert.match(script, /validate_choices_default\(\s*parser,\s*"--job",\s*args\.job,\s*"JOB",\s*sorted\(JOB_CHOICES\)/);
});

test('the action leg carries its own env-default re-validation guard', () => {
  // The action leg is the record's meaning (what the arm DID): a typo'd
  // AUTO_QA_FILING_ACTION env value must refuse cleanly, never flow into
  // the record. The pin is the call, not the import, because the status
  // and job legs' calls already satisfy the import.
  assert.match(
    script,
    /validate_choices_default\(\s*parser,\s*"--action",\s*args\.action,\s*"AUTO_QA_FILING_ACTION",\s*list\(ACTION_CHOICES\)/,
  );
});

test('the count legs are parsed from the caller-supplied values, never pasted', () => {
  // The #810 lesson: an arm with no measurement reports a stale count
  // forever. Every count must come from parse_count over the
  // caller-supplied value, never a literal in the record builder.
  assert.match(script, /parse_count/);
  for (const key of ['created_count', 'updated_count', 'duplicate_count', 'ruled_stub_count', 'cap_dropped_count', 'assign_failed_count']) {
    assert.doesNotMatch(script, new RegExp(`"${key}":\\s*\\d`));
  }
});

test('the absent count word is the literal unknown, never zero', () => {
  // The #1529 checked_count class applied to every count at once: a
  // missing measurement must not read as a measured clean zero. The
  // parse_count guard maps None and every refused value to the literal.
  assert.match(script, /return "unknown"/);
  assert.match(script, /if value is None:\s*\n\s*return "unknown"/);
});

test('the action vocabulary is the closed set the issue names', () => {
  // file / update / none / unknown - the arm's own branches. `unknown`
  // is the absent word for a gated-out step (never a silent `none`, the
  // #1428 skipped-class rule). A vocabulary edit is a record-shape
  // change: the runbook's key table and the unit tests' vocabulary arm
  // must ride in the same PR.
  assert.match(script, /ACTION_CHOICES = \("file", "update", "none", "unknown"\)/);
});

test('the exit contract carries the verdict after the record is emitted', () => {
  // Emit-before-exit (the patrol-summary contract): an unmeasured or
  // failing leg must not read as a green step either.
  assert.match(script, /return 0 if args\.status == "pass" else 1/);
  assert.match(script, /print\(f"\{SUMMARY_PREFIX\}/);
});

test('the unit-test suite exists and covers the polarity arms', () => {
  assert.ok(existsSync(new URL('../tests/test_auto_qa_filing_summary.py', import.meta.url)));
  assert.match(testsPy, /test_an_unset_count_maps_to_unknown_never_zero/);
  assert.match(testsPy, /test_a_measured_zero_stays_a_measured_zero/);
  assert.match(testsPy, /test_an_env_sourced_typo_status_is_refused/);
  assert.match(testsPy, /test_an_env_sourced_typo_action_is_refused/);
  assert.match(testsPy, /test_an_unknown_action_never_maps_to_none/);
  assert.match(testsPy, /test_every_action_vocabulary_word_reaches_the_record/);
});

// ── The runbook documents the record and its keys ──

test('the runbook documents the filing-arm record and names its keys', () => {
  assert.match(runbook, /AUTO_QA_FILING_SUMMARY: \{\.\.\.\}/);
  for (const key of [
    'job', 'status', 'action', 'created_count', 'updated_count', 'duplicate_count',
    'ruled_stub_count', 'cap_dropped_count', 'assign_failed_count', 'overall_status',
  ]) {
    assert.ok(runbook.includes(`\`${key}\``), `runbook must document the ${key} key`);
  }
  assert.match(runbook, /## The filing-arm record \(AUTO_QA_FILING_SUMMARY\)/);
  assert.match(runbook, /### What the filing-arm record contains/);
});

test('the runbook documents the skipped-class polarity of the action leg', () => {
  // The load-bearing "why" of the action leg's unknown word: a gated-out
  // filing step is not a measured did-nothing (the #1428 rule). Pin it
  // so the runbook cannot degrade into a generic stub.
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(flattened, /a gated-out step is not a measured did-nothing/);
});

test('the runbook documents the cap-drop leg as the finding-loss observable', () => {
  // The leg with no other observable: a finding dropped past
  // MAX_ISSUES_PER_RUN exists nowhere else but a core.warning free-text
  // line. The runbook must say what the leg is for.
  const flattened = runbook.replace(/\s+/g, ' ');
  assert.match(flattened, /finding-loss event with no other observable/);
});

test('the runbook carries the exact workflow step spec for the applying lane', () => {
  // The pending paragraph is the workflows lane's spec (this lane's
  // token cannot push .github/workflows/**): the step text and the
  // counter outputs must stay there so the landing PR is mechanical.
  const section = runbook
    .split("### The filing-arm record's workflow half", 2)[1]
    ?.split('\n## ', 1)[0] ?? '';
  assert.ok(section.length > 0, 'the runbook must carry the workflow-half section');
  assert.match(section, /Auto-QA filing observability summary/);
  assert.match(section, /python3 scripts\/auto_qa_filing_summary\.py/);
  assert.match(section, /AUTO_QA_FILING_CAP_DROPPED/);
  assert.match(section, /core\.setOutput\('cap_dropped_count'/);
});

// ── The wiring state stays honest in both directions ──

test('while the workflow is unwired, the runbook keeps the pending wording', () => {
  // Both directions: while no executed workflow line invokes the
  // script, the runbook's workflow-half section must say the workflow
  // half is pending; once the step lands, the wording must flip in the
  // same change.
  if (!wired) {
    assert.match(
      runbook,
      /The filing-arm record's workflow half \(pending, issue #1542\)/,
      'marketplace-auto-qa.yml does not yet invoke auto_qa_filing_summary.py, so the runbook must state the pending state anchored to the AUTO_QA_FILING_SUMMARY record',
    );
  } else {
    assert.doesNotMatch(
      runbook,
      /The filing-arm record's workflow half \(pending, issue #1542\)/,
      'marketplace-auto-qa.yml now invokes auto_qa_filing_summary.py, so the runbook must flip its pending paragraph to the wired state in the same PR',
    );
  }
});

test('while the workflow is unwired, the SLO row states the not-met state', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 31 |'));
  assert.ok(row, 'runbooks/SLO.md must carry its row 31 for the filing-arm record');
  if (!wired) {
    assert.match(
      row,
      /\*\*not met/,
      'SLO 31 must state the record is not met while no live run emits it (the registry-drift row 17 shape)',
    );
  } else {
    assert.match(
      row,
      /\*\*met since/,
      'the wiring landed: SLO 31 must state the record is met (flip this with the workflow-half arm)',
    );
  }
  assert.match(row, /AUTO_QA_FILING_SUMMARY/, 'SLO 31 must name the record');
  assert.match(
    row,
    /auto-qa-pipeline-failure\.md/,
    'SLO 31 must link the runbook (the runbook column is how the SLO index routes a triager to the record)',
  );
});

test('while the workflow is unwired, the README row names the gap-open state', () => {
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('|') && line.includes('AUTO_QA_FILING_SUMMARY'));
  assert.ok(row, 'the README Operational Runbooks row must stay findable');
  if (!wired) {
    assert.match(
      row,
      /gap open/i,
      'the README row must state the gap is open while no live run emits the record (the registry-drift row shape)',
    );
  }
});

test('the wired state, when complete, keeps the step in the workflow', () => {
  // The mirror arm: once the workflow invokes the script (this test is
  // what holds it there), a workflow that drops its step fails here
  // first while the runbook says the record is wired.
  if (wired) {
    assert.ok(
      wiredIn(workflow),
      'marketplace-auto-qa.yml lost the auto_qa_filing_summary.py invocation while the wiring state is complete; restore it or flip the runbook back to the unwired state in the same change',
    );
  }
});

test('the wired state, when complete, carries the filing step counter outputs', () => {
  // The #1529 scope-blind class one layer deeper: a summary step landed
  // without the filing step publishing its counters records every count
  // leg `unknown` on every run - the record exists but measures
  // nothing. The wiring is complete only when both halves carry their
  // side.
  if (wired) {
    assert.ok(
      filingStepPublishesCounts(workflow),
      'the summary step invokes auto_qa_filing_summary.py but the filing step does not publish every counter output (core.setOutput for created/updated/duplicate/ruled_stub/cap_dropped/assign_failed_count); a record that reads unknown on every leg is the scope-blind all-clear class (issue #1529)',
    );
  }
});

// ── The family enumeration names the record (the #1439 contract) ──

test('the auto-qa runbook family enumeration names the filing-arm record', () => {
  // The record-family enumeration drift suite derives the inventory
  // from the tree and holds the "every other workflow" parenthetical to
  // it in both directions; this arm pins the filing-arm member's own
  // presence in that enumeration so the completeness claim covers it.
  const section = runbook
    .split('## What the record contains', 2)[1]
    ?.split('\n## ', 1)[0] ?? '';
  assert.ok(section.length > 0, 'the runbook must keep its record-contract section');
  assert.match(
    section,
    /AUTO_QA_FILING_SUMMARY:/,
    'the family enumeration must name AUTO_QA_FILING_SUMMARY (issue #1439\'s both-directions contract): a record family that lands unwritten reddens the causing PR',
  );
});

// ── The runbook's unit-test count is derived from the file (the #1405
// shape; the scan suite's #1410 incident lesson) ──

const testPyCount = (testsPy.match(/^def test/gm) ?? []).length;
const verificationSection = runbook
  .split('### What the filing-arm record contains', 2)[1]
  ?.split('\n### ', 1)[0] ?? '';

test('the runbook states the unit-test count the test file actually carries', () => {
  // A count claim exists as a fact about the tree ("what unit-tested
  // means"); pin its form so the section cannot drift into prose with no
  // number at all.
  assert.match(
    verificationSection,
    new RegExp(`\\b${testPyCount} tests\\b`),
    `tests/test_auto_qa_filing_summary.py carries ${testPyCount} tests but the runbook's filing-arm record section does not state that count: recompute the number from the file (the source-driven count shape, PR #1406, the #1410 incident class) whenever the suite grows`,
  );
});

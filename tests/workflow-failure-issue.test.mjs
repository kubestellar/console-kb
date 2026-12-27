// Split from tests/workflow-failure-issue.test.mjs (issue #1236): the core
// half keeps the pull_request_target contract (PR_TARGET_WORKFLOWS) and the
// SLO.md tracking tests. Mechanical split, no behaviour change; every test
// runs in the same node --test glob as before.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const workflow = readFileSync(new URL('../.github/workflows/workflow-failure-issue.yml', import.meta.url), 'utf8');
const runbook = ['runbook.md', 'incident-class.md', 'detector-classes.md', 'maintenance.md']
  .map((page) => readFileSync(new URL(`../runbooks/scheduled-scan-alert-gap/${page}`, import.meta.url), 'utf8'))
  .join('\n');
const slo = readFileSync(new URL('../runbooks/SLO.md', import.meta.url), 'utf8');
const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');


// The incident-class section in the scheduled-scan runbook pins several
// repository-verifiable facts about the pull_request_target startup_failure
// burst class (first observed 2026-12-04 on PR #1071). These tests exist so the
// runbook, SLO.md, README index and the workflow files they describe cannot
// drift apart silently: if any of the pinned facts changes, the docs and the
// tests must change together in the same PR.

const PR_TARGET_WORKFLOWS = ['greetings.yml', 'ai-fix.yml', 'copilot-automation.yml'];

test('the three pull_request_target workflows the runbook names all exist', () => {
  const files = readdirSync(new URL('../.github/workflows/', import.meta.url));
  for (const name of PR_TARGET_WORKFLOWS) {
    assert.ok(files.includes(name), `runbook names ${name}, but it does not exist in .github/workflows/`);
  }
});

test('each named workflow still triggers on pull_request_target', () => {
  for (const name of PR_TARGET_WORKFLOWS) {
    const text = readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8');
    assert.ok(
      /^  pull_request_target:/m.test(text),
      `${name} no longer triggers on pull_request_target; update the incident-class section`,
    );
  }
});

test('no other workflow triggers on pull_request_target', () => {
  const files = readdirSync(new URL('../.github/workflows/', import.meta.url));
  const others = files.filter(
    (name) => name.endsWith('.yml') && !PR_TARGET_WORKFLOWS.includes(name) && /^  pull_request_target:/m.test(readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), 'utf8')),
  );
  assert.deepEqual(others, [], 'workflows added to the pull_request_target trigger change the burst signature; update the incident-class section');
});

test('runbook incident-class section stays linked from SLO.md and README', () => {
  const anchor = 'scheduled-scan-alert-gap/incident-class.md#incident-class-correlated-startup_failure-bursts-across-all-pull_request_target-workflows';
  assert.ok(
    runbook.includes('## Incident class: correlated `startup_failure` bursts across all `pull_request_target` workflows'),
    'the incident-class section heading was renamed; update the SLO.md and README anchors that point at it',
  );
  for (const [doc, label] of [[slo, 'SLO.md'], [readme, 'README.md']]) {
    assert.ok(doc.includes(anchor), `${label} no longer links the incident-class anchor`);
  }
});

test('SLO 12 tracks the burst class and names the landed patrol', () => {
  assert.ok(slo.includes('| 12 |'), 'SLO.md lost its SLO 12 row for the startup_failure burst class');
  assert.ok(
    /\| 12 \|[^\n]*\*\*met since 2026-12-06\*\*/.test(slo),
    'SLO 12 row no longer states the patrol landed; if the patrol was removed or replaced, update the runbook section and this test together',
  );
  assert.ok(
    slo.includes('startup-failure-patrol.yml'),
    'SLO 12 no longer names the patrol workflow as its detection mechanism',
  );
});

test('SLO 13 and SLO 14 track the daily cross-repo workflows and state their met status', () => {
  assert.ok(slo.includes('| 13 |'), 'SLO.md lost its SLO 13 row for console-render-smoke.yml');
  assert.ok(slo.includes('| 14 |'), 'SLO.md lost its SLO 14 row for console-registry-drift.yml');
  for (const row of [13, 14]) {
    assert.ok(
      new RegExp(`\\| ${row} \\|[^\n]*\\*\\*met since 2026-12-04`).test(slo),
      `SLO ${row} row no longer states it is met since 2026-12-04; if the watch was removed, update the daily-cross-repo-checks section and this test together`,
    );
  }
  // SLO 14's first observed firing (2026-12-26, run 51913070179 / issue
  // #1516): the row's evidence cell must keep recording it, the same shape
  // the SLO 12 first-firing pins enforce, so the coverage story cannot
  // slide back to "never observed" while the evidence exists.
  assert.ok(
    /first observed firing 2026-12-26/.test(slo),
    'SLO 14 row no longer records its first observed firing (2026-12-26, run 51913070179, issue #1516); re-verify against the Actions API and the issue timeline before rewording',
  );
  assert.ok(
    /\[issue #1516\]|\[#1516\]\(https:\/\/github\.com\/kubestellar\/console-marketplace\/issues\/1516\)/.test(slo),
    'SLO 14 row no longer cites issue #1516, the first observed firing tracker',
  );
  assert.ok(
    slo.includes('[issue #1086](https://github.com/kubestellar/console-marketplace/issues/1086)'),
    'SLO 13/14 rows or status note no longer point at issue #1086, the watch-list gap record',
  );
  // The close-day record (2026-12-27): the first firing's tracker closed
  // through its own close condition on the day the row previously called
  // a "candidate" run. The row must record the observed close, not the
  // anticipation of it - the same doc-truth rule the first-firing pins
  // above enforce on the firing itself.
  assert.ok(
    slo.includes('The 2026-12-27 07:05 UTC scheduled run is the first post-fix green-run candidate') === false,
    'SLO 14 row still calls the 2026-12-27 run a green-run candidate: that run executed (52072627471, green 07:04:38Z) and close-on-recovery closed #1516 at 07:04:53Z - record the observed close, not the anticipation',
  );
  assert.ok(
    /07:04:53Z/.test(slo),
    'SLO 14 row no longer records the 07:04:53Z close time of #1516 by the close-on-recovery job on the green 07:04:21Z run',
  );
  assert.ok(
    /52072627471/.test(slo),
    'SLO 14 row no longer cites run 52072627471, the 2026-12-27 07:04:21Z green run the close fired on',
  );
});

// The first-firing record (issue #1172): the patrol's first scheduled run fired
// 2026-12-07T08:25:40Z and auto-filed issue #1171 with 75 in-window runs, and
// the monitor auto-filed #1148/#1163/#1165 before that. Every "no alert has
// been observed firing yet" claim is retired by these pins: the docs must keep
// recording the observed firings, with their run and issue IDs, so the
// coverage story cannot slide back to "never observed" while the evidence
// exists.

test('the runbook records the patrol first firing and its auto-filed issue', () => {
  assert.ok(
    /47780244436/.test(runbook),
    'the patrol first-run ID (2026-12-07T08:25:40Z) is no longer cited as the first-firing evidence (issue #1172)',
  );
  assert.ok(
    /75\s*in-window runs/.test(runbook),
    'the patrol first window\'s run count (75) is no longer recorded; re-verify against the patrol-filed issue before rewording',
  );
  assert.ok(
    /\[issue #1171\]/.test(runbook),
    'the runbook no longer cites issue #1171, the patrol\'s first auto-filed burst issue',
  );
  assert.ok(
    /#1172\]/.test(runbook),
    'the runbook no longer cites issue #1172, the first-firing evidence record',
  );
  // The retired claim must stay retired: this exact sentence was false from
  // 2026-12-06T19:00:47Z (the monitor\'s first auto-filed issue) onward.
  assert.doesNotMatch(
    runbook,
    /no `Workflow failure: \.\.\.` issue\s*has been auto-filed yet/,
    'the "no auto-filed issue yet" claim is back; the monitor filed #1148/#1163/#1165 and the patrol filed #1171 (issue #1172)',
  );
});

test('SLO 12 records the patrol first firing instead of the zero-runs state', () => {
  assert.ok(
    /47780244436/.test(slo),
    'SLO 12 no longer cites the patrol first-run ID; the coverage boundary must name the run that made "met" an observed firing (issue #1172)',
  );
  assert.ok(
    /\[#1171\]/.test(slo),
    'SLO 12 no longer cites issue #1171, the first patrol-filed burst issue',
  );
  assert.doesNotMatch(
    slo,
    /no patrol-filed issue exists for any burst day yet/,
    'the "no patrol-filed issue exists for any burst day yet" claim is back; the patrol filed #1171 on its first run (issue #1172)',
  );
});

test('SLO 12 closes the Dec 6 count and names the fourth 100% day', () => {
  assert.ok(
    /closed at 63 of 63 runs/.test(slo),
    'SLO 12 no longer records the Dec 6 closed total; re-verify against the Actions API before rewording (issue #1172)',
  );
  assert.ok(
    /double-counted the 27 Dec-7 runs through\s*06:16:17Z/.test(slo.replace(/\s+/g, ' ')),
    'SLO 12 no longer records that the retired 90-of-90 figure double-counted the 27 Dec-7 pre-window runs (issue #1185 count record)',
  );
  assert.ok(
    /fourth consecutive 100% day/.test(slo),
    'SLO 12 no longer records 2026-12-07 as the fourth consecutive 100% day',
  );
  assert.ok(
    /a fifth day is running as of the ~15:0xZ fifth-pass verification on\s*2026-12-08/.test(slo.replace(/\s+/g, ' ')),
    'SLO 12 no longer records the fifth consecutive 100% day (2026-12-08 partial at the ~15:0xZ fifth-pass verification, 64 of 64 through the 14:43:00Z event); re-verify against the Actions API before rewording (issue #1192 count record)',
  );
  assert.ok(
    /a fifth collateral close on the\s*#1207 merge at 09:04:17Z/.test(slo.replace(/\s+/g, ' ')),
    'SLO 12 no longer records the tracker\'s fifth collateral close (the #1207 merge at 09:04:17Z, relay-appended keyword, caught by the registry liveness test which auto-filed issue #1208); re-verify against the issue timeline before rewording (issues #1192/#1208)',
  );
  assert.ok(
    /twenty more\s*times 09:57Z-15:02Z \(24 closes on the day against 24 reopens\) while the\s*liveness guard reddened four more/.test(slo.replace(/\s+/g, ' ')),
    'SLO 12 no longer records the afternoon close/reopen war (the likely-done sweep\'s twenty further closes for a 24-close day, four more red runs, issue #1224 auto-filed); re-verify against the issue timeline before rewording (issues #1192/#1224/#1225)',
  );
  assert.ok(
    /re-landed\s*byte-identical as PR #1204 and merged 07:00:24Z/.test(slo.replace(/\s+/g, ' ')),
    'SLO 12 no longer records the fifth-day record PR\'s supersession misfire and re-land (closed unmerged on the wrong tracker number, re-landed as #1204, merged 07:00:24Z; issue #1205)',
  );
});

test('the runbook names the explicit escalation threshold for SLO 12', () => {
  assert.ok(
    /100% of this\n   repository's `pull_request_target` runs fail/.test(runbook),
    'the escalation threshold (a 100% burst day) is no longer spelled out in the response section',
  );
});

test('SLO 12 and the runbook do not claim a workflow_run arm can detect the class', () => {
  assert.ok(
    /arm on `workflow-failure-issue\.yml` cannot work/.test(runbook),
    'the runbook no longer warns that a workflow_run startup_failure arm cannot fire (console-kb#3980 evidence); restore it before proposing such an arm',
  );
  assert.ok(
    /a `workflow_run` arm can never see them/.test(slo),
    'SLO 12 no longer records that a workflow_run arm can never see startup_failure runs',
  );
});

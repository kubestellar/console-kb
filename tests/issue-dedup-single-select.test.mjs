// Pins the single-select contract of every "search for an existing open
// issue" dedup in the two alerting workflows that comment on or close
// tracked issues: .github/workflows/startup-failure-patrol.yml (the burst
// patrol job and the liveness job) and .github/workflows/workflow-failure-issue.yml
// (the open-issue job and the close-on-recovery job).
//
// Red-first against the 2026-12-08 tree: on that day the repository held
// two open issues under the patrol's exact dedup title (#1192 and #1238,
// the close/reopen flap's re-filing window 19:03:08Z-21:03:18Z), and the
// dedup jq at the time was a bare projection:
//
//   --jq '.[] | select(.title == env.SEARCH_TITLE) | .number'
//
// which emits ONE LINE PER MATCH, so issue_number carried two numbers and
// the comment step's gh issue comment "$ISSUE_NUMBER" argument was
// malformed.
//
// PR #1244 fixed that by pasting the reduce-to-one selection inline at
// four sites, and the four copies drifted between the same PR's two
// commits (the patrol's two cited the runbook, the monitor's two did
// not) because nothing bound them together. Issue #1245 Option A - the
// accepted ruling - extracted the selection into ONE tested mode,
// scripts/startup_failure_patrol.sh select-tracker (regression-tested in
// scripts/test_startup_failure_patrol.sh), and this suite is the
// copy-identity gate: every site must CALL the mode, must not carry
// inline dedup jq again, and must set SEARCH_TITLE before calling. The
// patrol job's site count has grown with each new detector leg the
// workflow gained (clean-window, funnel, the stuck-queued leg, then
// the merged-fork-unvalidated leg), so the count below is the
// wiring-state record, not a constant.
//
// The contract these tests pin:
//   1. every dedup site invokes select-tracker (the selection lives in
//      one place; editing the tiebreak or warning format fixes every
//      caller at once);
//   2. every site exports SEARCH_TITLE (the mode's required env var)
//      before the invocation;
//   3. no site regresses to an inline `gh issue list ... --jq` dedup
//      (the four-copy #1244 class must not come back);
//   4. the single-select behavior itself is pinned from fixtures in
//      scripts/test_startup_failure_patrol.sh (multi-match -> oldest
//      number on stdout + ::warning:: on stderr; single -> number; none
//      -> empty, exit 0), not here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPatrolScript } from './patrol_script_text.mjs';
import test from 'node:test';

const patrol = readFileSync(new URL('../.github/workflows/startup-failure-patrol.yml', import.meta.url), 'utf8');
const monitor = readFileSync(new URL('../.github/workflows/workflow-failure-issue.yml', import.meta.url), 'utf8');
const patrolScript = readPatrolScript();

// Count the INVOCATIONS of the mode, not every textual mention: a call
// site is a run-block line assigning the mode's stdout to a shell
// variable (`EXISTING="$(...)"` / `ISSUE_NUMBER="$(...)"`). Comments
// above the steps cite the same path as prose, and the first PR to
// carry this gate counted those mentions too and failed on its own
// comment (3 "sites" where 2 run) - the count must be anchored to the
// shape only a real invocation has.
const SELECT_TRACKER_INVOCATION =
  /\w+="\$\((scripts\/startup_failure_patrol\.sh select-tracker)\)"/g;

function invocationSegments(text) {
  return [...text.matchAll(SELECT_TRACKER_INVOCATION)].map((m) => ({
    call: m[1],
    before: text.slice(0, m.index),
  }));
}

// The one place the reduce-to-one selection may live: the mode's jq must
// still reduce a multi-match to [oldest, warning] - if this shape is
// dropped in the script, every caller silently loses the fix.
test('the select-tracker mode carries the reduce-to-one selection', () => {
  assert.ok(
    patrolScript.includes("if length > 1 then [ (sort | .[0]), (\"::warning::title dedup matched \""),
    'the select-tracker mode no longer reduces a multi-match to one number with a warning; every dedup caller silently regresses (the 2026-12-08 #1192/#1238 flap state)',
  );
  assert.ok(
    patrolScript.includes('select(.title == env.SEARCH_TITLE)'),
    'the select-tracker mode no longer matches the exact tracker title',
  );
});

test('the patrol workflow dedups through select-tracker at exactly nine sites', () => {
  // The third site is the clean-window resolution step (the #1238
  // folded finding, the console-kb spec 8 port): a clean window needs
  // the same single-select dedup to find the open tracker before
  // posting the all-clear, so it rides the shared mode like the burst
  // and liveness legs. The fourth site is the funnel job's tracker
  // check (issue #1287's workflow half): the Contribute-funnel class's
  // dedup rides the same single-select mode so a same-titled pair can
  // never reach the comment step's issue_number (the #1245 shape). The
  // fifth site is the stuck-queued leg's alarm step (issue #1312's
  // folded telemetry variant, the workflow half of #1308's mode): the
  // run-that-never-starts class's tracker dedup rides the same
  // single-select mode so a multi-day zombie comments one issue
  // instead of filing one per day. The sixth site is the
  // merged-without-validation leg's alarm step (issue #1380's half 2,
  // the workflow half of the folded #1375): the
  // merged-fork-unvalidated-count class's tracker dedup rides the same
  // single-select mode so a multi-day residue comments one issue
  // instead of filing one per day. The seventh site is the
  // event-caller leg's alarm step (the fold on #1426, the workflow
  // half of the event-caller-failure-count mode): the
  // event-triggered reusable-caller class's tracker dedup rides the
  // same single-select mode so a multi-day outage comments one issue
  // instead of filing one per day. The eighth site is the
  // event-caller leg's all-clear step (issue #1446's workflow half,
  // the `Comment clean event-caller window` step): a clean window
  // needs the same single-select dedup to find the open tracker before
  // posting this class's all-clear, the same shape the burst
  // clean-window site holds. The ninth site is the stuck-inprogress
  // leg's alarm step (issue #1544's workflow half): the
  // finished-jobs residue class's tracker dedup rides the same
  // single-select mode so a multi-week residue comments one issue
  // instead of filing one per day.
  const count = invocationSegments(patrol).length;
  assert.equal(count, 9, `startup-failure-patrol.yml invokes select-tracker at ${count} sites; expected 9 (burst + liveness + clean-window + funnel + stuck-queued + merged-fork-unvalidated + event-caller alarm + event-caller all-clear + stuck-inprogress alarm)`);
});

test('the monitor workflow dedups through select-tracker at exactly two sites', () => {
  const count = invocationSegments(monitor).length;
  assert.equal(count, 2, `workflow-failure-issue.yml invokes select-tracker at ${count} sites; expected 2 (open-issue + close-on-recovery)`);
});

test('every select-tracker call site exports SEARCH_TITLE first', () => {
  for (const [name, text] of [['startup-failure-patrol.yml', patrol], ['workflow-failure-issue.yml', monitor]]) {
    const sites = invocationSegments(text);
    assert.ok(sites.length > 0, `${name} carries no select-tracker invocation at all`);
    for (const site of sites) {
      // The export must sit in the same run block as the invocation:
      // after the block's `run: |` marker and before the call. The
      // 400-char window spans the block start even with a long export
      // line plus the comment lines the steps carry.
      const blockStart = site.before.lastIndexOf('run: |');
      const block = site.before.slice(blockStart === -1 ? site.before.length - 400 : blockStart);
      assert.ok(
        /export SEARCH_TITLE=/.test(block),
        `${name} calls select-tracker without exporting SEARCH_TITLE in the same run block (the mode would exit 1 on the missing env var)`,
      );
    }
  }
});

test('every job that invokes select-tracker checks the repository out first', () => {
  // The extraction replaced inline `gh issue list` calls (which need no
  // checkout - gh talks to the API, not the disk) with an invocation of a
  // script that lives in the repository tree. The first version of the
  // extraction landed without checkout steps in workflow-failure-issue.yml:
  // nothing failed at review time, and at runtime every monitor run would
  // have died on "No such file or directory" - the alerting layer going
  // dark on the exact failures it exists to report. A job that calls the
  // mode MUST carry a checkout step before the call.
  for (const [name, text] of [['startup-failure-patrol.yml', patrol], ['workflow-failure-issue.yml', monitor]]) {
    for (const site of invocationSegments(text)) {
      const before = site.before;
      const blockStart = before.lastIndexOf('run: |');
      assert.ok(blockStart !== -1, `${name} invokes select-tracker outside a run block`);
      // Walk back to the owning job's `steps:` marker; the checkout must
      // sit between it and the invoking run block.
      const stepsStart = before.lastIndexOf('steps:', blockStart);
      assert.ok(stepsStart !== -1, `${name} invokes select-tracker in a job with no steps: marker`);
      const jobSteps = before.slice(stepsStart, blockStart);
      assert.ok(
        /actions\/checkout@/.test(jobSteps),
        `${name} invokes select-tracker in a job with no checkout step; the mode lives in the repository tree and the job fails at runtime with "No such file or directory"`,
      );
    }
  }
});

test('no dedup site keeps an inline gh issue list selection (the four-copy #1244 class)', () => {
  // The inline shape #1244 pasted at four sites: a `gh issue list` whose
  // --jq filters on env.SEARCH_TITLE. Any reappearance is a new drifting
  // copy that the single-tested-place mode was extracted to prevent
  // (issue #1245).
  for (const [name, text] of [['startup-failure-patrol.yml', patrol], ['workflow-failure-issue.yml', monitor]]) {
    const inline = (text.match(/gh issue list/g) || []).length;
    assert.equal(inline, 0, `${name} carries ${inline} inline 'gh issue list' dedup site(s); the selection must go through scripts/startup_failure_patrol.sh select-tracker`);
  }
});

test('the monitor and the patrol share the same selection (copy identity)', () => {
  // The identity gate: both workflows call the SAME script path in the
  // invocation shape the count and export tests anchor to. A site that
  // swaps in a different selector (a copied script, a new inline block)
  // breaks this assertion even if its behavior looks equivalent.
  for (const [name, text] of [['startup-failure-patrol.yml', patrol], ['workflow-failure-issue.yml', monitor]]) {
    const sites = invocationSegments(text);
    assert.ok(
      sites.length > 0 && sites.every((s) => s.call === 'scripts/startup_failure_patrol.sh select-tracker'),
      `${name} no longer dedups through the shared select-tracker mode`,
    );
  }
});

// The option-A class gate for issue #1335 (the console #25766 family,
// accepted by the owner's option-A ruling): the outcome record's action
// legs must be derivable from the workflow's real filing steps, not
// hand-maintained per record. Every job in startup-failure-patrol.yml
// that emits a *-summary record (patrol, liveness, funnel) carries at
// least one step whose run block files on a tracker (`gh issue comment`
// or `gh issue create`), and each such job's summary step must bind an
// action-leg env that can name that filing - a job whose filing steps
// are unbound records `action:"unknown"` one second after doing
// something, which is exactly the detection-without-record shape all
// five sibling instances of the class shared (found by a person reading
// a log, never by CI; this gate is the check that closes the class in
// this repository).
//
// The derivation is keyed on the workflow's own text, the same
// both-directions shape the wiring-drift family uses (stuck-queued,
// funnel-guard, registry-drift-summary): the set of filing steps is
// read from the jobs as written, the set of action bindings from the
// summary steps as written, and the script's env reads from the summary
// modes as written. A new filing step added to a record-emitting job
// without a binding that can name it fails here; a binding removed
// while its job still files fails here; an action leg removed from the
// script while the workflow still binds its env fails here too.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPatrolScript } from './patrol_script_text.mjs';
import test from 'node:test';

const workflow = readFileSync(
  new URL('../.github/workflows/startup-failure-patrol.yml', import.meta.url),
  'utf8',
);
const script = readPatrolScript();

// ── Parsing: split the workflow into top-level jobs ──
// The workflow's jobs are two-space-indented keys under `jobs:`; a
// job's body runs until the next two-space key at the same depth.
const jobsText = workflow.split('\njobs:', 2)[1] || '';
const jobBlocks = {};
let currentJob = null;
for (const line of jobsText.split('\n')) {
  const jobMatch = line.match(/^  ([a-z][a-z0-9-]*):(?:\s.*)?$/);
  if (jobMatch) {
    currentJob = jobMatch[1];
    jobBlocks[currentJob] = [];
    continue;
  }
  if (currentJob !== null && line.startsWith('  ')) {
    jobBlocks[currentJob].push(line);
  }
}

// ── Parsing: a job's steps, with names ──
// Steps are four-space `run:`-carrying blocks; the `- name:` line above
// each names it. A job's block is scanned for `gh issue comment` or
// `gh issue create` in a run block (the filing commands).
const jobFiles = (job) =>
  jobBlocks[job]
    ? jobBlocks[job].join('\n').includes('gh issue comment') ||
      jobBlocks[job].join('\n').includes('gh issue create')
    : false;

// The record-emitting jobs: those whose summary step runs one of the
// script's *-summary modes.
const SUMMARY_MODES = ['patrol-summary', 'liveness-summary', 'funnel-summary'];
const recordJobs = Object.keys(jobBlocks).filter((job) =>
  SUMMARY_MODES.some((mode) => jobBlocks[job].join('\n').includes(mode)),
);

// The action-leg env name a summary mode's action leg reads (from the
// script's own env reads): mode -> the env var whose value lands on the
// record's action/stuck_action leg.
// UNVALIDATED_ACTION joined this map with issue #1400's wiring: the
// patrol job's unvalidated step files on a tracker, and its summary
// step now binds UNVALIDATED_ACTION from that step's action output
// (the step moved above the summary step in the same change), so the
// static every-filing-job-binds rule covers it like every other arm.
const MODE_ACTION_ENV = {
  'patrol-summary': ['PATROL_ACTION', 'STUCK_ACTION', 'UNVALIDATED_ACTION', 'EVENT_CALLER_ACTION', 'STUCK_INPROGRESS_ACTION'],
  'liveness-summary': ['LIVENESS_ACTION'],
  'funnel-summary': ['FUNNEL_ACTION'],
};

// The summary step's env-binding line for a given env name: a
// non-comment executed line `NAME: ${{ ... }}` inside the job.
const jobBindsEnv = (job, envName) =>
  jobBlocks[job].some(
    (line) =>
      line.trim() !== '' &&
      !line.trim().startsWith('#') &&
      line.includes(`${envName}:`),
  );

// The script's summary mode actually reads the env: the case arm plus
// a real read - either the bare `${ENV:-unknown}` fallback (the
// pre-#1375 shape, still valid for a leg with no vocabulary) or the
// validate_action_leg guard invocation (the fold on #1375's shape,
// which reads the env and maps off-vocabulary values to query_error),
// not merely a comment mentioning it.
const scriptReadsEnv = (envName) =>
  script.includes(`\${${envName}:-unknown}`) ||
  script.includes(`validate_action_leg ${envName} `);

// ── The gate: every record-emitting job with a filing step binds an
// action-leg env that can name that filing, and the script reads it ──

test('the workflow has record-emitting jobs to guard', () => {
  assert.ok(
    recordJobs.length >= 3,
    `expected the patrol, liveness and funnel jobs to emit summary records (found: ${recordJobs.join(', ')}); this gate exists to hold their action legs to their filing steps`,
  );
});

for (const job of recordJobs) {
  test(`job ${job} files on a tracker`, () => {
    // The premise of the gate: every record-emitting job in this
    // workflow carries at least one filing step. A job that stopped
    // filing would need its record to drop the action leg in the same
    // change; this pin makes that flip visible.
    assert.equal(
      jobFiles(job),
      true,
      `job ${job} emits a summary record but has no gh issue comment/create step; either it gained a filing step (fine, the binding pins below it) or it no longer files and its action leg is dead weight - resolve the change in one place`,
    );
  });

  const mode = SUMMARY_MODES.find((m) => jobBlocks[job].join('\n').includes(m));
  const envs = MODE_ACTION_ENV[mode] || [];
  for (const envName of envs) {
    test(`job ${job} binds ${envName} for its record's action leg`, () => {
      assert.equal(
        jobBindsEnv(job, envName),
        true,
        `job ${job} files on a tracker but its summary step does not bind ${envName}: a run that files records action "unknown" one second after doing it - the exact detection-without-record shape issue #1335 filed (a filing step's job must have an action-leg binding that can name the filing)`,
      );
    });

    test(`the script's ${mode} mode reads ${envName}`, () => {
      assert.equal(
        scriptReadsEnv(envName),
        true,
        `the workflow binds ${envName} in job ${job} but scripts/startup_failure_patrol.sh does not read it through \${${envName}:-unknown}: the binding is dead and the action leg cannot reach the record`,
      );
    });
  }
}

// ── The inverse arm: a binding whose env the script no longer reads ──
// Pin every `<JOB>_ACTION` env the workflow binds to a summary mode the
// script carries, so a workflow edit adding a binding for an env the
// script dropped (or never had) fails here rather than reading unknown
// on every run.

test('every workflow-bound action env is one the script reads', () => {
  const boundEnvs = [];
  for (const job of Object.keys(jobBlocks)) {
    for (const line of jobBlocks[job]) {
      if (line.trim().startsWith('#')) continue;
      const m = line.match(/^\s*([A-Z]+_ACTION):\s/);
      if (m) boundEnvs.push(m[1]);
    }
  }
  assert.ok(boundEnvs.length > 0, 'the workflow must bind at least one action env');
  for (const envName of new Set(boundEnvs)) {
    assert.equal(
      scriptReadsEnv(envName),
      true,
      `the workflow binds ${envName} but scripts/startup_failure_patrol.sh reads no \${${envName}:-unknown}: a dead binding reads unknown on every run (the inverse half of the #1335 gate)`,
    );
  }
});

// ── The stuck arm's pair coherence is wired in the script (the
// option-A leg the mcp #1595 shape contributes) ──

test('the patrol-summary mode refuses incoherent status/action pairs', () => {
  // The vocabulary refusal plus the three pair-coherence arms: a
  // clean window cannot carry a filing action, a stuck window cannot
  // carry none, a query_error window cannot carry a measured action.
  // Keyed on the script's own refusal messages so a wording change
  // fails here loudly rather than silently dropping an arm.
  assert.match(
    script,
    /a clean STUCK_STATUS requires STUCK_ACTION none or unknown/,
    'the patrol-summary mode must keep its clean-window coherence arm: a clean measurement paired with a filing action is a broken hand-off between the stuck step\'s branches',
  );
  assert.match(
    script,
    /a stuck STUCK_STATUS requires a filing STUCK_ACTION, not none/,
    'the patrol-summary mode must keep its stuck-window coherence arm: the arm that measured a zombie always files, so a stuck window recorded as none is the invisible-action shape this record exists to prevent',
  );
  assert.match(
    script,
    /a query_error STUCK_STATUS requires STUCK_ACTION unknown or query_error, never a measured action/,
    'the patrol-summary mode must keep its dead-query coherence arm: the dead query cannot have filed',
  );
});

test('the workflow writes the stuck action on every exit path its measurement selects', () => {
  // The stuck step's three action writes (none/comment/issue) each
  // precede the exit on their branch, and the summary step binds
  // STUCK_ACTION from the step output with the outcome mapping.
  // Keyed on the workflow's real text, both directions: the writes
  // and the binding must move together.
  const patrolBlock = jobBlocks.patrol.join('\n');
  const actionWrites = (patrolBlock.match(/echo "action=(none|comment|issue)" >> "\$GITHUB_OUTPUT"/g) || []);
  assert.ok(
    actionWrites.length >= 3,
    `the patrol job's stuck step must write action=none, action=comment and action=issue on their branches (found ${actionWrites.length} action writes): a branch that exits without writing leaves the record's action leg unknown for a measured window`,
  );
  assert.match(
    patrolBlock,
    /STUCK_ACTION: \$\{\{ steps\.stuck\.outputs\.action \|\|/,
    'the patrol job\'s summary step must bind STUCK_ACTION from the stuck step\'s output: without the binding every run reads unknown and the filing is invisible',
  );
});

test('the record carries the stuck action leg beside its measurement legs', () => {
  // The byte-shape pin the stuck-queued-wiring-drift suite also holds;
  // restated here because this suite is the class gate for the action
  // legs specifically: the printf's stuck block is status, count,
  // action - measurement legs first, action last - and the
  // unvalidated block (issue #1400) follows the same status, count,
  // action shape after it, before lookback_hours.
  assert.match(
    script,
    /"stuck_status":"%s","stuck_run_count":"%s","stuck_action":"%s","unvalidated_status":"%s","unvalidated_run_count":"%s","unvalidated_action":"%s","event_caller_status":"%s","event_caller_run_count":"%s","event_caller_action":"%s","stuck_inprogress_status":"%s","stuck_inprogress_run_count":"%s","stuck_inprogress_action":"%s","lookback_hours":"%s","action":"%s"/,
    'the patrol-summary record must keep its stuck, unvalidated, event-caller and stuck-inprogress blocks in the status, count, action order with the burst action leg after lookback_hours',
  );
});

// ── The unvalidated arm's legs (issue #1400, the docs #7929 sibling's
// shape): the third window the patrol job measures got its record legs
// after the stuck window's, and its workflow-side env bindings landed
// with issue #1400's wiring (the summary step moved after the
// unvalidated step, which sat below it before). Both directions are
// held here the way stuckActionBoundInWorkflow holds the stuck arm's
// binding: while the workflow binds nothing, the script must default
// honestly (unknown, never clean/0/none) and no doc may claim a bound
// leg; once the binding lands, it must stay.
const unvalidatedLegsBoundInWorkflow = () =>
  workflow
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes('UNVALIDATED_STATUS'));

test('the record carries the unvalidated legs the script documents', () => {
  // The three legs in the summary printf, not merely a comment
  // mentioning them (the family's standard keying).
  assert.match(
    script,
    /"unvalidated_status":"%s","unvalidated_run_count":"%s","unvalidated_action":"%s"/,
    'the patrol-summary record must carry unvalidated_status/unvalidated_run_count/unvalidated_action (issue #1400): the third window the patrol job measures had no legs, so a detected unvalidated window that exited 1 after filing left the record reading status pass',
  );
  // The vocabulary constant exists and the leg routes through the
  // shared guard (the fold-on-#1375 contract).
  assert.match(
    script,
    /UNVALIDATED_ACTION_VOCABULARY='none comment issue unknown query_error'/,
    'the unvalidated action leg needs its vocabulary constant (the two filing branches plus none for the measured-clean branch, unknown and the query_error refusal word)',
  );
  assert.match(
    script,
    /validate_action_leg UNVALIDATED_ACTION "\$UNVALIDATED_ACTION_VOCABULARY"/,
    'patrol-summary must route the unvalidated action leg through the vocabulary guard: a bare read emits a typo\'d binding verbatim at exit 0 (the fold on #1375 finding class)',
  );
  // The absent-measurement defaults: unknown, never clean/0/none.
  assert.match(
    script,
    /unvalidated_status="\$\{UNVALIDATED_STATUS:-unknown\}"/,
    'the unvalidated status leg must default to the literal unknown so an absent (or not-yet-landed) binding can never read as a measured clean window',
  );
  assert.match(
    script,
    /unvalidated_run_count="\$\{UNVALIDATED_RUN_COUNT:-unknown\}"/,
    'the unvalidated count leg must default to the literal unknown so an absent binding can never read as a clean zero',
  );
});

test('the unvalidated pair-coherence arms stay in patrol-summary', () => {
  // The three refusal messages the shell regression suite exercises;
  // each names its pair so a wording change fails here loudly rather
  // than silently dropping an arm.
  assert.match(
    script,
    /a clean UNVALIDATED_STATUS requires UNVALIDATED_ACTION none or unknown/,
    'patrol-summary must keep its unvalidated clean-window coherence arm: a clean measurement paired with a filing action is a broken hand-off between the unvalidated step\'s branches',
  );
  assert.match(
    script,
    /a detected UNVALIDATED_STATUS requires a filing UNVALIDATED_ACTION, not none/,
    'patrol-summary must keep its unvalidated detected-window coherence arm: the arm that measured an unvalidated window always files, so a detected window recorded as none is the invisible-action shape this record exists to prevent',
  );
  assert.match(
    script,
    /a query_error UNVALIDATED_STATUS requires UNVALIDATED_ACTION unknown or query_error, never a measured action/,
    'patrol-summary must keep its unvalidated dead-query coherence arm: the dead query cannot have filed',
  );
});

// ── The event-caller arm's legs (the fold on #1426, the kb #4311
// port, the #1400 shape on the fourth window): the event-caller
// window the patrol job measures got its record legs after the
// unvalidated window's, and its workflow-side env bindings land with
// the same change. Both directions are held here the way the
// unvalidated legs are held above.
test('the record carries the event-caller legs the script documents', () => {
  // The three legs in the summary printf, not merely a comment
  // mentioning them (the family's standard keying).
  assert.match(
    script,
    /"event_caller_status":"%s","event_caller_run_count":"%s","event_caller_action":"%s"/,
    'the patrol-summary record must carry event_caller_status/event_caller_run_count/event_caller_action (the fold on #1426): the fourth window the patrol job measures had no legs, so a detected event-caller window that exited 1 after filing left the record reading status pass',
  );
  // The vocabulary constant exists and the leg routes through the
  // shared guard (the fold-on-#1375 contract).
  assert.match(
    script,
    /EVENT_CALLER_ACTION_VOCABULARY='none comment issue unknown query_error'/,
    'the event-caller action leg needs its vocabulary constant (the two filing branches plus none for the measured-clean branch, unknown and the query_error refusal word)',
  );
  assert.match(
    script,
    /validate_action_leg EVENT_CALLER_ACTION "\$EVENT_CALLER_ACTION_VOCABULARY"/,
    'patrol-summary must route the event-caller action leg through the vocabulary guard: a bare read emits a typo\'d binding verbatim at exit 0 (the fold on #1375 finding class)',
  );
  // The absent-measurement defaults: unknown, never clean/0/none.
  assert.match(
    script,
    /event_caller_status="\$\{EVENT_CALLER_STATUS:-unknown\}"/,
    'the event-caller status leg must default to the literal unknown so an absent (or not-yet-landed) binding can never read as a measured clean window',
  );
  assert.match(
    script,
    /event_caller_run_count="\$\{EVENT_CALLER_RUN_COUNT:-unknown\}"/,
    'the event-caller count leg must default to the literal unknown so an absent binding can never read as a clean zero',
  );
});

test('the event-caller pair-coherence arms stay in patrol-summary', () => {
  // The three refusal messages the shell regression suite exercises;
  // each names its pair so a wording change fails here loudly rather
  // than silently dropping an arm.
  assert.match(
    script,
    /a clean EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION none or unknown/,
    'patrol-summary must keep its event-caller clean-window coherence arm: a clean measurement paired with a filing action is a broken hand-off between the event-caller step\'s branches',
  );
  assert.match(
    script,
    /a detected EVENT_CALLER_STATUS requires a filing EVENT_CALLER_ACTION, not none/,
    'patrol-summary must keep its event-caller detected-window coherence arm: the arm that measured an event-caller window always files, so a detected window recorded as none is the invisible-action shape this record exists to prevent',
  );
  assert.match(
    script,
    /a query_error EVENT_CALLER_STATUS requires EVENT_CALLER_ACTION unknown or query_error, never a measured action/,
    'patrol-summary must keep its event-caller dead-query coherence arm: the dead query cannot have filed',
  );
});

test('the workflow writes the event-caller action on every exit path its measurement selects', () => {
  // The event-caller step's three action writes (none/comment/issue)
  // each precede the exit on their branch, and the summary step
  // binds EVENT_CALLER_ACTION from the step output with the outcome
  // mapping. Keyed on the workflow's real text, both directions: the
  // writes and the binding must move together.
  const patrolBlock = jobBlocks.patrol.join('\n');
  // Slice to the event-caller step's own run block (the step sits
  // between the unvalidated step and the summary step): the action
  // writes counted here are the ones after its invocation line.
  const ecInvoke = patrolBlock.indexOf('startup_failure_patrol.sh event-caller-failure-count');
  assert.ok(
    ecInvoke >= 0,
    'the patrol job must carry an executed event-caller-failure-count invocation for its action writes to exist (the fold on #1426 workflow half)',
  );
  const ecSpan = patrolBlock.slice(ecInvoke, patrolBlock.indexOf('Write patrol outcome record', ecInvoke));
  const actionWrites = ecSpan.match(/echo "action=(none|comment|issue)" >> "\$GITHUB_OUTPUT"/g) || [];
  assert.ok(
    actionWrites.length >= 3,
    `the patrol job's event-caller step must write action=none, action=comment and action=issue on their branches (found ${actionWrites.length} action writes in the step's span): a branch that exits without writing leaves the record's action leg unknown for a measured window`,
  );
  assert.match(
    patrolBlock,
    /EVENT_CALLER_ACTION: \$\{\{ steps\.event-caller\.outputs\.action \|\|/,
    'the patrol job\'s summary step must bind EVENT_CALLER_ACTION from the event-caller step\'s output: without the binding every run reads unknown and the filing is invisible',
  );
  assert.match(
    patrolBlock,
    /EVENT_CALLER_STATUS: \$\{\{ steps\.event-caller\.outputs\.status \|\|/,
    'the patrol job\'s summary step must bind EVENT_CALLER_STATUS from the event-caller step\'s output: without the binding a measured window reads unknown on every run',
  );
  assert.match(
    patrolBlock,
    /EVENT_CALLER_RUN_COUNT: \$\{\{ steps\.event-caller\.outputs\.count \|\|/,
    'the patrol job\'s summary step must bind EVENT_CALLER_RUN_COUNT from the event-caller step\'s output: without the binding a measured count reads unknown on every run',
  );
});

test('the unvalidated leg wiring state cannot lie in either direction', () => {
  // While the workflow binds no UNVALIDATED_* env, the runbook must
  // say the workflow half is missing (every run reads unknown, the
  // honest not-bound reading) - and once a workflows-capable lane
  // lands the binding, the caveat must drop in the same change.
  const runbook = readFileSync(
    new URL('../runbooks/scheduled-scan-alert-gap/detector-classes.md', import.meta.url),
    'utf8',
  );
  const section = runbook
    .split('## A merge no check ever ran for (merged-without-validation class)', 2)[1]
    ?.split('\n## ', 1)[0];
  assert.ok(
    section,
    'the merged-without-validation section must exist (the wiring drift suite pins it; this gate reads it for the record paragraph)',
  );
  if (unvalidatedLegsBoundInWorkflow()) {
    assert.doesNotMatch(
      section.replace(/\s+/g, ' '),
      /lands with a workflows-capable lane/,
      'startup-failure-patrol.yml now binds the UNVALIDATED_* legs, so the merged-without-validation section must drop the workflow-half-remaining caveat and describe the bound state in the same change (the #1281 flip shape; issue #1400)',
    );
  } else {
    assert.match(
      section.replace(/\s+/g, ' '),
      /lands with a workflows-capable lane/,
      'while no executed line of startup-failure-patrol.yml binds the UNVALIDATED_* legs, the merged-without-validation section must say the workflow half lands with a workflows-capable lane: a reader who assumes the legs are bound on every run reads unknown as a not-measured when the record says exactly that',
    );
  }
});

// ── The value half (the fold on #1375, the kb #4238 class port) ──
// The structural half above derives the set of action-leg bindings
// from the workflow's filing steps; the value half holds what those
// bindings may contain. The stuck arm's leg got the value half with
// #1335's option A (vocabulary + pair coherence); the run-wide and
// sibling-job legs carried none - a typo'd binding or a crossed
// status/action pair emitted verbatim at exit 0 - until the kb
// sibling's #4239 (merged 2026-12-14) generalized the class and this
// port followed. These pins hold the three vocabularies and every
// coherence refusal to the script, keyed on the refusal messages the
// regression suite exercises, so an arm cannot be dropped while the
// mode survives.

test('the script ships an action-leg vocabulary for every record-emitting job', () => {
  assert.match(
    script,
    /PATROL_ACTION_VOCABULARY='none comment issue clean_window unknown query_error'/,
    'the patrol-summary record\'s run-wide action leg needs its vocabulary constant (the four values the burst arm\'s steps write, plus unknown and the query_error refusal word): a typo\'d workflow binding must map to query_error, not emit verbatim (the fold on #1375)',
  );
  assert.match(
    script,
    /LIVENESS_ACTION_VOCABULARY='none comment issue unknown query_error'/,
    'the liveness-summary record\'s action leg needs its vocabulary constant (the liveness job\'s clean-branch none write plus its two filings): the same refusal arm every status leg carries (the fold on #1375)',
  );
  assert.match(
    script,
    /FUNNEL_ACTION_VOCABULARY='none comment issue unknown query_error'/,
    'the funnel-summary record\'s action leg needs its vocabulary constant (the funnel job\'s two filings plus none, the clean-branch write whose workflow half is spec\'d on #1375): the same refusal arm every status leg carries (the fold on #1375)',
  );
});

test('each summary mode routes its action leg through the vocabulary guard', () => {
  // Keyed on the guard invocation itself, so a mode that reverts to
  // the bare ${ENV:-unknown} read emits unguarded again and fails
  // here (the exact pre-#1375 state, verified live: PATROL_ACTION=comet
  // emitted at exit 0 on main).
  assert.match(
    script,
    /validate_action_leg PATROL_ACTION "\$PATROL_ACTION_VOCABULARY"/,
    'patrol-summary must route its run-wide action leg through the vocabulary guard: the bare read emitted a typo\'d binding verbatim at exit 0 (the fold on #1375 finding)',
  );
  assert.match(
    script,
    /validate_action_leg LIVENESS_ACTION "\$LIVENESS_ACTION_VOCABULARY"/,
    'liveness-summary must route its action leg through the vocabulary guard (the fold on #1375)',
  );
  assert.match(
    script,
    /validate_action_leg FUNNEL_ACTION "\$FUNNEL_ACTION_VOCABULARY"/,
    'funnel-summary must route its action leg through the vocabulary guard (the fold on #1375)',
  );
});

test('the run-wide status/action pair coherence arms stay in patrol-summary', () => {
  // The three refusal messages the shell regression suite exercises
  // for the run-wide leg; each names its pair so a wording change
  // fails here loudly rather than silently dropping an arm.
  assert.match(
    script,
    /a pass status requires PATROL_ACTION none, clean_window or unknown/,
    'patrol-summary must keep its clean-window coherence arm: the burst arm\'s clean window only reaches the clean_window/none branches, so a filing action paired with pass is a crossed pair (the fold on #1375)',
  );
  assert.match(
    script,
    /a burst status requires a filing PATROL_ACTION, not none/,
    'patrol-summary must keep its burst-window coherence arm: the arm that measured a burst always files, so a burst window recorded as none is the invisible-filing shape this record exists to prevent (the fold on #1375)',
  );
  assert.match(
    script,
    /a query_error status requires PATROL_ACTION unknown or query_error, never a measured action/,
    'patrol-summary must keep its dead-query coherence arm: the dead list query cannot have filed (the fold on #1375)',
  );
});

test('the liveness and funnel records carry their own pair coherence arms', () => {
  assert.match(
    script,
    /a pass LIVENESS_STATUS requires LIVENESS_ACTION none or unknown/,
    'liveness-summary must keep its clean-window coherence arm: the liveness job\'s clean branch writes LIVENESS_ACTION=none, so a filing action paired with pass is a crossed pair (the fold on #1375)',
  );
  assert.match(
    script,
    /a late LIVENESS_STATUS requires a filing LIVENESS_ACTION, not none/,
    'liveness-summary must keep its late-window coherence arm: the arm that measured a late workflow always files (the fold on #1375)',
  );
  assert.match(
    script,
    /a pass FUNNEL_STATUS requires FUNNEL_ACTION none or unknown/,
    'funnel-summary must keep its clean-window coherence arm: only a stale window reaches the filing steps, so a filing action paired with pass is a crossed pair (the fold on #1375)',
  );
  assert.match(
    script,
    /a stale FUNNEL_STATUS requires a filing FUNNEL_ACTION, not none/,
    'funnel-summary must keep its stale-window coherence arm: the arm that measured a stale window always files (the fold on #1375)',
  );
});

test('the funnel vocabulary ships the clean-branch none write ahead of its workflow half', () => {
  // The workflow half (the FUNNEL_ACTION=none line on the check
  // step's stale=false branch) landed with #1380's workflow half, so
  // the vocabulary's pre-landing acceptance of `none` now matches a
  // write the workflow really makes. The pass+unknown acceptance
  // stays stated for the by-hand run that binds nothing (the honest
  // absent-measurement reading, never refused).
  assert.match(
    script,
    /a pass window accepts none or unknown/,
    'the funnel-summary documentation must keep the pass+unknown acceptance stated: the by-hand run that binds nothing reads unknown, and refusing it would break every by-hand invocation (the vocabulary shipped ahead of the #1380 write and the acceptance stays for the by-hand shape)',
  );
  // The negative space, held by the workflow's own text: whether an
  // executed line writes FUNNEL_ACTION=none decides which way the
  // runbook sentence and the script/suite comments below must read
  // (all three flip in the same change as the write, the #1372
  // lesson: the pinned surfaces flip and the unpinned ones go stale).
  const funnelWritesNone = workflow
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes("FUNNEL_ACTION=none"));
  const runbook = readFileSync(
    new URL('../runbooks/scheduled-scan-alert-gap/detector-classes.md', import.meta.url),
    'utf8',
  );
  const funnelRecordSection = runbook
    .split('### The funnel job\'s outcome record', 2)[1]
    ?.split('\n### ', 1)[0];
  if (funnelWritesNone) {
    assert.ok(
      funnelRecordSection !== undefined && !/quiet path leaves it unset/.test(funnelRecordSection),
      'startup-failure-patrol.yml now writes FUNNEL_ACTION=none on the clean branch, so the funnel record section must drop the "quiet path leaves it unset" sentence and name the write in the same change (the #1281 flip shape; the fold on #1375)',
    );
  } else {
    assert.ok(
      funnelRecordSection !== undefined && /quiet path leaves it unset/.test(funnelRecordSection),
      'while no executed line of startup-failure-patrol.yml writes FUNNEL_ACTION=none, the funnel record section must keep documenting the quiet-path-unset state and the live unknown reading - the runbook is the triager\'s how-to-read for the record (the fold on #1375)',
    );
  }
});

test('the script and suite comments cannot teach an unlanded FUNNEL_ACTION=none write once it lands', () => {
  // Issue #1385, the surface the runbook pin above missed at the
  // #1380 landing: the wiring commit flipped the runbook section
  // (the surface the pin above covers) but left the patrol script's
  // own comment surfaces - the funnel-summary mode's vocabulary and
  // coherence comments, the env-var catalogue, the mode catalogue
  // header - and the suite's case comment still saying the
  // write was spec'd and unlanded, "until the workflow half lands"
  // and "the check step's stale=false branch writes no action" as
  // LIVE fact one merge after the write landed. These comments are
  // the contract a maintainer reads when editing the mode next, the
  // same role the SLO 20 note plays for stuck_action (#1372). The
  // same both-directions key applies: while the workflow writes it,
  // no comment may say the write is unlanded or the live clean
  // reading is unknown; while it does not, the comments must keep
  // the caveat. The suite read targets the #1382 per-mode split's
  // funnel-summary part (scripts/patrol-suite/funnel-summary.test.sh),
  // where the flat suite's funnel case comment now lives.
  const suite = readFileSync(
    new URL('../scripts/patrol-suite/funnel-summary.test.sh', import.meta.url),
    'utf8',
  );
  const funnelWritesNone = workflow
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes("FUNNEL_ACTION=none"));
  // The stale sentences, in the shapes the #1380 pre-landing
  // comments carried (keyed on phrases that cannot appear in the
  // flipped text by accident: each names the write as not yet real).
  const staleScriptPhrases = [
    /until the workflow half lands/,
    /until the FUNNEL_ACTION=none workflow write lands/,
    /workflow half is spec'd on #1375 for a workflows-capable lane/,
    /branch writes no action/,
  ];
  const staleSuitePhrases = [
    /not yet\s+landed/,
    /until it lands \(the check/,
  ];
  if (funnelWritesNone) {
    for (const phrase of staleScriptPhrases) {
      assert.doesNotMatch(
        script,
        phrase,
        `startup-failure-patrol.yml writes FUNNEL_ACTION=none on the clean branch but the patrol script still carries a comment teaching the write as unlanded (${phrase}): a reader editing the mode next would believe the clean branch writes nothing and the record's live clean reading is unknown (issue #1385, the #1372 class)`,
      );
    }
    for (const phrase of staleSuitePhrases) {
      assert.doesNotMatch(
        suite,
        phrase,
        `startup-failure-patrol.yml writes FUNNEL_ACTION=none on the clean branch but scripts/patrol-suite/funnel-summary.test.sh's case comment still teaches the write as unlanded (${phrase}): the suite comment is the contract a contributor extending the funnel-summary cases reads first (issue #1385, the #1372 class)`,
      );
    }
    assert.match(
      script,
      /the landed clean-branch write, #1380's\s*\n?\s*#?\s*workflow half/,
      'while the workflow writes FUNNEL_ACTION=none, the funnel-summary coherence comment must name the landed write: the positive pin holds the flipped state in place so the stale caveat cannot quietly return (issue #1385)',
    );
  } else {
    for (const phrase of staleScriptPhrases) {
      assert.match(
        script,
        phrase,
        `while no executed line of startup-failure-patrol.yml writes FUNNEL_ACTION=none, the script's funnel comments must keep the unlanded caveat (${phrase}): a reader who assumes the write exists reads unknown as a did-nothing on a measured window (issue #1385's inverse arm)`,
      );
    }
  }
});

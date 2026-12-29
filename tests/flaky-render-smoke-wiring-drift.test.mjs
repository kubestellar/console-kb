// Guards the wiring-state half of the masked-flaky detector (issue
// #1555, the green-run class: a `console-render-smoke.yml` run whose
// first-attempt Playwright test failure the CI retry erased, recorded
// only in the RENDER_SMOKE_SUMMARY record's tests_flaky leg that no
// alert reads): the flaky-render-smoke-count mode has landed in the
// patrol family with its fr1-fr15 regression section, but no workflow
// invokes it, and that state must stay DOCUMENTED: a reader who finds
// the masked-flaky section must see the caveat, not assume a nightly
// alarm exists. The mode exists because the class is live in this
// repository - the dashboard "nodes-overview" render test failed its
// first attempt with the identical React error #311 on 26 consecutive
// green runs (2026-12-23 through 2026-12-29) while every alert layer
// keyed on conclusion == 'failure' stayed silent - so a silent
// un-wiring here would re-open the exact blindness this repository's
// copy of the detector exists to close.
//
// The pin set covers every doc surface that states the class's
// coverage, the same both-directions shape the stuck-inprogress
// wiring pins (tests/stuck-inprogress-wiring-drift.test.mjs, the
// family this entry extends) and the stuck-queued pins use: while
// the step is absent, the caveat must stay; when the step lands,
// these same pins fail until the caveat drops in the same change, so
// the coverage claim can neither silently arrive before the wiring
// does nor silently disappear after it - the #1484 false-close class
// the wiring-pin family exists to prevent.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readPatrolScript } from './patrol_script_text.mjs';
import test from 'node:test';

const runbook = readFileSync(
  new URL('../runbooks/scheduled-scan-alert-gap/detector-classes.md', import.meta.url),
  'utf8',
);
const script = readPatrolScript();
const workflow = readFileSync(
  new URL('../.github/workflows/startup-failure-patrol.yml', import.meta.url),
  'utf8',
);
const slo = readFileSync(
  new URL('../runbooks/SLO.md', import.meta.url),
  'utf8',
);
const readme = readFileSync(
  new URL('../README.md', import.meta.url),
  'utf8',
);
const index = readFileSync(
  new URL('../runbooks/scheduled-scan-alert-gap/README.md', import.meta.url),
  'utf8',
);
const renderRunbook = readFileSync(
  new URL('../runbooks/render-smoke-ci-summary-gap.md', import.meta.url),
  'utf8',
);

// The masked-flaky section of the scheduled-scan runbook:
// everything below is pinned within one section so a heading rename
// fails loudly here first.
const maskedFlakySection = () =>
  runbook.split(
    '## A green run whose first-attempt failure the retry erased (masked-flaky class)',
    2,
  )[1]?.split('\n## ', 1)[0];

// A non-comment executed invocation of the mode in the workflow: a
// comment mentioning the mode does not wire it (the family's standard
// keying, from the stuck-queued, stuck-inprogress, funnel and
// liveness pins).
const wiredInWorkflow = () =>
  workflow
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes('flaky-render-smoke-count'));

// ── The tested half stays shipped and documented ──

test('the runbook documents the masked-flaky class with its guard mode', () => {
  const section = maskedFlakySection();
  assert.ok(
    section,
    'the runbook must keep a masked-flaky section (heading "A green run whose first-attempt failure the retry erased (masked-flaky class)"): without it the class whose live instance ran 26 consecutive green runs with a masked first-attempt failure has no documented detection path',
  );
  assert.match(
    section,
    /flaky-render-smoke-count/,
    'the masked-flaky section must name the flaky-render-smoke-count mode as the guard holding the class\'s streak count (issue #1555\'s script half)',
  );
  // The conclusion-keyed blind spot is the load-bearing "why" of
  // this section (every alert layer fires on conclusion == 'failure'
  // and a masked-flaky run is green), so pin it: dropping it makes
  // the section read as a duplicate of the flaky-count definition in
  // the SLO 15 record runbook.
  assert.match(
    section.replace(/\s+/g, ' '),
    /conclusion == 'failure'/,
    'the section must keep the conclusion-keyed blind-spot proof: every alert layer this repository runs keys on a run\'s conclusion, so a green run whose first attempt failed is invisible to all of them at once',
  );
  // The recorded instance's error signature is the discriminator a
  // responder greps for; pin its presence so the section keeps naming
  // what to look for in a run's flaky block.
  assert.match(
    section.replace(/\s+/g, ' '),
    /React error #311/,
    'the section must keep the recorded instance\'s error signature (Minified React error #311, the Rules-of-Hooks violation in the pinned console\'s node_status unified-card path): it is the string a responder greps a red flaky block for',
  );
});

test('the patrol script ships the flaky-render-smoke-count mode the runbook names', () => {
  assert.match(
    script,
    /flaky-render-smoke-count\)/,
    'the patrol script must keep the flaky-render-smoke-count mode; the runbook\'s masked-flaky section and the #1555 spec both name it',
  );
  // The dead-walk-reds-the-detector polarity is the mode's
  // load-bearing exit arm (a dead walk must never read as a clean
  // streak); pin the unparsable arm the regression suite exercises
  // so it cannot be dropped while the mode survives.
  assert.match(
    script,
    /flaky-render-smoke-count: unparsable run list/,
    'the mode must keep its fatal unparsable-run-list arm: a corrupt response reading as a clean streak is the failure shape the mode\'s exit-status note documents',
  );
  // The streak line is what distinguishes a detected window from a
  // bare ambiguous number on the two-line stdout contract (the fr1
  // and fr3 regression cases); pin its emitter so the line cannot be
  // dropped while the status line survives.
  assert.match(
    script,
    /flaky-render-smoke-count[\s\S]*flaky_streak=/,
    'the mode must keep its flaky_streak= line: the alarm branch belongs to the caller, and the streak line is how a non-zero count reads as the detected state rather than a bare number',
  );
});

test('the masked-flaky section carries the manual fallback command', () => {
  const section = maskedFlakySection();
  assert.ok(section, 'the masked-flaky section must exist');
  assert.match(
    section,
    /startup_failure_patrol\.sh flaky-render-smoke-count/,
    'the Detecting-it-manually block must invoke the patrol script\'s flaky-render-smoke-count mode: until the wiring lands (issue #1555) this command is the class\'s only detector',
  );
});

// ── The wiring state stays honest (the both-directions core) ──

test('the unwired state stays documented: the caveat names what is missing', () => {
  // While no executed workflow line invokes the mode, the section
  // must carry the not-yet-invoked caveat anchored to this entry's
  // own subject. Anchoring matters both ways: the runbook carries
  // several near-identical "not yet invoked/wired" clauses whose own
  // steps stay genuinely unwired, so an un-anchored assertNotRegex
  // would fail a sibling entry's correct pending clause on the day
  // this entry flips (the #1263/#892 anchored-pin lesson).
  if (wiredInWorkflow()) {
    return;
  }
  const section = maskedFlakySection();
  assert.ok(section, 'the masked-flaky section must exist');
  assert.match(
    section.replace(/\s+/g, ' '),
    /Until it lands, the manual check below is the class's only detector/,
    'while startup-failure-patrol.yml invokes no flaky-render-smoke-count, the section must say so: a reader who assumes a nightly alarm exists skips the manual check, and the 26-run masked streak this class was filed over is exactly the cost of that assumption',
  );
});

test('the wiring state cannot lie in the other direction either: no unwired caveat once the step lands', () => {
  // The inverse arm: if startup-failure-patrol.yml gains a step that
  // runs flaky-render-smoke-count, the caveat sentence must drop in
  // the same change (the stuck-queued/stuck-inprogress flip shape).
  // While the step is absent this assertion is vacuous; it exists so
  // the landing PR cannot add the step and leave the "until it lands"
  // claim behind.
  if (!wiredInWorkflow()) {
    return;
  }
  const section = maskedFlakySection();
  assert.ok(section, 'the masked-flaky section must exist');
  assert.doesNotMatch(
    section.replace(/\s+/g, ' '),
    /Until it lands, the manual check below is the class's only detector/,
    'startup-failure-patrol.yml now runs flaky-render-smoke-count, so the masked-flaky section must drop the not-yet-invoked caveat and describe the landed alarm step in the same change (the stuck-inprogress flip shape; issue #1555)',
  );
});

test('the wiring key ignores comment-only mentions of the mode', () => {
  // The family's standard keying: a comment line naming the mode is
  // documentation, not wiring. This pin holds the key itself, so a
  // future refactor of wiredInWorkflow cannot quietly start counting
  // comments as wiring and vacuously flip both direction pins.
  const commentedOnly = workflow
    .split('\n')
    .some((line) => line.trim().startsWith('#') && line.includes('flaky-render-smoke-count'));
  if (commentedOnly && !wiredInWorkflow()) {
    // A comment-only mention must leave the unwired state intact:
    // this is exactly the state the key must distinguish from a
    // wired one.
    const section = maskedFlakySection();
    assert.match(
      section.replace(/\s+/g, ' '),
      /Until it lands, the manual check below is the class's only detector/,
      'a comment-only workflow mention does not wire the mode: the unwired caveat must stay until an executed line invokes flaky-render-smoke-count',
    );
  }
});

// ── The SLO table and the README index carry the same wiring state ──
// The runbook section is the primary record, but three other doc
// surfaces state the class's coverage: runbooks/SLO.md's row 33 (row
// 32 is the stuck-inprogress class, the #1544 landing), the root
// README's runbooks table and the split runbook's index page. Each
// was the place a reader landed first in the stuck-queued (#1308),
// stuck-inprogress (#1544) and funnel (#1287) landings, and each
// went stale on its own in this repository's history, so all three
// get the same both-directions pin the runbook paragraph holds:
// while the workflow does not invoke the mode, they must say so; the
// PR that lands the alarm step flips all of them in the same change
// (with the runbook pins above), so no surface can claim live
// coverage that does not exist or hide live coverage that does.

test('SLO 33 tracks the class with the unwired state spelled out', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 33 |'));
  assert.ok(
    row,
    'the SLO table must have a row 33 for the masked-flaky class: the green-run streak count is a detection target with its own SLO, the same shape rows 20 (stuck-queued) and 32 (stuck-inprogress) hold for their classes',
  );
  assert.match(
    row,
    /flaky-render-smoke-count/,
    'SLO 33 must name the flaky-render-smoke-count mode as the tested half',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      row,
      /not met \(workflow half\)/,
      'startup-failure-patrol.yml now invokes flaky-render-smoke-count but SLO 33 still says the workflow half is not met; flip the row to the wired state in the wiring PR (issue #1555)',
    );
  } else {
    assert.match(
      row,
      /not met \(workflow half\)/,
      'SLO 33 must state that the workflow half is not met while no executed line of startup-failure-patrol.yml invokes flaky-render-smoke-count: the row would otherwise document live coverage that does not exist',
    );
  }
});

test('the SLO 33 status note matches the wiring state', () => {
  const note = slo
    .split('## Reviewing These SLOs', 2)[0]
    .split('- **SLO 33', 2)[1];
  assert.ok(
    note,
    'the SLO status notes must carry an SLO 33 entry: a row without a note is the half-documented state the stuck-queued landing had to follow up on',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      note,
      /not yet invoked/,
      'the workflow half landed but the SLO 33 note still says it is not yet invoked; flip the note with the wiring PR (issue #1555)',
    );
  } else {
    assert.match(
      note,
      /not yet invoked/,
      'the SLO 33 note must state the workflow half is not yet invoked while no executed line of startup-failure-patrol.yml invokes flaky-render-smoke-count',
    );
    assert.match(
      note,
      /flaky-render-smoke-count/,
      'the SLO 33 note must name the landed script half so the unwired claim names exactly what is missing',
    );
  }
});

test('the README runbooks table row matches the wiring state', () => {
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('| A green `console-render-smoke.yml` run keeps passing'));
  assert.ok(
    row,
    'the README Operational Runbooks table must carry the masked-flaky row: the table is the triage index a responder lands on first (issue #1348\'s finding was exactly a row missing or malformed here)',
  );
  assert.match(
    row,
    /flaky-render-smoke-count/,
    'the README row must name the flaky-render-smoke-count mode as the manual backstop command',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      row,
      /not yet wired/,
      'startup-failure-patrol.yml now invokes flaky-render-smoke-count but the README row still says the workflow half is not yet wired; flip the row with the wiring PR (issue #1555)',
    );
  } else {
    assert.match(
      row,
      /not yet wired/,
      'the README row must state that the workflow half is not yet wired while no executed line of startup-failure-patrol.yml invokes flaky-render-smoke-count: the row would otherwise send a responder looking for an alarm that does not exist',
    );
  }
});

test('the split runbook index lists the masked-flaky section', () => {
  // The index page is the entry point for the split runbook (issue
  // #1286 preserved every heading anchor in it); a section that
  // exists but is not indexed is unfindable from the index.
  assert.match(
    index,
    /masked-flaky class\)/,
    'the scheduled-scan-alert-gap index must list the masked-flaky section: a detector class missing from the index page is unfindable from the split runbook\'s own entry point',
  );
  assert.match(
    index,
    /detector-classes\.md#a-green-run-whose-first-attempt-failure-the-retry-erased-masked-flaky-class/,
    'the index entry must deep-link the section\'s real anchor',
  );
});

// ── The record-family cross-reference: the tests_flaky leg's
// documentation must point at the class that consumes it ──

test('the render-smoke record runbook keeps its flaky-leg row aware of the consumer', () => {
  // render-smoke-ci-summary-gap.md documents tests_flaky as a bare
  // count definition with no interpretation. A reader who lands
  // THERE first (the SLO 15 record's own runbook) must learn that a
  // streak of non-zero values is the masked-flaky class with its own
  // runbook section and detector, or the leg stays a number nobody
  // knows how to act on - the exact state the 26-run streak sat in.
  assert.match(
    renderRunbook,
    /masked-flaky/,
    'runbooks/render-smoke-ci-summary-gap.md must reference the masked-flaky class from its tests_flaky documentation: the count definition alone is what let a 26-run deterministic streak read as routine noise',
  );
});

// ── The walk-shape ratchet: the mode must keep reading the record ──

test('the mode keeps the streak walk anchored to the record line', () => {
  // The whole reason this mode exists: the tests_flaky leg is
  // recorded in the run's own RENDER_SMOKE_SUMMARY line, and no
  // other artifact carries it (the workflow stays green, the
  // conclusion carries nothing). This pin holds the mode's record
  // grep so a refactor cannot start counting Playwright's flaky
  // block from raw log text (unbounded, format-unstable) or - worse
  // - the run conclusion (which is exactly the blind spot).
  assert.match(
    script,
    /RENDER_SMOKE_SUMMARY/,
    'the flaky-render-smoke-count walk must keep reading the RENDER_SMOKE_SUMMARY record line: it is the only bounded, machine-readable carrier of the tests_flaky leg, and keying the walk on anything else (the conclusion, or raw Playwright log text) re-opens the class\'s blindness inside its own detector',
  );
  assert.match(
    script,
    /actions\/workflows\/console-render-smoke\.yml\/runs\?status=completed&per_page=\$\{flaky_runs_to_read\}/,
    'the walk must keep its run-list query bounded server-side by the walk size and scoped to the watched workflow: an unbounded or mis-scoped walk reads the wrong window or every run ever',
  );
});

// ── The walk-survival ratchet: the two review findings on the
// original landing (PR #1556 attempt 2) ──

test('the walk discriminates the zero-job run instead of dying on it', () => {
  // The review finding: status=completed carries no conclusion
  // filter, so a cancelled run whose job never started (the
  // concurrency group's cancel-in-progress on pull_request) or a
  // zero-job failure run (the merged-without-validation class)
  // enters the loop with an empty jobs array; a bare .jobs[0].id
  // projects jq's null, gh exits 0, and the numeric guard exits 1
  // with no streak line - killing the class's only working detector
  // during PR-heavy windows. The fix discriminates the empty array
  // INSIDE the projection (the ZERO_JOBS sentinel) and breaks the
  // streak on it. Pin the discriminator: dropping it restores the
  // exit-1-on-cancelled-run shape while every other assertion here
  // still passes (the regression suite's fr13/fr14 cases hold the
  // behavior; this pin holds the shape in the source the suite
  // reads).
  assert.match(
    script,
    /ZERO_JOBS/,
    'the jobs lookup must keep its zero-job discriminator (the ZERO_JOBS sentinel for an empty jobs array): without it a cancelled or never-started completed run projects jq\'s null, gh exits 0, and the numeric guard kills the walk as an unparsable job id - the exact PR-heavy-window outage the review finding records',
  );
  assert.match(
    script,
    /if \(\.jobs \| type\) == "array" and \(\.jobs \| length\) == 0/,
    'the zero-job discriminator must key on the jobs ARRAY being empty (type and length), not on a missing or null id: a response whose jobs array holds an entry without an id is a corrupt record leg and must stay fatal',
  );
});

test('the walk bound cannot exceed the per_page ceiling silently', () => {
  // The second review finding: the Actions runs endpoint clamps
  // per_page at 100 (verified live: per_page=150 returns exactly 100
  // runs), so a FLAKY_RUNS_TO_READ above 100 would silently walk
  // only the newest 100 while claiming to read more - an under-walk
  // that reads as a shorter streak or, on a clean window, as clean.
  // The fix refuses the over-100 bound loudly. Pin the refusal so a
  // refactor cannot drop it back to a silent clamp (the default 26
  // never hits the ceiling, so nothing else would catch it).
  assert.match(
    script,
    /FLAKY_RUNS_TO_READ must be at most 100/,
    'the walk must keep its over-100 FLAKY_RUNS_TO_READ refusal: the Actions runs endpoint clamps per_page at 100, and a larger bound silently walks only the newest 100 runs - an under-walk that reads as a shorter (or clean) streak',
  );
});

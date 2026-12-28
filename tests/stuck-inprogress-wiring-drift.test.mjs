// Guards the wiring-state half of the stuck-inprogress detector (issue
// #1544, the finished-jobs residue class: runs still `in_progress`
// whose jobs ran and completed while the run-level record never
// closed, the sibling of the stuck-queued class #1308): the
// stuck-inprogress-count mode has landed in the patrol family with its
// si1-si9 regression section, but no workflow invokes it, and that
// state must stay DOCUMENTED: a reader who finds the stuck-inprogress
// section must see the caveat, not assume a nightly alarm exists. The
// mode exists because the class is proven real in the org - console's
// Label Helper run 30165202220 sat five months `in_progress` behind a
// green job while console's own hourly patrol printed "No stuck
// workflow runs found" every hour (console #26612: that patrol queries
// the runs endpoint without the status filter, so it only ever
// inspects the newest 30 runs) - so a silent un-wiring here would
// re-open the exact blindness this repository's copy of the detector
// exists to close.
//
// The pin set covers every doc surface that states the class's
// coverage, the same both-directions shape the stuck-queued wiring
// pins (tests/stuck-queued-wiring-drift.test.mjs), the funnel pins
// (#1287) and the liveness record pins (#1281) use: while the step is
// absent, the caveat must stay; when the step lands, these same pins
// fail until the caveat drops in the same change, so the coverage
// claim can neither silently arrive before the wiring does nor
// silently disappear after it - the #1484 false-close class the
// wiring-pin family exists to prevent.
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

// The stuck-inprogress section of the scheduled-scan runbook:
// everything below is pinned within one section so a heading rename
// fails loudly here first.
const stuckSection = () =>
  runbook.split(
    '## A run whose jobs finished but which never left `in_progress` (stuck-inprogress class)',
    2,
  )[1]?.split('\n## ', 1)[0];

// A non-comment executed invocation of the mode in the workflow: a
// comment mentioning the mode does not wire it (the family's standard
// keying, from the stuck-queued, funnel and liveness pins).
const wiredInWorkflow = () =>
  workflow
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'))
    .some((line) => line.includes('stuck-inprogress-count'));

// ── The tested half stays shipped and documented ──

test('the runbook documents the stuck-inprogress class with its guard mode', () => {
  const section = stuckSection();
  assert.ok(
    section,
    'the runbook must keep a stuck-inprogress section (heading "A run whose jobs finished but which never left `in_progress` (stuck-inprogress class)"): without it the class console\'s five-month zombie proved real (#26612) has no documented detection path',
  );
  assert.match(
    section,
    /stuck-inprogress-count/,
    'the stuck-inprogress section must name the stuck-inprogress-count mode as the guard holding the class\'s count (issue #1544\'s script half)',
  );
  // The liveness-leg blind spot is the load-bearing "why" of this
  // section (a stuck run updates the newest-run age), so pin it:
  // dropping it makes the section read as a duplicate of the
  // stuck-queued class it sits beside.
  assert.match(
    section.replace(/\s+/g, ' '),
    /updates that timestamp/,
    'the section must keep the liveness-leg blind-spot proof: a stuck `in_progress` run updates the newest run\'s created_at, so check-liveness reads a stuck workflow as alive (the same trap the stuck-queued section documents for its own shape)',
  );
  // The server-side status filter is the lesson console #26612
  // filed: console's own patrol queried the runs endpoint without
  // it and only ever inspected the newest 30 runs, so the zombie sat
  // invisible for five months while the patrol stayed green. The
  // section must carry that lesson, because it is the reason this
  // mode's query shape is not negotiable.
  assert.match(
    section.replace(/\s+/g, ' '),
    /server-side/,
    'the section must keep the server-side status-filter lesson (console #26612): the filter belongs in the query, where the API returns the exact set however old its members are, not client-side where the default page hides a run that stops producing newer entries',
  );
});

test('the patrol script ships the stuck-inprogress-count mode the runbook names', () => {
  assert.match(
    script,
    /stuck-inprogress-count\)/,
    'the patrol script must keep the stuck-inprogress-count mode; the runbook\'s stuck-inprogress section and the #1544 spec both name it',
  );
  // The dead-query-reds-the-detector polarity is the mode's
  // load-bearing exit arm (a dead query must never read as a clean
  // window); pin the unparsable arm the regression suite exercises
  // so it cannot be dropped while the mode survives.
  assert.match(
    script,
    /stuck-inprogress-count: unparsable total_count/,
    'the mode must keep its fatal unparsable-total arm: a corrupt response reading as a clean window is the failure shape the section\'s exit-status note documents',
  );
  // The status line is what distinguishes a detected window from a
  // bare ambiguous number on the two-line stdout contract (the si1
  // and si3 regression cases); pin its emitter so the line cannot be
  // dropped while the count line survives.
  assert.match(
    script,
    /stuck-inprogress-count[\s\S]*status=detected/,
    'the mode must keep its status=detected line: the alarm branch belongs to the caller, and the status line is how a non-zero count reads as the detected state rather than a bare number',
  );
});

test('the stuck-inprogress section carries the manual fallback command', () => {
  const section = stuckSection();
  assert.ok(section, 'the stuck-inprogress section must exist');
  assert.match(
    section,
    /startup_failure_patrol\.sh stuck-inprogress-count/,
    'the Detecting-it-manually block must invoke the patrol script\'s stuck-inprogress-count mode: until the wiring lands (issue #1544) this command is the class\'s only detector',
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
  const section = stuckSection();
  assert.ok(section, 'the stuck-inprogress section must exist');
  assert.match(
    section.replace(/\s+/g, ' '),
    /The mode is not yet invoked by any workflow/,
    'while startup-failure-patrol.yml invokes no stuck-inprogress-count, the section must say so: a reader who assumes a nightly alarm exists skips the manual check, and console\'s five-month zombie (#26612) is exactly the cost of that assumption',
  );
});

test('the wiring state cannot lie in the other direction either: no unwired caveat once the step lands', () => {
  // The inverse arm: if startup-failure-patrol.yml gains a step that
  // runs stuck-inprogress-count, the caveat sentence must drop in the
  // same change (the stuck-queued flip shape, #1281/#1287). While the
  // step is absent this assertion is vacuous; it exists so the
  // landing PR cannot add the step and leave the "not yet invoked"
  // claim behind.
  if (!wiredInWorkflow()) {
    return;
  }
  const section = stuckSection();
  assert.ok(section, 'the stuck-inprogress section must exist');
  assert.doesNotMatch(
    section.replace(/\s+/g, ' '),
    /The mode is not yet invoked by any workflow/,
    'startup-failure-patrol.yml now runs stuck-inprogress-count, so the stuck-inprogress section must drop the not-yet-invoked caveat and describe the landed alarm step in the same change (the #1281 flip shape; issue #1544)',
  );
});

test('the wiring key ignores comment-only mentions of the mode', () => {
  // The family's standard keying: a comment line naming the mode is
  // documentation, not wiring. This pin holds the key itself, so a
  // future refactor of wiredInWorkflow cannot quietly start counting
  // comments as wiring and vacuously flip both direction pins.
  const commentedOnly = workflow
    .split('\n')
    .some((line) => line.trim().startsWith('#') && line.includes('stuck-inprogress-count'));
  if (commentedOnly && !wiredInWorkflow()) {
    // A comment-only mention must leave the unwired state intact:
    // this is exactly the state the key must distinguish from a
    // wired one.
    const section = stuckSection();
    assert.match(
      section.replace(/\s+/g, ' '),
      /The mode is not yet invoked by any workflow/,
      'a comment-only workflow mention does not wire the mode: the unwired caveat must stay until an executed line invokes stuck-inprogress-count',
    );
  }
});

// ── The SLO table and the README index carry the same wiring state ──
// The runbook section is the primary record, but three other doc
// surfaces state the class's coverage: runbooks/SLO.md's row 32 (row 31 is the nightly filing-arm record, the telemetry lane's 2026-12-28 landing), the
// root README's runbooks table and the split runbook's index page.
// Each was the place a reader landed first in the stuck-queued
// (#1308), funnel (#1287) and liveness (#1169) landings, and each
// went stale on its own in this repository's history, so all three
// get the same both-directions pin the runbook paragraph holds:
// while the workflow does not invoke the mode, they must say so; the
// PR that lands the alarm step flips all of them in the same change
// (with the runbook pins above), so no surface can claim live
// coverage that does not exist or hide live coverage that does.

test('SLO 32 tracks the class with the unwired state spelled out', () => {
  const row = slo.split('\n').find((line) => line.startsWith('| 32 |'));
  assert.ok(
    row,
    'the SLO table must have a row 32 for the stuck-inprogress class: the finished-jobs residue count is a detection target with its own SLO, the same shape rows 20 (stuck-queued) and 18 (liveness) hold for their classes',
  );
  assert.match(
    row,
    /stuck-inprogress-count/,
    'SLO 32 must name the stuck-inprogress-count mode as the tested half',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      row,
      /not yet wired/,
      'startup-failure-patrol.yml now invokes stuck-inprogress-count but SLO 32 still says the workflow half is not yet wired; flip the row to the wired state in the wiring PR (issue #1544)',
    );
  } else {
    assert.match(
      row,
      /not yet wired/,
      'SLO 32 must state that the workflow half is not yet wired while no executed line of startup-failure-patrol.yml invokes stuck-inprogress-count: the row would otherwise document live coverage that does not exist',
    );
  }
});

test('the SLO 32 status note matches the wiring state', () => {
  const note = slo
    .split('## Reviewing These SLOs', 2)[0]
    .split('- **SLO 32**', 2)[1];
  assert.ok(
    note,
    'the SLO status notes must carry an SLO 32 entry: a row without a note is the half-documented state the stuck-queued landing had to follow up on',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      note,
      /not yet wired/,
      'the workflow half landed but the SLO 32 note still says it is not yet wired; flip the note with the wiring PR (issue #1544)',
    );
  } else {
    assert.match(
      note,
      /not yet wired/,
      'the SLO 32 note must state the workflow half is not yet wired while no executed line of startup-failure-patrol.yml invokes stuck-inprogress-count',
    );
    assert.match(
      note,
      /stuck-inprogress-count/,
      'the SLO 32 note must name the landed script half so the unwired claim names exactly what is missing',
    );
  }
});

test('the README runbooks table row matches the wiring state', () => {
  const row = readme
    .split('\n')
    .find((line) => line.startsWith('| A workflow run whose jobs finished but whose run-level record never closed'));
  assert.ok(
    row,
    'the README Operational Runbooks table must carry the stuck-inprogress row: the table is the triage index a responder lands on first (issue #1348\'s finding was exactly a row missing or malformed here)',
  );
  assert.match(
    row,
    /stuck-inprogress-count/,
    'the README row must name the stuck-inprogress-count mode as the manual backstop command',
  );
  if (wiredInWorkflow()) {
    assert.doesNotMatch(
      row,
      /not yet wired/,
      'startup-failure-patrol.yml now invokes stuck-inprogress-count but the README row still says the workflow half is not yet wired; flip the row with the wiring PR (issue #1544)',
    );
  } else {
    assert.match(
      row,
      /not yet wired/,
      'the README row must state that the workflow half is not yet wired while no executed line of startup-failure-patrol.yml invokes stuck-inprogress-count: the row would otherwise send a responder looking for an alarm that does not exist',
    );
  }
});

test('the split runbook index lists the stuck-inprogress section', () => {
  // The index page is the entry point for the split runbook (issue
  // #1286 preserved every heading anchor in it); a section that
  // exists but is not indexed is unfindable from the index.
  assert.match(
    index,
    /stuck-inprogress class\)/,
    'the scheduled-scan-alert-gap index must list the stuck-inprogress section: a detector class missing from the index page is unfindable from the split runbook\'s own entry point',
  );
  assert.match(
    index,
    /detector-classes\.md#a-run-whose-jobs-finished-but-which-never-left-in_progress-stuck-inprogress-class/,
    'the index entry must deep-link the section\'s real anchor',
  );
});

// ── The query-shape ratchet: the mode must not re-open console #26612 ──

test('the mode keeps the status filter server-side in its query', () => {
  // The whole reason this mode exists: console's own patrol queried
  // the runs endpoint WITHOUT the status filter and so only ever
  // inspected the newest 30 runs, while a run stuck in_progress
  // stops producing newer entries and sinks below that fold within
  // hours - the zombie stayed invisible for five months. This pin
  // holds the mode's query text to the server-side filter so a
  // refactor cannot drop it back to a client-side select over the
  // default page (the same class of regression, one repo over).
  assert.match(
    script,
    /actions\/runs\?status=in_progress&created=\*\.\.\$\{stuck_inprogress_before\}&per_page=1/,
    'the stuck-inprogress-count query must keep the status filter server-side (?status=in_progress) with the closed created window and per_page=1: dropping any of the three re-opens the structural blindness console #26612 filed (an unfiltered endpoint serves only the newest 30 runs, and a stuck run is by definition not among the newest)',
  );
});

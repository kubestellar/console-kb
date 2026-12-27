// The issue-state vector of the premature-close class (2026-12-26, the
// twice-closed auto-filed issue #1516): the fix-PR citation rule
// (tests/workflow-failure-fix-pr-citation.test.mjs, issue #1415) guards
// the PR-DESCRIPTION vector - a closing keyword in a merged PR's body -
// but a tracker can also be closed by a lane's completion machinery with
// no PR body involved at all. On 2026-12-26 the registry-drift tracker
// #1516 was closed at 20:41:10Z by the hive's verify-close autoclose
// while the same marker's prose said "ran green on `main` at the
// 2026-12-27 07:05 UTC scheduled run... not yet", and the newest
// Console Registry Drift Check run on `main` was still the 07:04:55Z
// failure that had filed the tracker: the same contract violation the
// #1396/#1450 instances recorded, reached through a surface no test
// reads. This suite is that read: the standing CLOSED set of auto-filed
// `Workflow failure:` trackers is audited the way the patrol's
// audit-tracker-closes mode audits burst trackers - a close is compliant
// only when the watched workflow's newest run on `main` that existed at
// close time was green - with the same settled-debt baseline+breach
// split so recorded history never reads as a fresh violation.
//
// The doc half pins the rule the runbook already states (close-on-
// recovery is the only close path) to the issue-state surface it applies
// to, naming the #1516 double close as the measured evidence.
//
// Network contract mirrors the citation suite's (anonymous fetch,
// visible skip on network failure or rate limit, never fail a PR on the
// network). Anonymous GitHub API limits are the reason the audit reads
// the search endpoint (one request) plus one issue read and one
// workflow-runs read per standing closed tracker, not the 16-page
// closed-issue listing the patrol mode walks with an authenticated
// GH_TOKEN: five standing trackers cost seven anonymous requests, far
// inside the 60/hour unauthenticated budget even on a red run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const mainPushRunbook = readFileSync(
  new URL('../runbooks/main-push-ci-failure-gap.md', import.meta.url),
  'utf8',
);
const scanAlertRunbook = readFileSync(
  new URL('../runbooks/scheduled-scan-alert-gap/runbook.md', import.meta.url),
  'utf8',
);

const REPO = 'kubestellar/console-marketplace';
const API = `https://api.github.com/repos/${REPO}`;
const SEARCH_API = 'https://api.github.com/search/issues';
const UA = 'console-marketplace-tracker-close-state-guard';
// The auto-filed title prefix workflow-failure-issue.yml files under.
const AUTOFILED_TITLE_PREFIX = 'Workflow failure:';
// Floor: the recovery-close job (issue #1222) landed 2026-12-18, which is
// when "close-on-recovery is the only close path" became mechanically
// true. Trackers closed before it are the class's pre-rule history and
// never enter the count - the same floor shape the citation suite uses
// for its Dec-17 rule floor. That floor also excludes the Dec-6 to Dec-9
// close/reopen war's settled debt by construction: its six finally-closed
// trackers whose newest-at-close main run was red (#1148, #1163, #1165,
// #1184, #1187, #1258; verified against the Actions API 2026-12-26) all
// closed before the floor date, so they are recorded history this suite
// deliberately does not re-flag, not a baseline the count must absorb.
const CLOSED_SINCE_FLOOR = '2026-12-18T00:00:00Z';
// Settled debt inside the floor window (the audit-tracker-closes
// baseline+breach shape, kept as a constant so a future settled close
// has a place to be recorded rather than deleted): zero as of the
// 2026-12-26 audit that landed this suite - every standing post-floor
// close (#1449, #1452, #1470, #1521) closed on a green newest-at-close
// main run of its watched workflow. A premature close inside the window
// is therefore a breach on the first run after it lands.
const SETTLED_PREMATURE_CLOSES = 0;

test('main-push runbook records the issue-state premature-close vector and the #1516 double close', () => {
  const section = mainPushRunbook.split('## Closing the Auto-Filed Issue After Recovery', 2)[1]?.split('\n## ', 1)[0] ?? '';
  assert.ok(
    section.length > 0,
    'the "Closing the Auto-Filed Issue After Recovery" section is gone; re-home the issue-state close rule with it',
  );
  assert.ok(
    /verify-close autoclose/i.test(section) || /lane's completion machinery/i.test(section),
    'the section no longer names the autoclose/completion-machinery vector that closed #1516 with no green run; restore it so the next lane reads it before trusting a verification marker',
  );
  assert.ok(
    /issue-state guard/i.test(section),
    'the section no longer names the issue-state guard (tests/workflow-failure-tracker-close-state.test.mjs) as the closed-set read for this vector',
  );
  assert.ok(
    section.includes('#1516'),
    'the section no longer cites the #1516 double close as the measured evidence for the issue-state vector',
  );
});

test('scheduled-scan runbook names the issue-state guard beside the citation rule in Verifying Recovery', () => {
  const section = scanAlertRunbook.split('## Verifying Recovery', 2)[1]?.split('\n## ', 1)[0] ?? '';
  assert.ok(
    section.length > 0,
    'the "Verifying Recovery" section is gone; re-home the closed-set audit rule with it',
  );
  assert.ok(
    /workflow-failure-tracker-close-state\.test\.mjs/.test(section),
    'the Verifying Recovery section no longer names the issue-state guard suite that audits the standing closed set',
  );
  // The close-job frequency fact (measured 2026-12-27, the #1516 close
  // day): the close-on-recovery job's success branches into a real close
  // and a nothing-to-close exit, and its majority class is the latter
  // (fifteen close-branch successes that day, one real close). The
  // recovery bullet must state both branches so a triager reading the
  // Actions tab does not read a green close-on-recovery job as a close.
  assert.ok(
    /nothing to close/.test(section),
    'the Verifying Recovery close bullet no longer states the close-on-recovery job\'s nothing-to-close success branch; restore it with the monitor-ci-summary-gap.md conflation record so a green close job does not read as a close',
  );
  assert.ok(
    /monitor-ci-summary-gap\.md/.test(section),
    'the Verifying Recovery close bullet must keep pointing at monitor-ci-summary-gap.md\'s action-leg conflation record',
  );
});

test('closed auto-filed trackers match their close condition: the watched workflow was green on main at close time', { timeout: 60000 }, async () => {
  // The live half: enumerate the standing CLOSED auto-filed trackers
  // (search, one request), then for each, read the watched workflow's
  // runs on main (one request) and require the newest run that existed
  // at close time to be green - the run-state half of the tracker's own
  // close contract, checked on the standing set rather than on the PR
  // that closed it. A close that fails this is the #1516 shape: closed
  // with the failure that filed it still the newest evidence.
  let trackers;
  try {
    const response = await fetch(
      `${SEARCH_API}?q=repo:${REPO}+is:issue+is:closed+label:workflow-failure+closed:%3E%3D${CLOSED_SINCE_FLOOR.slice(0, 10)}&per_page=100`,
      { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } },
    );
    if (response.status === 403 || response.status === 429) {
      console.log(`tracker close-state: SKIPPED (API rate-limited, HTTP ${response.status})`);
      return;
    }
    assert.ok(response.ok, `GitHub search API returned HTTP ${response.status} listing closed trackers; fix the URL or the API contract`);
    trackers = (await response.json()).items.filter(
      (item) => item.title.startsWith(AUTOFILED_TITLE_PREFIX),
    );
  } catch (error) {
    console.log(`tracker close-state: SKIPPED (network unreachable: ${error.message})`);
    return;
  }

  // Workflow resolution is cached across trackers (the watch list
  // recycles four workflow names over five standing trackers): one
  // request for the id map, then one filtered runs request per tracker.
  let workflowIds;
  try {
    const response = await fetch(`${API}/actions/workflows?per_page=100`, {
      headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' },
    });
    if (response.status === 403 || response.status === 429) {
      console.log(`tracker close-state: SKIPPED (API rate-limited, HTTP ${response.status})`);
      return;
    }
    assert.ok(response.ok, `GitHub API returned HTTP ${response.status} listing workflows; fix the URL or the API contract`);
    workflowIds = new Map((await response.json()).workflows.map((w) => [w.name, w.id]));
  } catch (error) {
    console.log(`tracker close-state: SKIPPED (network unreachable: ${error.message})`);
    return;
  }

  let premature = 0;
  const violations = [];
  for (const tracker of trackers) {
    const workflowName = tracker.title.slice(AUTOFILED_TITLE_PREFIX.length).trim();
    const workflowId = workflowIds.get(workflowName);
    if (!workflowId) continue; // no real workflow behind the title (e.g. #1469's synthetic patrol title): not checkable
    let runs;
    try {
      // The created filter (one request, server-side) reaches the close
      // time however deep it sits: the standing set's closes span weeks
      // and the workflow's main runs number in the hundreds, so a
      // page-1-only read would misread an old close as "no runs at close
      // time" (the #1449/#1452 trap found while building this suite:
      // both closed on green runs that sat past page 1's newest-30
      // window). The range is closed at the close time so the very
      // first item IS the newest run that existed when the tracker
      // closed, in run_started_at-descending order. %3C%3D is the
      // URL-encoded `<=` operator: the API rejects the literal
      // characters, and the `..` range spelling it also documents
      // returns an empty window through fetch (verified while building
      // this suite), so the encoded operator form is load-bearing.
      const runResponse = await fetch(
        `${API}/actions/workflows/${workflowId}/runs?branch=main&per_page=5&created=%3C%3D${tracker.closed_at}`,
        { headers: { 'User-Agent': UA, Accept: 'application/vnd.github+json' } },
      );
      if (runResponse.status === 403 || runResponse.status === 429) {
        console.log(`tracker close-state: SKIPPED (API rate-limited, HTTP ${runResponse.status})`);
        return;
      }
      if (!runResponse.ok) continue;
      runs = (await runResponse.json()).workflow_runs;
    } catch (error) {
      console.log(`tracker close-state: SKIPPED (network unreachable: ${error.message})`);
      return;
    }
    const newestAtClose = runs[0]; // newest-first within the filtered window
    // A tracker closed while its filing failure was still the newest
    // main run of the watched workflow is the premature-close class,
    // whether the closing act was a PR keyword (covered by the citation
    // suite) or a lane's completion machinery (the #1516 vector, this
    // suite's reason to exist).
    const greenAtClose = newestAtClose && newestAtClose.conclusion === 'success';
    if (!greenAtClose) {
      // Zero pre-close runs on a tracker whose workflow HAS main history
      // is the closed-before-any-run-was-observed shape (the tracker was
      // filed by a run, so a window ending at close time that holds none
      // means the query could not see them; the citation suite's own
      // not-checkable shape). A run that exists and is red is the
      // premature close itself.
      if (!newestAtClose) continue;
      premature += 1;
      violations.push(
        `#${tracker.number} (closed ${tracker.closed_at}): ${workflowName}'s newest run on main that existed at close time was ${newestAtClose ? `${newestAtClose.conclusion} (${newestAtClose.run_started_at ?? newestAtClose.created_at})` : 'none'}`,
      );
    }
  }
  const breach = premature - SETTLED_PREMATURE_CLOSES;
  assert.ok(
    breach <= 0,
    `${premature} closed auto-filed workflow-failure tracker(s) fail the close condition (${violations.join('; ')}): settled debt is ${SETTLED_PREMATURE_CLOSES}. A breach above it is a NEW premature close - the #1516 class (closed by completion machinery or keyword while the filing failure was still the newest main run). Reopen the tracker (gh issue reopen <n> --repo ${REPO}) and let the close-on-recovery job close it on the green run; if the close is deliberate and the debt is settled, record it by raising SETTLED_PREMATURE_CLOSES in the same PR that documents why.`,
  );
  if (premature > 0) {
    console.log(
      `tracker close-state: ${premature} settled premature close(s) at baseline ${SETTLED_PREMATURE_CLOSES}, breach 0 - recorded debt, not a new violation`,
    );
  }
});

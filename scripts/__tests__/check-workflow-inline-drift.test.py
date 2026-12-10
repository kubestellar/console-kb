#!/usr/bin/env python3
"""Behavior tests for scripts/check_workflow_inline_drift.py - the
copy-identity gate ported from kubestellar/console's #25601 (itself
the port of console-marketplace#1247, the accepted
console-marketplace#1245 ruling, and ported by kubestellar-mcp as PR
#1550) as this repository's workflow half of issue #4156.

The gate exists because the same shell/jq logic pasted inline at
multiple .github/workflows/*.yml sites drifts silently: this
repository's scripts/.jscpd.json duplication ratchet scans JavaScript
only, so no YAML run: block is ever compared to another, and the
patrol's own suite pins one copy's behavior from a stubbed gh, not the
identity of the copies. The founding instance (#4156) is the
search-then-select dedup block pasted at five sites in two filter
variants - and the sibling repos already lived the failure mode
(console-marketplace #1244: four copies drifted between the two
commits of one PR; console's five-site #25598; kubestellar-mcp's
four-site #1543).

These tests pin the gate's contract against synthetic workflow trees:
drifted pairs are reported, identical copies pass, variable-name
differences are not drift, quoted-literal differences ARE drift (the
founding class drifted inside a quoted jq program), echo/printf output
vocabulary is out of scope, assignments with command values are
compared, and the real tree's five dedup sites are rewired to the
tested select-tracker mode (the landing this suite's wiring guards).

This is a python3 unittest suite rather than a vitest *.test.mjs one
because the gate itself is Python: the SUT is imported directly for
the unit cases, the same shape console's port runs. The vitest config
discovers only __tests__/**/*.test.mjs, so this suite is wired into
scripts-tests.yml as its own gate job beside the duplication-check and
exec-site-ledger jobs (the same dedicated-job shape those two ratchets
use).

Run: python3 scripts/__tests__/check-workflow-inline-drift.test.py
"""
import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SUT = os.path.join(HERE, "..", "check_workflow_inline_drift.py")
REPO_ROOT = os.path.normpath(os.path.join(HERE, "..", ".."))


def _load_gate():
    spec = importlib.util.spec_from_file_location(
        "check_workflow_inline_drift", SUT
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def _write(root, relpath, content):
    path = os.path.join(root, relpath)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)
    return path


GATE = _load_gate()

# The founding shape: the search-then-select dedup block the five
# alerting sites pasted (issue #4156) - the variant-A (env-bound) form
# three of this repository's sites carried.
DEDUP_BLOCK = """          LABEL="workflow-failure"
          SEARCH_TITLE="Some stable tracker title"
          export SEARCH_TITLE

          EXISTING=$(gh issue list \\
            --repo "$REPOSITORY" \\
            --state open \\
            --label "$LABEL" \\
            --search "in:title \\"${SEARCH_TITLE}\\"" \\
            --json number,title \\
            --jq '.[] | select(.title == env.SEARCH_TITLE) | .number' \\
          )
"""

# The same block with a drifted jq warning tail (the #1244 shape: the
# drift was inside the quoted jq program).
DEDUP_BLOCK_DRIFTED = """          LABEL="workflow-failure"
          SEARCH_TITLE="Some stable tracker title"
          export SEARCH_TITLE

          EXISTING=$(gh issue list \\
            --repo "$REPOSITORY" \\
            --state open \\
            --label "$LABEL" \\
            --search "in:title \\"${SEARCH_TITLE}\\"" \\
            --json number,title \\
            --jq '.[] | select(.title == env.SEARCH_TITLE) | .number | add_a_new_arm' \\
          )
"""

# A workflow whose run block carries one paste of the dedup block.
WORKFLOW_A = """name: A
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Check for existing open issue
        env:
          REPOSITORY: kubestellar/console-kb
        run: |
""" + DEDUP_BLOCK

# The same workflow with a different site-specific variable NAME for
# the label (main-broken's INCIDENT_LABEL shape).
WORKFLOW_A_RENAMED = """name: A
on: [push]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Check for existing incident
        env:
          REPOSITORY: kubestellar/console-kb
        run: |
""" + DEDUP_BLOCK.replace('"$LABEL"', '"$INCIDENT_LABEL"')


def _workflow_with_body(body):
    return (
        "name: W\non: [push]\njobs:\n  build:\n    runs-on: ubuntu-latest\n"
        "    steps:\n      - name: Step one\n        run: |\n" + body
    )


class GateUnitTests(unittest.TestCase):
    """check_all() against synthetic trees."""

    def test_drifted_pair_is_reported(self):
        # The founding class: same shape, divergent text -> one
        # violation naming both sites.
        with tempfile.TemporaryDirectory() as root:
            _write(root, ".github/workflows/a.yml", WORKFLOW_A)
            _write(
                root,
                ".github/workflows/b.yml",
                _workflow_with_body(DEDUP_BLOCK_DRIFTED),
            )
            violations = GATE.check_all(GATE.Path(root))
            self.assertEqual(len(violations), 1)
            site_a, site_b, _ta, _tb = violations[0]
            # the pair's member order is not part of the contract;
            # both files must be named
            self.assertIn("a.yml", site_a + site_b)
            self.assertIn("b.yml", site_a + site_b)

    def test_identical_copies_pass(self):
        # Identical pastes are the ratchet holding, not a miss.
        with tempfile.TemporaryDirectory() as root:
            _write(root, ".github/workflows/a.yml", WORKFLOW_A)
            _write(
                root,
                ".github/workflows/b.yml",
                _workflow_with_body(DEDUP_BLOCK),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_variable_name_difference_is_not_drift(self):
        # main-broken's $INCIDENT_LABEL vs $LABEL: a variable NAME
        # difference in a pasted block is not behavioral drift.
        with tempfile.TemporaryDirectory() as root:
            _write(root, ".github/workflows/a.yml", WORKFLOW_A)
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body(
                    DEDUP_BLOCK.replace('"$LABEL"', '"$INCIDENT_LABEL"')
                ),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_quoted_literal_difference_is_drift(self):
        # The #1244 founding drift: inside a quoted literal. The
        # identity key masks BOTH quote forms' contents, so a pair
        # drifted inside its quoted jq program (single-quoted, the
        # founding shape) or its search argument (double-quoted) shares
        # a key while the comparison text differs -> reported.
        for drifted in (
            # single-quoted drift: the jq program's tail (the exact
            # #1244 shape - and the shape the marketplace port missed,
            # its key masked double quotes only)
            DEDUP_BLOCK.replace(
                "select(.title == env.SEARCH_TITLE) | .number",
                "select(.title == env.SEARCH_TITLE) | .number | extra",
            ),
            # double-quoted drift: the search qualifier
            DEDUP_BLOCK.replace("in:title", "in:title,body"),
        ):
            with tempfile.TemporaryDirectory() as root:
                _write(root, ".github/workflows/a.yml", WORKFLOW_A)
                _write(
                    root, ".github/workflows/b.yml",
                    _workflow_with_body(drifted),
                )
                violations = GATE.check_all(GATE.Path(root))
                self.assertEqual(
                    len(violations), 1,
                    f"a quoted-literal drift must form a reported pair: "
                    f"{drifted[:80]}",
                )

    def test_echo_output_vocabulary_is_out_of_scope(self):
        # The console calibration: long echo lines are messages, not
        # pasted logic (125 of 178 raw pairs were this family).
        with tempfile.TemporaryDirectory() as root:
            _write(
                root, ".github/workflows/a.yml",
                _workflow_with_body(
                    '          echo " - Magic numbers: use named constants '
                    '(e.g., const RETRY_DELAY_MS = 5000)"\n'
                ),
            )
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body(
                    '          echo " - No-op assertions: fix the test, '
                    "don't weaken the assertion\"\n"
                ),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_short_statements_are_below_the_floor(self):
        # A two-token line is the language, not a copy.
        with tempfile.TemporaryDirectory() as root:
            _write(
                root, ".github/workflows/a.yml",
                _workflow_with_body("          set -euo pipefail\n"),
            )
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body("          set -euo pipefail\n"),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_plain_value_assignment_is_plumbing(self):
        # LABEL=workflow-failure is per-site plumbing, not a command.
        with tempfile.TemporaryDirectory() as root:
            _write(
                root, ".github/workflows/a.yml",
                _workflow_with_body("          LABEL=workflow-failure\n"),
            )
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body("          LABEL=incident\n"),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_missing_workflow_dir_scans_clean(self):
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_comment_lines_do_not_participate(self):
        with tempfile.TemporaryDirectory() as root:
            _write(
                root, ".github/workflows/a.yml",
                _workflow_with_body(
                    "          # this comment line is long enough to "
                    "look like a statement if comments were compared\n"
                ),
            )
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body(
                    "          # and this one differs from it in text "
                    "entirely but comments are never compared here\n"
                ),
            )
            self.assertEqual(GATE.check_all(GATE.Path(root)), [])

    def test_site_label_names_the_step(self):
        # A violation must name both sites well enough to find them:
        # file plus step name.
        with tempfile.TemporaryDirectory() as root:
            _write(root, ".github/workflows/a.yml", WORKFLOW_A)
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body(DEDUP_BLOCK_DRIFTED),
            )
            violations = GATE.check_all(GATE.Path(root))
            site_a, site_b, _ta, _tb = violations[0]
            self.assertIn("Check for existing", site_a + site_b)


class GateCLITests(unittest.TestCase):
    """The CLI surface, exit codes and the WARNING_ONLY landing."""

    def _run(self, root, env_extra=None):
        env = dict(os.environ)
        if env_extra:
            env.update(env_extra)
        return subprocess.run(
            [sys.executable, SUT, "--root", root],
            capture_output=True,
            text=True,
            env=env,
        )

    def test_real_tree_exits_zero(self):
        # The landing state: the warning-only ceiling (the #1200
        # warning-first ruling shape) means the gate exits 0 whatever
        # the tree reports; the pre-rewire tree measured three
        # divergent pairs (the cncf-install-gen label-create pair and
        # the cncf-mission-gen report-counter pairs, unrelated to the
        # #4156 dedup class) and the post-rewire tree still carries
        # them, reported as ::warning:: while the ratchet stays
        # warning-only.
        res = self._run(REPO_ROOT)
        self.assertEqual(res.returncode, 0, res.stderr)
        # With drifted pairs in the tree the OK summary line lands at
        # the END of stdout, after the ::warning:: lines (the mcp port
        # measured a clean tree, so its startswith("OK") assert does
        # not fit this repository's three pre-landing pairs; the
        # warning-only contract is the summary line's presence and the
        # exit code, not its position).
        self.assertIn("OK (warning-only)", res.stdout)

    def test_real_tree_reports_only_the_pre_landing_pairs(self):
        # This tree's three drifted pairs are the pre-landing pairs
        # measured 2026-12-10 on the five-site-rewired tree
        # (cncf-install-gen.yml's label-create pair and
        # cncf-mission-gen.yml's two report-counter pairs); the
        # five-site #4156 dedup families are GONE from the report -
        # the rewiring this suite guards. Whatever else the tree
        # reports, warnings are ::warning:: and never ::error:: (the
        # warning-only landing), and the exit code is 0 either way.
        res = self._run(REPO_ROOT)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertNotIn("::error::", res.stdout)
        self.assertIn("OK (warning-only): 3 drifted inline-copy", res.stdout)
        self.assertNotIn("search-then-select", res.stdout)

    def test_warning_only_gate_never_emits_errors(self):
        with tempfile.TemporaryDirectory() as root:
            _write(root, ".github/workflows/a.yml", WORKFLOW_A)
            _write(
                root, ".github/workflows/b.yml",
                _workflow_with_body(DEDUP_BLOCK_DRIFTED),
            )
            res = self._run(root)
            # warning-only: drifted pairs exit 0 with ::warning::
            self.assertEqual(res.returncode, 0, res.stderr)
            self.assertIn("::warning::", res.stdout)
            self.assertNotIn("::error::", res.stdout)

    def test_usage_error_exits_two(self):
        res = subprocess.run(
            [sys.executable, SUT, "--unknown-flag"],
            capture_output=True,
            text=True,
        )
        self.assertEqual(res.returncode, 2)


class LandingInvariants(unittest.TestCase):
    """Properties the landing itself must hold."""

    def test_warning_only_is_set_on_landing(self):
        # The ratchet only tightens: the warning-only landing state is
        # itself pinned, so flipping to enforcement is a deliberate
        # change this test catches.
        self.assertTrue(GATE.WARNING_ONLY)

    def test_min_statement_tokens_is_twelve(self):
        # The floor is pinned: raising it silently loosens the gate,
        # lowering it fires on shell vocabulary.
        self.assertEqual(GATE.MIN_STATEMENT_TOKENS, 12)

    def test_the_founding_five_sites_were_rewired_to_the_mode(self):
        # The #4156 landing on the real tree: all five dedup sites
        # now invoke the tested select-tracker mode instead of pasting
        # the block inline (the rewiring landed with this suite's
        # wiring). The ratchet this pins: no workflow carries either
        # filter variant of the inline jq shape anymore, and every
        # site the original five-site census named
        # (scheduled-workflow-failure-issue.yml's open-issue check,
        # startup-failure-patrol.yml's open-issue check and
        # clean-window comment step, and alert-canary.yml's two
        # liveness legs) invokes the mode. A new sixth copy of the
        # inline shape failing the first half of this test is exactly
        # the regression the gate exists for.
        workflow_dir = GATE.Path(REPO_ROOT) / ".github" / "workflows"
        inline_sites = []
        mode_sites = []
        expected_sites = (
            "scheduled-workflow-failure-issue.yml",
            "startup-failure-patrol.yml",
            "alert-canary.yml",
        )
        for workflow in sorted(workflow_dir.glob("*.yml")):
            text = workflow.read_text(encoding="utf-8")
            # Both filter variants of the pasted block: the
            # env-bound jq form three sites carried and the
            # interpolated-title jq form the canary's two liveness
            # legs carried.
            if "select(.title ==" in text and "gh issue list" in text:
                inline_sites.append(workflow.name)
            if "workflow-failure-notify.mjs select-tracker" in text:
                mode_sites.append(workflow.name)
        self.assertEqual(
            inline_sites, [],
            f"the inline search-then-select dedup shape is back: "
            f"{inline_sites} - rewire the site(s) to the "
            f"select-tracker mode (issue #4156)",
        )
        for expected in expected_sites:
            self.assertIn(
                expected, mode_sites,
                f"{expected} no longer invokes the select-tracker "
                f"mode - the rewiring regressed (issue #4156)",
            )
        # startup-failure-patrol.yml carries two sites (the
        # open-issue check and the clean-window comment step).
        patrol_invocations = (
            workflow_dir / "startup-failure-patrol.yml"
        ).read_text(encoding="utf-8").count(
            "workflow-failure-notify.mjs select-tracker"
        )
        self.assertEqual(
            patrol_invocations, 2,
            f"startup-failure-patrol.yml carries only "
            f"{patrol_invocations} select-tracker invocation(s); "
            f"a patrol step lost its dedup",
        )
        # alert-canary.yml carries two sites (the alert-liveness leg
        # and the patrol-liveness leg).
        canary_invocations = (
            workflow_dir / "alert-canary.yml"
        ).read_text(encoding="utf-8").count(
            "workflow-failure-notify.mjs select-tracker"
        )
        self.assertEqual(
            canary_invocations, 2,
            f"alert-canary.yml carries only "
            f"{canary_invocations} select-tracker invocation(s); a "
            f"canary leg lost its dedup",
        )
        # scheduled-workflow-failure-issue.yml carries one site (the
        # open-issue check).
        alert_invocations = (
            workflow_dir / "scheduled-workflow-failure-issue.yml"
        ).read_text(encoding="utf-8").count(
            "workflow-failure-notify.mjs select-tracker"
        )
        self.assertEqual(
            alert_invocations, 1,
            f"scheduled-workflow-failure-issue.yml carries only "
            f"{alert_invocations} select-tracker invocation(s); the "
            f"alert's dedup was lost",
        )


if __name__ == "__main__":
    unittest.main(verbosity=2)

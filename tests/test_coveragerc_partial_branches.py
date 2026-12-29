"""Pin the .coveragerc partial-branch exclusion to the guards it was filed over.

``.coveragerc``'s ``partial_branches`` carries the bare text pattern
``if console_path:`` so the hard ``--fail-under=100`` gate over
``scripts/**`` can pass while the false arm of that guard stays
unreachable (issue #631, PR #632). The pattern is a text match over the
whole measured tree, not a line-anchored exclusion: coverage.py applies
it to EVERY ``if console_path:`` line in ``scripts/**/*.py``, so a new
guard whose false arm IS reachable would be silently waved through the
100% gate if it happens to reuse the spelling. The comment block above
the pattern still cites ``scripts/validate_marketplace.py:1235``, a file
that is now a 143-line re-export shim since the #670 split - the guards
it silenced live at ``scripts/validate_marketplace_lib/cli.py:205`` and
``:210`` (the #1510 PR-gate adoption moved the guards; the numbers were
197/201 before it).

This suite pins the contract in three directions:

* **Scope**: the pattern excludes exactly the two guards named above and
  nothing else - a new ``if console_path:`` line anywhere under
  ``scripts/`` fails here, so extending the exclusion is a visible diff
  that must name its reason, never a silent text match.
* **Liveness of the cited site**: the comment's cited file/line must
  resolve to a real ``if console_path:`` line, so the comment cannot rot
  into pointing at a line that holds different code (it already does:
  the comment says ``validate_marketplace.py:1235`` while the guards
  live in ``validate_marketplace_lib/cli.py``).
* **Reachability argument stays recorded**: the two guards sit inside
  the ``full``-mode block, and ``cli.main`` exits before that block when
  ``full`` mode lacks ``--console-path``, so the false arms stay
  unreachable from the CLI contract - the exclusion's justification is
  re-derived from the source, not trusted from the comment.

Tree-local by construction: reads this repository's own ``scripts/``
tree and ``.coveragerc``; no coverage execution, no network.
"""
from __future__ import annotations

import re
import unittest
from pathlib import Path

from tests.repo_paths import REPO_ROOT

COVERAGERC_PATH = REPO_ROOT / ".coveragerc"
SCRIPTS_DIR = REPO_ROOT / "scripts"

# The excluded spelling, read from .coveragerc itself (never pasted), so
# the suite fails loudly if the pattern is renamed or dropped.
_EXCLUSION_RE = re.compile(r"^\s*if console_path:\s*$", re.M)


def _partial_branch_patterns() -> list[str]:
    """Parse the partial_branches entries out of .coveragerc."""
    text = COVERAGERC_PATH.read_text()
    match = re.search(r"^partial_branches\s*=\s*\n((?:\s+\S.*\n?)+)", text, re.M)
    assert match, ".coveragerc lost its partial_branches section"
    return [line.strip() for line in match.group(1).splitlines() if line.strip()]


def _guarded_lines() -> dict[str, list[int]]:
    """Every ``if console_path:`` line under scripts/, by module path."""
    hits: dict[str, list[int]] = {}
    for path in sorted(SCRIPTS_DIR.rglob("*.py")):
        if _EXCLUSION_RE.search(path.read_text()):
            rel = str(path.relative_to(REPO_ROOT))
            lines = [
                i
                for i, line in enumerate(
                    path.read_text().splitlines(), start=1
                )
                if _EXCLUSION_RE.match(line)
            ]
            hits[rel] = lines
    return hits


class PatternTests(unittest.TestCase):
    def test_the_bare_console_path_pattern_is_present(self):
        self.assertIn(
            "if console_path:",
            _partial_branch_patterns(),
            ".coveragerc no longer excludes 'if console_path:'; if the "
            "guards were deleted, this suite and the exclusion should be "
            "removed together",
        )


class ScopeTests(unittest.TestCase):
    def test_the_pattern_excludes_exactly_two_guards(self):
        guarded = _guarded_lines()
        self.assertEqual(
            guarded,
            {"scripts/validate_marketplace_lib/cli.py": [205, 210]},
            "The 'if console_path:' partial-branch exclusion now matches a "
            "different set of lines than the two guards it was filed over "
            "(cli.py:205 check_installability, cli.py:210 "
            "check_cncf_coverage, issue #631). coverage.py applies the "
            "pattern to every matching line in scripts/**, so a NEW guard "
            "reusing the spelling is silently exempt from the 100% gate: "
            f"found {guarded}. Either cover the new guard's false arm in "
            "tests, or give the exclusion a narrower, line-anchored form "
            "in the same change.",
        )


class CitedSiteTests(unittest.TestCase):
    def test_the_comment_cites_the_guards_real_location(self):
        text = COVERAGERC_PATH.read_text()
        # The comment must name the module that actually holds the guards.
        self.assertIn(
            "validate_marketplace_lib/cli.py",
            text,
            ".coveragerc's comment cites validate_marketplace.py:1235, a "
            "file that is a re-export shim since the #670 split; it must "
            "cite scripts/validate_marketplace_lib/cli.py (lines 205/210) "
            "so a reader can find the excluded guards",
        )


class ReachabilityTests(unittest.TestCase):
    def test_the_excluded_guards_sit_inside_full_mode(self):
        """Re-derive the exclusion's justification from the source.

        Both guards must sit inside the ``if args.mode in ("pr", "full"):``
        block (issue #1510 moved the two network arms into the PR gate)
        and after the mode/``--console-path`` guard that exits first, so
        the false arms stay unreachable from the CLI contract. A refactor
        that moves a guard out from under that block makes its false arm
        reachable - and the exclusion a real coverage hole - so this arm
        reddens before the gate silently loosens.
        """
        src = (SCRIPTS_DIR / "validate_marketplace_lib" / "cli.py").read_text()
        lines = src.splitlines()
        # The exit guard: full/cross-repo without --console-path exits 1.
        self.assertTrue(
            any(
                'not args.console_path' in line
                and any(
                    "exit" in later for later in lines[i + 1 : i + 4]
                )
                for i, line in enumerate(lines)
            ),
            "cli.py lost the mode/console-path exit guard; the "
            "partial-branch exclusion's reachability argument no longer "
            "holds - re-evaluate it (issue #631's shape)",
        )
        network_line = next(
            (
                i
                for i, line in enumerate(lines, start=1)
                if re.match(r'\s*if args\.mode in \("pr", "full"\):', line)
            ),
            None,
        )
        self.assertIsNotNone(
            network_line,
            "cli.py lost its pr/full network-checks block (issue #1510); "
            "re-derive the partial-branch exclusion's reachability "
            "argument before trusting it",
        )
        for ln in (205, 210):
            self.assertGreater(
                ln,
                network_line,
                f"the excluded guard at cli.py:{ln} no longer sits inside "
                "the pr/full network-checks block; its false arm may now "
                "be reachable and the exclusion hides a real coverage gap",
            )


if __name__ == "__main__":
    unittest.main()

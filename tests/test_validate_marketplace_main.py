"""CLI entrypoint and report rendering for ``scripts/validate_marketplace.py``.

Covers ``main`` in static and full modes, the ``GITHUB_STEP_SUMMARY``
output (including the empty-table path), ``generate_quality_table`` and
running the script as ``__main__``.
"""
from datetime import datetime, timezone
import importlib.util
from io import BytesIO
import json
import os
import runpy
import socket
import sys
from unittest import mock
import unittest
from unittest.mock import MagicMock, patch
import urllib.error
import urllib.request

# Reuse the marketplace fixture helper from the neighbouring test file
# to keep the layout identical across suites.
from tests.conftest_cross_repo import _make_marketplace, _run_main
import pytest

from tests.conftest import load_validate_marketplace


# ── helpers from test_validate_main_summary_empty_table.py ──
def _load_module():
    scripts_dir = os.path.join(os.path.dirname(__file__), "..", "scripts")
    spec = importlib.util.spec_from_file_location(
        "validate_marketplace",
        os.path.join(scripts_dir, "validate_marketplace.py"),
    )
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod

_mod_empty = _load_module()

def _make_marketplace(tmp_path, registry=None):
    base = tmp_path / "marketplace"
    base.mkdir()
    if registry is None:
        registry = {
            "presets": [], "themes": [], "dashboards": [],
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }
    (base / "registry.json").write_text(json.dumps(registry))
    return base

def _make_console_with_registry(tmp_path):
    """Console layout WITH a minimal cardRegistry.ts so cross-repo checks
    complete cleanly. ``generate_quality_table`` is patched to return
    ``""`` at test time — this exercises the ``if table:`` False arm
    without needing to construct a shape where the real helper returns
    empty."""
    console = tmp_path / "console"
    cards_dir = console / "web/src/components/cards"
    cards_dir.mkdir(parents=True)
    # Empty but syntactically parseable registry: no cards to check.
    (cards_dir / "cardRegistry.ts").write_text(
        "import { lazy } from 'react';\n"
        "const _UNIFIED_ONLY_TYPES = [];\n"
        "export const RAW_CARD_COMPONENTS = {\n}\n"
    )
    return console

def _run_main(monkeypatch, argv):
    monkeypatch.setattr(sys, "argv", ["validate_marketplace.py", *argv])
    with pytest.raises(SystemExit) as excinfo:
        _mod_empty.main()
    return excinfo.value.code


# ── helpers from test_validate_ssrf_dns_and_report.py ──
_mod_dns = load_validate_marketplace()

generate_quality_table = _mod_dns.generate_quality_table

Results_dns = _mod_dns.Results


class TestStaticModeGithubSummary:
    def test_static_mode_with_summary_writes_marketplace_only_section(
        self, monkeypatch, tmp_path
    ):
        # Static mode + --github-summary reaches line 1202 (summary
        # block enters) but line 1205 (cross-repo/full guard) must go
        # to its FALSE arm — no console_path was supplied and mode is
        # neither cross-repo nor full — so the Card Quality Matrix
        # table generation is skipped. Guards the false arm of
        # ``if args.mode in ("cross-repo", "full") and console_path:``.
        base = _make_marketplace(
            tmp_path,
            registry={
                "presets": [],
                "themes": [],
                "dashboards": [],
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
        summary = tmp_path / "summary.md"
        code = _run_main(
            monkeypatch,
            [
                "--mode", "static",
                "--marketplace-path", str(base),
                "--github-summary", str(summary),
            ],
        )
        assert code == 0
        text = summary.read_text()
        # The marketplace-only summary section is emitted.
        assert "Marketplace Quality" in text
        # The cross-repo table MUST be absent because we didn't pass
        # a console-path and the mode is static.
        assert "Card Quality Matrix" not in text


class TestSingleSummaryRecordPerRun:
    """A non-json CLI run must emit exactly one MARKETPLACE_QUALITY_SUMMARY
    line, and it must be the summary_line() shape (carrying ``mode``).

    print_summary() used to print its own mode-less copy of the record right
    before the CLI printed summary_line(), so every human-mode run emitted
    two records with different key sets (issue #1132). These tests pin the
    single-record contract at the level a CI log reader sees it: the full
    stdout of one validator invocation.
    """

    def test_static_mode_stdout_has_exactly_one_record_with_mode(
        self, monkeypatch, tmp_path, capsys
    ):
        base = _make_marketplace(
            tmp_path,
            registry={
                "presets": [],
                "themes": [],
                "dashboards": [],
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
        code = _run_main(
            monkeypatch,
            ["--mode", "static", "--marketplace-path", str(base)],
        )
        assert code == 0
        out = capsys.readouterr().out
        records = [
            line for line in out.splitlines()
            if line.startswith("MARKETPLACE_QUALITY_SUMMARY: ")
        ]
        # The one-record contract: a grep for the prefix in a step log
        # returns exactly one line per validator invocation. Two lines
        # here is the regression issue #1132 fixed.
        assert len(records) == 1, (
            f"expected exactly 1 MARKETPLACE_QUALITY_SUMMARY line, got "
            f"{len(records)}: {records}"
        )
        record = json.loads(
            records[0][len("MARKETPLACE_QUALITY_SUMMARY: "):]
        )
        # The surviving record is the summary_line() shape: it carries the
        # mode key (the mode-less print_summary() copy was the duplicate).
        assert record["mode"] == "static"
        assert record["exit_code"] == 0

    def test_json_mode_record_goes_to_stderr_only(self, monkeypatch, tmp_path, capsys):
        """--json mode keeps stdout clean JSON: the record goes to stderr
        exactly once there too (the pre-existing contract, unchanged)."""
        base = _make_marketplace(
            tmp_path,
            registry={
                "presets": [],
                "themes": [],
                "dashboards": [],
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            },
        )
        code = _run_main(
            monkeypatch,
            ["--mode", "static", "--json", "--marketplace-path", str(base)],
        )
        assert code == 0
        captured = capsys.readouterr()
        # Stdout is pure JSON (no record line mixed in).
        assert "MARKETPLACE_QUALITY_SUMMARY" not in captured.out
        payload = json.loads(captured.out)
        assert payload["exit_code"] == 0
        # Stderr carries exactly one record, with mode.
        stderr_records = [
            line for line in captured.err.splitlines()
            if line.startswith("MARKETPLACE_QUALITY_SUMMARY: ")
        ]
        assert len(stderr_records) == 1
        record = json.loads(
            stderr_records[0][len("MARKETPLACE_QUALITY_SUMMARY: "):]
        )
        assert record["mode"] == "static"


class TestGithubSummaryEmptyTable:
    def test_cross_repo_summary_with_empty_table_skips_append(
        self, monkeypatch, tmp_path
    ):
        """Covers the ``if table:`` False arm at line 1237.

        We patch ``generate_quality_table`` to return ``""`` so the
        summary-write path exercises the falsy arm of the guard. If a
        regression removes the guard (e.g. ``f.write("\\n" + table +
        "\\n")`` unconditionally), the summary would gain trailing
        blank lines and the "Card Quality Matrix" heading position
        would shift — this test locks the "skip append" behavior.
        """
        base = _make_marketplace(tmp_path)
        console = _make_console_with_registry(tmp_path)
        summary = tmp_path / "summary.md"

        monkeypatch.setattr(_mod_empty, "generate_quality_table",
                            lambda *a, **kw: "")

        _run_main(monkeypatch, [
            "--mode", "cross-repo",
            "--console-path", str(console),
            "--marketplace-path", str(base),
            "--github-summary", str(summary),
        ])

        text = summary.read_text()
        assert "Marketplace Quality" in text
        # The False arm skips the append entirely: no "Card Quality
        # Matrix" heading and no trailing double-newline garbage.
        assert "Card Quality Matrix" not in text
        assert not text.endswith("\n\n\n")

    def test_generate_quality_table_returns_empty_without_registry(self, tmp_path):
        """Direct assertion that ``generate_quality_table`` returns ``""``
        for a console layout with no ``cardRegistry.ts``.

        This locks the real-world condition under which the ``if
        table:`` guard's False arm is exercised in production: a
        console checkout that is missing its card registry (e.g. a
        shallow / partial clone).
        """
        base = _make_marketplace(tmp_path)
        console = tmp_path / "console-bare"
        (console / "web/src/components/cards").mkdir(parents=True)
        # Deliberately no cardRegistry.ts.
        results = _mod_empty.Results()
        out = _mod_empty.generate_quality_table(str(base), str(console), set(), results)
        assert out == ""

    def test_generate_quality_table_returns_empty_without_console_path(self, tmp_path):
        """The other early-return path in ``generate_quality_table``:
        ``console_path`` is falsy. Locks the second half of the
        ``if not console_path: return ""`` guard."""
        base = _make_marketplace(tmp_path)
        results = _mod_empty.Results()
        out = _mod_empty.generate_quality_table(str(base), "", set(), results)
        assert out == ""


class TestScriptAsMain(unittest.TestCase):
    """Exercise the ``if __name__ == "__main__": main()`` entrypoint.

    ``main()`` calls ``sys.exit`` internally; we catch it so pytest keeps
    running.  ``runpy.run_path`` executes the file in-process, so coverage
    instrumentation records the final line — a subprocess would not.
    """

    def test_run_path_executes_main_module(self):
        script = os.path.join(os.path.dirname(__file__), "..",
                              "scripts", "validate_marketplace.py")

        import tempfile
        import pathlib
        with tempfile.TemporaryDirectory() as td:
            base = pathlib.Path(td)
            # Minimal fixture so main() has something to open and exits cleanly.
            (base / "registry.json").write_text('{"entries": []}')
            (base / "presets").mkdir()
            (base / "dashboards").mkdir()
            (base / "themes").mkdir()
            (base / "yaml").mkdir()

            cwd = os.getcwd()
            os.chdir(str(base))
            try:
                try:
                    runpy.run_path(os.path.abspath(script),
                                   run_name="__main__")
                except SystemExit:
                    # main() exits with 0 or 1 depending on findings; either
                    # value means the ``main()`` line ran.
                    pass
            finally:
                os.chdir(cwd)


class TestGenerateQualityTable(unittest.TestCase):

    def test_empty_when_console_path_missing(self):
        results = Results_dns()
        out = generate_quality_table("/some/base", "", set(), results)
        self.assertEqual(out, "")

    def test_empty_when_registry_ts_absent(self):
        import tempfile
        with tempfile.TemporaryDirectory() as base:
            with tempfile.TemporaryDirectory() as console_path:
                results = Results_dns()
                out = generate_quality_table(base, console_path, set(), results)
                self.assertEqual(out, "")

    def test_header_and_row_rendered_when_card_type_present(self):
        import tempfile
        import json
        with tempfile.TemporaryDirectory() as base:
            with tempfile.TemporaryDirectory() as console_path:
                # Create cardRegistry.ts so the path check passes
                cards_dir = os.path.join(console_path, "web", "src", "components", "cards")
                os.makedirs(cards_dir, exist_ok=True)
                with open(os.path.join(cards_dir, "cardRegistry.ts"), "w") as f:
                    f.write("// registry\n")

                # get_all_marketplace_card_types reads from preset JSON files
                presets_dir = os.path.join(base, "presets")
                os.makedirs(presets_dir, exist_ok=True)
                with open(os.path.join(presets_dir, "p1.json"), "w") as f:
                    json.dump({"card_type": "events"}, f)

                results = Results_dns()
                out = generate_quality_table(base, console_path, {"events"}, results)
                self.assertIn("Card Quality Matrix", out)
                self.assertIn("`events`", out)


if __name__ == "__main__":
    unittest.main()


class TestPinnedRefReachabilityWiring:
    """Static mode must run the pin-reachability gate (the #1333 class).

    The check lives in ``url_safety.py`` and its unit suite pins its
    verdicts, but nothing but this wiring arm holds the CLI call itself:
    dropping ``check_pinned_ref_reachability`` from ``cli.main`` leaves
    every unit test green while the gate silently stops running — the
    exact silent-gap shape the sibling checks' wiring arms guard.
    """

    def test_static_mode_runs_pinned_ref_reachability(self, tmp_path):
        import hashlib
        base = tmp_path / "marketplace"
        base.mkdir()
        presets = base / "presets"
        presets.mkdir()
        payload = json.dumps({"format": "kc-card-preset-v1",
                              "card_type": "pods", "title": "Pods"})
        (presets / "pods.json").write_text(payload)
        (base / "registry.json").write_text(json.dumps({
            "presets": [{
                "id": "pods", "type": "card-preset",
                "sha256": hashlib.sha256(payload.encode()).hexdigest(),
                "downloadUrl":
                    "https://raw.githubusercontent.com/"
                    "kubestellar/console-marketplace/"
                    "56de485a64b85316429ad5d82db018a12c1df2fd/"
                    "presets/pods.json"}],
            "themes": [], "dashboards": [],
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }))
        # A nonexistent marketplace-path marker: run static mode with
        # the reachability check patched (on the shim module the tests
        # load) to record the call, proving the wiring reaches it.
        import sys as _sys
        calls = []
        orig = _mod_empty.check_pinned_ref_reachability

        def recording(base, results, **kw):
            calls.append(base)
            return orig(base, results, **kw)

        _mod_empty.check_pinned_ref_reachability = recording
        try:
            monkey = pytest.MonkeyPatch()
            monkey.setattr(
                _sys, "argv",
                ["validate_marketplace.py", "--mode", "static",
                 "--marketplace-path", str(base)])
            try:
                with pytest.raises(SystemExit) as excinfo:
                    _mod_empty.main()
            finally:
                monkey.undo()
            # Exit 0 or 2 (warnings), never 1 (errors): the temp
            # marketplace is not a git repo, so the reachability check
            # correctly records its visible-skip warning (exit 2) - the
            # wiring arm asserts the CALL, not the verdict.
            assert excinfo.value.code in (0, 2)
        finally:
            _mod_empty.check_pinned_ref_reachability = orig
        assert calls == [str(base)]


class TestPrModeNetworkArms:
    """Issue #1510, option A: the PR gate adopts the two network arms.

    ``--mode pr`` must run everything ``cross-repo`` runs plus
    ``check_download_urls`` and ``check_installability`` - a PR that
    repoints a ``downloadUrl`` at an unreachable or wrong-content target
    must fail its own PR, not surface in the nightly report up to 24h
    later. The registry-staleness, theme-consistency and CNCF-coverage
    arms stay nightly-only (``full``), so the PR gate does not depend on
    their server-side thresholds. Before the #1510 change ``pr`` was not
    a mode at all, so these assertions redden on the old argparse
    choices (the process exits at argument parsing and no arm runs).
    """

    def test_pr_mode_requires_console_path(self, monkeypatch, tmp_path):
        base = _make_marketplace(tmp_path)
        code = _run_main(
            monkeypatch,
            ["--mode", "pr", "--marketplace-path", str(base)],
        )
        assert code == 1

    def test_pr_mode_runs_the_two_network_arms(self, monkeypatch, tmp_path):
        base = _make_marketplace(tmp_path)
        console = _make_console_with_registry(tmp_path)
        with mock.patch.object(
            _mod_empty, "check_download_urls"
        ) as download, mock.patch.object(
            _mod_empty, "check_installability"
        ) as installability:
            _run_main(
                monkeypatch,
                [
                    "--mode", "pr",
                    "--marketplace-path", str(base),
                    "--console-path", str(console),
                ],
            )
        download.assert_called_once()
        installability.assert_called_once()

    def test_pr_mode_skips_the_nightly_only_arms(self, monkeypatch, tmp_path):
        base = _make_marketplace(tmp_path)
        console = _make_console_with_registry(tmp_path)
        with mock.patch.object(
            _mod_empty, "check_registry_staleness"
        ) as staleness, mock.patch.object(
            _mod_empty, "check_theme_consistency"
        ) as theme, mock.patch.object(
            _mod_empty, "check_cncf_coverage"
        ) as cncf:
            _run_main(
                monkeypatch,
                [
                    "--mode", "pr",
                    "--marketplace-path", str(base),
                    "--console-path", str(console),
                ],
            )
        staleness.assert_not_called()
        theme.assert_not_called()
        cncf.assert_not_called()

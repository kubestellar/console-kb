"""Unit tests for ``scripts/auto_qa_filing_summary.py``.

Covers the CI-observability summary script for the nightly scan's filing
arm (issue #1542; the same gap class as fuzz.yml #597, validate-json.yml
#621, the unit-test workflows #636, render-smoke #1089, auto-qa's scan
half #1110, registry-drift #1112, the lint workflows #1376, the scan
workflows #1391, the monitor pair #1428, the node arm #1495 and the
shell arm #1487 - the record family's filing-arm member). The script
takes the filing step's outcome, action and six counts; these tests
exercise it against the count legs' integer-or-unknown polarity arms,
the env-default re-validation arms, the emit-before-exit contract and
the markdown escape boundary. The main() tests run in-process (the
``lint_summary`` style) so the repo's 100% coverage gate sees the whole
script, plus a subprocess test that pins the real CLI surface.
"""
from __future__ import annotations

import io
import json
import os
import runpy
import subprocess
import sys
from pathlib import Path

import pytest

from scripts import auto_qa_filing_summary as _mod

SCRIPT = os.path.normpath(
    os.path.join(os.path.dirname(__file__), "..", "scripts", "auto_qa_filing_summary.py")
)


def _record_line(stdout: str) -> dict:
    for line in stdout.splitlines():
        if line.startswith(f"{_mod.SUMMARY_PREFIX} "):
            return json.loads(line[len(_mod.SUMMARY_PREFIX) + 1 :])
    raise AssertionError(f"no {_mod.SUMMARY_PREFIX} line in stdout: {stdout!r}")


# The 2026-12-27 filing run's own counts (run 52067528815): three issues
# created, one finding dropped past MAX_ISSUES_PER_RUN, three Copilot
# assignments 403'd - the run the finding was filed over.
DEC_27_ARGS = [
    "--job", "create-issues",
    "--status", "pass",
    "--action", "file",
    "--created", "3",
    "--updated", "0",
    "--duplicates", "0",
    "--ruled-stubs", "0",
    "--cap-dropped", "1",
    "--assign-failed", "3",
]


# ── the count legs ──


def test_the_dec_27_filing_run_yields_the_real_counts(capsys):
    assert _mod.main(DEC_27_ARGS) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["job"] == "create-issues"
    assert record["status"] == "pass"
    assert record["action"] == "file"
    assert record["created_count"] == 3
    assert record["updated_count"] == 0
    assert record["duplicate_count"] == 0
    assert record["ruled_stub_count"] == 0
    assert record["cap_dropped_count"] == 1
    assert record["assign_failed_count"] == 3
    assert record["overall_status"] == "pass"


def test_the_record_carries_the_documented_fixed_keys(capsys):
    assert _mod.main(DEC_27_ARGS) == 0
    record = _record_line(capsys.readouterr().out)
    assert set(record) == {
        "job",
        "status",
        "action",
        "created_count",
        "updated_count",
        "duplicate_count",
        "ruled_stub_count",
        "cap_dropped_count",
        "assign_failed_count",
        "overall_status",
    }


def test_an_unset_count_maps_to_unknown_never_zero(capsys, monkeypatch):
    # The absent-measurement rule (the #1529 checked_count class, applied
    # to every count at once): a caller that feeds no count records the
    # literal "unknown", never a measured-looking clean zero.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    for env_name in {env for _, env, _ in _mod.COUNT_LEGS}:
        monkeypatch.delenv(env_name, raising=False)
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    for key in _mod.COUNT_KEYS:
        assert record[key] == "unknown", f"{key} must read unknown when unset, never 0"


def test_a_non_integer_count_is_refused_to_unknown(capsys, monkeypatch):
    # A corrupt or adversarial value (a typo'd env binding, a float, a
    # negative sign the grammar refuses) maps the leg to unknown rather
    # than crashing before the record is emitted.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_CREATED", "3 issues")
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["created_count"] == "unknown"


def test_a_digit_lookalike_count_is_refused_whole(capsys, monkeypatch):
    # A value whose characters are not decimal digits at all - the
    # circled digit three is a digit lookalike isdecimal() refuses, so
    # int() never sees it - maps the whole leg to unknown, never a
    # fabricated integer.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_UPDATED", "\u2462")
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["updated_count"] == "unknown"


def test_an_overlong_digit_run_is_refused_to_unknown(capsys, monkeypatch):
    # CPython's 4300-digit conversion limit: a longer run raises
    # ValueError from int() (crash-before-emit, the #1455/#1456 review's
    # residual class on the sibling scripts), so the guard maps it to
    # unknown instead.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_CREATED", "9" * 4301)
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["created_count"] == "unknown"


def test_the_longest_accepted_digit_run_converts(capsys, monkeypatch):
    # The bound is inclusive: exactly 4300 digits is CPython's own limit
    # and converts (the guard must not refuse one fewer than int() does).
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_CREATED", "7" * 4300)
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["created_count"] == int("7" * 4300)


def test_a_measured_zero_stays_a_measured_zero(capsys, monkeypatch):
    # The mirror of the absent-measurement rule: a caller that measured
    # zero (the arm created no issues and says so) records the integer
    # 0, never unknown - the two words must stay distinguishable.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    args = ["--job", "create-issues", "--status", "pass", "--action", "none"]
    for flag, _, key in _mod.COUNT_LEGS:
        args += [flag, "0"]
    assert _mod.main(args) == 0
    record = _record_line(capsys.readouterr().out)
    for key in _mod.COUNT_KEYS:
        assert record[key] == 0


def test_unicode_decimal_digits_convert(capsys, monkeypatch):
    # isdecimal()'s grammar is exactly int()'s decimal digits (Arabic-
    # Indic ١٢٣ is decimal and converts to 123), so a runner env holding
    # them records the integer, not unknown - the guard refuses only
    # what int() refuses.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_UPDATED", "١٢٣")
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["updated_count"] == 123


def test_each_count_reads_its_own_env_default(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_CREATED", "2")
    monkeypatch.setenv("AUTO_QA_FILING_UPDATED", "4")
    monkeypatch.setenv("AUTO_QA_FILING_DUPLICATES", "6")
    monkeypatch.setenv("AUTO_QA_FILING_RULED_STUBS", "8")
    monkeypatch.setenv("AUTO_QA_FILING_CAP_DROPPED", "10")
    monkeypatch.setenv("AUTO_QA_FILING_ASSIGN_FAILED", "12")
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "file"]) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["created_count"] == 2
    assert record["updated_count"] == 4
    assert record["duplicate_count"] == 6
    assert record["ruled_stub_count"] == 8
    assert record["cap_dropped_count"] == 10
    assert record["assign_failed_count"] == 12


def test_a_cli_count_overrides_its_env_default(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setenv("AUTO_QA_FILING_CREATED", "99")
    assert _mod.main(
        ["--job", "create-issues", "--status", "pass", "--action", "file", "--created", "1"]
    ) == 0
    record = _record_line(capsys.readouterr().out)
    assert record["created_count"] == 1


# ── the status and action validation and polarity rules ──


def test_an_env_sourced_typo_status_is_refused(monkeypatch):
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "success")  # typo'd value
    with pytest.raises(SystemExit) as excinfo:
        _mod.main(["--job", "create-issues"])
    assert excinfo.value.code == 2


def test_an_env_sourced_typo_action_is_refused(monkeypatch):
    monkeypatch.setenv("AUTO_QA_FILING_ACTION", "filed")  # typo'd value
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "pass")
    with pytest.raises(SystemExit) as excinfo:
        _mod.main(["--job", "create-issues"])
    assert excinfo.value.code == 2


def test_an_env_sourced_typo_job_is_refused(monkeypatch):
    # Issue #1407's class: --job's default is env-sourced (JOB), so
    # argparse's choices check never sees a typo'd env value.
    monkeypatch.setenv("JOB", "file-findings")  # typo'd value
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "pass")
    with pytest.raises(SystemExit) as excinfo:
        _mod.main([])
    assert excinfo.value.code == 2


def test_the_documented_unknown_job_default_is_refused_not_crashed(monkeypatch):
    # The same guard must also cover the no-flag no-env path: --job's
    # documented default is the literal "unknown", which is not a
    # JOB_CHOICES member. Without the guard this path flows the string
    # into the record's job leg as a silent value instead of
    # argparse's clean exit 2 (issue #1407's class).
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "pass")
    monkeypatch.delenv("JOB", raising=False)
    with pytest.raises(SystemExit) as excinfo:
        _mod.main([])
    assert excinfo.value.code == 2


def test_an_unknown_status_emits_the_record_then_exits_nonzero(capsys, monkeypatch):
    # The absent-measurement rule: the record is emitted first
    # (grep-able), then the exit status carries the verdict, so an
    # unmeasured leg can never read as a green step.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(["--job", "create-issues", "--status", "unknown", "--action", "unknown"]) == 1
    record = _record_line(capsys.readouterr().out)
    assert record["status"] == "unknown"
    assert record["overall_status"] == "unknown"


def test_a_fail_status_emits_the_record_then_exits_nonzero(capsys, monkeypatch):
    # The emit-before-exit contract: a red filing run still leaves the
    # grep-able line.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(["--job", "create-issues", "--status", "fail", "--action", "unknown"]) == 1
    assert _record_line(capsys.readouterr().out)["status"] == "fail"


def test_a_pass_status_exits_zero(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(DEC_27_ARGS) == 0


def test_an_unknown_action_never_maps_to_none(capsys, monkeypatch):
    # The skipped-class polarity (the #1428 rule): a gated-out filing
    # step whose outcome the caller did not feed records action
    # "unknown", never "none" - "the arm was gated out" and "the arm ran
    # and filed nothing" must stay distinguishable in the record.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(["--job", "create-issues", "--status", "unknown", "--action", "unknown"]) == 1
    assert _record_line(capsys.readouterr().out)["action"] == "unknown"


def test_every_action_vocabulary_word_reaches_the_record(capsys, monkeypatch):
    # The closed vocabulary the issue names: file / update / none /
    # unknown. A word that argparse's choices refuse would break the
    # record's contract, so each one must flow through unchanged.
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    for word in _mod.ACTION_CHOICES:
        assert (
            _mod.main(["--job", "create-issues", "--status", "fail", "--action", word]) == 1
        )
        assert _record_line(capsys.readouterr().out)["action"] == word


def test_an_unknown_action_is_refused_by_argparse():
    with pytest.raises(SystemExit) as excinfo:
        _mod.main(["--job", "create-issues", "--action", "create"])
    assert excinfo.value.code == 2


def test_the_env_default_status_is_used_when_the_flag_is_absent(capsys, monkeypatch):
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "fail")
    monkeypatch.setenv("JOB", "create-issues")
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main([]) == 1
    assert _record_line(capsys.readouterr().out)["status"] == "fail"


def test_the_env_default_action_is_used_when_the_flag_is_absent(capsys, monkeypatch):
    monkeypatch.setenv("AUTO_QA_FILING_STATUS", "fail")
    monkeypatch.setenv("AUTO_QA_FILING_ACTION", "update")
    monkeypatch.setenv("JOB", "create-issues")
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main([]) == 1
    assert _record_line(capsys.readouterr().out)["action"] == "update"


# ── the record line and the Summary-tab table ──


def test_the_record_line_is_single_line_and_emitted_before_the_table(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(DEC_27_ARGS) == 0
    out = capsys.readouterr().out
    lines = out.splitlines()
    prefix_lines = [i for i, line in enumerate(lines) if line.startswith(f"{_mod.SUMMARY_PREFIX} ")]
    assert len(prefix_lines) == 1
    assert lines[prefix_lines[0]].endswith("}")
    # The record line comes before the table (emit-before-exit: the
    # grep-able line is the first structured output).
    assert "### Auto-QA Filing" in "\n".join(lines[prefix_lines[0] + 1 :])


def test_the_step_summary_table_names_the_jobs_label(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(DEC_27_ARGS) == 0
    out = capsys.readouterr().out
    assert "### Auto-QA Filing (Create issues for findings) Summary" in out
    assert "| Issues created | 3 |" in out
    assert "| Dropped past the per-run cap | 1 |" in out
    assert "| Copilot assignments failed | 3 |" in out


def test_the_table_escapes_markdown_metacharacters():
    # md_escape is the render-boundary rule (#1178): the job and action
    # legs are fixed enums today, but the table writer must still route
    # any string leg through the escaper so a future key cannot break
    # out of the table.
    record = {
        "job": "a|b`c",
        "status": "pass",
        "action": "none",
        "created_count": 1,
        "updated_count": 0,
        "duplicate_count": 0,
        "ruled_stub_count": 0,
        "cap_dropped_count": 0,
        "assign_failed_count": 0,
        "overall_status": "pass",
    }
    rendered = _mod.format_step_summary_markdown(record)
    assert "a\\|b&#96;c" in rendered


def test_the_table_writer_handles_the_documented_job_label():
    for job, label in _mod.JOB_LABELS.items():
        record = _mod.build_summary_record(
            job, "pass", "none", {key: 0 for key in _mod.COUNT_KEYS}
        )
        assert f"### {label} Summary" in _mod.format_step_summary_markdown(record)


def test_the_table_lands_in_the_step_summary_file_when_set(tmp_path, capsys, monkeypatch):
    summary_path = tmp_path / "step_summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary_path))
    assert _mod.main(DEC_27_ARGS) == 0
    out = capsys.readouterr().out
    # The record line goes to stdout only; the table goes to the file only
    # (the shared writer's contract).
    assert _mod.SUMMARY_PREFIX in out
    assert "### Auto-QA Filing" not in out
    assert "### Auto-QA Filing" in summary_path.read_text(encoding="utf-8")


def test_the_unknown_count_renders_in_the_table(capsys, monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    assert _mod.main(["--job", "create-issues", "--status", "pass", "--action", "none"]) == 0
    out = capsys.readouterr().out
    assert "| Issues created | unknown |" in out


# ── the pure helpers ──


def test_build_summary_record_shapes_the_fixed_keys():
    counts = {
        "created_count": 3,
        "updated_count": 0,
        "duplicate_count": 1,
        "ruled_stub_count": 0,
        "cap_dropped_count": 1,
        "assign_failed_count": 3,
    }
    record = _mod.build_summary_record("create-issues", "pass", "file", counts)
    assert record["job"] == "create-issues"
    assert record["status"] == "pass"
    assert record["action"] == "file"
    assert record["overall_status"] == "pass"
    for key, value in counts.items():
        assert record[key] == value


def test_parse_count_refuses_none_and_garbage_uniformly():
    assert _mod.parse_count(None) == "unknown"
    assert _mod.parse_count("") == "unknown"
    assert _mod.parse_count("3.5") == "unknown"
    assert _mod.parse_count("-1") == "unknown"
    assert _mod.parse_count(" 3") == "unknown"
    assert _mod.parse_count("0") == 0
    assert _mod.parse_count("17") == 17


# ── the real CLI surface (subprocess and main guard) ──


def test_main_guard_runs_script(monkeypatch):
    monkeypatch.delenv("GITHUB_STEP_SUMMARY", raising=False)
    monkeypatch.setattr(
        sys,
        "argv",
        ["auto_qa_filing_summary.py", *DEC_27_ARGS],
    )
    with pytest.raises(SystemExit) as excinfo:
        runpy.run_path(SCRIPT, run_name="__main__")
    assert excinfo.value.code == 0


def test_the_cli_runs_end_to_end_from_the_real_repository_root():
    repo_root = Path(__file__).resolve().parents[1]
    result = subprocess.run(
        [
            sys.executable,
            SCRIPT,
            "--job", "create-issues",
            "--status", "pass",
            "--action", "file",
            "--created", "3",
            "--updated", "0",
            "--duplicates", "0",
            "--ruled-stubs", "0",
            "--cap-dropped", "1",
            "--assign-failed", "3",
        ],
        capture_output=True,
        text=True,
        env={**os.environ, "GITHUB_STEP_SUMMARY": ""},
        cwd=str(repo_root),
    )
    assert result.returncode == 0
    record = _record_line(result.stdout)
    assert record["job"] == "create-issues"
    assert record["status"] == "pass"
    assert record["action"] == "file"
    assert record["cap_dropped_count"] == 1

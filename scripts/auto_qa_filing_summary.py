#!/usr/bin/env python3
"""Structured CI-observability summary for the nightly scan's filing arm.

``marketplace-auto-qa.yml``'s "Create issues for findings" step is the
nightly scan's filing arm: it dedups against open plus recently closed
``[Auto-QA]`` issues, suppresses ruled-stub replays, creates at most
``MAX_ISSUES_PER_RUN`` category issues, updates open duplicates and
auto-assigns Copilot to each new issue. Every action it takes is SLO 1's
detection leg landing ("time to a *filed* finding"), and every one of
those actions left only free-text ``core.info`` / ``core.warning`` lines:
no ``*_SUMMARY:`` record, no ``$GITHUB_STEP_SUMMARY`` entry, no script
behind the verdicts (verified live on green scheduled run 52067528815,
2026-12-27: the job log carries exactly two structured records, both
from the scan step - ``AUTO_QA_SUMMARY`` and ``MARKETPLACE_QUALITY_SUMMARY``
- while the filing step's three created issues, one finding dropped
past the per-run cap, and three Copilot-assignment 403s read only as
prose). The gated-out class is invisible entirely: on clean-scan run
51907846252 both filing steps were gated out and the log carries no
evidence the arm was evaluated at all - the same skipped-class shape
the monitor record was filed over (issue #1428).

This module is the script half of that record (issue
[#1542](https://github.com/kubestellar/console-marketplace/issues/1542)),
following the summary-script family (``monitor_summary.py`` /
``shell_unit_summary.py``: ``step_summary_io`` as the shared writer, the
100% coverage gate over ``scripts/**`` Python). It takes the filing
step's outcome from ``--status`` / ``AUTO_QA_FILING_STATUS``, its action
from ``--action`` / ``AUTO_QA_FILING_ACTION``, and six count legs from
``--created`` / ``--updated`` / ``--duplicates`` / ``--ruled-stubs`` /
``--cap-dropped`` / ``--assign-failed`` (each with its own
``AUTO_QA_FILING_<NAME>`` env default), then emits:

  - a bounded markdown table (written to ``$GITHUB_STEP_SUMMARY`` when
    set, else stdout)
  - a single-line ``AUTO_QA_FILING_SUMMARY: {...}`` JSON record with
    fixed keys only (job, status, action, created_count,
    updated_count, duplicate_count, ruled_stub_count,
    cap_dropped_count, assign_failed_count, overall_status)

Polarity rules this record carries (the convention every sibling record
in this repo already encodes - an absent measurement must never read as
a clean window):

  - ``status`` is the caller-supplied step outcome and nothing else; the
    unset or off-vocabulary value is the literal ``unknown``, never
    ``pass`` (re-validated through ``step_summary_io.validate_status_choices``
    so a typo'd env value cannot flow a silent pass into the record).
  - ``action`` is the caller-supplied filing action on the same terms,
    with the monitor record's skipped-class rule: its absent word is
    ``unknown``, never ``none`` - a gated-out filing step (a clean scan,
    a ``skip_issue_creation`` dispatch) is not a measured did-nothing,
    and the record must keep the two apart. The closed vocabulary is the
    arm's own branches: ``file`` (at least one issue created),
    ``update`` (only open duplicates updated), ``none`` (the arm ran
    and found nothing to do), ``unknown``.
  - every count leg is the caller-supplied integer and nothing else;
    the unset or non-integer value is the literal ``unknown``, never
    ``0`` - a missing measurement must not read as a measured
    zero-count action (the #1529 checked_count class, applied to every
    count at once).
  - the record is emitted BEFORE the exit status carries the verdict
    (emit-before-exit, the ``patrol-summary`` contract): a red or
    unmeasured step still leaves the grep-able line behind.

No exporter, metrics backend, or external data flow is added: stdout /
``$GITHUB_STEP_SUMMARY`` only.

Usage:
    python3 scripts/auto_qa_filing_summary.py --job create-issues \
        --status pass --action file --created 3 --updated 0 \
        --duplicates 1 --ruled-stubs 0 --cap-dropped 1 --assign-failed 3
    AUTO_QA_FILING_STATUS=fail JOB=create-issues \
        python3 scripts/auto_qa_filing_summary.py

Exit status: 0 on a recorded "pass" and nothing else. A "fail"
verdict, and the unset/unknown fallback alike, exit 1 - the workflow
caller feeds a real outcome on every live path, so the unknown arm
functions as the drift guard.
"""
from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# The shared writer/escaper/env-default guards the summary-script family
# shares (scripts/step_summary_io.py); one import, no private copies
# (the render-smoke drift suite's regression case).
from step_summary_io import (  # noqa: E402
    md_escape,
    validate_choices_default,
    validate_status_choices,
    write_step_summary,
)

# The single-line record's stdout prefix (the runbook's grep command keys
# on it; the drift suite pins its literal).
SUMMARY_PREFIX = "AUTO_QA_FILING_SUMMARY:"

# The filing-arm job this record describes. One job, one record per run
# of the arm (the family's --job shape, kept for the vocabulary even
# though the arm has no sibling jobs: a future split of the filing step
# extends this set rather than growing a second prefix).
JOB_CHOICES = ("create-issues",)

JOB_LABELS = {
    "create-issues": "Auto-QA Filing (Create issues for findings)",
}

# The action vocabulary the arm's own branches admit. `file` - at least
# one issue was created; `update` - no issue was created but at least
# one open duplicate was updated; `none` - the arm ran, found findings
# to process, and took no filing action (every category matched the
# ruled-stub suppression or the dedup skip with nothing to update);
# `unknown` - the absent-measurement word (a gated-out step whose
# outcome the caller did not feed), never a silent `none` (the #1428
# skipped-class rule).
ACTION_CHOICES = ("file", "update", "none", "unknown")

# The six count legs, in record order. Each entry is the flag name, the
# env var the flag's default is sourced from, and the record key the
# validated value lands on; the values are validated as non-negative
# integers or refused to the literal "unknown" (never 0 - the
# absent-measurement rule).
COUNT_LEGS: tuple[tuple[str, str, str], ...] = (
    ("--created", "AUTO_QA_FILING_CREATED", "created_count"),
    ("--updated", "AUTO_QA_FILING_UPDATED", "updated_count"),
    ("--duplicates", "AUTO_QA_FILING_DUPLICATES", "duplicate_count"),
    ("--ruled-stubs", "AUTO_QA_FILING_RULED_STUBS", "ruled_stub_count"),
    ("--cap-dropped", "AUTO_QA_FILING_CAP_DROPPED", "cap_dropped_count"),
    ("--assign-failed", "AUTO_QA_FILING_ASSIGN_FAILED", "assign_failed_count"),
)

COUNT_KEYS: tuple[str, ...] = tuple(key for _, _, key in COUNT_LEGS)

# The longest decimal string the parser will convert with int(). CPython's
# default integer-string-conversion limit is 4300 digits (int() accepts
# exactly that many and refuses 4301), so a decimal run longer than this
# bound would raise ValueError from int() (crash-before-emit, the
# #1455/#1456 review's residual class on the sibling scripts). No real
# count can approach the bound (the arm caps itself at MAX_ISSUES_PER_RUN
# findings per run), so an over-long digit run is a corrupt or
# adversarial value whose leg must read unknown, never a crash and never
# a fabricated integer.
MAX_COUNT_DIGITS = 4300


def parse_count(value: str | None) -> int | str:
    """Convert one caller-supplied count, or refuse it honestly.

    Two guards: ``isdecimal`` (whose grammar is exactly int()'s decimal
    digits, so a Unicode lookalike int() refuses never reaches the
    conversion) and the length bound (CPython's own 4300-digit
    conversion limit). Either refusal, and the unset value itself, map
    the leg to ``unknown`` - the honest-unmeasured verdict - rather
    than crashing before the record is emitted or fabricating a zero.
    """
    if value is None:
        return "unknown"
    if value.isdecimal() and len(value) <= MAX_COUNT_DIGITS:
        return int(value)
    return "unknown"


def build_summary_record(
    job: str,
    status: str,
    action: str,
    counts: dict[str, int | str],
) -> dict[str, object]:
    """Return the bounded, fixed-shape summary record for one filing run."""
    record: dict[str, object] = {
        "job": job,
        "status": status,
        "action": action,
    }
    for key in COUNT_KEYS:
        record[key] = counts[key]
    record["overall_status"] = status
    return record


def format_step_summary_markdown(record: dict[str, object]) -> str:
    """Render the filing run's record as its Summary-tab table.

    Every string leg is escaped with ``md_escape`` before it enters a
    table cell (the #1178 render-boundary rule), so a hostile or
    caller-built record cannot break out of the table even though
    ``--job``'s, ``--status``'s and ``--action``'s choices bound those
    legs today; the label lookup falls back to the raw job string, so an
    unknown job still renders rather than crashing.
    """
    job = str(record["job"])
    label = JOB_LABELS.get(job, job)
    esc = lambda value: md_escape(str(value))  # noqa: E731
    rows = [
        ("Job", esc(job)),
        ("Status", esc(record["status"])),
        ("Action", esc(record["action"])),
        ("Issues created", esc(record["created_count"])),
        ("Issues updated", esc(record["updated_count"])),
        ("Duplicates skipped", esc(record["duplicate_count"])),
        ("Ruled stubs suppressed", esc(record["ruled_stub_count"])),
        ("Dropped past the per-run cap", esc(record["cap_dropped_count"])),
        ("Copilot assignments failed", esc(record["assign_failed_count"])),
        ("Overall status", esc(record["overall_status"])),
    ]
    cells = [f"| {field} | {value} |" for field, value in rows]
    lines = [f"### {md_escape(label)} Summary", "", "| Field | Value |", "|---|---|", *cells, ""]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    # The workflow summary step calls this with the filing step's real
    # outcome, action and counts; by-hand callers get the unknown-status
    # drift guard documented in the module docstring.
    argv = sys.argv[1:] if argv is None else argv
    parser = argparse.ArgumentParser(
        prog="auto_qa_filing_summary.py",
        description="Emit the bounded AUTO_QA_FILING_SUMMARY record for one nightly filing run.",
    )
    parser.add_argument(
        "--job",
        dest="job",
        default=os.environ.get("JOB", "unknown"),
        choices=sorted(JOB_CHOICES),
        help="which filing job the record describes (create-issues)",
    )
    parser.add_argument(
        "--status",
        dest="status",
        default=os.environ.get("AUTO_QA_FILING_STATUS", "unknown"),
        choices=["pass", "fail", "unknown"],
        help="the filing step's outcome",
    )
    parser.add_argument(
        "--action",
        dest="action",
        default=os.environ.get("AUTO_QA_FILING_ACTION", "unknown"),
        choices=list(ACTION_CHOICES),
        help="what the filing arm did (file, update, none; unknown when the step was gated out)",
    )
    for flag, env_name, key in COUNT_LEGS:
        parser.add_argument(
            flag,
            dest=key,
            default=os.environ.get(env_name),
            help=f"the filing step's {flag.lstrip('--').replace('-', ' ')} count (env {env_name})",
        )
    args = parser.parse_args(argv)

    # argparse applies choices only to CLI-supplied values; a default
    # sourced from an environment variable bypasses the check entirely,
    # so each env default is re-validated by hand: the step_summary_io
    # guards turn a typo'd AUTO_QA_FILING_STATUS into a clean refusal
    # instead of a silent pass.
    validate_status_choices(parser, "--status", args.status, "AUTO_QA_FILING_STATUS")
    # The job and action legs carry the same env-default shape: without
    # the guard a JOB / AUTO_QA_FILING_ACTION typo (or the documented
    # "unknown" default, with no flag and no env) reached the label
    # lookups and vocabularies as a silent string instead of
    # argparse's clean refusal (issue #1407's class).
    validate_choices_default(parser, "--job", args.job, "JOB", sorted(JOB_CHOICES))
    validate_choices_default(
        parser, "--action", args.action, "AUTO_QA_FILING_ACTION", list(ACTION_CHOICES)
    )

    counts = {key: parse_count(getattr(args, key)) for key in COUNT_KEYS}
    record = build_summary_record(args.job, args.status, args.action, counts)

    # Emit-before-exit: the grep-able record line prints first, then the
    # Summary-tab table, and only then does the verdict reach the exit
    # status (a red or unmeasured filing run still leaves the line).
    print(f"{SUMMARY_PREFIX} {json.dumps(record, sort_keys=True)}")
    write_step_summary(format_step_summary_markdown(record))

    return 0 if args.status == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())

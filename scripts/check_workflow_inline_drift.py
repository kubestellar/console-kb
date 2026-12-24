#!/usr/bin/env python3
"""Gate: identical inline workflow logic must not drift between its copies.

Issue #4156 (the accepted console-marketplace#1245 class, this
repository's instance): the same shell/jq logic pasted inline at
multiple ``.github/workflows/*.yml`` sites drifts silently, because no
existing gate can see the copies — ``scripts/.jscpd.json`` (the
duplication ratchet wired into scripts-tests.yml's duplication-check
job) runs with ``format: ["javascript"]`` only, so no YAML workflow
file is scanned and the inline shell inside its ``run:`` blocks doubly
so. The live instance here is the search-then-select dedup block that
was pasted at five sites (``scheduled-workflow-failure-issue.yml``'s
open-issue check, ``startup-failure-patrol.yml``'s open-issue check
and clean-window comment step, and ``alert-canary.yml``'s
alert-liveness and patrol-liveness legs) in two filter variants — the
class already fired in four sibling repositories (console-marketplace
#1244: four copies drifted between the two commits of one PR;
homebrew-tap's #577/#912 lineage; console's five-site #25598;
kubestellar-mcp's four-site #1543), and this repository's two variants
carried exactly the divergence the class produces: one repo, two jq
shapes for the same selection, one of them interpolating the title
into the jq program text (the shell-injection shape console's #13720
fix hardened away for this same query).

This gate is that gate, ported from ``kubestellar/console``'s
``scripts/check_workflow_inline_drift.py`` (PR #25601, itself the port
of console-marketplace #1247, and ported by kubestellar-mcp as PR
#1550) with this repository's calibration measured on its workflows:
the first landing is **warning-only** (``WARNING_ONLY = True``), the
same one-release-window shape the owner picked for the
console-marketplace#1200 gate ruling; violations print as
``::warning::`` and the gate exits 0, so the tree's existing drifted
pairs become visible without breaking CI. The enforcement flip waits
for a green release window and is NOT part of this port.

What this gate checks
---------------------
Every ``run:`` block in every workflow is split into ``run``
statements (the same line-based split shell uses), each statement is
normalized (assignments to ``run``-local variables like
``SEARCH_TITLE`` are dropped, surrounding whitespace collapsed,
``echo``/``printf`` output vocabulary dropped), and statements of at
least ``MIN_STATEMENT_TOKENS`` shell tokens are fingerprinted. When
the same fingerprint appears at two or more sites, the copies must be
**byte-identical after normalization**; the gate reports both sites
when they diverge. Identical copies pass — which is the ratchet
holding, not a miss: the five #4156 dedup sites are rewired to the
tested ``select-tracker`` mode, so no pasted dedup block remains.

Deliberately out of scope: ``uses:``/``with:`` blocks, ``env:`` maps,
comment lines, ``echo``/``printf`` statements, and statements below
the token floor (a two-token line is not a copy, it is the language).
The gate compares only shell statements inside ``run:`` blocks, which
is where the pasted-logic class lives.

Usage: ``python3 scripts/check_workflow_inline_drift.py [--root DIR]``
Exit codes: 0 clean (or warnings-only), 1 divergence found while
enforcing, 2 usage error.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from collections import defaultdict
from pathlib import Path

WORKFLOW_DIR = ".github/workflows"

# A statement shorter than this many shell tokens is common shell
# vocabulary, not a pasted block; comparing it would fire on every
# `set -euo pipefail` pair in the tree.
MIN_STATEMENT_TOKENS = 12

# Warning-only first landing (the owner's #1200 ruling shape: one
# release window of visibility, then the enforcement flip). The 53
# pairs the calibrated gate reports on today's tree print as
# ::warning:: and exit 0; flip to False to enforce.
WARNING_ONLY = True

# Assignment to a run-local variable: the TARGET is site-specific
# plumbing (MATCHES=, EXISTING=, ISSUE_NUMBER=), but the VALUE is
# often the pasted block itself (``MATCHES=$(gh issue list ... --jq
# '...')`` is the founding #4156 instance), so the target is stripped
# and the command fingerprinted rather than the statement dropped.
_ASSIGN_RE = re.compile(r"^([A-Za-z_]\w*)=(.*)$", re.DOTALL)

# Shell variable references ($NAME, ${NAME}): masked in BOTH the
# identity key and the comparison text, because the five #4156 sites
# differ only in their variable names (EXISTING vs ISSUE_NUMBER,
# LABEL vs INCIDENT_LABEL) while sharing the command - a
# variable-name difference in a pasted block is not behavioral drift.
# Quoted string literal CONTENTS stay in the comparison text (the
# founding #1244 drift was inside a quoted jq program: two sites'
# warning cited the runbook, two did not) and are masked only in the
# identity key.
_VAR_RE = re.compile(r"\$\{?[A-Za-z_]\w*\}?")

# Output vocabulary, dropped: a long echo/printf line is a message,
# not logic, and 125 of the 178 raw pairs the marketplace shape
# reports on this tree are exactly that family (measured 2026-12-09;
# the nil-safety.yml echo list alone contributes most of them). The
# founding class is pasted COMMANDS; comparing messages would make
# the gate noise everyone ignores.
_OUTPUT_VOCAB_RE = re.compile(r"^(?:echo|printf)\s")

# Keyword/control lines and one-char tokens: plumbing, dropped.
_DROP_RE = re.compile(
    r"""^(?:local\s+[A-Za-z_][\w]*=|
        [A-Za-z_][\w]*\+\+|--|\{|\}|fi|then|else|do|done|esac|
        if\s|for\s|while\s|case\s|function\s
    )""",
    re.VERBOSE,
)

# The step-site label a violation names: file + step name when the
# enclosing `- name:` is parseable, else file + run-block ordinal.
_NAME_LINE_RE = re.compile(r"^\s*-\s*name:\s*(.+?)\s*$")
_RUN_LINE_RE = re.compile(r"^\s*run:\s*[|>]?\s*$")
# A job key under ``jobs:``: two-space indented ``name:`` (jobs nest at
# exactly two spaces; deeper two-space-looking keys like a job's
# ``defaults:`` are past the run-block walker's concerns). The site
# label carries the job so a warning naming a step name repeated
# across jobs names the job's copy to open (#4172; the shape every
# sibling repo already carries: docs #7903, console-marketplace
# #1296, kubestellar-mcp PR #1550).
_JOB_LINE_RE = re.compile(r"^  ([A-Za-z_][\w-]*):\s*(?:#.*)?$")


def _split_statements(block: str) -> list[str]:
    """Split a run-block body into shell statements, line-based.

    Multi-line constructs (a ``$( ... )`` command substitution, a
    backslash continuation) are kept together by indentation
    heuristics only to the extent the copiers kept them together: the
    fingerprint compares normalized text, so what matters is that the
    same paste splits the same way at every site, which a line-based
    split of trailing-backslash-joined lines guarantees. Statements
    end at a line that does not end with ``\\``.
    """
    statements: list[str] = []
    current: list[str] = []
    for line in block.splitlines():
        stripped = line.rstrip()
        if not stripped.strip() or stripped.lstrip().startswith("#"):
            if current:
                statements.append("\n".join(current))
                current = []
            continue
        current.append(stripped)
        if not stripped.endswith("\\"):
            statements.append("\n".join(current))
            current = []
    if current:
        statements.append("\n".join(current))
    return statements


def _normalize(statement: str) -> str | None:
    """Return the fingerprintable form of one statement, or None.

    None means the statement is plumbing (a bare assignment like
    ``LABEL=workflow-failure``, a keyword line, a comment, an
    echo/printf message line, a too-short line) and does not
    participate in copy identity. An assignment whose VALUE is a
    command (``EXISTING=$(gh issue list ...)``) keeps its command:
    the target is stripped, the command is compared.
    """
    text = statement.strip()
    if not text:
        return None
    if _DROP_RE.match(text):
        return None
    assign = _ASSIGN_RE.match(text)
    if assign:
        text = assign.group(2).strip()
        if not text or not text.startswith("$"):
            # A plain value assignment (LABEL=workflow-failure) is
            # per-site plumbing, not copied logic.
            return None
        # Strip the command-substitution wrapper's leading $( so the
        # token floor counts the command itself.
        text = text.lstrip("$").lstrip("(")
    if _OUTPUT_VOCAB_RE.match(text):
        return None
    # Shell variables mask to a placeholder: variable-NAME differences
    # between copies are not behavioral drift (#4156's sites differ
    # in LABEL vs INCIDENT_LABEL).
    text = _VAR_RE.sub("$VAR", text)
    collapsed = re.sub(r"\s+", " ", text)
    if len(collapsed.split()) < MIN_STATEMENT_TOKENS:
        return None
    return collapsed


def _iter_run_blocks(workflow: Path):
    """Yield ``(site_label, block_id, run_body)`` for every run: block.

    ``block_id`` is the run block's identity for the sibling skip: the
    pair ``(file name, run ordinal)``, unique per run block in the
    tree. It is NOT the site label - labels carry the step name for
    the human and repeat when a step name repeats across jobs, which
    is exactly why the skip must compare identity, not labels (#4172:
    the label-equality skip suppressed real cross-job drift pairs in
    every sibling repo's copy of this gate until they fixed it -
    console #25684, kubestellar-mcp PR #1550; the premise is live
    here too, `Install dependencies` repeats across three jobs of
    cncf-install-gen.yml).
    """
    lines = workflow.read_text(encoding="utf-8").splitlines()
    step_name = ""
    job_name = ""
    run_index = 0
    in_jobs = False
    i = 0
    while i < len(lines):
        line = lines[i]
        if line.strip() and not line[0].isspace():
            # A top-level key: track only whether jobs: began, so a
            # 2-space key under some OTHER top-level section (env:,
            # defaults:) is never mistaken for a job.
            if not line.startswith("#"):
                in_jobs = line.split("#", 1)[0].rstrip() == "jobs:"
        else:
            job_match = _JOB_LINE_RE.match(line)
            if in_jobs and job_match:
                job_name = job_match.group(1)
        name_match = _NAME_LINE_RE.match(line)
        if name_match:
            step_name = name_match.group(1)
        if _RUN_LINE_RE.match(line):
            run_index += 1
            body: list[str] = []
            i += 1
            while i < len(lines):
                # A run block's body is every following line that is
                # blank or indented at least as deep as the block's
                # own statements (10 spaces: the step list nests run
                # bodies two levels past the 6-space `run:` key).
                line = lines[i]
                indented = len(line) - len(line.lstrip(" "))
                if line.strip() == "" or indented >= 10:
                    body.append(line)
                    i += 1
                    continue
                break
            # The job component disambiguates repeated step names
            # across jobs; a run block parsed before any job key
            # (none in this tree) keeps the job-less form rather
            # than mislabeling.
            step = step_name or f"run #{run_index}"
            site = (
                f"{workflow.name}: {job_name}/{step}"
                if job_name
                else f"{workflow.name}: {step}"
            )
            block_id = (workflow.name, run_index)
            yield site, block_id, "\n".join(body)
            # The body loop above breaks ON the first non-body line,
            # which in a normal steps list is the next step's
            # `- name:` line (or the next `run:`), so it must be
            # re-examined by this loop: falling through to `i += 1`
            # here would skip it and leave every step name after a
            # multi-line run block stale (the first block's name).
            # Measured on this tree at the fix landing: 19 of 36 run
            # blocks across cncf-install-gen.yml,
            # cncf-mission-gen.yml and startup-failure-patrol.yml
            # carried the wrong step name (docs #7892's finding,
            # fixed there by PR #7893 and in every sibling repo
            # since: console #25683, console-marketplace #1290,
            # kubestellar-mcp PR #1550).
            continue
        i += 1


def collect_copies(root: Path) -> dict[str, list[tuple[str, tuple, str]]]:
    """Map each fingerprint to its ``[(site, block_id, normalized_text)]`` sites."""
    workflow_dir = root / WORKFLOW_DIR
    copies: dict[str, list[tuple[str, tuple, str]]] = defaultdict(list)
    if not workflow_dir.is_dir():
        return copies
    # ``*.lock.yml`` files are gh-aw COMPILED artifacts ("DO NOT
    # EDIT", regenerated from their sources): a divergence between
    # two locks is a compiler-version or source difference, never
    # hand drift, and reporting it sends a maintainer to edit a file
    # the header forbids editing (docs #7892's exclusion, mirrored by
    # every sibling repo's port; this tree carries none today, the
    # filter keeps it that way).
    for workflow in sorted(
        p for p in workflow_dir.glob("*.yml") if not p.name.endswith(".lock.yml")
    ):
        for site, block_id, body in _iter_run_blocks(workflow):
            for statement in _split_statements(body):
                normalized = _normalize(statement)
                if normalized is None:
                    continue
                key = _identity_key(normalized)
                copies[key].append((site, block_id, normalized))
    return copies


def _identity_key(normalized: str) -> str:
    """The copy-identity key: the statement's shape, not its literals.

    Two pasted copies of one block keep their structure but may drift
    a literal (the #1244 drift was inside a single-quoted jq program:
    two sites' warning cited the runbook, two did not; this
    repository's dedup-block jq tail is single-quoted too). The identity key is
    the normalized text with BOTH quote forms' literal contents
    replaced by ``"..."`` — the marketplace port masked double quotes
    only, which leaves a single-quoted jq tail in the key, so a pair
    drifted inside its jq program changes the KEY too and never forms
    a pair at all (the exact founding drift class sailing through
    unreported; caught by this port's red-first suite). A pair differs
    in key only when the *shape* differs, and a same-key pair with
    different text is exactly a drifted copy - the class this gate
    exists for.
    """
    double_masked = re.sub(r'"[^"]*"', '"..."', normalized)
    return re.sub(r"'[^']*'", "'...'", double_masked)


def check_all(root: Path) -> list[tuple[str, str, str, str]]:
    """Return one ``(site_a, site_b, text_a, text_b)`` per divergent pair."""
    violations: list[tuple[str, str, str, str]] = []
    copies = collect_copies(root)
    for _key, sites in sorted(copies.items()):
        if len(sites) < 2:
            continue
        texts: dict[str, list[tuple[str, tuple]]] = defaultdict(list)
        for site, block_id, text in sites:
            texts[text].append((site, block_id))
        if len(texts) < 2:
            continue
        variants = sorted(texts.items())
        first_text, first_sites = variants[0]
        for other_text, other_sites in variants[1:]:
            # A step cannot drift against itself: two same-shaped
            # statements inside ONE run block are sibling commands of
            # one step, not copies at two sites. The drift class is
            # copies at DIFFERENT sites (docs #7892's audited shape;
            # on this tree at the first fix landing all three
            # reported pairs were exactly this noise - the two
            # label-create arms of one step and the counter greps of
            # one step, each warning pairing a step with itself).
            # The skip compares run-block IDENTITY, not site labels:
            # labels repeat when a step name repeats across jobs (the
            # #4172 finding - a label-equality skip suppressed real
            # cross-job pairs in every sibling repo's copy of this
            # gate until console #25684 and kubestellar-mcp PR #1550
            # fixed it; the premise is live here: `Install
            # dependencies` runs in three jobs of cncf-install-gen.yml).
            if first_sites[0][1] == other_sites[0][1]:
                continue
            violations.append(
                (first_sites[0][0], other_sites[0][0], first_text, other_text)
            )
    return violations


def _publish_pair_count(count: int) -> None:
    """Publish the measured drifted-pair count to ``$GITHUB_OUTPUT``.

    Spec 21 (issue #4432): the gate job's summary step reads the
    measured window through ``steps.gate.outputs.pair_count`` (the
    DRIFTED_PAIRS env binding), so a green run's record can say
    ``pair_count: 0`` instead of the literal ``unknown`` the
    absent-measurement default carries. Writing the count BEFORE the
    exit paths (both the warning-only exit 0 and the enforcement
    exit 1) is the write-ahead rule every summary binding uses: a
    detected window still reaches the record. Outside Actions the
    function is a no-op (no ``GITHUB_OUTPUT`` in the environment).
    """
    output_path = os.environ.get("GITHUB_OUTPUT")
    if not output_path:
        return
    with open(output_path, "a", encoding="utf-8") as output_file:
        output_file.write(f"pair_count={count}\n")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--root", default=".", help="repository root (default: cwd)")
    args = parser.parse_args(argv)

    root = Path(args.root).resolve()
    violations = check_all(root)
    _publish_pair_count(len(violations))
    if violations:
        for site_a, site_b, text_a, text_b in violations:
            message = (
                f"drifted inline copy: {site_a} and {site_b} "
                f"carry the same block with divergent text:\n"
                f"  A: {text_a}\n  B: {text_b}\n"
                f"  extract the block into one tested scripts/ mode and "
                f"invoke it from every site (issue #4156)"
            )
            if WARNING_ONLY:
                print(f"::warning::check_workflow_inline_drift: {message}")
            else:
                print(f"::error::check_workflow_inline_drift: {message}", file=sys.stderr)
        if WARNING_ONLY:
            print(
                f"OK (warning-only): {len(violations)} drifted inline-copy "
                f"pairs reported as warnings (flip WARNING_ONLY to enforce; "
                f"statements >= {MIN_STATEMENT_TOKENS} tokens compared "
                f"across {WORKFLOW_DIR}/*.yml run blocks)"
            )
            return 0
        return 1
    print(
        "OK: no drifted inline workflow-logic copies "
        f"(statements >= {MIN_STATEMENT_TOKENS} tokens compared across "
        f"{WORKFLOW_DIR}/*.yml run blocks)"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

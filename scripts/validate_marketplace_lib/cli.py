"""Argparse-based CLI entry point for the marketplace quality gate.

Extracted from ``scripts/validate_marketplace.py`` (see issue #670). This
was the one piece of that monolith the earlier extraction never actually
moved: ``validate_marketplace_lib/__init__.py``'s module list and the
shim's own docstring both already claimed a ``cli`` module existed here,
but ``main()`` — argparse setup, mode dispatch, the whole 100+ line
control flow — stayed inline in the shim.

Every check/report callable ``main`` uses is accepted as a keyword
argument defaulting to the real implementation, instead of being
imported directly by this module. That preserves what ~25 test modules
rely on: loading the shim via
``importlib.util.spec_from_file_location`` and monkeypatching a
function (e.g. ``generate_quality_table``) on *the shim's own module
namespace* before calling ``main()``. If this module imported those
names itself, re-binding the shim's copy would have no effect on the
call actually made here — the shim's thin ``main()`` wrapper passes its
own (possibly monkeypatched) module-level names through explicitly, so
the late binding still happens where tests expect it.
"""
import json
import sys
import time

from .results import Results
from .checks_schema import (
    check_json_syntax as _check_json_syntax,
    check_preset_schema as _check_preset_schema,
    check_dashboard_schema as _check_dashboard_schema,
    check_theme_schema as _check_theme_schema,
    check_naming_conventions as _check_naming_conventions,
    check_registry_consistency as _check_registry_consistency,
    check_registry_sha256 as _check_registry_sha256,
    check_preset_metadata_consistency as _check_preset_metadata_consistency,
)
from .checks_console import (
    check_card_type_existence as _check_card_type_existence,
    check_i18n_keys as _check_i18n_keys,
    check_cors_proxy as _check_cors_proxy,
)
from .url_safety import (
    check_download_urls as _check_download_urls,
    check_pinned_content as _check_pinned_content,
    check_pinned_ref_reachability as _check_pinned_ref_reachability,
    check_installability as _check_installability,
)
from .checks_duplication import check_duplication as _check_duplication
from .checks_controls import check_unified_controls as _check_unified_controls
from .checks_workflows import check_workflow_concurrency as _check_workflow_concurrency
from .report import (
    check_registry_staleness as _check_registry_staleness,
    check_theme_consistency as _check_theme_consistency,
    check_cncf_coverage as _check_cncf_coverage,
    generate_quality_table as _generate_quality_table,
)


def build_arg_parser():
    """Build the ``argparse.ArgumentParser`` for the quality gate CLI."""
    import argparse

    parser = argparse.ArgumentParser(description="Marketplace quality gate")
    parser.add_argument("--mode",
                       choices=["static", "cross-repo", "pr", "full"],
                       default="static", help="Validation mode")
    parser.add_argument("--console-path", help="Path to console repo checkout")
    parser.add_argument("--json", action="store_true", help="Output JSON")
    parser.add_argument("--github-summary", help="Append markdown to this file")
    parser.add_argument("--marketplace-path", default=".",
                       help="Path to marketplace repo (default: current directory)")
    return parser


def main(
    *,
    check_json_syntax=_check_json_syntax,
    check_preset_schema=_check_preset_schema,
    check_dashboard_schema=_check_dashboard_schema,
    check_theme_schema=_check_theme_schema,
    check_naming_conventions=_check_naming_conventions,
    check_registry_consistency=_check_registry_consistency,
    check_registry_sha256=_check_registry_sha256,
    check_preset_metadata_consistency=_check_preset_metadata_consistency,
    check_card_type_existence=_check_card_type_existence,
    check_i18n_keys=_check_i18n_keys,
    check_cors_proxy=_check_cors_proxy,
    check_download_urls=_check_download_urls,
    check_pinned_content=_check_pinned_content,
    check_pinned_ref_reachability=_check_pinned_ref_reachability,
    check_installability=_check_installability,
    check_duplication=_check_duplication,
    check_unified_controls=_check_unified_controls,
    check_workflow_concurrency=_check_workflow_concurrency,
    check_registry_staleness=_check_registry_staleness,
    check_theme_consistency=_check_theme_consistency,
    check_cncf_coverage=_check_cncf_coverage,
    generate_quality_table=_generate_quality_table,
):
    """Run the quality gate end-to-end: parse argv, run the checks for the
    requested mode, print/write the report, and ``sys.exit`` with the
    aggregated exit code.

    Every check/report callable is overridable by keyword so callers
    (namely the CLI shim and its tests) can swap in a patched
    implementation without this module importing — and thereby binding
    a stale reference to — the default.
    """
    import os

    args = build_arg_parser().parse_args()

    base = os.path.abspath(args.marketplace_path)
    results = Results()

    if args.mode in ("cross-repo", "pr", "full") and not args.console_path:
        print("ERROR: --console-path is required for cross-repo, pr and full modes")
        sys.exit(1)

    console_path = os.path.abspath(args.console_path) if args.console_path else None

    # When --json is used, send verbose progress to stderr so stdout is clean JSON
    log = (lambda msg: print(msg, file=sys.stderr)) if args.json else print

    # ── Static checks (all modes) ──
    log("=== Static Validation ===")
    _t0 = time.perf_counter()
    check_json_syntax(base, results)
    check_preset_schema(base, results)
    check_dashboard_schema(base, results)
    check_theme_schema(base, results)
    check_naming_conventions(base, results)
    check_registry_consistency(base, results)
    # Console's installer contract (kubestellar/console #16844): every
    # entry needs a sha256 or the install click fails client-side. Runs
    # in every mode so the PR gate catches a registry PR that adds or
    # edits an entry without the field, not just the nightly scan.
    check_registry_sha256(base, results)
    check_preset_metadata_consistency(base, results)
    check_duplication(base, results)
    # Requirement 3 of Marketplace v2 (docs/MARKETPLACE-V2-ACCEPTANCE.md):
    # shared controls for row-listing card families. Runs in every mode so
    # the fast static job (marketplace-quality.yml) gates it, not just the
    # nightly scan.
    check_unified_controls(base, results)
    # Concurrency-group gate for push/schedule-triggered workflows
    # (issue #1140): runs in every mode beside the other file-shape
    # checks so the fast static job gates it, not just the nightly scan.
    check_workflow_concurrency(base, results)
    # Content-integrity gate for the SHA-pinned downloadUrls (issue
    # #1070): runs after the file-existence checks it depends on. The
    # verdict also feeds check_registry_staleness below — a pin that
    # still matches the tree means there is nothing to re-pin, so the
    # 30-day warning only fires when a refresh is actually needed.
    check_pinned_content(base, results)
    # Reachability gate for the registry's shared pin (the #1333
    # squash-merge orphan class): the pinned bytes matching the tree
    # (above) does not mean the pin itself is durable — a squash-merged
    # branch commit resolves only through GitHub's hidden pull refs.
    # Warning-only, beside the sibling file-shape checks, so the fast
    # static job reports it on the PR that introduces it.
    check_pinned_ref_reachability(base, results)
    results.record_timing("static", time.perf_counter() - _t0)

    pin_matches_tree = not any(
        cat == "pinned-content" for cat, _ in results.errors
    ) and any(
        cat == "pinned-content" for cat, _ in results.passes
    )

    # ── Cross-repo checks ──
    known_types = set()
    if args.mode in ("cross-repo", "pr", "full") and console_path:
        log("\n=== Cross-Repo Quality Checks ===")
        _t0 = time.perf_counter()
        known_types = check_card_type_existence(base, console_path, results)
        # check_demo_data / check_is_demo_data_wiring /
        # check_consecutive_failures were retired as dead code: all three
        # gated on parse_card_type_to_component/parse_lazy_imports, which
        # parse registry patterns console deleted before the 2026-10-01
        # pin, so they emitted zero findings while appearing green
        # (maintainer decision on #1077, Option B).
        check_i18n_keys(base, console_path, known_types, results)
        check_cors_proxy(base, console_path, known_types, results)
        results.record_timing("cross-repo", time.perf_counter() - _t0)

    # ── Nightly checks (downloadUrl reachability + installability run in
    # pr mode too: issue #1510's decision, option A - a PR that repoints a
    # downloadUrl at an unreachable or wrong-content target must fail its
    # own PR, not surface in the nightly report up to 24h later. The
    # severity split already degrades offline to visible skips and
    # warnings rather than false reds, so a GitHub-raw outage shows as a
    # red 'unreachable' warning (exit 2), never a blocked merge.) ──
    if args.mode in ("pr", "full"):
        log("\n=== Network Checks ===" if args.mode == "pr"
            else "\n=== Nightly Checks ===")
        _t0 = time.perf_counter()
        check_download_urls(base, results)
        # Installable-target gate (epic #1079's last item, issue #1134):
        # fetch each card-preset payload and validate the installability
        # contract (parseable JSON, kc-card-preset-v1 shape, card_type
        # resolvable in console's registry) instead of the proxies the
        # other fetch checks guard. Needs the console checkout, so it
        # runs beside check_cncf_coverage.
        if console_path:
            check_installability(base, results, console_path)
        if args.mode == "full":
            check_registry_staleness(base, results, pin_matches_tree=pin_matches_tree)
            check_theme_consistency(base, results)
            if console_path:
                check_cncf_coverage(base, console_path, results)
        results.record_timing("nightly", time.perf_counter() - _t0)

    # ── Output ──
    if args.json:
        print(json.dumps(results.to_json(), indent=2))
        # Keep stdout clean JSON; the grep-able summary line goes to stderr
        # alongside the other --json-mode progress logs (see `log` above).
        print(results.summary_line(args.mode), file=sys.stderr)
    else:
        results.print_summary()
        print(results.summary_line(args.mode))

    if args.github_summary:
        with open(args.github_summary, "a") as f:
            f.write(results.summary_md())
            if args.mode in ("cross-repo", "pr", "full") and console_path:
                table = generate_quality_table(base, console_path, known_types, results)
                if table:
                    f.write("\n" + table + "\n")

    sys.exit(results.exit_code)

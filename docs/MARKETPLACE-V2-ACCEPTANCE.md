# Marketplace v2 Acceptance Criteria

> Status: active (definition of record for the console ROADMAP v0.4 "Marketplace v2" item)
> Owner repo: this repository (kubestellar/console-marketplace), where the presets, registry, card components, and validator live
> Tracked by: #1079
> Referenced from: [kubestellar/console ROADMAP.md](https://github.com/kubestellar/console/blob/main/ROADMAP.md) — v0.4 Quality & Testing, "Marketplace v2"

The console roadmap defines Marketplace v2 as: *"Require live data hooks, unified controls, demo data, and install links for all card presets; community review process."* This document states what each of those requirements means as an acceptance check, who enforces it, and what its current state is, so the roadmap item's definition of done lives where the work happens instead of only in the console repo.

Each requirement has exactly one of three states:

- **Gated** — a CI check fails a PR that violates it; no reviewer memory required.
- **Rubric** — a reviewer verifies it at PR time using the review rubric in [CONTRIBUTING.md](../CONTRIBUTING.md#preset-review-rubric); no automated check exists or is planned.
- **Open** — neither of the above yet; the epic checklist in #1079 tracks the work.

## The requirements

### 1. Live data hooks (status: Gated for the card families with code here; Rubric for new cards)

Every card preset that has a component in this repository ships a live-data fetcher (`use*Status` hook) beside its `demoData.ts`, so the card renders real cluster data when a cluster is connected and demo data otherwise.

- **Enforced today**: each of the card families under `web/src/components/cards/` (`buildpacks-status`, `coredns_status`, `kubeflow_status`, `notary_status`, `openkruise_status`, `openyurt_status`) carries a `use*Status.ts` plus `demoData.ts` pair. Preset-only entries (no local component) render through console's registered card types and are out of this repository's hook scope.
- **For new cards**: the reviewer rubric requires a live fetcher or an explicit written static rationale in the PR body. There is deliberately no automated check: whether a data source is reachable is not statically decidable.
- **History**: the four static-demo-data incidents (#687 kubeflow, #694 buildpacks/coredns/notary, #1035 openyurt, #804 tech-debt port) were each fixed card-by-card after users saw stale data; this requirement exists so the next card does not need an incident to get a fetcher.

### 2. Demo data and `isDemoData` wiring (status: Gated — badge wiring console-side, demo payload shape in this repo's CI; Rubric for live-vs-demo parity)

A card that falls back to demo data must say so on screen (the `isDemoData` badge), and the demo payload must have the same shape as the live payload so the fallback cannot mask a schema drift. What is gated and what is rubric-only splits three ways:

- **Badge wiring (Gated, console-side)**: `web/src/components/cards/__tests__/cardWiringInvariants.test.ts` (kubestellar/console#25252), where the card source of truth lives, fails a console PR where a card reports loading state without passing `isDemoData` through, or uses a `useCached*` hook without forwarding `consecutiveFailures`. It checks wiring only — not payload shape. The earlier marketplace validator arms (`check_demo_data`, `check_is_demo_data_wiring`, `check_consecutive_failures`) were retired in #1091 as dead code: they parsed registry patterns console had deleted before the 2026-10-01 pin, so they emitted zero findings while appearing green for about two months.
- **Demo payload shape (Gated, this repository)**: `web/src/components/cards/demoDataShape.test.ts` and the per-card `demoData.test.ts` files pin the required fields and value types of each local card family's demo payload, and run in this repository's vitest CI. This covers the six card families with components here; preset-only entries have no demo payload in this repository to check.
- **Live-vs-demo parity (Rubric)**: nothing automated performs a live-vs-demo comparison — five of the six local hooks are demo-only stubs (`useDemoOnlyCard`), and `openyurt_status`'s live fetch is opt-in behind a build flag — so whether a demo payload matches what the fetcher actually returns is verified at review time. The reviewer rubric requires demo data that parses to the same shape the fetcher returns, and confirms the demo badge appears when the fetcher is offline in a local Console.

### 3. Unified controls (status: Gated)

Cards that list, filter, sort, or paginate their rows use the shared controls components (`CardControlsHeader` / the `ResourceControlsHeader` wrapper in `web/src/components/cards/shared/`), not per-card re-implementations, so every card in the catalog has the same cluster-filter, search, sort, page-size, and pagination affordances.

- **Enforced today**: `check_unified_controls` in `scripts/validate_marketplace_lib/checks_controls.py`, wired into every mode (the fast static job in `marketplace-quality.yml` gates it, not just the nightly scan). It scans each card family's production source for the shared header symbols (`ResourceControlsHeader`, `CardControlsHeader`, `CardControlsRow`); a family without one fails the gate unless it carries an entry in the `UNIFIED_CONTROLS_SKIP` skip-list naming a tracking issue and a reason. The skip is visible — it emits a report note, never a silent pass — and both stale directions are errors: a waiver whose family no longer exists, and a waiver for a family that has since conformed (the #1091 lesson: a check that no longer fires must not keep looking like it does). Test files are excluded from the conformance scan (they reference the symbols by definition), and the source-level scope is deliberate: whether the shared controls are *wired* correctly is the per-family vitest suite's job; this arm only enforces which component renders them, which is statically decidable.
- **Current state**: all six local card families render a shared controls header (delivered by the #1079 checklist's final item, merged 2026-12-12): `kubeflow_status` and `openkruise_status` via `ResourceControlsHeader` since the original extraction; `buildpacks-status`, `coredns_status`, and `notary_status` via `ResourceControlsHeader` adopted in that item, each deriving the header's prop bundle through the shared `useResourceControls` hook in `web/src/components/cards/shared/`; and `openyurt_status` (single-cluster, no multi-cluster filter or pagination) via the shared `CardControlsRow` the same item wired its search input into. The `UNIFIED_CONTROLS_SKIP` skip-list is empty and carries a comment requiring exactly that. The gate holds the line from here: a new non-conforming family fails CI, and deleting a skip entry before adopting the header fails CI too.

### 4. Install links for all card presets (status: Gated for all halves - pin, schema, downloadUrl reachability and payload installability)

Every registry entry resolves to an installable target: the `downloadUrl` points at the pinned content that actually serves the preset, the pinned SHA matches the tree, and the entry's file passes the schema checks.

- **Enforced today**: `check_download_urls` (pr and nightly modes since the #1510 adoption), `check_pinned_content` (static mode), and `check_installability` (pr and nightly modes; fetches each card-preset payload, validates the `kc-card-preset-v1` install contract, and resolves the payload's `card_type` against the console card registry) in `scripts/validate_marketplace.py`, plus the registry-consistency and schema arms and the single-SHA invariant (`tests/test_registry_single_sha_invariant.py`).
- **Current state**: the halves split by what can fail a PR. PR-gated (`--mode static` and `--mode pr` in `marketplace-quality.yml`): schema validity, registry consistency, the single-SHA invariant, `check_pinned_content` (the pinned bytes match the working tree, with a visible skip on shallow clones), and - since the #1510 decision (option A, 2026-12-28) - `check_download_urls` (HEAD reachability of every `downloadUrl`) and `check_installability` (fetch each card-preset payload, validate the install contract, resolve `card_type` against console's registry), both adopted into the new `--mode pr` the `card-quality-gate` job runs. The adoption rides the existing severity split: fetch failures and non-SHA entries record warnings and visible skips, never errors, so a GitHub-raw outage degrades the PR gate to a red warning rather than a blocked merge. Nightly, non-blocking (`--mode full` in `marketplace-auto-qa.yml` under `continue-on-error: true`): registry staleness, theme consistency and CNCF coverage. A PR that repoints a `downloadUrl` at an unreachable or wrong-content target now fails its own PR; the installability half landed via #1134/PR #1226 (epic #1079 closed 2026-12-13) and its PR-gate adoption is this change, closing the wiring decision #1510 tracked.
- **The console-side half** (the Marketplace UI's Install button wiring from a preset entry to the install action) is console's surface, not this repository's; this requirement's scope here is that the target the UI links to exists and is valid.

### 5. Community review process (status: Rubric)

A new preset, dashboard, theme, or card family is reviewed against a written rubric rather than ad-hoc reviewer judgment, so the quality bar does not depend on which maintainer happens to review.

- **Enforced today**: the [preset review rubric in CONTRIBUTING.md](../CONTRIBUTING.md#preset-review-rubric), referenced by the PR template (`.github/pull_request_template.md`) so every PR opens with a rubric self-check in front of the author. The rubric is the single place a marketplace preset's demo data gets reviewed since the #1091 retirement (see requirement 2 — whose badge wiring and demo payload shape halves are CI-gated; the live-vs-demo parity half is rubric-only).
- **Non-goals**: the rubric does not gate themes and dashboards beyond the existing schema and shape checks; those submissions stay on the manual verification checklist that CONTRIBUTING already defines.

## Definition of done for the roadmap item

The console ROADMAP's Marketplace v2 line can be marked delivered when:

- [x] Requirements 1, 2, and 4 keep their Gated status on `main` (no retirement without a documented replacement, per the #1091 lesson: a check that parses nothing must be deleted, not left green). Requirement 4's gate covers all four halves: pin and schema since the original delivery, `downloadUrl`-reachability and installability in the PR gate since the #1510 decision (option A, 2026-12-28) moved them into `--mode pr`; the nightly `full` scan still re-runs them as the second detection point.
- [x] Requirement 3 moved from Gated to fully delivered: the `check_unified_controls` validator arm (`scripts/validate_marketplace_lib/checks_controls.py`) has landed, and all six existing card families render a shared controls header — `kubeflow_status` and `openkruise_status` via `ResourceControlsHeader` since the original extraction, `buildpacks-status`, `coredns_status` and `notary_status` via `ResourceControlsHeader` adopted in the #1079 checklist's final item, and `openyurt_status` (single-cluster, no multi-cluster filter or pagination) via the shared `CardControlsRow` the same item wired its search input into. The skip-list is empty and the gate now enforces the full requirement, not just the floor.
- [x] Requirement 5's rubric is in CONTRIBUTING.md and referenced by the PR template (`.github/pull_request_template.md`).

The epic #1079 carries the per-deliverable checklist; this document is the definition the checklist items are measured against.

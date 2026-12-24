# Console KB Roadmap

> **Status**: Living document — the direction for the community mission catalog.
> **Product**: the published mission catalog (`fixes/index.json`), fetched live by the KubeStellar Console on every KB page load.
> **Tracked by**: #4052

This roadmap states where the catalog is going and why. It is not a commitment; priorities shift with community feedback and with the adoption measurements named below. File an issue or comment here to influence what gets prioritized.

## Current State (December 2026)

### What the catalog is today

| Dimension | State |
|-----------|-------|
| Published missions | 1,700+ in `fixes/index.json` (1,741 as of 2026-12-08; the index re-commits on every automation ingest, so the rounded figure is the durable one), every one passing its category's quality bar (generated missions the weighted scorer at merge, install missions the generator's 7 named gates, hand-contributed missions the 5-dimension KB check; average score 98.8/100) |
| Community-authored | 18 missions from 3 authors are verifiably human-authored (16 Vinay B M, Andy Anderson, Daniel Gaskins); 34 missions from 8 authors carry a non-`KubeStellar Bot` author field, of which the other 16 are 9 owner-authored under the `llm-d` partner name (counted separately by the drift test), 3-4 hive automation identities, and 4 placeholder labels - the corrected counting rule landed in #4087 and is enforced by `docs/slo.md`'s drift test. `KubeStellar Bot` authors 1,700+ (automation ingests move this count daily), and 14 human-contributed missions live inside the generated categories (13 of them Vinay B M's install missions; the 14th is `platform-install/install-kagenti.json`) |
| Generated categories | `cncf-generated` (1,400+, from CNCF project issue data across 196 projects), `cncf-install` (200, CNCF project installs), `platform-install` (65, Kubernetes platform installs) |
| Hand-curated categories | `llm-d` (9, the v0.4-aligned stack), `troubleshooting` (7 published; `fixes/troubleshooting/etcd-backup.json` publishes under its declared `cluster-operations` category since #4102 taught the index to read `metadata.category`), `orbit` (5), and the seven community categories (multi-cluster, security, networking, observability, workloads, cost-optimization, plus the runbook-catalog missions) |
| Runbooks | 11 operational runbooks in the same `kc-mission-v1` format |
| Publish pipeline | `build-index.yml` re-commits the index after every mission merge; `cncf-mission-gen.yml`, `cncf-install-gen.yml`, and `platform-install-gen.yml` regenerate their catalogs on schedule; SLOs in `docs/slo.md` cover index integrity and CI health |
| Quality gates | schema validation on every PR, the 7-gate quality scorer, the freshness audit, 200+ script test suites (the count moves on nearly every automation PR, the same way the generated-mission count does, so the rounded figure is the durable one) |
| Adoption signals | spec'd and now measured: `ksc_fixer_viewed` / `ksc_fixer_imported` / `ksc_fixer_import_error` / `ksc_fixer_search` map the funnel in the Console's GA4 property (owner-only access; see `docs/slo.md`'s signal table and console's `docs/ADOPTION-METRICS.md` rows, filled 2026-12-21 with near-zero values: 2 fixers viewed, 0 imported, 0 import errors, 0 searches in the last 30 days - only "Top imported fixers" remains `_TBD_`, blocked on registering `title` as a GA4 custom dimension, an owner-only property setting) |

### The strategic tension the roadmap exists to manage

The catalog is 98% generated content. Generation is cheap and keeps the funnel wide (1,700 of the missions sit in the three generated categories); community contribution is expensive and is the actual point of the repository ("share, discover, and import proven fixes"). The ~1-2% community share (18 verifiably human-authored missions of 1,700+ under the strict count #4087 proposes, 34 under the current author-field count) is neither a success nor a failure yet - the measured 30-day funnel sits at or near zero (2 fixers viewed, 0 imported; GA4 snapshot 2026-12-21 in console's `docs/ADOPTION-METRICS.md`), and this repository still cannot pull GA4 itself (owner-only access), so the numbers arrive as that document's refreshes. The decisions below are sequenced to work with or without those numbers moving.

## Near-Term (Q1 2027)

Focus: make the funnel measurable where it already can be measured, and fix the surfaces a first-time contributor actually touches.

- **Import-error-driven curation.** `docs/slo.md` already states the principle: "a fixer that fails on import is broken regardless of whether `Validate Mission Schema` passed on its PR." `ksc_fixer_import_error` carries `title` and `first_error` per failure. The GA4 rows filled 2026-12-21 and read zero import errors in the last 30 days, so there is nothing to curate yet - this item now waits on the first nonzero `ksc_fixer_import_error` reading, at which point the top-erroring missions get fixed or retired first (the quality gate scores content before publish; nothing today scores it after import). Until a nonzero reading arrives, the manual backstop is the import step in CONTRIBUTING's testing section; the category-README render repair that was this item's funnel-hygiene equivalent landed as #4046 (the seven category READMEs render as normal Markdown now), so the remaining hygiene work is the drop-off audit below.
- **Contribution-funnel improvements that do not wait on metrics.** The submission flow's friction points are visible without GA4: the seven community categories (the six `fixes/` directories multi-cluster through cost-optimization, plus the runbook-catalog missions, per the Current State row) hold 14 published missions total against their directory prominence - 3 in the six directories (multi-cluster, security, networking one each; observability and cost-optimization are empty directories, and `workloads/storage-migration.json` publishes under its declared `storage` category since #4102) plus the 11 runbook-catalog entries. The category-README rendering #4044 tracked is fixed (#4046), so the remaining local work is auditing the submission flow's drop-off (issue opened but no PR, PR opened but abandoned).
- **Freshness as a first-class quality dimension.** The freshness audit (version-tuple comparison, #4043's numeric-compare fix) exists for install missions; extending its results into the mission detail surface (a stale pin visible where a user imports, not only in CI) closes the loop between generated content and its maintenance cost.

## Mid-Term (Q1–Q2 2027)

Focus: the two decisions the owner's parked calls gate.

- **The outreach campaign, declined for now.** #4033 was closed NOT_PLANNED on 2026-12-08 ("no incident or recurrence justifies the cost yet; re-propose with the incident or the repeated instances it would have prevented"): the funnel runs organic and the near-term work above carries the load, as the ruling chose. The re-entry condition is the incident-or-recurrence bar the ruling named - repeated `ksc_fixer_import_error` spikes the current missions cannot absorb, or a documented drop-off pattern in the submission funnel (the GA4 rows have been filled since 2026-12-21, so a drop-off pattern is now checkable against the measured funnel rather than awaited). If re-proposed, the measurement half is already in place.
- **Generated-catalog scope bound.** 1,400+ `cncf-generated` missions from 196 projects means the generator emits ~7 missions per project on average. The catalog's usefulness to a user searching for a fix is a recall problem at this size; a scope decision (which CNCF projects earn generated missions - by landscape maturity, by mission quality score, by install-mission presence - and which are retired) belongs here, informed by the search signals (`ksc_fixer_search` / `ksc_fixer_search_done` carry `found` / `scanned`).
- **Runbook catalog growth.** The 11 runbooks are the operational half of the same format and the natural home for multi-cluster operational knowledge the generated missions cannot capture (they derive from project issue data, not operational practice).

## Long-Term (2027+)

- **Community-contribution flywheel at target share.** The GA4 rows are filled (2026-12-21, near-zero readings); once the campaign question is answered, set and track an explicit community-share target. The number is the repository's reason to exist; the roadmap keeps it visible rather than aspirational by pinning the current split in `docs/slo.md`'s drift test (18 community-authored missions from 3 authors against 1,700+ generated ones, with 9 owner-authored under the `llm-d` partner name counted separately, refreshed by the automation described there; #4087 landed the corrected count that excludes automation and placeholder identities).
- **Mission quality as import outcomes, not pre-publish scores.** The 7-gate scorer runs before publish; the long-term quality signal is what happens at import (`ksc_fixer_imported` vs. `ksc_fixer_import_error` per title). Migrating the catalog's quality story from score-at-review to imported-and-working is the end state of the Near-Term curation work.

## Non-Goals

- **No runtime backend.** This repository publishes a JSON index fetched by the Console; `docs/slo.md` states it plainly ("no runtime backend of its own"), and the roadmap keeps it that way. Interactivity lives in the Console.
- **No executable missions.** Missions are JSON payloads (the `kc-mission-v1` format, `docs/fixer-schema.yaml`); they instruct the Console's AI, they do not run code.
- **Not a general CNCF project directory.** The generated catalogs derive from CNCF landscape data, but the catalog's purpose is fixable missions, not project listing - that is the landscape's job, and duplicating it dilutes the funnel.
- **No GA4 access from this repository.** The adoption signals live in the Console project's analytics property; this repository maps them (`docs/slo.md`) and consumes them through console's adoption-metrics rows, it does not acquire its own credentials.

## How to Influence This Roadmap

1. **Upvote issues** using reactions; the highest-leverage open item is evidence: the drop-off audit in Near-Term (auditing the submission funnel's issue-opened-but-no-PR and PR-opened-but-abandoned stages), which needs no GA4 rows and no owner action.
2. **Comment** on the items you depend on, especially if you import missions and can report whether they worked.
3. **Open a PR** - CONTRIBUTING.md covers the submission flow; the near-term items above are all contribution-shaped.
4. **Join the community**: [#kubestellar-dev on Slack](https://cloud-native.slack.com/archives/C097094RZ3M).

## Related Documents

- [`docs/slo.md`](docs/slo.md) — the publish pipeline's SLIs/SLOs and the GA4 adoption-signal map this roadmap leans on
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — the submission flow
- [`docs/fixer-schema.yaml`](docs/fixer-schema.yaml) — the authoritative mission format
- [kubestellar/console `docs/ADOPTION-METRICS.md`](https://github.com/kubestellar/console/blob/main/docs/ADOPTION-METRICS.md) — the GA4 funnel rows' measured values (filled since 2026-12-21) and the one row still `_TBD_` ("Top imported fixers", blocked on registering `title` as a GA4 custom dimension)
- [kubestellar/console `ROADMAP.md`](https://github.com/kubestellar/console/blob/main/ROADMAP.md) — the ecosystem roadmap this funnel serves

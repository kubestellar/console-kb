# Contributing to KubeStellar Console Marketplace

Thank you for contributing! This guide explains how to submit dashboards, card presets, and themes to the community marketplace.

## Quick Start

1. Fork this repository
2. Add your content (dashboard, card preset, or theme)
3. Add an entry to `registry.json`
4. Open a pull request

## Submitting a Dashboard

### Step 1: Export Your Dashboard

1. Open KubeStellar Console
2. Navigate to the dashboard you want to share
3. Click the **floating action button** (bottom-right)
4. Click **Export** — a JSON file will download

### Step 2: Create Your Submission

1. Create a new directory under `dashboards/` with a kebab-case name:
   ```
   dashboards/my-awesome-dashboard/dashboard.json
   ```
2. (Optional, but strongly recommended) Add a PNG screenshot as `screenshot.png` (recommended: 1200x630). Screenshots are not required by CI, but they help reviewers confirm what the dashboard should look like before they import it.

### Step 3: Add to Registry

Add an entry to `registry.json`:

```json
{
  "id": "my-awesome-dashboard",
  "name": "My Awesome Dashboard",
  "description": "A brief description of what this dashboard shows.",
  "author": "your-github-username",
  "version": "1.0.0",
  "downloadUrl": "https://raw.githubusercontent.com/kubestellar/console-marketplace/main/dashboards/my-awesome-dashboard/dashboard.json",
  "sha256": "<sha256 of dashboards/my-awesome-dashboard/dashboard.json>",
  "tags": ["monitoring", "production"],
  "cardCount": 6,
  "type": "dashboard"
}
```

Leave the `downloadUrl` ref exactly as shown (`main` for a new entry): CI re-checks it, and the registry's SHA pins are refreshed in one mechanical step by a maintainer after merge (see [Re-pinning the registry](#re-pinning-the-registry)). Do not hand-pin a commit SHA yourself.

The `sha256` field is the file's SHA-256 digest (64 lowercase hex chars), computed over the file you added:

```bash
shasum -a 256 dashboards/my-awesome-dashboard/dashboard.json   # macOS
sha256sum dashboards/my-awesome-dashboard/dashboard.json      # Linux
```

Console's installer refuses to install any entry without it (`MissingIntegrityError`), so the PR gate fails on an entry that omits it or whose hash does not match the file.

**Attribution rule for `author`/`authorGithub`** (enforced by CI, see `tests/test_registry_entry_extra_invariants.py`):

- `author` is the contributor's name or GitHub handle for human work — use your handle, as the examples above show.
- `author` is `community` (lowercase) only for content with no single identifiable author, and such an entry must not set `authorGithub`. A human's merged PR that made the preset `available` is exactly such an identifiable author: the provenance invariant (`tests/test_registry_entry_provenance_invariants.py`, issue [#1445](https://github.com/kubestellar/console-marketplace/issues/1445)) reads the preset file's git history and fails the gate when a `community`+`available` entry was flipped available by a person's commit — bot un-flagging commits do not count as authorship.
- `author` is `kubestellar` only for org-curated starter content.
- Set `authorGithub` to your GitHub username whenever a human authored the submission — the console's AuthorBadge links it to your profile and computes the recognition score from it. Any other generic spelling (`Community`, `KubeStellar Team`) fails the registry invariants.

Before opening a PR, validate that your `registry.json` change is well-formed and that the entry fields line up with the file you added:

```bash
python3 -m json.tool registry.json > /dev/null
python3 scripts/validate_marketplace.py --mode static
```

## Submitting a Card Preset

Card presets add a single card to the user's current dashboard.

There are two directories that hold `kc-card-preset-v1` files, and which
one you use depends on what you're contributing:

| Directory | Use for | Naming | Schema |
|---|---|---|---|
| `card-presets/` | General-purpose presets: KubeStellar-native, partner integrations, operational recipes — anything that isn't a CNCF project catalog entry | kebab-case (e.g. `pod-health-monitor.json`) | Fixed 4 keys: `format`, `card_type`, `title`, `config` |
| `presets/` | CNCF project catalog entries only (one preset per CNCF project, curated centrally) | `cncf-<project>.json` | `kc-card-preset-v1` plus CNCF-specific metadata (`description`, `category`, `cncfProject`, etc.) |

If you are not adding a CNCF project catalog entry, use `card-presets/`.
Both directories are checked by the same validator globs (see
`PRESET_DIRS` in `scripts/validate_marketplace_lib/checks_schema.py`), so
either location is validated identically for the shared `kc-card-preset-v1`
requirements.

### Step 1: Create the Preset JSON

Create a file under `card-presets/`:

```json
{
  "format": "kc-card-preset-v1",
  "card_type": "pod_issues",
  "title": "Pod Health Monitor",
  "config": {}
}
```

The `card_type` must be a card type registered in the Console. The complete, authoritative list is Console's [`card-registry-manifest.json`](https://github.com/kubestellar/console/blob/main/web/src/components/cards/card-registry-manifest.json); the [Available Card Types](README.md#available-card-types) table in the README is a curated quick reference of common types, not the full registry.

### Step 2: Add to Registry

```json
{
  "id": "pod-health-monitor",
  "name": "Pod Health Monitor",
  "description": "Card showing pods with issues like CrashLoopBackOff and OOMKilled.",
  "author": "your-github-username",
  "version": "1.0.0",
  "downloadUrl": "https://raw.githubusercontent.com/kubestellar/console-marketplace/main/card-presets/pod-health-monitor.json",
  "sha256": "<sha256 of card-presets/pod-health-monitor.json>",
  "tags": ["monitoring", "pods"],
  "cardCount": 1,
  "type": "card-preset"
}
```

Leave the `downloadUrl` ref as `main` for a new entry; see [Re-pinning the registry](#re-pinning-the-registry) for how the SHA pins are cut. The `sha256` field is the preset file's SHA-256 digest and is required by Console's installer (see the dashboard section above for how to compute it).

## Help-wanted placeholders and graduation

The `presets/` CNCF catalog also grows through a **help-wanted funnel**: a
CNCF project that console has no card for yet still gets a catalog entry, as
a placeholder that points contributors at the console-side implementation
path. This is the standing mechanism (re-affirmed by the #1494 option-A
ruling: re-seed the funnel rather than retire it), not a one-off.

### Seeding a help-wanted entry

A seed has two halves, kept consistent by CI in both directions:

1. **The preset file** (`presets/cncf-<project>.json`) carries the
   `_placeholder: true` marker and a `_help_wanted` explanation beside the
   normal `kc-card-preset-v1` keys (the #1108 pattern — see
   `presets/cncf-kubeedge.json` for a live example).
2. **The registry entry** (`registry.json`) carries `"status": "help-wanted"`,
   the `help-wanted` tag, and an `issueUrl` pointing at an open outreach
   tracker issue that describes the console-side implementation path (card
   type, fetcher, demo data).

The pairing invariants
(`tests/test_placeholder_registry_status_pairing_invariants.py` and
`tests/test_preset_implemented_not_placeholder_invariants.py`) fail CI if a
preset carries the `_placeholder` block without its registry `status` or the
reverse, so a seed always ships both halves in one PR.

### Graduating an entry when console ships the card

When console registers the card type the placeholder has been waiting for,
graduate the entry — a mechanical edit with five parts:

1. Drop the `_placeholder` and `_help_wanted` keys from the preset file.
2. Flip the registry entry's `status` to `"available"` and remove the
   `help-wanted` tag.
3. Keep the `issueUrl` — it stays as documented history, exactly like every
   other graduated entry (the #1121 scope note).
4. Recompute the preset's `sha256` and re-pin the registry — follow
   [Re-pinning the registry](#re-pinning-the-registry); the integrity gate
   fails a content edit that lands without its hash.
5. Add the entry's id to `e2e/console-render-smoke/smoke-sample.json` — the
   completeness ratchet (`tests/test_smoke_sample_completeness.py`) fails CI
   if a renderable preset is unsampled — and check the card's i18n keys are
   present in console's `web/src/locales/en/cards.json` if that mirror lags.

The funnel's history (which generations graduated when, and the rulings
behind re-seeding) is recorded in
[`runbooks/scheduled-scan-alert-gap/detector-classes.md`](runbooks/scheduled-scan-alert-gap/detector-classes.md);
the outreach tracker example showing the full console-side path is
[#1551](https://github.com/kubestellar/console-marketplace/issues/1551).

## Submitting a Theme

Themes change the entire look and feel of the console.

### Step 1: Create the Theme JSON

Create a file under `themes/`. Your theme must follow the Console `Theme` interface. See `themes/midnight-blue.json` for a complete example.

Key fields:
- `id`: Unique kebab-case identifier
- `name`: Display name
- `dark`: `true` for dark themes, `false` for light
- `colors`: All color tokens (HSL for core, hex for brand/status/chart)
- `font`: Font family and weight definitions

### Step 2: Add to Registry

Include `themeColors` for the preview dots shown in the marketplace:

```json
{
  "id": "my-theme",
  "name": "My Theme",
  "description": "A custom theme with warm tones.",
  "author": "your-github-username",
  "version": "1.0.0",
  "downloadUrl": "https://raw.githubusercontent.com/kubestellar/console-marketplace/main/themes/my-theme.json",
  "sha256": "<sha256 of themes/my-theme.json>",
  "tags": ["dark", "warm"],
  "cardCount": 0,
  "type": "theme",
  "themeColors": ["#f59e0b", "#f97316", "#ef4444", "#10b981", "#06b6d4"]
}
```

Leave the `downloadUrl` ref as `main` for a new entry; see [Re-pinning the registry](#re-pinning-the-registry). The `sha256` field is the theme file's SHA-256 digest and is required by Console's installer (see the dashboard section above for how to compute it).

## Re-pinning the registry

Every `downloadUrl` in `registry.json` points at `raw.githubusercontent.com` pinned to a single immutable commit SHA, and the pin — not the working tree — is what console users download. CI's `check_pinned_content` gate (in `scripts/validate_marketplace_lib/url_safety.py`) fails the PR when a pinned file no longer matches the working tree, so a content edit must ship with a re-pin.

Re-pinning is one mechanical step:

```bash
SHA=$(git rev-parse HEAD)
python3 - <<PY
import json, re
registry = json.load(open('registry.json'))
pin = "$SHA"
for section in ('items', 'presets'):
    for entry in registry.get(section, []):
        entry['downloadUrl'] = re.sub(
            r'(raw\\.githubusercontent\\.com/kubestellar/console-marketplace/)[^/]+',
            r'\\g<1>' + pin, entry['downloadUrl'])
        path = entry['downloadUrl'].split('/console-marketplace/')[1].split('/', 1)[1]
        import hashlib
        entry['sha256'] = hashlib.sha256(open(path, 'rb').read()).hexdigest()
registry['updatedAt'] = __import__('datetime').datetime.now(
    __import__('datetime').timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
json.dump(registry, open('registry.json', 'w'), indent=2)
PY
git add registry.json && git commit -m "chore: re-pin registry downloadUrls"
```

The single-SHA invariant (`tests/test_registry_single_sha_invariant.py`) requires all SHA-pinned entries to share one SHA, so re-pin every entry in the same commit, never a subset. The snippet above also refreshes every entry's `sha256` alongside the pin, because the integrity gate (`check_registry_sha256`) fails when a content edit lands without its hash — run the re-pin after every content change, not only URL changes.

## Testing Your Submission Locally

Marketplace contributions are config-only, but you should still validate them before opening a PR.

### Prerequisites

- **Python 3.7+** (CI runs 3.11) — the marketplace validator uses only standard library modules, no pip dependencies required. 3.7 is a hard floor, not a preference: the validator's duplication and pinned-content checks call `subprocess.run(..., capture_output=True, text=True)`, and those keyword arguments exist only from Python 3.7 onward — on 3.6 the local command below raises `TypeError` before producing a single finding.
- **Git**
- A local checkout of [`kubestellar/console`](https://github.com/kubestellar/console) for `--mode cross-repo`, local Marketplace UI testing, and TypeScript unit tests
- **Node.js 22.x** when working with the Console checkout (matches the current Console dev/CI environment)

#### Recommended sibling checkouts for cross-repo work

Keeping the Console and Marketplace repos next to each other makes the validator paths, local UI testing, and TypeScript unit test commands below easier to follow:

```bash
cd ..
git clone https://github.com/kubestellar/console.git console
# console-marketplace should already be checked out beside it

cd console
cd web && npm install && cd ..

# Start a local Console for end-to-end Marketplace testing
./start-dev.sh
# or, if you want GitHub OAuth plus Vite HMR:
./startup-oauth.sh --dev
```

The local Console uses backend `http://localhost:8080`, frontend `http://localhost:5174`, and kc-agent `http://localhost:8585`. Wait for the Console to finish starting before you begin the integration checks below.

### 1. Run the repository checks locally

From the repository root:

```bash
python3 -m json.tool registry.json > /dev/null
python3 scripts/validate_marketplace.py --mode static
python3 scripts/validate_marketplace.py --mode cross-repo --console-path /path/to/console
```

**Important:** The CI Marketplace Quality Gate workflow runs `validate_marketplace.py --mode static` (fast job) and `--mode pr` (card-quality job) on every PR. Running the static mode locally before you push will catch issues early and prevent surprising CI failures.

What these checks catch:

- `python3 -m json.tool`: malformed JSON
- `--mode static`: registry consistency, naming, dashboard grid/shape checks, required fields (matches CI behavior)
- `--mode cross-repo`: everything in `static`, plus validation that referenced `card_type` values exist in a local `kubestellar/console` checkout
- `--mode pr`: everything in `cross-repo`, plus the two network arms CI runs on every PR since the #1510 adoption - `downloadUrl` reachability and payload installability (the severity split degrades offline to warnings, so a GitHub outage never blocks a merge)

If you only changed one file, you can also validate it directly:

```bash
python3 -m json.tool dashboards/<id>/dashboard.json > /dev/null
python3 -m json.tool card-presets/<id>.json > /dev/null
python3 -m json.tool themes/<id>.json > /dev/null
```

### 2. Test a submission in isolation

#### Dashboards

Validate the exported file before wiring it into `registry.json`:

```bash
python3 -m json.tool dashboards/<id>/dashboard.json > /dev/null
python3 - <<'PY'
import json
with open('dashboards/<id>/dashboard.json') as f:
    data = json.load(f)
assert data['format'] == 'kc-dashboard-v1'
assert isinstance(data.get('cards'), list) and data['cards']
for card in data['cards']:
    assert card.get('card_type')
    assert isinstance(card.get('position'), dict)
print('dashboard.json looks valid')
PY
```

A dashboard `card_type` is valid only when it matches a real Console card ID in `snake_case`. The complete list of registered card types is Console's [`card-registry-manifest.json`](https://github.com/kubestellar/console/blob/main/web/src/components/cards/card-registry-manifest.json) (the [README table](README.md#available-card-types) is a curated subset), and the safest verification is the cross-repo validator:

```bash
python3 scripts/validate_marketplace.py --mode cross-repo --console-path /path/to/console
```

#### Card presets

Make sure the preset uses `kc-card-preset-v1` and references a real Console card type:

```bash
python3 -m json.tool card-presets/<id>.json > /dev/null
python3 scripts/validate_marketplace.py --mode cross-repo --console-path /path/to/console
```

If you already have a local Console running, you can test the preset without publishing it by pasting this into the browser DevTools console on a dashboard page:

```js
window.dispatchEvent(new CustomEvent('kc-add-card-from-marketplace', {
  detail: await (await fetch('http://localhost:8000/card-presets/<id>.json')).json()
}))
```

#### Themes

Validate the JSON, then preview it in a local Console by loading it into custom theme storage:

```js
const theme = await (await fetch('http://localhost:8000/themes/<id>.json')).json()
localStorage.setItem('kc-custom-themes', JSON.stringify([theme]))
window.dispatchEvent(new Event('kc-custom-themes-changed'))
```

After that, open **Settings → Theme** and select your theme.

### 3. Test integration with a local Console

Use a local checkout of [`kubestellar/console`](https://github.com/kubestellar/console) for end-to-end verification.

1. Serve this repository locally. The Console page runs on origin `http://localhost:5174`, so a plain `python3 -m http.server` will not work: it sends no `Access-Control-Allow-Origin` header, and the browser blocks cross-origin fetches without one (the `REGISTRY_URL` override and the DevTools snippets below all throw `TypeError: Failed to fetch`). Serve with CORS enabled instead:
   ```bash
   python3 - <<'PY'
   import http.server

   class CORSHandler(http.server.SimpleHTTPRequestHandler):
       def end_headers(self):
           self.send_header("Access-Control-Allow-Origin", "*")
           super().end_headers()

   http.server.ThreadingHTTPServer(("127.0.0.1", 8000), CORSHandler).serve_forever()
   PY
   ```
2. If you have not prepared the Console checkout yet, follow the setup steps in [Recommended sibling checkouts for cross-repo work](#recommended-sibling-checkouts-for-cross-repo-work), then wait for the Console to come up at `http://localhost:8080`.
3. The Console marketplace currently fetches the registry from a hard-coded URL in `web/src/hooks/useMarketplace/demoData.ts`; there is no runtime env var/dev flag for overriding it yet.
4. In your Console checkout, temporarily point `REGISTRY_URL` at your local server by editing `web/src/hooks/useMarketplace/demoData.ts`:
   ```ts
   const REGISTRY_URL = 'http://localhost:8000/registry.json'
   ```
5. Reload the Console, open **Marketplace**, and install your dashboard, card preset, or theme.
6. For dashboards, also test the same JSON through the normal dashboard import flow in the running Console (floating action button → **Import**) and verify the layout and cards render correctly.
7. When you are done testing, revert the temporary override before you commit anything in the Console repo:
   ```bash
   cd /path/to/console
   git restore web/src/hooks/useMarketplace/demoData.ts
   git status --short
   ```

If you want to keep the override around for a later test session without risking an accidental Console commit, stash just that file:

```bash
cd /path/to/console
git stash push -m "local marketplace registry override" -- web/src/hooks/useMarketplace/demoData.ts
```

You can also test a dashboard import directly against a running local Console:

```js
await fetch('/api/dashboards/import', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(await (await fetch('http://localhost:8000/dashboards/<id>/dashboard.json')).json())
})
```

#### Automated render smoke-test

The **Console Render Smoke Test** workflow (`.github/workflows/console-render-smoke.yml`) automates a slice of the steps above. It builds the pinned Console frontend, serves it with `vite preview` in demo mode, and runs `e2e/console-render-smoke/marketplace-render.spec.ts` with headless Playwright. For each sampled entry it loads the asset from your checkout, installs it the same way Console's marketplace does (dashboard/card-preset cards are served as the default dashboard and `kc-add-card-from-marketplace` is dispatched; themes go into `kc-custom-themes` followed by `kc-custom-themes-changed`), then asserts the cards or theme render without console errors.

The sampled ids live in `e2e/console-render-smoke/smoke-sample.json`. Add a `dashboard`, `card-preset`, or `theme` id there to include it in the smoke-test.

### Bumping the console pin

`ts-unit-tests.yml`, `marketplace-quality.yml`, `marketplace-auto-qa.yml`,
`console-render-smoke.yml`, and `console-registry-drift.yml` each
sparse-checkout a small slice of `kubestellar/console` through the shared
composite action `.github/actions/checkout-console-pin`, which holds the
pinned commit SHA in its `ref:` so CI is reproducible and doesn't silently
break when console's default branch moves. The pin lives in exactly one
place: the action's `action.yml`.

Bump it whenever you make a marketplace-side change that relies on a newer
console card/hook/locale contract:

1. Find the console commit you need: `git -C /path/to/console rev-parse main`
   (or the SHA of the specific console PR that introduced the contract change).
2. Update the `ref:` value in `.github/actions/checkout-console-pin/action.yml`
   to that SHA.
3. Regenerate the golden snapshot so `tests/test_ts_parsing_golden.py` keeps
   pinning `ts_parsing.py` against the source CI actually checks out: copy
   console's `web/src/components/cards/cardRegistry*.ts` and
   `cardDescriptors.registry.ts` over
   `tests/fixtures/console_registry_snapshot/web/src/components/cards/`, rerun
   the parser to rewrite `expected.json`, and update the SHA in the snapshot
   README's code block. The exact commands are in
   `tests/fixtures/console_registry_snapshot/README.md` § Regenerating.
4. Regenerate the tsconfig snapshot so
   `tests/tsconfig-compiler-options-drift.test.mjs` keeps holding
   `tsconfig.marketplace.json` to console's `compilerOptions` at the new pin:
   `git -C /path/to/console show <new-pin-sha>:web/tsconfig.json >
   tests/fixtures/console_tsconfig_snapshot/tsconfig.json`, then update the
   SHA in that snapshot's README, and update `tsconfig.marketplace.json`'s
   `compilerOptions` to match (the two structural keys the suite's allowlist
   names - `typeRoots`, `paths` - stay excluded). The exact commands are in
   `tests/fixtures/console_tsconfig_snapshot/README.md` § Regenerating.
5. Open a PR with those changes and confirm the affected workflows pass.

All four SHA sites (the action's `ref:`, `expected.json`'s `console_pin`, the
registry snapshot README's code block, and the tsconfig snapshot README's
code block) must agree; `tests/test_console_pin_consistency.py` and the
tsconfig drift suite's provenance arm fail the unit-test suite if they drift
apart, with a message naming the site that moved.

Note on card-type validation: the quality gate's "which card types exist"
answer prefers console's published `card-registry-manifest.json` (present in
console checkouts from console PR [#24351](https://github.com/kubestellar/console/pull/24351)
onward) and falls back to regex-parsing console's `cardRegistry*.ts` source
on older refs. A pin bump to a manifest-carrying console ref therefore
switches the gate to the manifest automatically — no marketplace change
needed. The manifest location can be overridden with the
`CONSOLE_CARD_MANIFEST_PATH` environment variable (absolute path, or
relative to the console checkout root); see
`load_card_registry_manifest` in `scripts/validate_marketplace_lib/ts_parsing.py`.

### 4. Run TypeScript unit tests when changing `web/src/**`

PRs that touch `web/src/**` (plus `vitest.marketplace.config.ts` or `.github/workflows/ts-unit-tests.yml`) run the **TypeScript Unit Tests** workflow. Those tests reuse shared Vitest/Vite config and npm dependencies from `kubestellar/console`, so you need a local Console checkout even though the tests live in this repo.

The CI workflow uses a sparse Console checkout; for local work, a normal sibling checkout is simpler. If you followed the layout above, this is the local equivalent of CI:

```bash
# one-time shared dependency install in the Console checkout
cd ../console/web
npm ci

# one-time symlink so Marketplace tests resolve shared deps from the Console checkout
cd ../..
ln -sfn "$(pwd)/console/web/node_modules" console-marketplace/web/node_modules

# run Marketplace TypeScript unit tests
cd console/web
npx vitest run \
  --config ../../console-marketplace/vitest.marketplace.config.ts \
  --dir ../../console-marketplace/web
```

Marketplace TypeScript unit tests live under `web/src/**` (including `web/src/**/__tests__/**`). Re-run the command above whenever you change marketplace TypeScript source or tests there.

### Type-checking `web/src/**` locally

CI runs this same check as the `typecheck` job in
`.github/workflows/ts-unit-tests.yml` (alongside `vitest`), so a prop-shape
mismatch (a component silently ignoring a prop no test happens to assert on)
blocks the PR. `tsconfig.marketplace.json` lets you catch that class of bug
locally before opening a PR. It reuses the same sibling Console checkout and
symlink from the previous section:

```bash
# from the console-marketplace checkout, with the symlink from the
# previous section already in place
./web/node_modules/.bin/tsc --noEmit --project tsconfig.marketplace.json
```

Run this whenever you add or change a call site for a shared component
(`Skeleton`, `ClusterBadge`, `CardControlsRow`, etc.) — see #963 for examples
of production bugs this would have caught. Wiring this into CI requires a
`.github/workflows/ts-unit-tests.yml` change; see #963 for the proposed step.

### 5. Manual verification checklist

Before submitting, verify the following in a running Console:

- **Dashboards**: imports successfully, card layout is preserved, cards render without errors
- **Card presets**: install into an existing dashboard, title/config are applied, card renders without errors
- **Themes**: colors are readable in the sidebar, dashboard cards, Marketplace tiles, and Settings page
- **Themes**: capture screenshots of the key surfaces you changed (at minimum: dashboard view, Marketplace, and Settings → Theme)
- **Themes**: if your theme is light, confirm text contrast on light backgrounds; if dark, confirm contrast on dark cards and panels

### 6. CI requirements for pull requests

PRs that touch `registry.json`, `dashboards/**`, `presets/**`, `card-presets/**`, `themes/**`, or `scripts/**` trigger CI validation.

Current checks include (with the path filters that decide whether a given PR runs them):

- **Validate JSON** (`.github/workflows/validate-json.yml`) — every PR
- **Marketplace Quality Gate** (`.github/workflows/marketplace-quality.yml`) — every PR; runs `validate_marketplace.py --mode static` (static job) and `--mode pr` (card-quality job: cross-repo checks plus the two network arms, #1510)
- **Python Unit Tests** (`.github/workflows/python-unit-tests.yml`) — `scripts/**`, `tests/**`, registry/asset paths, `runbooks/**`, `README.md`, `.github/**`; runs pytest, the two shell suites (`scripts/test_apply-branch-protection.sh`, `scripts/test_startup_failure_patrol.sh`), and the node drift suites with a hard 100% coverage gate over `scripts/**`
- **TypeScript Unit Tests** (`.github/workflows/ts-unit-tests.yml`) — `web/src/**` and the shared config files
- **JSON Fuzzing** (`.github/workflows/fuzz.yml`) — every PR, plus a weekly schedule
- **Card Test Coverage Check** (`.github/workflows/card-test-coverage-check.yml`) — `web/src/components/cards/**` and the coverage gate's own scripts
- **Lint Workflows** (`.github/workflows/actionlint.yml`) — `.github/workflows/**` only
- **Shellcheck** (`.github/workflows/shellcheck.yml`) — `scripts/**.sh` and the workflow file itself. Phase 1 advisory per the ruling recorded on [#1356](https://github.com/kubestellar/console-marketplace/issues/1356) (the job carries `continue-on-error: true`, so findings annotate the PR without blocking it); the ShellCheck version is pinned at `v0.11.0` with `severity: warning`, and the tree is clean at that pin
- **CodeQL Analysis** (`.github/workflows/codeql.yml`) — every PR plus a weekly scheduled security scan

Run the local validation commands above before you open the PR so CI findings are limited to genuine review issues.

## Guidelines

### Quality

- **Descriptive name**: Choose a clear name
- **Good description**: 1-2 sentences explaining what it does and who it's for
- **Relevant tags**: Use existing tags when possible
- **Tested**: Make sure your content works when installed into a fresh console

### Preset review rubric

What a reviewer verifies before approving a new card preset or card family (the "community review process" requirement of [Marketplace v2](docs/MARKETPLACE-V2-ACCEPTANCE.md), tracked in [#1079](https://github.com/kubestellar/console-marketplace/issues/1079)). A PR that adds or changes a card preset is reviewed against every item below; a PR that only edits an existing preset's metadata needs only items 1 and 5. This rubric is the single place a marketplace preset's demo data gets reviewed since the retirement of the validator's demo-data arms in #1091 — the console-side wiring test covers the card internals, and this rubric covers what the reviewer can see here.

| # | Reviewer verifies | How |
|---|-------------------|-----|
| 1 | **Card type is real** | `card_type` exists in console's `card-registry-manifest.json` (CI checks this via `check_card_type_existence`; if CI is red here, do not approve around it) |
| 2 | **Live fetcher or written static rationale** | A new card family under `web/src/components/cards/` ships a `use*Status.ts` hook beside its `demoData.ts`. A preset with no local component must state in the PR body why it is preset-only (registered console card, or declared `_placeholder: true` awaiting implementation) |
| 3 | **Demo data parity** | The `demoData.ts` payload parses to the same shape the fetcher returns — same field names, same value types — so the demo fallback cannot mask a schema drift. Verify in a local Console with the cluster disconnected: the card renders demo rows, not an error state, and shows the demo-data badge |
| 4 | **Controls parity** | A card that lists, filters, sorts, or paginates rows uses the shared controls (`ResourceControlsHeader` from `web/src/components/cards/shared/`, or `CardControlsHeader`/`CardControlsRow` from `web/src/lib/cards/CardComponents.tsx`) rather than re-implementing a header — the same cluster-filter, search, sort, and page-size affordances every other card in the catalog has. CI checks this via `check_unified_controls` (`scripts/validate_marketplace_lib/checks_controls.py`); if your card family cannot use the shared header yet, add an `UNIFIED_CONTROLS_SKIP` entry with a tracking issue and reason — the gate fails an undocumented re-implementation and also fails a stale waiver (a family that has since conformed must have its entry deleted) |
| 5 | **i18n keys** | Every user-visible string the component renders goes through `t()` with keys present in `web/src/locales/en/cards.json` (camelCase namespace matching the component, per the i18n check and #1063/#1102) |
| 6 | **Screenshot** | The PR body shows the card rendering (live or demo data) so a reviewer who does not run the local Console can still see the result; themes must follow the screenshot requirements in the manual verification checklist above |

A reviewer who finds an item unverifiable (for example, no console checkout available for item 3) says so in the review rather than approving silently; the PR author then supplies the evidence. Items 1, 4, and 5 are additionally machine-checked in CI — the rubric rows exist so a red check has a named owner and a green check has a meaning.

### Tags

| Tag | Use for |
|-----|---------|
| `sre` | Site reliability / operations |
| `security` | Security monitoring and auditing |
| `compliance` | Compliance and governance |
| `monitoring` | General observability |
| `production` | Production focused |
| `development` | Dev/staging focused |
| `gitops` | GitOps and pipelines |
| `networking` | Network monitoring |
| `storage` | Storage and PV monitoring |
| `cost` | Cost management |
| `gpu` | GPU and ML workloads |
| `helm` | Helm release management |
| `rbac` | Access control |
| `dark` | Dark themes |
| `warm` | Warm color palette themes |
| `minimal` | Clean, minimal design |

### Versioning

- Start at `1.0.0`
- **Patch**: layout tweaks, typo fixes
- **Minor**: new cards, significant changes
- **Major**: complete redesigns

### Pull Request Title

Use Conventional Commits format, matching this repository's merged history: `feat(<scope>): add a dashboard`, `fix(<scope>): correct a thing`, `docs: describe the change`. The type is one of `feat`, `fix`, `docs`, `style`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`; the `(<scope>)` part is optional but common (`fix(patrol):`, `docs(runbooks):`). Reference the issue in the PR body, not the title.
No CI check enforces this format (the old pr-verifier workflow was removed in #755); the greetings bot's emoji suggestion is a separate convention from the infra reusable workflow — the Conventional Commits form above is what this repository's merged PRs use.

## Code of Conduct

This project follows the [KubeStellar Code of Conduct](https://github.com/kubestellar/kubestellar/blob/main/CODE_OF_CONDUCT.md).

## Questions?

- Open an [issue](https://github.com/kubestellar/console-marketplace/issues)
- Join the [KubeStellar community](https://kubestellar.io/community)

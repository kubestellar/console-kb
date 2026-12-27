"""SSRF-safe download URL validation for the marketplace quality gate.

Extracted from scripts/validate_marketplace.py (see issue #670).
"""
import http.client
import json
import ipaddress
import os
import re
import socket
import ssl
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

from .checks_schema import get_registry_entries
from .ts_parsing import load_json


# HTTP status codes a single transient origin/CDN hiccup can answer with
# even when the pinned bytes exist and the URL is correct (issue #1534:
# the 2026-12-27 nightly saw raw.githubusercontent.com answer 503 to 29
# HEADs + 57 GETs in one ~40s window, while the same URLs answered 200
# from every other network before and after). A retry with backoff on
# exactly these codes keeps the nightly gate from filing "broken
# downloadUrl" errors — and the cross-checks from filing their
# "could not fetch" visible-skip warnings — for URLs that are fine.
# 408/429 are request-side; 500/502/503/504 are origin/CDN-side. Anything
# else (403/404/422, DNS failures, SSRF rejections) stays a hard verdict:
# retrying cannot fix it, and the retry must never mask a real finding.
RETRYABLE_STATUS_CODES = frozenset({408, 429, 500, 502, 503, 504})

# Retry budget: 2 retries (3 attempts total) with a short linear backoff.
# Enough to ride out a sub-second blip without turning the nightly scan's
# ~80-URL walk into a minutes-long stall when the origin is genuinely down
# (the codes above then still produce the pre-existing verdict).
RETRY_ATTEMPTS = 2
RETRY_BACKOFF_SECONDS = 1.0


def _open_with_retry(req, timeout):
    """Open ``req`` through the SSRF-hardened opener, retrying transient codes.

    A 408/429/5xx answer is retried up to :data:`RETRY_ATTEMPTS` times
    (linear backoff) before its :class:`urllib.error.HTTPError` propagates;
    every other outcome propagates immediately, so SSRF rejections, dead
    DNS and hard 4xx verdicts are unaffected. Returns the response on
    success exactly as ``_no_redirect_opener.open`` does.
    """
    last_error = urllib.error.HTTPError(
        "unreachable", 503, "retry loop exhausted without an HTTP attempt",
        {}, None)
    for attempt in range(1 + RETRY_ATTEMPTS):
        if attempt:
            time.sleep(RETRY_BACKOFF_SECONDS * attempt)
        try:
            return _no_redirect_opener.open(req, timeout=timeout)
        except urllib.error.HTTPError as e:
            if e.code not in RETRYABLE_STATUS_CODES:
                raise
            last_error = e
    raise last_error


def _is_safe_download_url(url):
    """Return (ok, reason) — reject non-HTTPS and private/loopback targets (SSRF guard).

    This is the offline, string-based first line of defense: it only inspects
    the parsed URL and does not perform DNS resolution or network I/O, so it is
    safe to unit-test without network access. The runtime path in
    ``check_download_urls`` additionally applies DNS-resolution-based checks
    (see :func:`_is_safe_resolved_host`) and disables redirect follows so a
    hostname that resolves to a private address, or a 3xx redirect to one,
    cannot bypass this guard.
    """
    parsed = urlparse(url)
    if parsed.scheme != "https":
        return False, f"scheme {parsed.scheme!r} is not allowed; only https:// is permitted"
    host = parsed.hostname or ""
    if not host:
        return False, "URL has no host"

    host_lc = host.lower()

    # Reject well-known cloud metadata service hostnames (defense in depth —
    # DNS resolution below also catches the underlying link-local IPs).
    METADATA_HOSTS = {
        "metadata.google.internal",
        "metadata.goog",
        "metadata.azure.com",
        "metadata.oraclecloud.com",
        "metadata.tencentyun.com",
        "metadata.aliyuncs.com",
    }
    if host_lc in METADATA_HOSTS:
        return False, f"host {host!r} is a cloud metadata service endpoint"

    # String-prefix guards that pre-date this change — retained so tests such
    # as ``10.example.com`` continue to be rejected without DNS.
    if host_lc == "localhost" or host_lc.startswith("localhost."):
        return False, f"host {host!r} is a loopback/link-local address"
    if host_lc.startswith("127.") or host_lc.startswith("169.254."):
        return False, f"host {host!r} is a loopback/link-local address"
    if host_lc.startswith("10.") or host_lc.startswith("192.168."):
        return False, f"host {host!r} is a private address"
    parts = host_lc.split(".")
    if len(parts) >= 2 and parts[0] == "172":
        try:
            second = int(parts[1])
            if 16 <= second <= 31:
                return False, f"host {host!r} is a private address (172.16–31.x)"
        except ValueError:
            pass

    # If the host is a parseable IP literal (v4 or v6), classify it via
    # ipaddress. This catches ::1, ::ffff:127.0.0.1, fc00::/7, fe80::/10,
    # 0.0.0.0, 100.64.0.0/10 CGNAT, multicast, reserved, etc.
    ok, reason = _classify_ip_literal(host_lc)
    if not ok:
        return False, reason

    return True, ""


def _classify_ip_literal(host):
    """If ``host`` is a numeric IP literal, reject private/loopback/reserved.

    Returns (ok, reason). Non-IP hostnames return (True, "") — DNS resolution
    is handled separately in :func:`_is_safe_resolved_host`.
    """
    # Strip square brackets from IPv6 literals (urlparse.hostname already does,
    # but be defensive).
    candidate = host.strip("[]")
    try:
        ip = ipaddress.ip_address(candidate)
    except ValueError:
        return True, ""

    # For IPv4-mapped IPv6 (::ffff:a.b.c.d), classify the embedded v4.
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped

    if ip.is_loopback:
        return False, f"host {host!r} is a loopback address"
    if ip.is_link_local:
        return False, f"host {host!r} is a link-local address"
    # CPython's ipaddress module does NOT classify 100.64.0.0/10 (RFC 6598
    # "Shared Address Space", used for carrier-grade NAT) as is_private,
    # is_reserved, or is_link_local, so it falls through every branch below
    # as a "public" address. Several cloud providers route internal-only
    # services (including metadata-adjacent endpoints) through this block —
    # e.g. Alibaba Cloud's metadata service listens on 100.100.100.200 — so
    # leaving it unclassified is an SSRF guard bypass. Reject it explicitly.
    if isinstance(ip, ipaddress.IPv4Address) and ip in ipaddress.ip_network("100.64.0.0/10"):
        return False, f"host {host!r} is in the shared address space (100.64.0.0/10, RFC 6598)"
    if ip.is_private:
        return False, f"host {host!r} is a private address"
    if ip.is_reserved:
        return False, f"host {host!r} is a reserved address"
    if ip.is_unspecified:
        return False, f"host {host!r} is the unspecified address"
    if ip.is_multicast:
        return False, f"host {host!r} is a multicast address"
    return True, ""


def _is_safe_resolved_host(host):
    """Resolve ``host`` and reject if any resolved address is private/loopback.

    Fail-closed on resolution failure. Called from :func:`check_download_urls`
    (not from :func:`_is_safe_download_url`) so unit tests of the offline
    guard do not require network access.
    """
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as e:
        return False, f"host {host!r} did not resolve: {e}"

    for info in infos:
        addr = info[4][0]
        ok, reason = _classify_ip_literal(addr)
        if not ok:
            return False, f"host {host!r} resolved to disallowed address: {reason}"
    return True, ""


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Handler that turns 3xx responses into the response itself instead of
    following them. ``check_download_urls`` treats any non-2xx status as a
    warning, so silently refusing to follow is the correct behavior — the
    SSRF risk is that the redirect target hasn't been vetted by our URL
    guard or DNS-resolution guard.
    """

    def http_error_301(self, req, fp, code, msg, headers):
        return fp

    http_error_302 = http_error_301
    http_error_303 = http_error_301
    http_error_307 = http_error_301
    http_error_308 = http_error_301


class DisallowedAddressError(Exception):
    """Raised at connect time when a hostname re-resolves to a non-public address.

    Deliberately *not* an ``OSError`` subclass: ``urllib.request``'s
    ``do_open`` wraps ``OSError`` into ``URLError`` (which
    :func:`check_download_urls` reports as a soft "unreachable" warning). A
    connect-time SSRF rejection must surface as a hard error instead, so it
    propagates unwrapped.
    """


class _PinnedHTTPSConnection(http.client.HTTPSConnection):
    """HTTPSConnection that vets *and pins* the address it connects to.

    The stock connection performs its own ``getaddrinfo`` inside ``connect()``
    — a second lookup, independent of the one done by
    :func:`_is_safe_resolved_host`. An attacker-controlled resolver can answer
    the first lookup with a public address and the second with a private one
    (DNS rebinding). This subclass closes that gap by resolving once here,
    classifying every candidate address, and then connecting to the vetted
    numeric address directly. TLS SNI and certificate verification still use
    the original hostname.
    """

    def connect(self):
        infos = socket.getaddrinfo(self.host, self.port, type=socket.SOCK_STREAM)
        if not infos:
            raise DisallowedAddressError(
                f"host {self.host!r} did not resolve to any address")
        for info in infos:
            ok, reason = _classify_ip_literal(info[4][0])
            if not ok:
                raise DisallowedAddressError(
                    f"host {self.host!r} resolved to disallowed address at "
                    f"connect time: {reason}")

        sock = None
        last_err = None
        for family, socktype, proto, _canon, sockaddr in infos:
            try:
                sock = socket.socket(family, socktype, proto)
                if self.timeout is not socket._GLOBAL_DEFAULT_TIMEOUT:
                    sock.settimeout(self.timeout)
                if self.source_address:
                    sock.bind(self.source_address)
                sock.connect(sockaddr)
                break
            except OSError as e:
                last_err = e
                if sock is not None:
                    sock.close()
                    sock = None
        if sock is None:
            # Every candidate raised, so last_err is set; the fallback only
            # exists to keep the raise well-typed for static analysis.
            raise last_err if last_err is not None else OSError(
                f"could not connect to any address for host {self.host!r}")

        self.sock = sock
        server_hostname = self.host
        if self._tunnel_host:
            self._tunnel()
            server_hostname = self._tunnel_host
        self.sock = self._context.wrap_socket(sock, server_hostname=server_hostname)


class _PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    """HTTPSHandler that routes every request through :class:`_PinnedHTTPSConnection`."""

    def https_open(self, req):
        return self.do_open(_PinnedHTTPSConnection, req, context=self._context)


# ``ProxyHandler({})`` displaces the default environment-driven proxy handler
# so ``HTTPS_PROXY``/``https_proxy`` never turns the pinned connection into a
# CONNECT tunnel to a (possibly private, always separately-resolving) proxy.
# The validator therefore always resolves and pins the origin host itself.
_no_redirect_opener = urllib.request.build_opener(
    urllib.request.ProxyHandler({}),
    _NoRedirectHandler(),
    _PinnedHTTPSHandler(context=ssl.create_default_context()),
)


def _fetch_pinned_bytes(url):
    """GET `url` through the SSRF-hardened no-redirect opener.

    Returns (bytes, None) on success, or (None, reason) on failure.
    Shares every hardening layer of :func:`check_download_urls` (offline
    URL guard, DNS-resolution guard, no redirect follow, connect-time
    address pinning) because it uses the same module-level opener; only
    the method differs (GET, since the pinned content is needed, not
    just the status).
    """
    ok, reason = _is_safe_download_url(url)
    if not ok:
        return None, reason

    host = urlparse(url).hostname or ""
    ok, reason = _is_safe_resolved_host(host)
    if not ok:
        return None, reason

    try:
        req = urllib.request.Request(url, method="GET")
        resp = _open_with_retry(req, timeout=15)
        with resp:
            if resp.status != 200:
                return None, f"HTTP {resp.status}"
            # Bound the read so a hostile/compromised origin cannot pin
            # the validator with an unbounded stream. Marketplace assets
            # are small JSON documents (largest today is ~20KB).
            return resp.read(_MAX_PINNED_BYTES + 1), None
    except urllib.error.HTTPError as e:
        return None, f"HTTP {e.code}"
    except DisallowedAddressError as e:
        return None, str(e)
    except Exception as e:  # noqa: BLE001 — same policy as check_download_urls
        return None, f"unreachable: {e}"


def check_pinned_content(base, results, *, fetch=None, offline=None):
    """Verify each SHA-pinned downloadUrl still matches the working tree.

    The pin in `registry.json` determines what console users download;
    the working tree is what a contributor just edited. Nothing compared
    the two, so a content edit to a preset/dashboard/theme shipped in
    the repo but silently never reached users until someone remembered
    to re-pin (see issue #1070). This check closes that gap: for each
    entry whose `downloadUrl` pins a 40-hex commit SHA, it fetches the
    pinned content and compares it byte-for-byte with the working-tree
    file at the extracted path.

    Offline behaviour (the default when no fetcher is injected): fall
    back to ``git cat-file`` when the checkout has the pinned commit
    available, and otherwise report an explicit warning naming the
    reason instead of failing silently — CI runs on a shallow clone, so
    a skip must be visible, not invisible.

    ``fetch`` is injectable so unit tests can stub the network path.
    """
    from .checks_schema import registry_download_url_path, safe_repo_relative_path

    data, err = load_json(os.path.join(base, "registry.json"))
    if err:
        return

    if fetch is None:
        if offline is None:
            offline = not _network_available()
        fetch = (lambda url: _fetch_pinned_bytes(url)) if not offline \
            else (lambda url: (None, "offline: network check skipped"))
    if offline is None:
        offline = False

    checked = 0
    for item in get_registry_entries(data):
        url = item.get("downloadUrl", "")
        item_id = item.get("id", "?")
        rel_path = registry_download_url_path(url)
        if not rel_path:
            continue
        # Only SHA-pinned refs are re-pinnable content. A `main`-tracking
        # entry downloads whatever HEAD looks like now, so there is no
        # separate pinned blob to compare against.
        m = _RAW_REF_RE.search(url)
        if not m or not _SHA40_RE.match(m.group("ref") or ""):
            continue

        tree_path = safe_repo_relative_path(base, rel_path)
        if tree_path is None:
            results.error("pinned-content",
                          f"Registry '{item_id}': downloadUrl path '{rel_path}' "
                          f"escapes the repository root")
            continue
        if not os.path.isfile(tree_path):
            # check_registry_consistency already owns the file-existence
            # error; do not duplicate it here.
            continue

        with open(tree_path, "rb") as f:
            tree_bytes = f.read()

        if offline:
            # Offline fallback: read the blob straight from git when the
            # pinned commit is present locally (full clone), else skip
            # with a visible warning naming the reason.
            blob = _git_cat_file(base, m.group("ref"), rel_path)
            if blob is None:
                results.warn("pinned-content",
                             f"Registry '{item_id}': offline and pinned commit "
                             f"{m.group('ref')[:12]} not in local git — skipped")
                continue
            remote_bytes, reason = blob, None
        else:
            remote_bytes, reason = fetch(url)

        if remote_bytes is None:
            results.warn("pinned-content",
                         f"Registry '{item_id}': could not fetch pinned content "
                         f"({reason})")
            continue

        if remote_bytes[:_MAX_PINNED_BYTES + 1] != tree_bytes:
            results.error("pinned-content",
                          f"Registry '{item_id}': pinned content differs from "
                          f"working tree — re-pin or revert")
        else:
            checked += 1

    if checked:
        results.ok("pinned-content",
                   f"{checked} pinned downloadUrls match the working tree")


# Bound the pinned-content read (see _fetch_pinned_bytes).
_MAX_PINNED_BYTES = 4 * 1024 * 1024

_RAW_REF_RE = re.compile(
    r"raw\.githubusercontent\.com/[^/]+/[^/]+/(?P<ref>[^/]+)/"
)
_SHA40_RE = re.compile(r"^[0-9a-f]{40}$")


def check_pinned_ref_reachability(base, results, *, offline=None):
    """Verify the registry's shared pin names a commit on the default branch.

    Every SHA-pinned ``downloadUrl`` must resolve for console users
    *without* GitHub's hidden pull-request refs. A branch commit pins
    correctly while its PR is open (``refs/heads/<branch>`` exists) and
    keeps resolving after the branch is deleted only because GitHub
    retains ``refs/pull/<n>/head`` — an undocumented retention with no
    durability guarantee, and a ref a fresh ``git clone`` cannot fetch
    by name. PR #1333 (issue #1332) hit exactly this: its re-pinned
    branch commit ``e6a697c`` landed via squash merge, so the pin names
    a commit that is NOT an ancestor of any branch — the offline
    git-fallback of ``check_pinned_content`` degrades to "not in local
    git — skipped" on every fresh shallow clone, and the durability of
    what console users download rests on a hidden ref.

    This check closes that gap from the local clone, which is the same
    evidence the nightly CI has: for the registry's shared pin it runs
    ``git merge-base --is-ancestor <pin> <default-branch>``. The single
    pin is an established invariant
    (``tests/test_registry_single_sha_invariant.py``), so one ancestry
    verdict covers all SHA-pinned entries.

    Warning, not error, matching the warning-first gate convention the
    owner ruled for new detector classes (#1200: "do it, as a
    warning-only gate first"): the pinned bytes are still served
    (``check_pinned_content`` verifies byte equality), so an off-main
    pin is a durability hazard, not a broken download. Offline or on a
    shallow clone without the pinned commit, degrade to the same
    visible-skip rule the sibling checks hold.
    """
    data, err = load_json(os.path.join(base, "registry.json"))
    if err:
        return

    refs = set()
    for item in get_registry_entries(data):
        m = _RAW_REF_RE.search(item.get("downloadUrl", ""))
        if m and _SHA40_RE.match(m.group("ref") or ""):
            refs.add(m.group("ref"))
    # Zero or multiple pins are the single-SHA invariant suite's own
    # failures (it asserts exactly-one in tests/test_registry_single_
    # sha_invariant.py); this check owns only the reachability verdict.
    if len(refs) != 1:
        return
    pin = refs.pop()

    verdict = _git_pin_on_default_branch(base, pin)
    if verdict is None:
        results.warn("pinned-ref-reachability",
                     f"Registry pin {pin[:12]} could not be reachability-"
                     f"checked (no default-branch tip or pinned commit in "
                     f"local git; shallow clone or network-skip) — skipped")
    elif verdict is True:
        results.ok("pinned-ref-reachability",
                   f"Registry pin {pin[:12]} is reachable from the default "
                   f"branch tip (console downloads do not depend on a "
                   f"hidden pull ref)")
    else:
        results.warn("pinned-ref-reachability",
                     f"Registry pin {pin[:12]} is NOT reachable from the "
                     f"default branch tip — it names a branch (likely "
                     f"squash-merged) commit, so the pinned downloadUrls "
                     f"resolve only through GitHub's hidden refs/pull/<n>/"
                     f"head. Re-pin to the landed main commit per "
                     f"CONTRIBUTING.md § Re-pinning the registry")


def _git_pin_on_default_branch(base, pin):
    """Return True/False for pin ancestry under the default branch, None unknown.

    Uses only the local clone at ``base`` (the same evidence CI has):
    resolves the default branch via ``git symbolic-ref``, then runs
    ``git merge-base --is-ancestor pin tip``. Returns None when either
    the tip or the pinned commit is unavailable (not a repo, shallow
    clone without history, detached checkout) so callers degrade to a
    visible skip rather than a false verdict.
    """
    import subprocess

    def _run(*args):
        try:
            return subprocess.run(
                ["git", "-C", base, *args],
                capture_output=True, timeout=30, check=False,
            )
        except (OSError, subprocess.TimeoutExpired):
            return None

    symref = _run("symbolic-ref", "-q", "--short", "HEAD")
    branch = None
    if symref is not None and symref.returncode == 0:
        branch = symref.stdout.decode("utf-8", "replace").strip()

    # Candidate tips, most authoritative first: the default branch's
    # remote-tracking ref — the tip the pin's durability question is
    # actually about — then its local ref, then the checked-out branch
    # and its remote-tracking ref (a PR-branch clone has no local main),
    # for the detached checkouts CI produces (actions/checkout on a
    # merge ref or SHA). Default-branch refs come FIRST (issue #1347):
    # on the working copy of the PR that introduces an orphan pin, the
    # pin is trivially an ancestor of the checked-out feature branch,
    # so answering through the branch reads the pin as OK in exactly
    # the scenario the check exists to catch — after a squash merge
    # the pinned downloads resolve only through GitHub's hidden
    # refs/pull/<n>/head. The branch refs remain as fallbacks for the
    # clone shapes that hold no default-branch ref at all (a local
    # branch-only clone), where any ancestry verdict is better than a
    # silent skip.
    candidates = ["origin/main", "origin/master", "main", "master"]
    if branch:
        candidates += [branch, f"origin/{branch}"]

    tip = None
    for candidate in candidates:
        rev = _run("rev-parse", "--verify", "--quiet", candidate)
        if rev is not None and rev.returncode == 0:
            tip = candidate
            break
    if tip is None:
        return None

    have_pin = _run("cat-file", "-t", pin)
    if have_pin is None or have_pin.returncode != 0:
        return None

    ancestry = _run("merge-base", "--is-ancestor", pin, tip)
    if ancestry is None:
        return None
    return ancestry.returncode == 0


def _git_cat_file(base, ref, rel_path):
    """Return the blob bytes of `rel_path` at `ref`, or None.

    Uses ``git cat-file`` against the checkout at ``base``; returns None
    on any failure (not a repo, shallow clone without the commit, path
    missing at that ref) so callers can degrade to a visible skip.
    """
    import subprocess
    try:
        out = subprocess.run(
            ["git", "-C", base, "cat-file", "-p", f"{ref}:{rel_path}"],
            capture_output=True, timeout=30, check=False,
        )
    except (OSError, subprocess.TimeoutExpired):
        return None
    if out.returncode != 0:
        return None
    return out.stdout


def _network_available():
    """Heuristic network probe used only to pick the fetch strategy.

    A failed probe never fails the check: it routes ``check_pinned_content``
    to the git-fallback path, which itself degrades to a visible skip.
    """
    try:
        socket.setdefaulttimeout(3)
        socket.getaddrinfo("raw.githubusercontent.com", 443)
        return True
    except OSError:
        return False


def check_download_urls(base, results):
    """HTTP HEAD to each downloadUrl in registry.json (SSRF-hardened).

    Hardening layers, in order:
    1. Offline URL guard (:func:`_is_safe_download_url`) — scheme + IP-literal
       + metadata-host + string-prefix checks.
    2. DNS-resolution guard (:func:`_is_safe_resolved_host`) — every A/AAAA
       record for the host must be a public address. This is a fast-fail
       pre-filter; the authoritative check is layer 4.
    3. Redirect follow disabled — a 3xx response is treated as a non-200
       result rather than being followed, so the guard cannot be bypassed by
       an attacker-controlled 302 to an internal target.
    4. Connect-time address pinning (:class:`_PinnedHTTPSConnection`) — the
       transport resolves the host once, re-classifies every address, and
       connects to the vetted numeric address, so a resolver that answers
       differently on the second lookup (DNS rebinding) cannot redirect the
       socket to a private target.
    """
    data, err = load_json(os.path.join(base, "registry.json"))
    if err:
        return

    for item in get_registry_entries(data):
        url = item.get("downloadUrl", "")
        item_id = item.get("id", "?")
        if not url:
            results.warn("download-url", f"'{item_id}' has no downloadUrl")
            continue

        ok, reason = _is_safe_download_url(url)
        if not ok:
            results.error("download-url",
                          f"'{item_id}' downloadUrl rejected: {reason}")
            continue

        host = urlparse(url).hostname or ""
        ok, reason = _is_safe_resolved_host(host)
        if not ok:
            results.error("download-url",
                          f"'{item_id}' downloadUrl rejected: {reason}")
            continue

        try:
            req = urllib.request.Request(url, method="HEAD")
            resp = _open_with_retry(req, timeout=10)
            if resp.status == 200:
                results.ok("download-url", f"'{item_id}' URL OK (200)")
            else:
                results.warn("download-url",
                            f"'{item_id}' URL returned {resp.status}: {url}")
        except urllib.error.HTTPError as e:
            results.error("download-url",
                         f"'{item_id}' URL returned {e.code}: {url}")
        except DisallowedAddressError as e:
            results.error("download-url",
                          f"'{item_id}' downloadUrl rejected: {e}")
        except Exception as e:
            results.warn("download-url",
                        f"'{item_id}' URL unreachable: {e}")


def _fetch_installability_payload(url, item_id, results, fetch):
    """Fetch and parse one SHA-pinned installability payload.

    Shared by the card-preset loop and the dashboard loop in
    ``check_installability``: on fetch failure records the visible-skip
    warning, on a parse failure records the parse error, and returns
    ``None`` for either so the caller moves on. Returns the parsed JSON
    value (any type; the caller owns the object-shape check) on success.
    """
    payload_bytes, reason = fetch(url)
    if payload_bytes is None:
        results.warn("installability",
                     f"Registry '{item_id}': could not fetch payload "
                     f"({reason}) - skipped")
        return None
    try:
        return json.loads(payload_bytes.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as e:
        results.error("installability",
                      f"Registry '{item_id}': payload is not parseable "
                      f"JSON ({e})")
        return None


def check_installability(base, results, console_path, *, fetch=None, offline=None):
    """Verify each card-preset downloadUrl resolves to an installable payload.

    The other fetch-based checks guard proxies: ``check_download_urls``
    asserts a 200 on HEAD, ``check_pinned_content`` asserts byte equality
    with the working tree (and can skip visibly on a shallow clone). A
    renamed, truncated, or wrong-content payload that keeps the URL live
    passes both, and a payload whose ``card_type`` no longer exists in
    console's registry installs as an empty card - the exact failure the
    Marketplace v2 install-links requirement (epic #1079 / issue #1134)
    exists to prevent.

    This check closes the chain at the act itself: for every registry
    entry of type ``card-preset``, it fetches the pinned bytes (reusing
    the SSRF-hardened GET path), parses them, validates the
    ``kc-card-preset-v1`` schema shape (``format``, ``card_type``,
    ``title``), and resolves the payload's ``card_type`` against
    console's card registry. Offline (or on fetch failure) it degrades
    to the same visible-skip rule as ``check_pinned_content`` so CI on a
    shallow clone reports the gap instead of failing silently.

    Dashboard entries (``type: dashboard``, issue #1434) resolve the
    same way: every ``cards[].card_type`` in the payload must exist in
    console's registry — a removed/renamed console type degrades each
    card using it into an empty slot with every other gate green, and
    unlike a preset a dashboard has no ``format`` mismatch to catch it
    (``kc-dashboard-v1`` stays valid). SHA-pinned dashboards are fetched
    like presets; ``main``-tracking dashboards (the documented
    submission dwell window between landing and the maintainer re-pin)
    resolve against the working-tree ``<id>/dashboard.json`` — the file
    ``main`` serves and the next re-pin hashes — so the check stays
    meaningful during the window without requiring a fetch.

    ``fetch`` is injectable so unit tests can stub the network path.
    """
    from .checks_schema import get_registry_entries
    from .ts_parsing import get_all_console_card_types

    cards_dir = os.path.join(console_path, "web/src/components/cards")
    console_types = get_all_console_card_types(cards_dir, results=results)
    if not console_types:
        results.error("installability",
                      "Console card registry empty or not found under "
                      f"{cards_dir}; cannot resolve payload card_types")
        return

    data, err = load_json(os.path.join(base, "registry.json"))
    if err:
        return

    if fetch is None:
        if offline is None:
            offline = not _network_available()
        fetch = (lambda url: _fetch_pinned_bytes(url)) if not offline \
            else (lambda url: (None, "offline: network check skipped"))

    checked = 0
    for item in get_registry_entries(data):
        if item.get("type") != "card-preset":
            continue
        url = item.get("downloadUrl", "")
        item_id = item.get("id", "?")
        m = _RAW_REF_RE.search(url)
        if not m or not _SHA40_RE.match(m.group("ref") or ""):
            # Non-SHA-pinned entries download whatever HEAD looks like;
            # pinned content is the re-pinnable surface this check owns.
            results.warn("installability",
                         f"Registry '{item_id}': downloadUrl is not SHA-pinned "
                         "- skipped")
            continue

        payload = _fetch_installability_payload(url, item_id, results, fetch)
        if payload is None:
            # The helper already recorded the fetch-failure warning or the
            # parse error; nothing further to resolve here.
            continue
        if not isinstance(payload, dict):
            results.error("installability",
                          f"Registry '{item_id}': payload is not a JSON object")
            continue

        issues = []
        if payload.get("format") != "kc-card-preset-v1":
            issues.append(f"format must be 'kc-card-preset-v1', got "
                          f"'{payload.get('format')}'")
        if not payload.get("card_type"):
            issues.append("missing or empty 'card_type'")
        if not payload.get("title"):
            issues.append("missing or empty 'title'")

        card_type = payload.get("card_type")
        # Fetched bytes are untrusted input: a malformed payload can carry
        # a non-string ``card_type`` (list/dict/int), which must be an
        # installability error, not a TypeError that aborts the whole
        # nightly run. The check's own input is renamed/truncated/wrong-
        # content payloads, and the tree-side schema gate only requires
        # the field to be truthy (checks_schema.check_preset_schema), so
        # a non-string value can reach the pinned blob.
        if not isinstance(card_type, str):
            if card_type:
                issues.append(f"card_type must be a string, got "
                              f"{type(card_type).__name__}")
        elif card_type and card_type not in console_types:
            # Same ruling as check_card_type_existence's fallback
            # (checks_console.py): a card_type console does not register is
            # a recognized CNCF dynamic-card pattern when the payload
            # declares itself a placeholder (``_placeholder: true``) or the
            # marketplace carries a local component directory for it;
            # anything else installs as an empty card and must fail.
            local_dir = os.path.join(
                base, "web/src/components/cards", card_type)
            if payload.get("_placeholder") is True or os.path.isdir(local_dir):
                # A placeholder entry is not "verified installable": it
                # installs as an empty card until implemented, so stop
                # here (like the fetch-failure and non-SHA skip branches)
                # instead of also falling through to the per-entry ok and
                # the closing "verified installable" summary.
                results.warn("installability",
                             f"Registry '{item_id}': card_type '{card_type}' "
                             f"is not in the console card registry - "
                             f"recognized placeholder/local-component "
                             f"pattern; installs as an empty card until "
                             f"implemented")
                continue
            issues.append(f"card_type '{card_type}' not found in console "
                          f"card registry - installs as an empty card")

        if issues:
            results.error("installability",
                          f"Registry '{item_id}': " + "; ".join(issues))
        else:
            results.ok("installability",
                       f"Registry '{item_id}': payload installs as "
                       f"'{card_type}'")
            checked += 1

    dashboards_checked = _check_dashboard_installability(
        base, results, console_types, data, fetch)

    if checked or dashboards_checked:
        parts = []
        if checked:
            parts.append(f"{checked} card-preset payload"
                         f"{'s' if checked != 1 else ''}")
        if dashboards_checked:
            parts.append(f"{dashboards_checked} dashboard payload"
                         f"{'s' if dashboards_checked != 1 else ''}")
        results.ok("installability",
                   f"{' and '.join(parts)} verified installable")


def _check_dashboard_installability(base, results, console_types, data, fetch):
    """Resolve every dashboard payload's ``cards[].card_type`` (issue #1434).

    Returns the count of dashboards verified installable. SHA-pinned
    dashboards are fetched through the same injected ``fetch`` as the
    card-preset loop above; ``main``-tracking ones resolve against the
    working-tree ``<id>/dashboard.json`` (the file ``main`` serves and
    the next re-pin hashes) so the submission dwell window stays
    checked without a fetch.
    """
    from .checks_schema import (
        get_registry_entries,
        registry_download_url_path,
        safe_repo_relative_path,
    )

    checked = 0
    for item in get_registry_entries(data):
        if item.get("type") != "dashboard":
            continue
        url = item.get("downloadUrl", "")
        item_id = item.get("id", "?")
        m = _RAW_REF_RE.search(url)
        sha_pinned = bool(m and _SHA40_RE.match(m.group("ref") or ""))

        payload = None
        if sha_pinned:
            payload = _fetch_installability_payload(
                url, item_id, results, fetch)
            if payload is None:
                # The helper already recorded the fetch-failure warning or
                # the parse error; nothing further to resolve here.
                continue
        else:
            # A `main`-tracking entry downloads whatever HEAD looks like.
            # The working-tree file is that payload on this branch (and the
            # bytes the next re-pin hashes), so resolve against the tree
            # instead of skipping: the dwell window is exactly when a bad
            # card_type ships and nothing else would catch it.
            rel_path = registry_download_url_path(url)
            tree_path = (safe_repo_relative_path(base, rel_path)
                         if rel_path else None)
            if tree_path is None or not os.path.isfile(tree_path):
                # Path traversal / missing file: check_registry_consistency
                # already owns the file-existence error; do not duplicate.
                continue
            payload, err = load_json(tree_path)
            if err:
                # Unparseable tree file is check_json_syntax's error.
                continue

        if not isinstance(payload, dict):
            results.error("installability",
                          f"Registry '{item_id}': payload is not a JSON object")
            continue

        cards = payload.get("cards")
        if not isinstance(cards, list) or not cards:
            # Shape (missing cards array, empty list) is
            # check_dashboard_schema's error; nothing to resolve here.
            continue

        issues = []
        for i, card in enumerate(cards):
            if not isinstance(card, dict):
                # check_dashboard_schema's error (cards[i] must be an
                # object with card_type + position).
                continue
            card_type = card.get("card_type")
            if not isinstance(card_type, str) or not card_type:
                # Non-string/missing card_type is check_dashboard_schema's
                # card_field_issues error; do not duplicate it here.
                continue
            if card_type not in console_types:
                local_dir = os.path.join(
                    base, "web/src/components/cards", card_type)
                if os.path.isdir(local_dir):
                    # Same local-component ruling as the preset arm above:
                    # a marketplace-local implementation is not an
                    # installability error.
                    continue
                issues.append(f"cards[{i}] card_type '{card_type}' not found "
                              f"in console card registry - installs as an "
                              f"empty card")

        if issues:
            results.error("installability",
                          f"Registry '{item_id}': " + "; ".join(issues))
        else:
            results.ok("installability",
                       f"Registry '{item_id}': all {len(cards)} card types "
                       f"resolve in console's registry")
            checked += 1

    return checked

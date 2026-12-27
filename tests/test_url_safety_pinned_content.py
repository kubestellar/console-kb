"""Content-integrity gate for SHA-pinned registry downloadUrls (issue #1070).

Covers ``check_pinned_content`` in ``url_safety.py``: the
network-fetched comparison, the offline git fallback, the visible skip
when neither is possible, and the ``check_registry_staleness``
integration that treats a matching pin as fresh.
"""
from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

import pytest

from tests.conftest import load_validate_marketplace

_mod = load_validate_marketplace()

# Private helpers (_fetch_pinned_bytes, _git_cat_file, _network_available)
# are not re-exported by the hyphenated shim; reach them through the
# implementation package, like tests/scripts/test_url_safety.py does for
# the connection internals.
import sys as _sys
import os as _os
_sys.path.insert(0, _os.path.join(_os.path.dirname(__file__), "..", "scripts"))
from validate_marketplace_lib import url_safety as _lib

check_pinned_content = _mod.check_pinned_content
check_registry_staleness = _mod.check_registry_staleness
Results = _mod.Results

PIN = "56de485a64b85316429ad5d82db018a12c1df2fd"


def _url(rel):
    return (f"https://raw.githubusercontent.com/kubestellar/"
            f"console-marketplace/{PIN}/{rel}")


def _make_base(tmp_path, entries, tree_files=None):
    """Write a registry.json plus working-tree files into a temp marketplace."""
    base = tmp_path / "marketplace"
    base.mkdir()
    registry = {"items": [], "presets": entries, "updatedAt": "2026-01-01T00:00:00Z"}
    (base / "registry.json").write_text(json.dumps(registry))
    for rel, content in (tree_files or {}).items():
        p = base / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content)
    return base


@pytest.fixture
def one_entry(tmp_path):
    """A marketplace with one SHA-pinned card-preset entry whose tree file
    matches the content the fetch stub returns."""
    content = json.dumps({"format": "kc-card-preset-v1",
                          "card_type": "pods", "title": "Pods"})
    base = _make_base(
        tmp_path,
        entries=[{"id": "pods", "type": "card-preset", "downloadUrl": _url("presets/pods.json")}],
        tree_files={"presets/pods.json": content},
    )
    return base, content


class TestCheckPinnedContent:

    def test_matching_pin_records_ok(self, one_entry):
        base, content = one_entry
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (content.encode(), None))
        assert not results.errors
        assert not results.warnings
        assert any("1 pinned downloadUrls match" in msg for _, msg in results.passes)

    def test_edited_tree_records_error(self, one_entry):
        base, content = one_entry
        (base / "presets/pods.json").write_text(content.replace("Pods", "Pods EDITED"))
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (content.encode(), None))
        assert any("pinned content differs from working tree" in msg
                   for _, msg in results.errors)
        assert not any("pinned-content" in cat for cat, _ in results.passes)

    def test_fetch_failure_degrades_to_warning_not_error(self, one_entry):
        base, _ = one_entry
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (None, "HTTP 503"))
        assert not results.errors
        assert any("could not fetch pinned content" in msg
                   for _, msg in results.warnings)

    def test_main_tracking_entry_is_skipped(self, tmp_path):
        # A /main/-tracking downloadUrl has no separate pinned blob to
        # compare against, so it must be excluded from the check
        # entirely rather than erroring.
        content = "{}"
        base = _make_base(
            tmp_path,
            entries=[{"id": "pods", "type": "card-preset",
                      "downloadUrl": "https://raw.githubusercontent.com/"
                                     "kubestellar/console-marketplace/main/presets/pods.json"}],
            tree_files={"presets/pods.json": content},
        )
        results = Results()
        calls = []
        check_pinned_content(str(base), results,
                             fetch=lambda url: calls.append(url) or (b"x", None))
        assert calls == []
        assert not results.errors and not results.warnings

    def test_missing_tree_file_is_left_to_existence_check(self, one_entry):
        base, _ = one_entry
        (base / "presets/pods.json").unlink()
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (b"x", None))
        # No pinned-content error: file existence is check_registry_consistency's
        # error, not this check's.
        assert not any(cat == "pinned-content" for cat, _ in results.errors)

    def test_traversal_path_is_rejected_as_error(self, tmp_path):
        base = _make_base(
            tmp_path,
            entries=[{"id": "evil", "type": "card-preset",
                      "downloadUrl": _url("../outside/presets/evil.json")}],
            tree_files={"../outside/presets/evil.json": "{}"},
        )
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (b"x", None))
        assert any("escapes the repository root" in msg
                   for _, msg in results.errors)

    def test_offline_git_fallback_uses_cat_file(self, one_entry, monkeypatch):
        base, content = one_entry
        # Pretend the pinned blob lives in local git.
        class FakeCompleted:
            returncode = 0
            stdout = content.encode()
        import subprocess as _sp
        monkeypatch.setattr(
            _sp, "run", lambda *a, **k: FakeCompleted())
        results = Results()
        check_pinned_content(str(base), results, offline=True)
        assert not results.errors
        assert any("1 pinned downloadUrls match" in msg for _, msg in results.passes)

    def test_offline_without_git_skips_visibly(self, one_entry, monkeypatch):
        base, _ = one_entry
        import subprocess as _sp
        monkeypatch.setattr(
            _sp, "run",
            lambda *a, **k: type("R", (), {"returncode": 128, "stdout": b""})())
        results = Results()
        check_pinned_content(str(base), results, offline=True)
        assert not results.errors
        assert any("offline and pinned commit" in msg and "skipped" in msg
                   for _, msg in results.warnings)

    def test_default_offline_detection_routes_to_git(self, one_entry, monkeypatch):
        # When no fetch/ offline is given and the network probe fails,
        # the git fallback path must be taken (not a crash).
        base, content = one_entry
        monkeypatch.setattr(
            "scripts.validate_marketplace_lib.url_safety._network_available",
            lambda: False,
        )
        class FakeCompleted:
            returncode = 0
            stdout = content.encode()
        import subprocess as _sp
        monkeypatch.setattr(_sp, "run", lambda *a, **k: FakeCompleted())
        results = Results()
        check_pinned_content(str(base), results)
        assert not results.errors


class TestStalenessIntegration:
    """check_registry_staleness treats a matching pin as fresh."""

    def _base(self, tmp_path, updated_at):
        base = tmp_path / "mp"
        base.mkdir()
        (base / "registry.json").write_text(
            json.dumps({"items": [], "presets": [], "updatedAt": updated_at}))
        return str(base)

    def _base_with_entry(self, tmp_path, updated_at, ref):
        base = tmp_path / "mp"
        base.mkdir()
        (base / "registry.json").write_text(json.dumps({
            "items": [{
                "id": "sre-overview",
                "downloadUrl": (
                    "https://raw.githubusercontent.com/kubestellar/"
                    f"console-marketplace/{ref}/dashboards/sre-overview/"
                    "dashboard.json"),
            }],
            "presets": [],
            "updatedAt": updated_at}))
        return str(base)

    def test_matching_pin_is_fresh_despite_old_timestamp(self, tmp_path):
        base = self._base(tmp_path, "2020-01-01T00:00:00Z")
        results = Results()
        check_registry_staleness(base, results, pin_matches_tree=True)
        assert not results.warnings
        assert any("nothing to re-pin" in msg for _, msg in results.passes)

    def test_matching_pin_with_branch_entry_names_the_dwell(self, tmp_path):
        # Issue #1528: a matching pin only proves the SHA-pinned entries
        # are current; an entry still tracking `main` is itself something
        # to re-pin, and the pre-fix check reported "nothing to re-pin"
        # while exactly that entry dwelled on the mutable ref. The dwell
        # set must be named, not silently fresh.
        base = self._base_with_entry(tmp_path, "2020-01-01T00:00:00Z", "main")
        results = Results()
        check_registry_staleness(base, results, pin_matches_tree=True)
        assert not results.errors
        assert any(
            "'sre-overview' (@main)" in msg
            and "mutable branch ref" in msg
            for _, msg in results.warnings)
        # The nothing-to-re-pin ok must not co-exist with a live dwell set
        assert not any("nothing to re-pin" in msg for _, msg in results.passes)

    def test_matching_pin_with_sha_entry_stays_fresh(self, tmp_path):
        # The control arm: every entry SHA-pinned and the pin matching the
        # tree keeps the original #1070 behaviour byte-identically.
        base = self._base_with_entry(
            tmp_path, "2020-01-01T00:00:00Z",
            "4759bb924e8ef590184060096ce87d07bedf31cb")
        results = Results()
        check_registry_staleness(base, results, pin_matches_tree=True)
        assert not results.warnings
        assert any("nothing to re-pin" in msg for _, msg in results.passes)

    def test_branch_dwell_counts_items_and_presets(self, tmp_path):
        # get_registry_entries spans both arrays, so a dwelling preset is
        # named the same way as a dwelling item.
        base = tmp_path / "mp"
        base.mkdir()
        (base / "registry.json").write_text(json.dumps({
            "items": [{
                "id": "gpu-reservations",
                "downloadUrl": (
                    "https://raw.githubusercontent.com/kubestellar/"
                    "console-marketplace/main/dashboards/gpu-reservations/"
                    "dashboard.json"),
            }],
            "presets": [{
                "id": "cncf-keda",
                "downloadUrl": (
                    "https://raw.githubusercontent.com/kubestellar/"
                    "console-marketplace/main/presets/cncf-keda.json"),
            }],
            "updatedAt": "2026-12-01T00:00:00Z"}))
        results = Results()
        check_registry_staleness(str(base), results, pin_matches_tree=True)
        warning = next(m for _, m in results.warnings if "mutable branch" in m)
        assert "'gpu-reservations' (@main)" in warning
        assert "'cncf-keda' (@main)" in warning
        assert "2 registry entries are" in warning

    def test_stale_timestamp_still_warns_without_pin_info(self, tmp_path):
        base = self._base(tmp_path, "2020-01-01T00:00:00Z")
        results = Results()
        check_registry_staleness(base, results)
        assert any("days old" in msg for _, msg in results.warnings)

    def test_pin_mismatch_leaves_timestamp_warning_alone(self, tmp_path):
        base = self._base(tmp_path, "2020-01-01T00:00:00Z")
        results = Results()
        check_registry_staleness(base, results, pin_matches_tree=False)
        assert any("days old" in msg for _, msg in results.warnings)

    def test_recent_timestamp_ok_without_pin_info(self, tmp_path):
        base = self._base(tmp_path, "2026-12-01T00:00:00Z")
        results = Results()
        check_registry_staleness(base, results)
        assert not results.warnings




def _resolved_public(monkeypatch):
    """Patch socket.getaddrinfo to a public address so the DNS guard
    passes without network access (mirrors _addrinfo in the SSRF suite)."""
    import socket as _socket
    from unittest import mock as _mock
    infos = [(_socket.AF_INET, _socket.SOCK_STREAM, 0, "",
              ("93.184.216.34", 443))]
    return _mock.patch("socket.getaddrinfo", return_value=infos)


class TestFetchPinnedBytes:
    """The real network path of _fetch_pinned_bytes (SSRF layers + HTTP arms)."""

    def test_unsafe_url_rejected_offline_before_network(self):
        data, reason = _lib._fetch_pinned_bytes("http://127.0.0.1/x")
        assert data is None and "not allowed" in reason

    def test_unresolvable_host_rejected_by_dns_guard(self):
        # The DNS guard fails closed before any HTTP request: patch
        # getaddrinfo to raise, mirroring an unresolvable host.
        import socket as _socket
        from unittest import mock as _mock
        with _mock.patch("socket.getaddrinfo",
                         side_effect=_socket.gaierror("no such host")):
            data, reason = _lib._fetch_pinned_bytes(
                "https://definitely-not-a-real-host.invalid/x.json")
        assert data is None and "did not resolve" in reason

    def test_non_200_status_reported(self):
        from unittest import mock as _mock
        resp = _mock.MagicMock()
        resp.status = 404
        resp.__enter__ = _mock.MagicMock(return_value=resp)
        resp.__exit__ = _mock.MagicMock(return_value=False)
        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   return_value=resp):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data is None and reason == "HTTP 404"

    def test_http_error_exception_reported(self):
        import urllib.error
        from unittest import mock as _mock
        with _resolved_public(None), _mock.patch.object(
                _lib._no_redirect_opener, "open",
                side_effect=urllib.error.HTTPError(
                    "https://releases.example.com/x.json", 503,
                    "Service Unavailable", {}, None)):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data is None and reason == "HTTP 503"

    def test_disallowed_address_exception_reported(self):
        from unittest import mock as _mock
        with _resolved_public(None), _mock.patch.object(
                _lib._no_redirect_opener, "open",
                side_effect=_lib.DisallowedAddressError(
                    "host resolved to disallowed address")):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data is None and "disallowed" in reason

    def test_generic_exception_reported_as_unreachable(self):
        from unittest import mock as _mock
        with _resolved_public(None), _mock.patch.object(
                _lib._no_redirect_opener, "open",
                side_effect=OSError("connection reset")):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data is None and "unreachable" in reason

    def test_successful_read_returns_bytes(self):
        from unittest import mock as _mock
        resp = _mock.MagicMock()
        resp.status = 200
        resp.read = _mock.MagicMock(return_value=b'{"ok": true}')
        resp.__enter__ = _mock.MagicMock(return_value=resp)
        resp.__exit__ = _mock.MagicMock(return_value=False)
        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   return_value=resp):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data == b'{"ok": true}' and reason is None


class TestCheckPinnedContentEdgePaths:

    def test_malformed_registry_json_returns_silently(self, tmp_path):
        base = tmp_path / "mp"
        base.mkdir()
        (base / "registry.json").write_text("{not json")
        results = Results()
        check_pinned_content(str(base), results, fetch=lambda url: (b"x", None))
        # json-syntax is check_json_syntax's error; this check stays quiet.
        assert not any(cat == "pinned-content"
                       for cat, _ in results.errors + results.warnings)


    def test_unparseable_download_url_is_skipped(self, tmp_path):
        # A downloadUrl that matches neither the raw.githubusercontent.com
        # nor the /main/ fallback shape yields no repo path: the entry is
        # skipped, not errored (shape is the shape suite's responsibility).
        base = _make_base(
            tmp_path,
            entries=[{"id": "odd", "type": "card-preset",
                      "downloadUrl": "https://example.com/not-raw.json"}],
            tree_files={},
        )
        results = Results()
        calls = []
        check_pinned_content(str(base), results,
                             fetch=lambda url: calls.append(url) or (b"x", None))
        assert calls == []
        assert not any(cat == "pinned-content"
                       for cat, _ in results.errors + results.warnings)

    def test_git_cat_file_timeout_returns_none(self, monkeypatch):
        import subprocess as _sp
        def _raise(*a, **k):
            raise _sp.TimeoutExpired(cmd="git", timeout=1)
        monkeypatch.setattr(_sp, "run", _raise)
        assert _lib._git_cat_file(".", "0" * 40, "presets/x.json") is None

    def test_git_cat_file_missing_returns_none(self, monkeypatch):
        import subprocess as _sp
        monkeypatch.setattr(
            _sp, "run",
            lambda *a, **k: type("R", (), {"returncode": 128,
                                           "stdout": b""})())
        assert _lib._git_cat_file(".", "0" * 40, "nope") is None

    def test_git_cat_file_success_returns_stdout(self, monkeypatch):
        import subprocess as _sp
        monkeypatch.setattr(
            _sp, "run",
            lambda *a, **k: type("R", (), {"returncode": 0,
                                           "stdout": b"blob"})())
        assert _lib._git_cat_file(".", "0" * 40, "p") == b"blob"

    def test_network_available_true_when_dns_resolves(self, monkeypatch):
        import socket as _socket
        infos = [(_socket.AF_INET, _socket.SOCK_STREAM, 0, "",
                  ("140.82.112.3", 443))]
        monkeypatch.setattr("socket.getaddrinfo", lambda h, p: infos)
        assert _lib._network_available() is True

    def test_network_available_false_on_dns_failure(self, monkeypatch):
        import socket as _socket
        def _raise(host, port):
            raise OSError("dns down")
        monkeypatch.setattr("socket.getaddrinfo", _raise)
        assert _lib._network_available() is False


class TestTransientRetry:
    """_open_with_retry rides out transient 5xx/429/408 answers (issue #1534).

    The 2026-12-27 nightly saw raw.githubusercontent.com answer 503 to every
    URL in one ~40s window while the same URLs answered 200 from every
    other network. A retry with backoff on exactly the retryable codes
    keeps the nightly gate from filing findings for URLs that are fine.
    """

    def test_retryable_code_is_retried_then_succeeds(self):
        import urllib.error
        from unittest import mock as _mock
        resp = _mock.MagicMock()
        resp.status = 200
        calls = []

        def flaky_open(req, timeout=None):
            calls.append(timeout)
            if len(calls) < 3:
                raise urllib.error.HTTPError(
                    "https://releases.example.com/x.json", 503,
                    "Service Unavailable", {}, None)
            return resp

        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   side_effect=flaky_open), \
                _mock.patch.object(_lib.time, "sleep") as sleep:
            out = _lib._open_with_retry(
                _mock.MagicMock(), timeout=15)
        assert out is resp
        assert len(calls) == 3
        assert sleep.call_count == 2

    def test_persistent_retryable_code_still_raises(self):
        import urllib.error
        from unittest import mock as _mock
        boom = urllib.error.HTTPError(
            "https://releases.example.com/x.json", 503,
            "Service Unavailable", {}, None)
        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   side_effect=boom), \
                _mock.patch.object(_lib.time, "sleep"):
            try:
                _lib._open_with_retry(_mock.MagicMock(), timeout=15)
                raise AssertionError("expected HTTPError 503")
            except urllib.error.HTTPError as e:
                assert e.code == 503

    def test_hard_4xx_is_not_retried(self):
        import urllib.error
        from unittest import mock as _mock
        gone = urllib.error.HTTPError(
            "https://releases.example.com/x.json", 404,
            "Not Found", {}, None)
        calls = []

        def open_404(req, timeout=None):
            calls.append(1)
            raise gone

        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   side_effect=open_404), \
                _mock.patch.object(_lib.time, "sleep") as sleep:
            try:
                _lib._open_with_retry(_mock.MagicMock(), timeout=15)
                raise AssertionError("expected HTTPError 404")
            except urllib.error.HTTPError as e:
                assert e.code == 404
        assert len(calls) == 1
        sleep.assert_not_called()

    def test_fetch_pinned_bytes_recovers_after_transient_503(self):
        import urllib.error
        from unittest import mock as _mock
        resp = _mock.MagicMock()
        resp.status = 200
        resp.read = _mock.MagicMock(return_value=b'{"ok": true}')
        resp.__enter__ = _mock.MagicMock(return_value=resp)
        resp.__exit__ = _mock.MagicMock(return_value=False)
        calls = []

        def flaky_open(req, timeout=None):
            calls.append(1)
            if len(calls) < 2:
                raise urllib.error.HTTPError(
                    "https://releases.example.com/x.json", 503,
                    "Service Unavailable", {}, None)
            return resp

        with _resolved_public(None), \
                _mock.patch.object(_lib._no_redirect_opener, "open",
                                   side_effect=flaky_open), \
                _mock.patch.object(_lib.time, "sleep"):
            data, reason = _lib._fetch_pinned_bytes(
                "https://releases.example.com/x.json")
        assert data == b'{"ok": true}' and reason is None

    def test_retryable_status_set_excludes_hard_verdicts(self):
        # 403/404/422 and every SSRF/DNS failure must stay one-shot hard
        # verdicts: retrying cannot fix them and must never mask a real
        # finding (the same boundary the pre-existing tests pin).
        assert _lib.RETRYABLE_STATUS_CODES == frozenset({408, 429, 500, 502, 503, 504})

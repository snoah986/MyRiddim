"""Pairing rules: TTL, attempt cap, hash-only storage, rotating resume secret."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import remote_access as ra  # noqa: E402


class Clock:
    def __init__(self) -> None:
        self.now = 1_000_000.0

    def __call__(self) -> float:
        return self.now


@pytest.fixture()
def clock(monkeypatch):
    clock = Clock()
    monkeypatch.setattr(ra.time, "time", clock)
    return clock


@pytest.fixture()
def store(tmp_path):
    return ra.RemoteAccess(tmp_path / "remote_device.json")


def test_open_issues_a_valid_ten_minute_code(store, clock):
    code = store.open()
    assert len(code) == 6 and code.isdigit()
    assert store.code_valid()
    assert store.code_remaining() == ra.PAIR_CODE_TTL
    clock.now += ra.PAIR_CODE_TTL + 1
    assert not store.code_valid()
    assert store.pair(code) is None, "an expired code must not pair"


def test_open_always_rotates_the_code(store, clock):
    first = store.open()
    second = store.open()
    assert first != second
    assert store.pair(first) is None
    assert store.pair(second)


def test_fifth_wrong_attempt_burns_the_code(store, clock):
    code = store.open()
    for _ in range(ra.MAX_CODE_ATTEMPTS - 1):
        assert store.pair("000000" if code != "000000" else "111111") is None
        assert store.code_valid(), "the code must survive the first four guesses"
    assert store.pair("000000" if code != "000000" else "111111") is None
    assert not store.code_valid(), "the fifth wrong guess burns the code"
    assert store.pair(code) is None, "a burned code cannot be used"


def test_right_code_works_and_is_single_use(store):
    code = store.open()
    token = store.pair(code)
    assert token and store.authorized(token)
    assert store.pair(code) is None
    assert not store.code_valid()


def test_file_stores_hashes_only(store, clock, tmp_path):
    code = store.open()
    secret = store.secret
    with_code = json.loads(Path(store._path).read_text(encoding="utf-8"))
    assert with_code["code_hash"] and len(with_code["code_hash"]) == 64
    token = store.pair(code)
    raw = Path(store._path).read_text(encoding="utf-8")
    data = json.loads(raw)
    assert code not in raw
    assert secret not in raw
    assert token not in raw
    assert len(next(iter(data["tokens"]))) == 64
    assert "secret" not in data and "device_secret" not in data


def test_resume_survives_restart_in_the_same_window(store, clock, tmp_path):
    store.pair(store.open())
    secret = store.secret
    device_id = store.device_id
    reopened = ra.RemoteAccess(Path(store._path))
    assert reopened.enabled
    assert reopened.secret == secret
    token = reopened.resume(device_id, secret)
    assert token and reopened.authorized(token)


def test_resume_secret_rotates_every_24_hours(store, clock):
    device_id, secret = store.device_id, store.secret
    store.enabled = True
    clock.now += ra.RESUME_SECRET_TTL + 5
    rotated = store.secret
    assert rotated != secret, "the resume secret must rotate"
    assert store.resume(device_id, secret), "the previous window still works"
    clock.now += ra.RESUME_SECRET_TTL
    assert store.resume(device_id, secret) is None, "two windows back is expired"


def test_wrong_secret_and_device_id_are_refused(store):
    store.open()
    assert store.resume(store.device_id, "nope") is None
    assert store.resume("other-device", store.secret) is None


def test_lock_rotates_identity_and_drops_tokens(store):
    code = store.open()
    token = store.pair(code)
    old_id, old_secret = store.device_id, store.secret
    store.lock()
    assert not store.authorized(token)
    assert store.device_id != old_id
    assert store.resume(old_id, old_secret) is None
    assert not store.enabled


def test_pause_keeps_paired_phones(store):
    code = store.open()
    token = store.pair(code)
    store.pause()
    assert not store.enabled
    assert store.status()["code"] is None
    store.open()
    assert store.authorized(token), "a pause must not unpair a phone"


def test_registry_status_hides_the_code(store):
    store.open()
    assert "code" not in store.registry_status()
    assert store.status()["code"]

"""Part A3: guest routes need the token minted at join.

The phone page now sends it, so a forged or missing token must be refused.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import backend.app as app_module  # noqa: E402
from backend.party import PARTY_STORE  # noqa: E402


@pytest.fixture()
def client():
    app_module.app.config.update(TESTING=True)
    with app_module.app.test_client() as test_client:
        yield test_client
    PARTY_STORE._rooms.clear()


def _room_with_guest(client):
    created = client.post("/api/party/create", json={"host_name": "Host"})
    assert created.status_code == 201, created.data
    room = created.get_json()
    joined = client.post("/api/party/join", json={"code": room["code"], "name": "Guest"})
    assert joined.status_code == 201, joined.data
    guest = joined.get_json()
    assert guest.get("guest_token"), "join must return a guest token"
    return room["code"], guest["guest_id"], guest["guest_token"]


TRACK = {"videoId": "dQw4w9WgXcQ", "title": "Song", "artist": "Artist", "duration": "3:00"}


def _guest_calls(code, guest_id, token):
    body = {"code": code, "guest_id": guest_id}
    if token is not None:
        body["guest_token"] = token
    return [
        ("post", "/api/party/request", {**body, "track": TRACK}),
        ("post", "/api/party/vote", {**body, "video_id": TRACK["videoId"]}),
        ("post", "/api/party/skip", body),
        ("get", f"/api/party/queue?code={code}&guest_id={guest_id}"
                + (f"&guest_token={token}" if token is not None else ""), None),
    ]


@pytest.mark.parametrize("token_kind", ["missing", "forged"])
def test_guest_routes_reject_bad_tokens(client, token_kind):
    code, guest_id, real_token = _room_with_guest(client)
    token = None if token_kind == "missing" else "not-the-real-token"
    for method, path, body in _guest_calls(code, guest_id, token):
        response = getattr(client, method)(path, json=body) if body is not None else client.get(path)
        assert response.status_code == 403, (path, response.status_code, response.data)


def test_guest_routes_accept_the_real_token(client):
    code, guest_id, real_token = _room_with_guest(client)
    allowed = 0
    for method, path, body in _guest_calls(code, guest_id, real_token):
        response = getattr(client, method)(path, json=body) if body is not None else client.get(path)
        # A business rule may still refuse (for example skip with nothing
        # playing), but the token itself must never be the reason.
        assert b"token" not in response.data.lower(), (path, response.data)
        allowed += 1
    assert allowed == 4


def test_phone_page_and_web_copy_are_identical():
    phone = (ROOT / "backend" / "static" / "mobile.html").read_bytes()
    public = (ROOT / "web" / "public" / "index.html").read_bytes()
    assert phone == public, "the phone page and web/public/index.html must stay byte-identical"


def test_phone_page_sends_the_guest_token():
    page = (ROOT / "backend" / "static" / "mobile.html").read_text(encoding="utf-8")
    assert "guest_token" in page
    assert page.count("guest_token") >= 5

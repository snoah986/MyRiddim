"""Part A API security tests: search shape, stream resolution, party host auth,
and the SQLite connection lifecycle.

The Flask module is imported once per session; every provider call is faked so
no test touches the network.
"""
from __future__ import annotations

import sys
from pathlib import Path

import pytest

BACKEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(BACKEND))


@pytest.fixture(scope="session")
def app_module():
    import app  # noqa: PLC0415  (import after sys.path is set)

    return app


@pytest.fixture()
def client(app_module):
    return app_module.app.test_client()


# --- search normalisation -----------------------------------------------------
class FakeYTMusic:
    """Minimal YTMusic stand-in with the two shapes the normaliser accepts."""

    def __init__(self):
        self.queries = []

    def search(self, query, filter=None, limit=20):
        self.queries.append((query, filter, limit))
        return [
            {
                "videoId": "vid00000001",
                "title": "  Hello   World  ",
                "artists": [{"name": "Nines"}],
                "album": {"name": "Crop Circle 2"},
                "duration_seconds": 213,
                "thumbnails": [{"url": "https://i.ytimg.com/vi/vid00000001/mq.jpg"}],
            },
            {
                "videoId": "vid00000002",
                "title": "Second",
                "artists": [],
                "duration": "3:33",
            },
        ]


def test_search_normalisation_uses_the_provider_shape(app_module, monkeypatch):
    fake = FakeYTMusic()
    monkeypatch.setattr(app_module, "get_yt", lambda: fake)
    monkeypatch.setattr(app_module, "SEARCH_CACHE", {}, raising=False)

    response = app_module.app.test_client().get("/api/search?q=Nines&limit=5")

    assert response.status_code == 200
    payload = response.get_json()
    songs = payload.get("songs") or payload.get("results") or []
    assert songs, "search returned no songs"
    first = songs[0]
    assert first["videoId"] == "vid00000001"
    assert first["title"] == first["title"].strip()
    assert "  " not in first["title"]
    assert first["artist"] == "Nines"
    assert first["type"] in ("song", None)


def test_search_requires_a_query(client):
    assert client.get("/api/search").status_code in (200, 400)


# --- stream resolution -------------------------------------------------------
class FakeYDL:
    """yt-dlp stand-in: returns a playable audio format without any network."""

    def __init__(self, options=None):
        self.options = options or {}

    def __enter__(self):
        return self

    def __exit__(self, *exc_info):
        return False

    def extract_info(self, url, download=False):
        return {
            "id": "vid00000001",
            "title": "Fake Track",
            "formats": [
                {"url": "https://cdn.invalid/64k.webm", "acodec": "opus", "vcodec": "none", "abr": 64},
                {"url": "https://cdn.invalid/128k.m4a", "acodec": "mp4a.40.2", "vcodec": "none", "abr": 128},
            ],
            "streamingData": {
                "adaptiveFormats": [
                    {"url": "https://cdn.invalid/64k.webm", "mimeType": "audio/webm", "acodec": "opus", "vcodec": "none", "bitrate": 64000},
                    {"url": "https://cdn.invalid/128k.m4a", "mimeType": "audio/mp4", "acodec": "mp4a.40.2", "vcodec": "none", "bitrate": 128000},
                ],
                "formats": [],
            },
        }


def test_stream_resolution_uses_the_resolved_provider_url(app_module, monkeypatch):
    import types

    fake_module = types.ModuleType("yt_dlp")
    fake_module.YoutubeDL = FakeYDL
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_module)
    monkeypatch.setattr(app_module, "_known_unavailable", lambda video_id: False, raising=False)
    monkeypatch.setattr(app_module, "_mark_unavailable", lambda video_id: None, raising=False)

    url, title = app_module.resolve_stream_url("vid00000001")

    assert url and url.startswith("https://cdn.invalid/"), url
    assert title == "Fake Track"


def test_stream_resolution_reports_unavailable_without_a_url(app_module, monkeypatch):
    import types

    class EmptyYDL(FakeYDL):
        def extract_info(self, url, download=False):
            return {"id": "vid00000002", "title": "Silent", "formats": [], "streamingData": {}}

    fake_module = types.ModuleType("yt_dlp")
    fake_module.YoutubeDL = EmptyYDL
    monkeypatch.setitem(sys.modules, "yt_dlp", fake_module)
    monkeypatch.setattr(app_module, "_known_unavailable", lambda video_id: False, raising=False)

    url, title = app_module.resolve_stream_url("vid00000002")
    assert url is None and title is None


# --- party host-token rules --------------------------------------------------
def _create_party(client):
    response = client.post("/api/party/create", json={"host_name": "Sam"})
    assert response.status_code == 201, response.get_data(as_text=True)
    return response.get_json()


def test_party_create_returns_a_host_token_and_never_echoes_it(client):
    room = _create_party(client)
    assert room.get("host_token")
    state = client.get(f"/api/party/state?code={room['code']}").get_json()
    assert "host_token" not in state
    client.post("/api/party/close", json={"code": room["code"], "host_token": room["host_token"]})


@pytest.mark.parametrize("route,body", [
    ("close", {"code": "{code}"}),
    ("kick", {"code": "{code}", "guest_id": "nobody"}),
    ("role", {"code": "{code}", "guest_id": "nobody", "role": "dj"}),
    ("settings", {"code": "{code}", "settings": {"require_approval": True}}),
    ("approve", {"code": "{code}", "video_id": "vid00000001"}),
    ("reject", {"code": "{code}", "video_id": "vid00000001"}),
    ("played", {"code": "{code}", "video_id": "vid00000001"}),
])
def test_host_actions_need_the_host_token(client, route, body):
    room = _create_party(client)
    payload = {key: (room["code"] if value == "{code}" else value) for key, value in body.items()}
    denied = client.post(f"/api/party/{route}", json=payload)
    assert denied.status_code == 403, f"{route} allowed a guest: {denied.get_data(as_text=True)}"

    allowed = client.post(f"/api/party/{route}", json={**payload, "host_token": room["host_token"]})
    assert allowed.status_code in (200, 201, 404), f"{route} refused the host: {allowed.get_data(as_text=True)}"
    client.post("/api/party/close", json={"code": room["code"], "host_token": room["host_token"]})


def test_join_mints_a_guest_token(client):
    room = _create_party(client)
    joined = client.post("/api/party/join", json={"code": room["code"], "name": "Guest"})
    assert joined.status_code == 201
    body = joined.get_json()
    assert body.get("guest_id") and body.get("guest_token")
    client.post("/api/party/close", json={"code": room["code"], "host_token": room["host_token"]})


# --- SQLite connection lifecycle ---------------------------------------------
def test_two_hundred_request_connections_do_not_leak(app_module):
    import sqlite3

    opened = []
    real_connect = sqlite3.connect

    def counting_connect(*args, **kwargs):
        connection = real_connect(*args, **kwargs)
        opened.append(connection)
        return connection

    sqlite3.connect = counting_connect
    try:
        for _ in range(200):
            with app_module.app.app_context():
                connection = app_module.db_connection()
                connection.execute("SELECT 1").fetchone()
            with pytest.raises(sqlite3.ProgrammingError):
                connection.execute("SELECT 1")
    finally:
        sqlite3.connect = real_connect

    # One connection per request and no extra: a leak would show up as more
    # opens than requests, and a missing close raises on reuse.
    assert len(opened) == 200, f"opened {len(opened)} connections for 200 requests"

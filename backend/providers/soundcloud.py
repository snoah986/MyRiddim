"""SoundCloud source adapter.

The public web API needs a client id. SoundCloud prints one inside its own
player scripts, so this adapter reads it from there at runtime and keeps it for
a few hours. No key has to be configured, and nothing about a YouTube-only
install changes until the SoundCloud source is used.

Playback rules mirror the phone page:
  * a plain progressive file plays as the full song,
  * a policy "SNIP" track is a 30 second preview,
  * plain HLS parts are joined into one file (the full song),
  * encrypted HLS needs a licence, so it is reported as not available.
"""
from __future__ import annotations

import os
import re
import threading
import time
from typing import Any

import requests

from .base import MusicProvider

SOUNDCLOUD_HOME = "https://soundcloud.com/"
SOUNDCLOUD_API = "https://api-v2.soundcloud.com"
BROWSER_UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
CLIENT_TTL_SECONDS = 6 * 60 * 60
MAX_AUDIO_BYTES = 40 * 1024 * 1024

_CLIENT: dict[str, Any] = {"id": None, "at": 0.0}
_CLIENT_LOCK = threading.Lock()


def resolve_client_id(force: bool = False) -> str | None:
    """Read the public client id from SoundCloud's own player scripts."""
    with _CLIENT_LOCK:
        if not force and _CLIENT["id"] and time.time() - _CLIENT["at"] < CLIENT_TTL_SECONDS:
            return _CLIENT["id"]
        headers = {"User-Agent": BROWSER_UA, "Accept-Language": "en-US,en;q=0.9"}
        try:
            page = requests.get(SOUNDCLOUD_HOME, headers=headers, timeout=12)
            page.raise_for_status()
            html = page.text
        except Exception:
            return None
        found = re.search(r'client_id["\']?\s*[:=]\s*["\']([0-9a-zA-Z]{32})', html)
        client_id = found.group(1) if found else None
        if not client_id:
            scripts = re.findall(r'src="(https://[^"]+\.js)"', html)[:25]
            for script in scripts:
                try:
                    asset = requests.get(script, headers=headers, timeout=12)
                    if not asset.ok:
                        continue
                    match = re.search(r'client_id\s*[:=]\s*["\']([0-9a-zA-Z]{32})', asset.text)
                except Exception:
                    continue
                if match:
                    client_id = match.group(1)
                    break
        if not client_id:
            return None
        _CLIENT["id"] = client_id
        _CLIENT["at"] = time.time()
        return client_id


class SoundCloudProvider(MusicProvider):
    name = "soundcloud"
    base_url = SOUNDCLOUD_API

    def __init__(self, client_id: str | None = None, oauth_token: str | None = None, timeout: float = 15):
        self.client_id = client_id or os.getenv("SOUNDCLOUD_CLIENT_ID")
        self.oauth_token = oauth_token or os.getenv("SOUNDCLOUD_OAUTH_TOKEN")
        self.timeout = timeout
        self.session = requests.Session()

    @property
    def enabled(self) -> bool:
        if not self.client_id:
            self.client_id = resolve_client_id()
        return bool(self.client_id)

    def _request(self, path: str, **params: Any) -> Any:
        if not self.enabled:
            return []
        params = {key: value for key, value in params.items() if value is not None}
        params["client_id"] = self.client_id
        headers = {"User-Agent": BROWSER_UA,
                   "Authorization": f"OAuth {self.oauth_token}"} if self.oauth_token else {"User-Agent": BROWSER_UA}
        response = self.session.get(f"{self.base_url}{path}", params=params, headers=headers, timeout=self.timeout)
        response.raise_for_status()
        return response.json()

    @staticmethod
    def stream_kind(raw: dict[str, Any]) -> str:
        """full, preview or none: what a plain audio player can actually play."""
        if not isinstance(raw, dict) or raw.get("streamable") is False:
            return "none"
        formats = ((raw.get("media") or {}).get("transcodings")) or []

        def plain(protocol: str):
            for item in formats:
                shape = item.get("format") or {}
                if shape.get("protocol") == protocol and "encrypted" not in str(shape.get("mime_type") or ""):
                    return item
            return None

        if str(raw.get("policy")) == "SNIP":
            return "preview" if plain("progressive") else "none"
        if plain("progressive"):
            return "full"
        if plain("hls"):
            return "full"
        return "none"

    @staticmethod
    def normalize(raw: dict[str, Any]) -> dict[str, Any]:
        user = raw.get("user") or {}
        duration = raw.get("duration")
        try:
            duration_sec = max(0, int(round(float(duration or 0) / 1000)))
        except (TypeError, ValueError):
            duration_sec = 0
        artwork = raw.get("artwork_url") or user.get("avatar_url") or ""
        return {
            "source": "soundcloud",
            "source_id": str(raw.get("id") or ""),
            "title": str(raw.get("title") or "Unknown title"),
            "artist": str(user.get("username") or (raw.get("publisher_metadata") or {}).get("artist")
                          or "Unknown artist"),
            "duration_sec": duration_sec,
            "isrc": (raw.get("publisher_metadata") or {}).get("isrc") or raw.get("isrc"),
            "thumbnail": str(artwork).replace("-large", "-t500x500"),
            "permalink_url": raw.get("permalink_url"),
            "stream": SoundCloudProvider.stream_kind(raw),
            "raw": raw,
        }

    def search(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        data = self._request("/search/tracks", q=query, limit=min(max(int(limit), 1), 200))
        return [self.normalize(item) for item in (data.get("collection", []) if isinstance(data, dict) else [])]

    def search_songs(self, query: str, limit: int = 20) -> list[dict[str, Any]]:
        """Search in the shape the app's song rows already use."""
        songs = []
        for track in self.search(query, limit):
            if not track["source_id"]:
                continue
            songs.append({
                "id": track["source_id"],
                "videoId": track["source_id"],
                "type": "song",
                "source": "soundcloud",
                "stream": track["stream"],
                "title": track["title"],
                "artist": track["artist"],
                "duration": track["duration_sec"],
                "thumbnail": track["thumbnail"],
                "permalink": track["permalink_url"] or "",
            })
        return songs

    def _transcoding_url(self, raw: dict[str, Any], protocol: str) -> str | None:
        formats = ((raw.get("media") or {}).get("transcodings")) or []
        for item in formats:
            shape = item.get("format") or {}
            if shape.get("protocol") != protocol or "encrypted" in str(shape.get("mime_type") or ""):
                continue
            url = item.get("url")
            if not url:
                continue
            response = self.session.get(url, params={"client_id": self.client_id},
                                        headers={"User-Agent": BROWSER_UA}, timeout=self.timeout)
            if not response.ok:
                continue
            try:
                resolved = response.json().get("url")
            except ValueError:
                continue
            if resolved:
                return resolved
        return None

    def fetch_audio(self, track_id: str) -> tuple[bytes, str]:
        """Return (bytes, mime). Raises RuntimeError when nothing can be played."""
        raw = self._request(f"/tracks/{track_id}")
        if not isinstance(raw, dict):
            raise RuntimeError("SoundCloud unavailable")
        kind = self.stream_kind(raw)
        if kind == "none":
            raise RuntimeError("not available")
        file_url = self._transcoding_url(raw, "progressive")
        if file_url:
            response = self.session.get(file_url, headers={"User-Agent": BROWSER_UA}, timeout=self.timeout)
            if response.ok and response.content:
                return response.content, "audio/mpeg"
        playlist = self._transcoding_url(raw, "hls")
        if not playlist:
            raise RuntimeError("not available")
        return self._join_hls(playlist), "audio/mp4"

    def _join_hls(self, playlist_url: str) -> bytes:
        headers = {"User-Agent": BROWSER_UA}
        listing = self.session.get(playlist_url, headers=headers, timeout=self.timeout)
        listing.raise_for_status()
        text = listing.text
        init = re.search(r'#EXT-X-MAP:URI="([^"]+)"', text)
        parts = [line.strip() for line in text.splitlines() if line.strip() and not line.startswith("#")]
        if not parts or len(parts) > 260:
            raise RuntimeError("SoundCloud stream is too long")
        urls = ([init.group(1)] if init else []) + parts
        from urllib.parse import urljoin
        blob = bytearray()
        for index in range(0, len(urls), 6):
            batch = urls[index:index + 6]
            for part in batch:
                response = self.session.get(urljoin(playlist_url, part), headers=headers, timeout=self.timeout)
                if not response.ok:
                    raise RuntimeError(f"SoundCloud part failed ({response.status_code})")
                blob.extend(response.content)
                if len(blob) > MAX_AUDIO_BYTES:
                    raise RuntimeError("SoundCloud stream is too big")
        if not blob:
            raise RuntimeError("not available")
        return bytes(blob)

    def get_stream_url(self, track_id: str) -> str | None:
        return self._transcoding_url(self._request(f"/tracks/{track_id}"), "progressive")

    def get_user_saved(self) -> list[dict[str, Any]]:
        """Return liked tracks, reposts, and tracks from the user's playlists."""
        if not self.oauth_token:
            return []
        saved: list[dict[str, Any]] = []
        for path in ("/users/me/track_likes/tracks", "/users/me/reposts/tracks"):
            data = self._request(path, limit=200)
            collection = data.get("collection", []) if isinstance(data, dict) else []
            for item in collection:
                raw = item.get("track") if isinstance(item, dict) and item.get("track") else item
                if isinstance(raw, dict):
                    saved.append(self.normalize(raw))
        playlists = self._request("/users/me/playlists", limit=200)
        for playlist in (playlists.get("collection", []) if isinstance(playlists, dict) else []):
            playlist_id = playlist.get("id")
            if not playlist_id:
                continue
            data = self._request(f"/playlists/{playlist_id}/tracks", limit=200)
            for item in (data.get("collection", []) if isinstance(data, dict) else []):
                raw = item.get("track") if isinstance(item, dict) and item.get("track") else item
                if isinstance(raw, dict):
                    saved.append(self.normalize(raw))
        unique: dict[str, dict[str, Any]] = {}
        for item in saved:
            if item["source_id"]:
                unique[item["source_id"]] = item
        return list(unique.values())

"""Shape a captured Google/YouTube cookie jar into ytmusicapi browser headers.

chrome_login reads the session straight out of the browser it launched, so
this module only holds the cookie names worth keeping and the header set that
makes those cookies usable by ytmusicapi. Nothing here reads another program's
cookie store, and nothing is written to disk.
"""

from __future__ import annotations

import os

COOKIE_NAMES = frozenset({
    "SAPISID", "APISID", "SID", "HSID", "SSID", "SIDCC", "NID", "PREF", "SOCS", "YSC",
    "LOGIN_INFO", "VISITOR_INFO1_LIVE", "VISITOR_PRIVACY_METADATA",
    "__Secure-1PAPISID", "__Secure-3PAPISID",
    "__Secure-1PSID", "__Secure-3PSID",
    "__Secure-1PSIDTS", "__Secure-3PSIDTS",
    "__Secure-1PSIDCC", "__Secure-3PSIDCC",
})

# YouTube signs requests with SAPISID / __Secure-3PAPISID; without one of these
# the cookies belong to a signed-out visitor and cannot serve library data.
SESSION_COOKIE_NAMES = ("SAPISID", "__Secure-3PAPISID", "__Secure-1PAPISID")

UA_WINDOWS = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
              "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
UA_MAC = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
          "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
UA_LINUX = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
            "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")


def _user_agent():
    if os.name == "nt":
        return UA_WINDOWS
    if os.uname().sysname == "Darwin":  # pragma: no cover - platform dependent
        return UA_MAC
    return UA_LINUX


def build_headers(cookies):
    """Shape a cookie jar into the browser.json header set ytmusicapi expects."""
    cookie_header = "; ".join(f"{name}={cookies[name]}" for name in sorted(cookies))
    return {
        "Accept": "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/json",
        "User-Agent": _user_agent(),
        "X-Goog-Api-Format-Version": "2",
        "Cookie": cookie_header,
        "Origin": "https://music.youtube.com",
        "X-Origin": "https://music.youtube.com",
    }

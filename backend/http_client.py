"""Shared thread-safe HTTP client with connection pooling and transient retry."""

from __future__ import annotations

import threading
from typing import Any

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

DEFAULT_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/120.0.0.0 Safari/537.36"
)

DEFAULT_HEADERS: dict[str, str] = {
    "User-Agent": DEFAULT_USER_AGENT,
}

NETEASE_HEADERS: dict[str, str] = {
    **DEFAULT_HEADERS,
    "Referer": "https://music.163.com/",
}

RETRY_STATUS_CODES: tuple[int, ...] = (502, 503, 504)

_ORIG_GET = requests.get
_ORIG_POST = requests.post
_ORIG_HEAD = requests.head

_THREAD_LOCAL = threading.local()


def create_session(
    *,
    pool_connections: int = 16,
    pool_maxsize: int = 32,
    max_retries: int = 2,
    backoff_factor: float = 0.3,
) -> requests.Session:
    """Create a requests.Session configured with HTTPAdapter pooling and 502/503/504 retries."""
    session = requests.Session()
    retry = Retry(
        total=max_retries,
        connect=max_retries,
        read=max_retries,
        status=max_retries,
        backoff_factor=backoff_factor,
        status_forcelist=RETRY_STATUS_CODES,
        allowed_methods=frozenset({"HEAD", "GET", "OPTIONS"}),
        raise_on_status=False,
    )
    adapter = HTTPAdapter(
        pool_connections=pool_connections,
        pool_maxsize=pool_maxsize,
        max_retries=retry,
    )
    session.mount("http://", adapter)
    session.mount("https://", adapter)
    session.headers.update(DEFAULT_HEADERS)
    return session


def get_session() -> requests.Session:
    """Return a thread-local pooled requests.Session."""
    session = getattr(_THREAD_LOCAL, "session", None)
    if session is None:
        session = create_session()
        _THREAD_LOCAL.session = session
    return session


def get(url: str, **kwargs: Any) -> requests.Response:
    if requests.get is not _ORIG_GET:
        return requests.get(url, **kwargs)
    return get_session().get(url, **kwargs)


def post(url: str, **kwargs: Any) -> requests.Response:
    if requests.post is not _ORIG_POST:
        return requests.post(url, **kwargs)
    return get_session().post(url, **kwargs)


def head(url: str, **kwargs: Any) -> requests.Response:
    if requests.head is not _ORIG_HEAD:
        return requests.head(url, **kwargs)
    return get_session().head(url, **kwargs)

from __future__ import annotations

import hmac
import secrets
from ipaddress import ip_address

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.trustedhost import TrustedHostMiddleware
from fastapi.responses import JSONResponse, RedirectResponse

from backend.settings import settings

SESSION_COOKIE = "mrv_lan_session"


def configure_access(app: FastAPI) -> None:
    allowed_origins = settings.allowed_origins
    lan_host = settings.lan_host
    bootstrap_token = secrets.token_urlsafe(32) if lan_host else ""
    session_token = secrets.token_urlsafe(32) if lan_host else ""
    app.state.lan_url = f"http://{lan_host}:{settings.web_port}/?token={bootstrap_token}" if lan_host else ""

    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(allowed_origins),
        allow_credentials=True,
        allow_methods=["GET", "HEAD", "POST", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type", "Range"],
    )

    @app.middleware("http")
    async def check_access(request: Request, call_next):
        origin = request.headers.get("origin")
        same_origin = str(request.base_url).rstrip("/")
        if origin and origin != same_origin and origin not in allowed_origins:
            return JSONResponse({"detail": "来源不受信任"}, status_code=403)
        if not lan_host:
            try:
                is_local = request.client is not None and ip_address(request.client.host).is_loopback
            except ValueError:
                is_local = False
            if not is_local:
                return JSONResponse({"detail": "局域网访问尚未开启"}, status_code=403)
            return await call_next(request)
        if request.method == "OPTIONS":
            return await call_next(request)

        def matches(candidate: str, expected: str) -> bool:
            return hmac.compare_digest(candidate.encode(), expected.encode())

        if request.method == "GET" and request.url.path == "/":
            candidate = request.query_params.get("token", "")
            if matches(candidate, bootstrap_token):
                response = RedirectResponse("/", status_code=303, headers={
                    "Cache-Control": "no-store",
                    "Referrer-Policy": "no-referrer",
                })
                response.set_cookie(
                    SESSION_COOKIE, session_token, httponly=True, samesite="strict",
                    secure=request.url.scheme == "https",
                )
                return response

        scheme, _, supplied = request.headers.get("authorization", "").partition(" ")
        bearer = supplied if scheme.lower() == "bearer" else ""
        if not (matches(bearer, bootstrap_token) or matches(request.cookies.get(SESSION_COOKIE, ""), session_token)):
            return JSONResponse({"detail": "请使用服务器启动时显示的局域网链接"}, status_code=401)

        return await call_next(request)

    app.add_middleware(
        TrustedHostMiddleware,
        allowed_hosts=["localhost", "127.0.0.1", *([lan_host] if lan_host else [])],
    )

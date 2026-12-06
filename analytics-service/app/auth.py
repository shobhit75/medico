from __future__ import annotations

import os
from functools import lru_cache
from typing import Any

import jwt
import psycopg
from fastapi import HTTPException, Request
from psycopg.rows import dict_row

from app.database import connect_database


ANALYTICS_ROLES = {"admin", "operations_analyst", "billing_officer", "doctor", "nurse"}


@lru_cache(maxsize=1)
def _jwks_client(secret_key: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(
        "https://api.clerk.com/v1/jwks",
        headers={
            "Authorization": f"Bearer {secret_key}",
            "User-Agent": "medicore-analytics-auth",
        },
        lifespan=3600,
        timeout=10,
    )


def _verify_token(token: str) -> dict[str, Any]:
    secret = os.getenv("CLERK_SECRET_KEY", "")
    if not secret:
        raise HTTPException(status_code=503, detail="Authentication is not configured")
    try:
        signing_key = _jwks_client(secret).get_signing_key_from_jwt(token).key
        return jwt.decode(token, signing_key, algorithms=["RS256"], leeway=5)
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired session")


def resolve_member(request: Request, database_url: str | None = None) -> dict[str, Any]:
    auth_header = request.headers.get("authorization", "")
    token = auth_header[7:] if auth_header.lower().startswith("bearer ") else request.cookies.get("__session", "")
    if not token:
        raise HTTPException(status_code=401, detail="Sign-in required")
    claims = _verify_token(token)
    subject = claims.get("sub")
    if not subject:
        raise HTTPException(status_code=401, detail="Invalid session subject")

    url = database_url or os.getenv("DATABASE_URL", "")
    has_discrete_settings = all(os.getenv(key) for key in ("PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD"))
    if not url and not has_discrete_settings:
        raise HTTPException(status_code=503, detail="Analytics database is not configured")
    try:
        with connect_database(url, row_factory=dict_row) as connection:
            rows = connection.execute(
                "SELECT * FROM analytics_resolve_member(%s)",
                (subject,),
            ).fetchall()
    except psycopg.Error:
        raise HTTPException(status_code=503, detail="Analytics identity lookup unavailable")

    if not rows or not rows[0]["active"]:
        raise HTTPException(status_code=403, detail="Active MediCore account required")
    roles = set(rows[0]["roles"])
    if not roles.intersection(ANALYTICS_ROLES):
        raise HTTPException(status_code=403, detail="Analytics role required")
    return {"id": rows[0]["user_id"], "subject": subject, "roles": sorted(roles)}

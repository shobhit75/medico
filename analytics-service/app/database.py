"""PostgreSQL connection helper for URL-based and platform-injected settings."""
from __future__ import annotations

import os

import psycopg


def connect_database(database_url: str | None = None, *, row_factory=None):
    """Open PostgreSQL without requiring credentials to be embedded in a URL."""
    url = (database_url or os.getenv("DATABASE_URL", "")).strip()
    timeout = int(os.getenv("PG_CONNECT_TIMEOUT", "5"))
    if url:
        return psycopg.connect(
            url,
            row_factory=row_factory,
            connect_timeout=timeout,
        )

    host = os.getenv("PGHOST", "").strip()
    database = os.getenv("PGDATABASE", "").strip()
    user = os.getenv("PGUSER", "").strip()
    password = os.getenv("PGPASSWORD", "")
    if not all((host, database, user, password)):
        raise RuntimeError(
            "Set DATABASE_URL or PGHOST, PGDATABASE, PGUSER and PGPASSWORD"
        )

    port = int(os.getenv("PGPORT", "5432"))
    sslmode = os.getenv("PGSSLMODE", "").strip() or None
    return psycopg.connect(
        host=host,
        port=port,
        dbname=database,
        user=user,
        password=password,
        sslmode=sslmode,
        row_factory=row_factory,
        connect_timeout=timeout,
    )

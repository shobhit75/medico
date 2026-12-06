"""Checksum-verified PostgreSQL SQL migration runner."""
from __future__ import annotations

import hashlib
import os
from pathlib import Path

import psycopg

MIGRATIONS = Path(__file__).with_name("migrations")


def apply_migrations(database_url: str | None = None) -> list[str]:
    url = database_url or os.getenv("DATABASE_URL")
    if not url:
        raise RuntimeError("DATABASE_URL is required")

    applied: list[str] = []
    with psycopg.connect(url) as conn:
        conn.execute(
            """
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version TEXT PRIMARY KEY,
                checksum CHAR(64) NOT NULL,
                applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
            )
            """
        )

        for path in sorted(MIGRATIONS.glob("[0-9][0-9][0-9]_*.sql")):
            sql = path.read_text(encoding="utf-8")
            checksum = hashlib.sha256(sql.encode("utf-8")).hexdigest()
            old = conn.execute(
                "SELECT checksum FROM schema_migrations WHERE version = %s",
                (path.name,),
            ).fetchone()

            if old:
                if old[0].strip() != checksum:
                    raise RuntimeError(
                        f"Applied migration {path.name} changed; add a new migration"
                    )
                continue

            with conn.transaction():
                conn.execute(sql, prepare=False)
                conn.execute(
                    "INSERT INTO schema_migrations(version, checksum) VALUES (%s, %s)",
                    (path.name, checksum),
                )
            applied.append(path.name)

    return applied


if __name__ == "__main__":
    done = apply_migrations()
    print(
        "PostgreSQL migrations up to date"
        if not done
        else "Applied: " + ", ".join(done)
    )

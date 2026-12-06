from app import database


def test_connect_database_uses_platform_injected_postgres_fields(monkeypatch):
    for key in ("DATABASE_URL",):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("PGHOST", "postgres.internal")
    monkeypatch.setenv("PGPORT", "5432")
    monkeypatch.setenv("PGDATABASE", "medicore_staging")
    monkeypatch.setenv("PGUSER", "medicore_analytics")
    monkeypatch.setenv("PGPASSWORD", "synthetic-password")
    monkeypatch.setenv("PGSSLMODE", "require")
    monkeypatch.setenv("PG_CONNECT_TIMEOUT", "7")

    captured = {}

    def fake_connect(*args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        return "connection"

    monkeypatch.setattr(database.psycopg, "connect", fake_connect)
    marker = object()
    assert database.connect_database(row_factory=marker) == "connection"
    assert captured["args"] == ()
    assert captured["kwargs"] == {
        "host": "postgres.internal",
        "port": 5432,
        "dbname": "medicore_staging",
        "user": "medicore_analytics",
        "password": "synthetic-password",
        "sslmode": "require",
        "row_factory": marker,
        "connect_timeout": 7,
    }


def test_database_url_takes_precedence_over_discrete_settings(monkeypatch):
    monkeypatch.setenv("DATABASE_URL", "postgresql://example.invalid/medicore")
    monkeypatch.setenv("PGHOST", "ignored.internal")
    monkeypatch.setenv("PG_CONNECT_TIMEOUT", "9")

    captured = {}

    def fake_connect(*args, **kwargs):
        captured["args"] = args
        captured["kwargs"] = kwargs
        return "connection"

    monkeypatch.setattr(database.psycopg, "connect", fake_connect)
    assert database.connect_database(row_factory=None) == "connection"
    assert captured["args"] == ("postgresql://example.invalid/medicore",)
    assert captured["kwargs"] == {"row_factory": None, "connect_timeout": 9}

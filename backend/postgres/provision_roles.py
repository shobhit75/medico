"""Provision least-privilege application logins on an existing PostgreSQL database.

Run after the schema migrations. DATABASE_URL must belong to a database
administrator/migration owner that can create roles and grant privileges.
Secrets are supplied through environment variables and are never printed.
"""
from __future__ import annotations

import os
from typing import NamedTuple

import psycopg
from psycopg import sql


class RoleSettings(NamedTuple):
    app_user: str
    app_password: str
    analytics_user: str
    analytics_password: str


def _settings(environ: dict[str, str] | None = None) -> RoleSettings:
    env = os.environ if environ is None else environ
    values = RoleSettings(
        app_user=env.get("POSTGRES_APP_USER", "").strip(),
        app_password=env.get("POSTGRES_APP_PASSWORD", ""),
        analytics_user=env.get("POSTGRES_ANALYTICS_USER", "").strip(),
        analytics_password=env.get("POSTGRES_ANALYTICS_PASSWORD", ""),
    )
    if not all(values):
        raise RuntimeError(
            "POSTGRES_APP_USER/PASSWORD and POSTGRES_ANALYTICS_USER/PASSWORD are required"
        )
    if values.app_user == values.analytics_user:
        raise RuntimeError("Application and analytics logins must be different roles")
    if values.app_user == "medicore_analytics_reader" or values.analytics_user == "medicore_analytics_reader":
        raise RuntimeError("Login roles cannot reuse the analytics group role")
    return values


def _ensure_role(
    connection: psycopg.Connection,
    name: str,
    password: str | None = None,
) -> None:
    exists = connection.execute(
        "SELECT 1 FROM pg_roles WHERE rolname = %s",
        (name,),
    ).fetchone()
    identifier = sql.Identifier(name)
    if password is None:
        statement = (
            sql.SQL("ALTER ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS")
            .format(identifier)
            if exists
            else sql.SQL("CREATE ROLE {} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS")
            .format(identifier)
        )
    else:
        statement = (
            sql.SQL("ALTER ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS")
            .format(identifier, sql.Literal(password))
            if exists
            else sql.SQL("CREATE ROLE {} LOGIN PASSWORD {} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS")
            .format(identifier, sql.Literal(password))
        )
    connection.execute(statement)


def _clear_role_memberships(
    connection: psycopg.Connection,
    member_name: str,
) -> None:
    """Remove inherited grants so a login cannot keep unexpected group privileges."""
    groups = connection.execute(
        """
        SELECT parent.rolname
        FROM pg_auth_members AS membership
        JOIN pg_roles AS parent ON parent.oid = membership.roleid
        JOIN pg_roles AS member ON member.oid = membership.member
        WHERE member.rolname = %s
        """,
        (member_name,),
    ).fetchall()
    for (group_name,) in groups:
        connection.execute(
            sql.SQL("REVOKE {} FROM {}").format(
                sql.Identifier(group_name),
                sql.Identifier(member_name),
            )
        )


def provision_roles(
    database_url: str | None = None,
    settings: RoleSettings | None = None,
) -> None:
    """Create/update application roles and grant only the privileges they need."""
    url = database_url or os.getenv("DATABASE_URL", "")
    if not url:
        raise RuntimeError("DATABASE_URL is required for role provisioning")
    roles = settings or _settings()

    with psycopg.connect(url) as connection:
        with connection.transaction():
            owner = connection.execute("SELECT current_user").fetchone()[0]
            database_name = connection.info.dbname
            if owner in {roles.app_user, roles.analytics_user}:
                raise RuntimeError("DATABASE_URL must use an administrator/migration-owner login")

            _ensure_role(connection, "medicore_analytics_reader")
            _ensure_role(connection, roles.app_user, roles.app_password)
            _ensure_role(connection, roles.analytics_user, roles.analytics_password)
            _clear_role_memberships(connection, roles.app_user)
            _clear_role_memberships(connection, roles.analytics_user)
            _clear_role_memberships(connection, "medicore_analytics_reader")

            # Normalize existing direct grants before applying the intended role surface.
            for login in (roles.app_user, roles.analytics_user, "medicore_analytics_reader"):
                connection.execute(
                    sql.SQL("REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA public FROM {}").format(
                        sql.Identifier(login)
                    )
                )
                connection.execute(
                    sql.SQL("REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public FROM {}").format(
                        sql.Identifier(login)
                    )
                )
                connection.execute(
                    sql.SQL("REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA public FROM {}").format(
                        sql.Identifier(login)
                    )
                )
                connection.execute(
                    sql.SQL("REVOKE CREATE ON SCHEMA public FROM {}").format(
                        sql.Identifier(login)
                    )
                )
                connection.execute(
                    sql.SQL("REVOKE CREATE, TEMPORARY ON DATABASE {} FROM {}").format(
                        sql.Identifier(database_name), sql.Identifier(login)
                    )
                )

            connection.execute(
                sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                    sql.Identifier(database_name), sql.Identifier(roles.app_user)
                )
            )
            connection.execute(
                sql.SQL("GRANT USAGE ON SCHEMA public TO {}").format(
                    sql.Identifier(roles.app_user)
                )
            )
            connection.execute(
                sql.SQL("GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO {}").format(
                    sql.Identifier(roles.app_user)
                )
            )
            connection.execute(
                sql.SQL("GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO {}").format(
                    sql.Identifier(roles.app_user)
                )
            )
            # Runtime application credentials must not inspect or rewrite the migration ledger.
            connection.execute(
                sql.SQL("REVOKE ALL PRIVILEGES ON TABLE schema_migrations FROM {}").format(
                    sql.Identifier(roles.app_user)
                )
            )
            # Application code may append audit events, but must not rewrite or erase them.
            connection.execute(
                sql.SQL("REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_events FROM {}").format(
                    sql.Identifier(roles.app_user)
                )
            )
            for login in (roles.app_user, roles.analytics_user, "medicore_analytics_reader"):
                connection.execute(
                    sql.SQL(
                        "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                        "REVOKE ALL ON SEQUENCES FROM {}"
                    ).format(sql.Identifier(owner), sql.Identifier(login))
                )
                connection.execute(
                    sql.SQL(
                        "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                        "REVOKE ALL ON FUNCTIONS FROM {}"
                    ).format(sql.Identifier(owner), sql.Identifier(login))
                )

            connection.execute(
                sql.SQL(
                    "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                    "REVOKE ALL ON TABLES FROM {}"
                ).format(sql.Identifier(owner), sql.Identifier(roles.app_user))
            )
            connection.execute(
                sql.SQL(
                    "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                    "GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO {}"
                ).format(sql.Identifier(owner), sql.Identifier(roles.app_user))
            )
            connection.execute(
                sql.SQL(
                    "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                    "REVOKE ALL ON TABLES FROM {}"
                ).format(sql.Identifier(owner), sql.Identifier(roles.analytics_user))
            )
            connection.execute(
                sql.SQL(
                    "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                    "GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO {}"
                ).format(sql.Identifier(owner), sql.Identifier(roles.app_user))
            )

            connection.execute(
                sql.SQL("GRANT CONNECT ON DATABASE {} TO {}").format(
                    sql.Identifier(database_name), sql.Identifier(roles.analytics_user)
                )
            )
            connection.execute(
                sql.SQL("GRANT USAGE ON SCHEMA public TO medicore_analytics_reader")
            )
            connection.execute(
                sql.SQL(
                    "GRANT SELECT ON TABLE analytics_operations_summary, "
                    "analytics_appointment_daily, analytics_population_summary "
                    "TO medicore_analytics_reader"
                )
            )
            connection.execute(
                sql.SQL(
                    "GRANT EXECUTE ON FUNCTION analytics_resolve_member(VARCHAR), "
                    "analytics_lab_turnaround(DATE, DATE) TO medicore_analytics_reader"
                )
            )
            connection.execute(
                sql.SQL(
                    "ALTER DEFAULT PRIVILEGES FOR ROLE {} IN SCHEMA public "
                    "REVOKE ALL ON TABLES FROM medicore_analytics_reader"
                ).format(sql.Identifier(owner))
            )
            connection.execute(
                sql.SQL("GRANT medicore_analytics_reader TO {}").format(
                    sql.Identifier(roles.analytics_user)
                )
            )
            connection.execute(
                sql.SQL(
                    "ALTER ROLE {} SET default_transaction_read_only = on"
                ).format(sql.Identifier(roles.analytics_user))
            )


if __name__ == "__main__":
    provision_roles()
    print("PostgreSQL application and analytics roles provisioned")

"""Least-privilege provisioning checks against the disposable CI PostgreSQL DB."""
import os

import psycopg
import pytest

from postgres.provision_roles import RoleSettings, provision_roles

DATABASE_URL = os.getenv("DATABASE_URL")
pytestmark = pytest.mark.skipif(not DATABASE_URL, reason="DATABASE_URL is not configured")

ROLE_SETTINGS = RoleSettings(
    app_user="medicore_role_test_app",
    app_password="synthetic-app-password-for-ci-only",
    analytics_user="medicore_role_test_analytics",
    analytics_password="synthetic-analytics-password-for-ci-only",
)


def test_role_provisioner_is_idempotent_and_keeps_analytics_aggregate_only():
    with psycopg.connect(DATABASE_URL) as connection:
        exists = connection.execute(
            "SELECT 1 FROM pg_roles WHERE rolname = 'medicore_role_test_extra_group'"
        ).fetchone()
        if not exists:
            connection.execute("CREATE ROLE medicore_role_test_extra_group NOLOGIN")
        connection.execute(
            "GRANT medicore_role_test_extra_group TO medicore_role_test_app, medicore_role_test_analytics"
        )
        # Simulate stale direct grants from a previous deployment.
        connection.execute(
            "GRANT UPDATE ON TABLE audit_events TO medicore_role_test_app"
        )
        connection.execute(
            "GRANT SELECT ON TABLE patients TO medicore_role_test_analytics"
        )
        connection.execute(
            "GRANT SELECT ON TABLE patients TO medicore_analytics_reader"
        )
        connection.execute(
            "GRANT CREATE ON SCHEMA public TO medicore_role_test_app, medicore_role_test_analytics"
        )

    provision_roles(DATABASE_URL, ROLE_SETTINGS)
    provision_roles(DATABASE_URL, ROLE_SETTINGS)

    with psycopg.connect(DATABASE_URL) as connection:
        privileges = connection.execute(
            """
            SELECT
              has_table_privilege(%s, 'public.patients', 'SELECT'),
              has_table_privilege(%s, 'public.patients', 'INSERT'),
              has_table_privilege(%s, 'public.audit_events', 'INSERT'),
              has_table_privilege(%s, 'public.audit_events', 'UPDATE'),
              has_table_privilege(%s, 'public.audit_events', 'DELETE'),
              has_table_privilege(%s, 'public.schema_migrations', 'SELECT'),
              has_table_privilege(%s, 'public.schema_migrations', 'UPDATE'),
              has_table_privilege(%s, 'public.analytics_operations_summary', 'SELECT'),
              has_table_privilege(%s, 'public.patients', 'SELECT'),
              pg_has_role(%s, 'medicore_analytics_reader', 'member')
            """,
            (
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.app_user,
                ROLE_SETTINGS.analytics_user,
                ROLE_SETTINGS.analytics_user,
                ROLE_SETTINGS.analytics_user,
            ),
        ).fetchone()

        assert privileges == (True, True, True, False, False, False, False, True, False, True)
        inherited_extra_group = connection.execute(
            """
            SELECT pg_has_role(%s, 'medicore_role_test_extra_group', 'member')
                OR pg_has_role(%s, 'medicore_role_test_extra_group', 'member')
            """,
            (ROLE_SETTINGS.app_user, ROLE_SETTINGS.analytics_user),
        ).fetchone()[0]
        assert inherited_extra_group is False
        schema_create = connection.execute(
            """
            SELECT has_schema_privilege(%s, 'public', 'CREATE')
                OR has_schema_privilege(%s, 'public', 'CREATE')
            """,
            (ROLE_SETTINGS.app_user, ROLE_SETTINGS.analytics_user),
        ).fetchone()[0]
        assert schema_create is False

        flags = connection.execute(
            """
            SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
            FROM pg_roles
            WHERE rolname IN (%s, %s)
            ORDER BY rolname
            """,
            (ROLE_SETTINGS.analytics_user, ROLE_SETTINGS.app_user),
        ).fetchall()
        assert flags == [(False, False, False, False, False)] * 2

        read_only_default = connection.execute(
            """
            SELECT EXISTS (
              SELECT 1
              FROM pg_db_role_setting s
              JOIN pg_roles r ON r.oid = s.setrole
              WHERE r.rolname = %s
                AND 'default_transaction_read_only=on' = ANY(s.setconfig)
            )
            """,
            (ROLE_SETTINGS.analytics_user,),
        ).fetchone()[0]
        assert read_only_default is True

        resolver_access = connection.execute(
            "SELECT has_function_privilege(%s, 'public.analytics_resolve_member(character varying)', 'EXECUTE')",
            (ROLE_SETTINGS.analytics_user,),
        ).fetchone()[0]
        assert resolver_access is True

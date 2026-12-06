from __future__ import annotations

import os
from datetime import date
from typing import Any

import psycopg
from psycopg.rows import dict_row


class AnalyticsRepository:
    """Read-only aggregate queries over approved PostgreSQL views."""

    def __init__(self, database_url: str | None = None):
        self.database_url = database_url or os.getenv("DATABASE_URL", "")
        if not self.database_url:
            raise RuntimeError("DATABASE_URL is required")

    def _query(self, sql: str, params: tuple[Any, ...] = ()) -> list[dict[str, Any]]:
        with psycopg.connect(self.database_url, row_factory=dict_row) as connection:
            with connection.cursor() as cursor:
                cursor.execute(sql, params)
                return list(cursor.fetchall())

    def health(self) -> bool:
        rows = self._query("SELECT 1 AS ok")
        return bool(rows and rows[0]["ok"] == 1)

    def operations_summary(self) -> dict[str, Any]:
        row = self._query("SELECT * FROM analytics_operations_summary")[0]
        return {
            **row,
            "beds_available": max(0, row["beds_total"] - row["beds_occupied"]),
        }

    def appointment_trends(self, start_date: date, end_date: date) -> list[dict[str, Any]]:
        return self._query(
            """
            SELECT service_date, appointments_total, completed, cancelled, no_show
            FROM analytics_appointment_daily
            WHERE service_date >= %s AND service_date <= %s
            ORDER BY service_date
            """,
            (start_date, end_date),
        )

    def lab_turnaround(self, start_date: date, end_date: date) -> dict[str, Any]:
        rows = self._query(
            """
            SELECT
              count(*)::int AS completed_orders,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY turnaround_hours)::numeric, 2) AS median_hours,
              round(percentile_cont(0.9) WITHIN GROUP (ORDER BY turnaround_hours)::numeric, 2) AS p90_hours
            FROM analytics_lab_turnaround
            WHERE created_date >= %s AND created_date <= %s
            """,
            (start_date, end_date),
        )
        return rows[0]

    def synthetic_population_summary(self) -> list[dict[str, Any]]:
        """Return grouped counts only, never names, MRNs, dates or diagnoses."""
        return self._query(
            """
            SELECT age_band, sex, patient_count
            FROM analytics_population_summary
            ORDER BY age_band, sex
            """
        )

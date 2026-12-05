from __future__ import annotations

import os
from datetime import date
from typing import Any

import psycopg
from psycopg.rows import dict_row


class AnalyticsRepository:
    """Read-only aggregate queries; no patient-level records are returned."""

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
        row = self._query(
            """
            SELECT
              (SELECT count(*)::int FROM appointments) AS appointments_total,
              (SELECT count(*)::int FROM appointments WHERE status IN ('scheduled','checked_in','in_consultation')) AS appointments_active,
              (SELECT count(*)::int FROM admissions WHERE status='admitted') AS admissions_active,
              (SELECT count(*)::int FROM beds b JOIN wards w ON w.id=b.ward_id
                 WHERE b.active=TRUE AND w.active=TRUE) AS beds_total,
              (SELECT count(*)::int FROM admissions a JOIN beds b ON b.id=a.bed_id
                 JOIN wards w ON w.id=b.ward_id
                 WHERE a.status='admitted' AND b.active=TRUE AND w.active=TRUE) AS beds_occupied,
              (SELECT count(*)::int FROM appointment_waitlist WHERE status IN ('waiting','contacted')) AS waitlist_open,
              (SELECT count(*)::int FROM lab_orders WHERE status IN ('ordered','collected','processing')) AS lab_orders_open,
              (SELECT count(*)::int FROM invoices WHERE status IN ('issued','part_paid')) AS invoices_outstanding
            """
        )[0]
        return {
            **row,
            "beds_available": max(0, row["beds_total"] - row["beds_occupied"]),
        }

    def appointment_trends(self, start_date: date, end_date: date) -> list[dict[str, Any]]:
        return self._query(
            """
            SELECT
              starts_at::date AS service_date,
              count(*)::int AS appointments_total,
              count(*) FILTER (WHERE status='completed')::int AS completed,
              count(*) FILTER (WHERE status='cancelled')::int AS cancelled,
              count(*) FILTER (WHERE status='no_show')::int AS no_show
            FROM appointments
            WHERE starts_at >= %s::date
              AND starts_at < (%s::date + INTERVAL '1 day')
            GROUP BY starts_at::date
            ORDER BY service_date
            """,
            (start_date, end_date),
        )

    def lab_turnaround(self, start_date: date, end_date: date) -> dict[str, Any]:
        rows = self._query(
            """
            SELECT
              count(*)::int AS completed_orders,
              round((percentile_cont(0.5) WITHIN GROUP (
                ORDER BY extract(epoch FROM (completed_at-created_at))/3600
              ))::numeric, 2) AS median_hours,
              round((percentile_cont(0.9) WITHIN GROUP (
                ORDER BY extract(epoch FROM (completed_at-created_at))/3600
              ))::numeric, 2) AS p90_hours
            FROM lab_orders
            WHERE status='completed'
              AND completed_at IS NOT NULL
              AND created_at >= %s::date
              AND created_at < (%s::date + INTERVAL '1 day')
            """,
            (start_date, end_date),
        )
        return rows[0]

    def synthetic_population_summary(self) -> list[dict[str, Any]]:
        """Return grouped counts only, never names, MRNs, dates or diagnoses."""
        return self._query(
            """
            SELECT
              CASE
                WHEN date_part('year', age(current_date, date_of_birth)) < 18 THEN 'under_18'
                WHEN date_part('year', age(current_date, date_of_birth)) < 40 THEN '18_39'
                WHEN date_part('year', age(current_date, date_of_birth)) < 65 THEN '40_64'
                ELSE '65_plus'
              END AS age_band,
              sex,
              count(*)::int AS patient_count
            FROM patients
            GROUP BY age_band, sex
            ORDER BY age_band, sex
            """
        )

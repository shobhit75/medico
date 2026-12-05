"""Read-only aggregate reconciliation between MongoDB source and PostgreSQL target.

This verifies mapped row counts and invoice monetary totals only. It does not
prove row-by-row field parity, identifier crosswalk correctness, or file-object
integrity, and it never writes to either database.
"""
from __future__ import annotations

import json
import os
from typing import Any, Iterable, Mapping

from postgres.preflight import VALID_ROLES

SOURCE_PROJECTIONS: dict[str, dict[str, int]] = {
    "users": {"user_id": 1, "role": 1},
    "patients": {"id": 1},
    "departments": {"id": 1},
    "wards": {"id": 1},
    "beds": {"id": 1},
    "appointments": {"id": 1},
    "appointment_waitlist": {"id": 1},
    "doctor_availability": {"id": 1},
    "events": {"id": 1},
    "notifications": {"id": 1},
    "audit_logs": {"id": 1},
    "prescriptions": {"id": 1, "items": 1},
    "lab_orders": {"id": 1, "result_summary": 1},
    "admissions": {"id": 1},
    "invoices": {
        "id": 1,
        "currency": 1,
        "total_minor": 1,
        "amount_paid_minor": 1,
        "lines": 1,
        "payments": 1,
    },
    "consents": {"id": 1},
    "files": {"id": 1},
}

DIRECT_MAPPINGS: dict[str, tuple[str, ...]] = {
    "patients": ("patients",),
    "departments": ("departments",),
    "wards": ("wards",),
    "beds": ("beds",),
    "appointments": ("appointments",),
    "appointment_waitlist": ("appointment_waitlist",),
    "doctor_availability": ("doctor_availability",),
    "events": ("patient_events",),
    "notifications": ("user_notifications",),
    "audit_logs": ("audit_events",),
    "admissions": ("admissions",),
    "consents": ("patient_consents",),
    "files": ("clinical_documents",),
}

EXPECTED_TARGET_TABLES = (
    "app_users",
    "roles",
    "user_roles",
    "clinicians",
    "patients",
    "departments",
    "wards",
    "beds",
    "appointments",
    "appointment_waitlist",
    "doctor_availability",
    "patient_events",
    "user_notifications",
    "audit_events",
    "prescriptions",
    "prescription_items",
    "lab_orders",
    "lab_observations",
    "admissions",
    "invoices",
    "invoice_lines",
    "payments",
    "patient_consents",
    "clinical_documents",
)


def _sequence_length(value: Any) -> int:
    return len(value) if isinstance(value, list) else 0


def collect_source_metrics(
    collections: Mapping[str, Iterable[Mapping[str, Any]]],
) -> dict[str, Any]:
    """Consume collection iterables once and retain only aggregate metrics."""
    expected = {table: 0 for table in EXPECTED_TARGET_TABLES}
    expected["roles"] = len(VALID_ROLES)
    source_counts: dict[str, int] = {}
    invoices_by_currency: dict[str, dict[str, int]] = {}
    invalid_financial_rows = 0

    for collection_name in SOURCE_PROJECTIONS:
        documents = collections.get(collection_name, ())
        count = 0
        for document in documents:
            count += 1
            if collection_name == "users":
                expected["app_users"] += 1
                expected["user_roles"] += 1
                if document.get("role") in {"doctor", "admin"}:
                    expected["clinicians"] += 1
            elif collection_name in DIRECT_MAPPINGS:
                for target_table in DIRECT_MAPPINGS[collection_name]:
                    expected[target_table] += 1
            elif collection_name == "prescriptions":
                expected["prescriptions"] += 1
                expected["prescription_items"] += _sequence_length(document.get("items"))
            elif collection_name == "lab_orders":
                expected["lab_orders"] += 1
                if str(document.get("result_summary") or "").strip():
                    expected["lab_observations"] += 1
            elif collection_name == "invoices":
                expected["invoices"] += 1
                expected["invoice_lines"] += _sequence_length(document.get("lines"))
                expected["payments"] += _sequence_length(document.get("payments"))

                currency = str(document.get("currency") or "").strip()
                total = document.get("total_minor")
                paid = document.get("amount_paid_minor", 0)
                if (
                    currency not in {"INR", "USD", "EUR", "GBP"}
                    or type(total) is not int
                    or type(paid) is not int
                    or total < 0
                    or paid < 0
                    or paid > total
                ):
                    invalid_financial_rows += 1
                    continue
                totals = invoices_by_currency.setdefault(
                    currency,
                    {"invoice_count": 0, "total_minor": 0, "paid_minor": 0},
                )
                totals["invoice_count"] += 1
                totals["total_minor"] += total
                totals["paid_minor"] += paid
        source_counts[collection_name] = count

    return {
        "source_collection_counts": source_counts,
        "expected_target_counts": expected,
        "source_financials": {
            "complete": invalid_financial_rows == 0,
            "invalid_rows": invalid_financial_rows,
            "by_currency": dict(sorted(invoices_by_currency.items())),
        },
    }


def compare_counts(
    expected: Mapping[str, int], actual: Mapping[str, int]
) -> dict[str, Any]:
    """Return aggregate expected/actual counts; never includes row identifiers."""
    comparisons = {}
    for table in sorted(expected):
        expected_count = int(expected[table])
        actual_count = int(actual.get(table, 0))
        comparisons[table] = {
            "expected": expected_count,
            "actual": actual_count,
            "delta": actual_count - expected_count,
            "matches": actual_count == expected_count,
        }
    mismatches = [table for table, result in comparisons.items() if not result["matches"]]
    return {
        "tables": comparisons,
        "mismatch_count": len(mismatches),
        "mismatched_tables": mismatches,
        "matches": not mismatches,
    }


def compare_financials(
    source: Mapping[str, Any], target_by_currency: Mapping[str, Mapping[str, int]]
) -> dict[str, Any]:
    """Compare invoice counts and integer-minor-unit balances per currency."""
    source_by_currency = source.get("by_currency", {})
    currencies = sorted(set(source_by_currency) | set(target_by_currency))
    comparisons = {}
    for currency in currencies:
        expected = source_by_currency.get(
            currency, {"invoice_count": 0, "total_minor": 0, "paid_minor": 0}
        )
        actual = target_by_currency.get(
            currency, {"invoice_count": 0, "total_minor": 0, "paid_minor": 0}
        )
        matches = all(
            int(expected.get(field, 0)) == int(actual.get(field, 0))
            for field in ("invoice_count", "total_minor", "paid_minor")
        )
        comparisons[currency] = {
            "source": dict(expected),
            "target": dict(actual),
            "matches": matches,
        }
    matches = bool(source.get("complete")) and all(
        item["matches"] for item in comparisons.values()
    )
    return {
        "source_complete": bool(source.get("complete")),
        "invalid_source_rows": int(source.get("invalid_rows", 0)),
        "by_currency": comparisons,
        "matches": matches,
    }


def _read_target_metrics(database_url: str) -> tuple[dict[str, int], dict[str, dict[str, int]]]:
    import psycopg
    from psycopg import sql

    counts: dict[str, int] = {}
    with psycopg.connect(database_url) as connection:
        connection.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY")
        for table in EXPECTED_TARGET_TABLES:
            query = sql.SQL("SELECT count(*) FROM public.{}").format(sql.Identifier(table))
            counts[table] = int(connection.execute(query).fetchone()[0])

        rows = connection.execute(
            "SELECT currency, count(*), COALESCE(sum(total_minor), 0), "
            "COALESCE(sum(paid_minor), 0) "
            "FROM public.invoices GROUP BY currency ORDER BY currency"
        ).fetchall()

    financials = {
        str(currency).strip(): {
            "invoice_count": int(invoice_count),
            "total_minor": int(total_minor),
            "paid_minor": int(paid_minor),
        }
        for currency, invoice_count, total_minor, paid_minor in rows
    }
    return counts, financials


def run_reconciliation(
    mongo_url: str, database_name: str, database_url: str
) -> dict[str, Any]:
    """Run read-only count and financial checks against the two live databases."""
    from pymongo import MongoClient

    if not mongo_url or not database_name.strip() or not database_url:
        raise ValueError("MongoDB, database name and PostgreSQL settings are required")

    with MongoClient(
        mongo_url, serverSelectionTimeoutMS=5000, connectTimeoutMS=5000
    ) as client:
        client.admin.command("ping")
        database = client[database_name]
        source_iterators = {
            name: database[name].find({}, projection).batch_size(1000)
            for name, projection in SOURCE_PROJECTIONS.items()
        }
        source = collect_source_metrics(source_iterators)

    target_counts, target_financials = _read_target_metrics(database_url)
    count_report = compare_counts(source["expected_target_counts"], target_counts)
    financial_report = compare_financials(
        source["source_financials"], target_financials
    )
    return {
        "mode": "read_only_aggregate_reconciliation",
        "source_database": database_name,
        "source_collection_counts": source["source_collection_counts"],
        "expected_target_counts": source["expected_target_counts"],
        "target_counts": target_counts,
        "count_reconciliation": count_report,
        "financial_reconciliation": financial_report,
        "aggregate_reconciliation_passed": (
            count_report["matches"] and financial_report["matches"]
        ),
        "data_copied": False,
        "scope_limitations": [
            "Counts and invoice totals do not prove row-by-row field parity.",
            "MongoDB collections are read sequentially; use a frozen source snapshot or maintenance window to avoid write-drift.",
            "Staff and legacy identifier crosswalks require separate verification.",
            "Clinical document object bytes require independent size and checksum verification.",
            "Appointment history and encounters require evidence-based mappings and are not inferred.",
            "A passing aggregate report is not cut-over approval.",
        ],
    }


def main() -> int:
    mongo_url = os.getenv("MONGO_URL")
    database_name = os.getenv("DB_NAME", "medicore")
    database_url = os.getenv("DATABASE_URL")
    if not mongo_url or not database_url:
        raise SystemExit("Set MONGO_URL and DATABASE_URL in a secured environment")
    try:
        report = run_reconciliation(mongo_url, database_name, database_url)
    except Exception as exc:
        # Driver errors can include connection strings; do not print exception text.
        raise SystemExit(
            f"Reconciliation could not complete ({type(exc).__name__}); verify connectivity and schema"
        ) from None
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["aggregate_reconciliation_passed"] else 2


if __name__ == "__main__":
    raise SystemExit(main())

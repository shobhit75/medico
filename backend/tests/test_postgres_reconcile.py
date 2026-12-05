from postgres.reconcile import (
    collect_source_metrics,
    compare_counts,
    compare_financials,
)


def test_source_metrics_expand_nested_documents_into_relational_counts():
    metrics = collect_source_metrics(
        {
            "users": [
                {"user_id": "staff-a", "role": "doctor"},
                {"user_id": "staff-b", "role": "nurse"},
                {"user_id": "staff-c", "role": "admin"},
            ],
            "patients": [{"id": "patient-a"}, {"id": "patient-b"}],
            "prescriptions": [
                {"id": "rx-a", "items": [{"medication_name": "A"}, {"medication_name": "B"}]},
                {"id": "rx-b", "items": [{"medication_name": "C"}]},
            ],
            "lab_orders": [
                {"id": "lab-a", "result_summary": "Synthetic result"},
                {"id": "lab-b", "result_summary": ""},
            ],
            "invoices": [
                {
                    "id": "invoice-a",
                    "currency": "INR",
                    "total_minor": 1500,
                    "amount_paid_minor": 500,
                    "lines": [{"quantity": 1}, {"quantity": 2}],
                    "payments": [{"amount_minor": 500}],
                },
                {
                    "id": "invoice-b",
                    "currency": "USD",
                    "total_minor": 250,
                    "amount_paid_minor": 0,
                    "lines": [{"quantity": 1}],
                    "payments": [],
                },
            ],
        }
    )

    expected = metrics["expected_target_counts"]
    assert metrics["source_collection_counts"]["patients"] == 2
    assert expected["app_users"] == 3
    assert expected["user_roles"] == 3
    assert expected["clinicians"] == 2
    assert expected["patients"] == 2
    assert expected["prescriptions"] == 2
    assert expected["prescription_items"] == 3
    assert expected["lab_orders"] == 2
    assert expected["lab_observations"] == 1
    assert expected["invoices"] == 2
    assert expected["invoice_lines"] == 3
    assert expected["payments"] == 1
    assert metrics["source_financials"]["complete"] is True
    assert metrics["source_financials"]["by_currency"]["INR"] == {
        "invoice_count": 1,
        "total_minor": 1500,
        "paid_minor": 500,
    }


def test_count_reconciliation_reports_exact_table_deltas_without_identifiers():
    report = compare_counts(
        {"patients": 8, "appointments": 5, "invoices": 2},
        {"patients": 8, "appointments": 4, "invoices": 3},
    )
    assert report["matches"] is False
    assert report["mismatched_tables"] == ["appointments", "invoices"]
    assert report["tables"]["appointments"]["delta"] == -1
    assert report["tables"]["invoices"]["delta"] == 1
    assert "patient-a" not in str(report)


def test_financial_reconciliation_compares_counts_and_minor_unit_totals_by_currency():
    source = {
        "complete": True,
        "invalid_rows": 0,
        "by_currency": {
            "INR": {"invoice_count": 2, "total_minor": 5000, "paid_minor": 1500}
        },
    }
    target = {
        "INR": {"invoice_count": 2, "total_minor": 5000, "paid_minor": 1500}
    }
    assert compare_financials(source, target)["matches"] is True

    target["INR"]["paid_minor"] = 1499
    mismatch = compare_financials(source, target)
    assert mismatch["matches"] is False
    assert mismatch["by_currency"]["INR"]["matches"] is False


def test_invalid_source_financial_rows_cannot_produce_a_passing_reconciliation():
    source = {
        "complete": False,
        "invalid_rows": 1,
        "by_currency": {},
    }
    assert compare_financials(source, {})["matches"] is False

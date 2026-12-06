from datetime import date
from fastapi.testclient import TestClient

from app.main import create_app


class FakeRepository:
    def __init__(self):
        self.trend_range = None
        self.lab_range = None

    def health(self):
        return True

    def operations_summary(self):
        return {"appointments_total": 3, "beds_available": 2}

    def appointment_trends(self, start_date, end_date):
        self.trend_range = (start_date, end_date)
        return [{"service_date": date(2026, 12, 1), "appointments_total": 2}]

    def lab_turnaround(self, start_date, end_date):
        self.lab_range = (start_date, end_date)
        return {"completed_orders": 1, "median_hours": 4.5, "p90_hours": 6.0}

    def synthetic_population_summary(self):
        return [{"age_band": "18_39", "sex": "unknown", "patient_count": 3}]


def authorized_member(_request):
    return {"id": "synthetic-user", "roles": ["operations_analyst"]}


def forbidden_member(_request):
    from fastapi import HTTPException
    raise HTTPException(status_code=403, detail="Analytics role required")


def test_operations_endpoint_returns_aggregate_counts_only():
    client = TestClient(create_app(FakeRepository(), authorized_member))
    response = client.get("/api/analytics/operations")
    assert response.status_code == 200
    assert response.json()["appointments_total"] == 3
    assert "patient_name" not in response.json()


def test_analytics_endpoints_require_authorized_member():
    client = TestClient(create_app(FakeRepository(), forbidden_member))
    response = client.get("/api/analytics/operations")
    assert response.status_code == 403


def test_date_range_rejects_end_before_start():
    client = TestClient(create_app(FakeRepository(), authorized_member))
    response = client.get(
        "/api/analytics/appointments/trends",
        params={"start_date": "2026-12-03", "end_date": "2026-12-01"},
    )
    assert response.status_code == 422


def test_date_range_rejects_more_than_one_year():
    client = TestClient(create_app(FakeRepository(), authorized_member))
    response = client.get(
        "/api/analytics/labs/turnaround",
        params={"start_date": "2024-01-01", "end_date": "2026-01-01"},
    )
    assert response.status_code == 422


def test_population_summary_is_aggregate_not_identifiable():
    client = TestClient(create_app(FakeRepository(), authorized_member))
    response = client.get("/api/analytics/population/summary")
    assert response.status_code == 200
    row = response.json()[0]
    assert row["patient_count"] == 3
    assert "full_name" not in row
    assert "mrn" not in row


def test_date_range_is_passed_to_appointment_and_lab_queries():
    repository = FakeRepository()
    client = TestClient(create_app(repository, authorized_member))

    trends = client.get(
        "/api/analytics/appointments/trends",
        params={"start_date": "2026-12-01", "end_date": "2026-12-05"},
    )
    labs = client.get(
        "/api/analytics/labs/turnaround",
        params={"start_date": "2026-12-02", "end_date": "2026-12-06"},
    )

    assert trends.status_code == 200
    assert labs.status_code == 200
    assert repository.trend_range == (date(2026, 12, 1), date(2026, 12, 5))
    assert repository.lab_range == (date(2026, 12, 2), date(2026, 12, 6))

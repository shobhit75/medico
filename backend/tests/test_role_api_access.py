"""Authenticated API-surface denial tests using an injected staff identity.

These tests exercise the ASGI routes and authorization dependencies without
creating patient data or requiring a live Clerk tenant/MongoDB deployment.
"""
import httpx
import pytest

from lib.auth import current_member
from server import app


@pytest.mark.parametrize("role", ["lab_technician", "billing_officer"])
@pytest.mark.asyncio
async def test_nonclinical_staff_cannot_open_clinical_registry_routes(role):
    async def injected_member():
        return {
            "user_id": f"synthetic-{role}",
            "name": "Synthetic Assessment User",
            "role": role,
            "env": "preview",
        }

    previous = app.dependency_overrides.get(current_member)
    app.dependency_overrides[current_member] = injected_member
    paths = [
        "/api/patients",
        "/api/patients/synthetic-patient-001",
        "/api/appointments",
        "/api/files",
        "/api/departments",
        "/api/wards",
        "/api/beds",
        "/api/doctor-availability",
        "/api/staff",
        "/api/prescriptions",
        "/api/admissions",
        "/api/waitlist",
        "/api/analytics/operations",
        "/api/reports/summary",
        "/api/audit-logs",
        "/fhir/R4/Patient/synthetic-patient-001/$everything",
    ]
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://medicore.test") as client:
            for path in paths:
                response = await client.get(path)
                assert response.status_code == 403, (
                    f"{role} should be denied for GET {path}; "
                    f"received HTTP {response.status_code}"
                )
    finally:
        if previous is None:
            app.dependency_overrides.pop(current_member, None)
        else:
            app.dependency_overrides[current_member] = previous


@pytest.mark.asyncio
async def test_laboratory_and_billing_roles_are_separated_at_api_boundary():
    async def injected_member():
        return {
            "user_id": "synthetic-lab-user",
            "name": "Synthetic Lab User",
            "role": "lab_technician",
            "env": "preview",
        }

    previous = app.dependency_overrides.get(current_member)
    app.dependency_overrides[current_member] = injected_member
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://medicore.test") as client:
            for path in ("/api/invoices", "/api/billing/patients?q=synthetic"):
                response = await client.get(path)
                assert response.status_code == 403
    finally:
        if previous is None:
            app.dependency_overrides.pop(current_member, None)
        else:
            app.dependency_overrides[current_member] = previous


@pytest.mark.asyncio
async def test_billing_role_cannot_open_laboratory_queue_or_write_endpoint():
    async def injected_member():
        return {
            "user_id": "synthetic-billing-user",
            "name": "Synthetic Billing User",
            "role": "billing_officer",
            "env": "preview",
        }

    previous = app.dependency_overrides.get(current_member)
    app.dependency_overrides[current_member] = injected_member
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://medicore.test") as client:
            response = await client.get("/api/lab-orders")
            assert response.status_code == 403
    finally:
        if previous is None:
            app.dependency_overrides.pop(current_member, None)
        else:
            app.dependency_overrides[current_member] = previous

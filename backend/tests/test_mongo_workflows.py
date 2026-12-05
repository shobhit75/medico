"""MongoDB-backed FastAPI workflow integration tests.

Uses a disposable CI database and synthetic staff identities injected only at
the current_member dependency boundary. No Clerk tenant or real patient data is
used. The suite exercises real application routes and MongoDB atomic updates.
"""
from __future__ import annotations

import asyncio
import os
import uuid
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx
import pytest
import pytest_asyncio

from lib.auth import current_member
from lib.db import client as mongo_client, db, DB_NAME, ensure_indexes
from server import app

pytestmark = pytest.mark.skipif(
    os.getenv("MEDICORE_MONGO_INTEGRATION") != "1",
    reason="Requires the disposable MongoDB CI service",
)


@pytest_asyncio.fixture(scope="module", loop_scope="module")
async def api():
    # CI points DB_NAME at medicore_ci only. Never point this suite at a live DB.
    if DB_NAME != "medicore_ci":
        pytest.skip("Integration tests refuse to run unless DB_NAME=medicore_ci")

    await mongo_client.drop_database(DB_NAME)
    await ensure_indexes()

    state = {
        "member": {
            "user_id": "synthetic-admin",
            "name": "Synthetic Administrator",
            "role": "admin",
            "env": "preview",
        }
    }

    async def injected_member():
        return dict(state["member"])

    previous = app.dependency_overrides.get(current_member)
    app.dependency_overrides[current_member] = injected_member
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://medicore.mongo.test"
    ) as http:
        def set_member(role: str, user_id: str, name: str | None = None):
            state["member"] = {
                "user_id": user_id,
                "name": name or f"Synthetic {role}",
                "role": role,
                "env": "preview",
            }
        yield http, set_member

    if previous is None:
        app.dependency_overrides.pop(current_member, None)
    else:
        app.dependency_overrides[current_member] = previous
    await mongo_client.drop_database(DB_NAME)


async def seed_doctor(user_id: str) -> None:
    await db.users.update_one(
        {"user_id": user_id},
        {"$set": {
            "user_id": user_id,
            "name": f"Doctor {user_id[-6:]}",
            "email": "",
            "role": "doctor",
            "env": "preview",
        }},
        upsert=True,
    )


async def create_patient(http: httpx.AsyncClient, set_member, doctor_id: str) -> dict:
    set_member("admin", "synthetic-admin")
    response = await http.post("/api/patients", json={
        "full_name": f"Synthetic Patient {uuid.uuid4().hex[:8]}",
        "dob": "1990-01-02",
        "sex": "female",
        "phone": "",
        "email": "",
        "assigned_doctor_id": doctor_id,
    })
    assert response.status_code == 201, response.text
    return response.json()


@pytest.mark.asyncio(loop_scope="module")
async def test_patient_assignment_and_doctor_idor_boundary(api):
    http, set_member = api
    doctor_a = f"doctor-{uuid.uuid4()}"
    doctor_b = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_a)
    await seed_doctor(doctor_b)
    patient = await create_patient(http, set_member, doctor_a)

    set_member("doctor", doctor_a)
    allowed = await http.get(f"/api/patients/{patient['id']}")
    assert allowed.status_code == 200
    assert allowed.json()["id"] == patient["id"]

    set_member("doctor", doctor_b)
    denied = await http.get(f"/api/patients/{patient['id']}")
    assert denied.status_code == 404
    assert denied.json()["detail"] == "Patient not found"
    assert patient["id"] not in denied.text
    denial_event = await db.audit_logs.find_one({
        "actor_id": doctor_b,
        "action": "access_denied",
        "entity": "patient",
        "entity_id": "patient_scope_guard",
    })
    assert denial_event is not None
    assert denial_event["details"] == {
        "reason": "assigned_patient_scope_mismatch",
        "route": "patient_record",
    }
    assert patient["id"] not in str(denial_event["details"])
    assert patient["mrn"] not in str(denial_event["details"])


@pytest.mark.asyncio(loop_scope="module")
async def test_appointment_lifecycle_and_waitlist_booking(api):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    nurse_id = f"nurse-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    patient = await create_patient(http, set_member, doctor_id)

    scheduled_at = (datetime.now(timezone.utc) + timedelta(days=8)).replace(
        second=0, microsecond=0
    )
    set_member("doctor", doctor_id)
    appointment_response = await http.post("/api/appointments", json={
        "patient_id": patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": scheduled_at.isoformat(),
        "reason": "Synthetic integration test",
    })
    assert appointment_response.status_code == 201, appointment_response.text
    appointment = appointment_response.json()

    set_member("nurse", nurse_id)
    checked_in = await http.post(
        f"/api/appointments/{appointment['id']}/status",
        json={"to_status": "checked_in"},
    )
    assert checked_in.status_code == 200, checked_in.text
    assert checked_in.json()["status"] == "checked_in"

    set_member("doctor", doctor_id)
    in_consultation = await http.post(
        f"/api/appointments/{appointment['id']}/status",
        json={"to_status": "in_consultation"},
    )
    assert in_consultation.status_code == 200, in_consultation.text
    completed = await http.post(
        f"/api/appointments/{appointment['id']}/status",
        json={"to_status": "completed"},
    )
    assert completed.status_code == 200, completed.text
    persisted = await db.appointments.find_one({"id": appointment["id"]})
    assert persisted["status"] == "completed"
    assert persisted.get("timestamps", {}).get("checked_in_at")
    assert persisted.get("timestamps", {}).get("consultation_started_at")
    assert persisted.get("timestamps", {}).get("completed_at")

    window_start = scheduled_at - timedelta(hours=1)
    window_end = scheduled_at + timedelta(hours=1)
    waitlist_response = await http.post("/api/waitlist", json={
        "patient_id": patient["id"],
        "doctor_id": doctor_id,
        "requested_from": window_start.isoformat(),
        "requested_until": window_end.isoformat(),
        "priority": "routine",
        "notes": "Synthetic queue integration test",
    })
    assert waitlist_response.status_code == 201, waitlist_response.text
    entry = waitlist_response.json()

    contacted = await http.post(
        f"/api/waitlist/{entry['id']}/status", json={"to_status": "contacted"}
    )
    assert contacted.status_code == 200, contacted.text
    booked = await http.post(
        f"/api/waitlist/{entry['id']}/status",
        json={"to_status": "booked", "appointment_id": appointment["id"]},
    )
    assert booked.status_code == 200, booked.text
    assert booked.json()["status"] == "booked"
    stale_transition = await http.post(
        f"/api/waitlist/{entry['id']}/status", json={"to_status": "waiting"}
    )
    assert stale_transition.status_code == 409


@pytest.mark.asyncio(loop_scope="module")
async def test_interoperability_consent_controls_fhir_export(api):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    patient = await create_patient(http, set_member, doctor_id)
    export_path = f"/fhir/R4/Patient/{patient['id']}/$everything"

    set_member("doctor", doctor_id)
    no_consent = await http.get(export_path)
    assert no_consent.status_code == 403

    consent = await http.post(
        f"/api/patients/{patient['id']}/consents",
        json={
            "scope": "interoperability",
            "granted": True,
            "source": "portal",
            "reference_code": "SYNTHETIC-CONSENT",
        },
    )
    assert consent.status_code == 201, consent.text
    exported = await http.get(export_path)
    assert exported.status_code == 200, exported.text
    bundle = exported.json()
    assert bundle["resourceType"] == "Bundle"
    assert bundle["entry"][0]["resource"]["resourceType"] == "Patient"

    withdrawn = await http.post(
        f"/api/patients/{patient['id']}/consents/interoperability/revoke"
    )
    assert withdrawn.status_code == 201, withdrawn.text
    revoked_export = await http.get(export_path)
    assert revoked_export.status_code == 403


@pytest.mark.asyncio(loop_scope="module")
async def test_billing_lookup_and_concurrent_payments_are_atomic(api):
    http, set_member = api
    patient = await create_patient(http, set_member, "")
    billing_id = f"billing-{uuid.uuid4()}"
    set_member("billing_officer", billing_id)

    lookup = await http.get(
        "/api/billing/patients",
        params={"q": patient["full_name"][:12]},
    )
    assert lookup.status_code == 200, lookup.text
    assert any(row["id"] == patient["id"] for row in lookup.json())
    assert set(lookup.json()[0]) == {"id", "mrn", "full_name"}

    prohibited = await http.get(f"/api/patients/{patient['id']}")
    assert prohibited.status_code == 403

    created = await http.post("/api/invoices", json={
        "patient_id": patient["id"],
        "currency": "INR",
        "lines": [{"description": "Synthetic consultation", "quantity": 1, "unit_price_minor": 1000}],
        "notes": "Synthetic billing workflow",
    })
    assert created.status_code == 201, created.text
    invoice_id = created.json()["id"]
    issued = await http.post(f"/api/invoices/{invoice_id}/issue")
    assert issued.status_code == 200, issued.text

    payment_payload = {"amount_minor": 1000, "method": "upi", "reference": "SYNTHETIC-TXN-1"}
    responses = await asyncio.gather(
        http.post(f"/api/invoices/{invoice_id}/payments", json=payment_payload),
        http.post(f"/api/invoices/{invoice_id}/payments", json=payment_payload),
    )
    statuses = [response.status_code for response in responses]
    assert statuses.count(201) == 1, [(status, response.text) for status, response in zip(statuses, responses)]
    assert all(status in {201, 404, 409} for status in statuses)

    persisted = await db.invoices.find_one({"id": invoice_id})
    assert persisted["amount_paid_minor"] == 1000
    assert persisted["status"] == "paid"
    assert len(persisted["payments"]) == 1

    lookup_audit = await db.audit_logs.find_one({
        "actor_id": billing_id, "action": "lookup", "entity": "patient_registry",
    })
    assert lookup_audit is not None
    assert "query_length" in lookup_audit["details"]
    assert patient["id"] not in str(lookup_audit["details"])


@pytest.mark.asyncio(loop_scope="module")
async def test_concurrent_appointment_requests_cannot_double_book_one_clinician_slot(api, monkeypatch):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    patient_one = await create_patient(http, set_member, doctor_id)
    patient_two = await create_patient(http, set_member, doctor_id)
    scheduled_at = (datetime.now(timezone.utc) + timedelta(days=12)).replace(
        second=0, microsecond=0
    )
    set_member("doctor", doctor_id)

    # Force both requests past the read-only conflict check before either
    # request can compete for the atomic MongoDB slot reservation.
    from routers import appointments as appointment_router
    original_check = appointment_router._check_slot
    barrier = asyncio.Barrier(2)

    async def synchronized_check(*args, **kwargs):
        slot_minutes = await original_check(*args, **kwargs)
        await barrier.wait()
        return slot_minutes

    monkeypatch.setattr(appointment_router, "_check_slot", synchronized_check)

    async def book(patient_id: str):
        return await http.post("/api/appointments", json={
            "patient_id": patient_id,
            "doctor_id": doctor_id,
            "scheduled_at": scheduled_at.isoformat(),
            "reason": "Concurrent synthetic booking",
        })

    responses = await asyncio.gather(
        book(patient_one["id"]), book(patient_two["id"])
    )
    assert sorted(response.status_code for response in responses) == [201, 409], [
        (response.status_code, response.text) for response in responses
    ]
    accepted = next(response.json() for response in responses if response.status_code == 201)
    active = await db.appointments.find({
        "doctor_id": doctor_id,
        "status": {"$in": ["scheduled", "checked_in", "in_consultation"]},
    }).to_list(10)
    assert len([row for row in active if row["id"] == accepted["id"]]) == 1
    assert len(active) == 1


@pytest.mark.asyncio(loop_scope="module")
async def test_cancelled_appointment_releases_clinician_slot(api):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    first_patient = await create_patient(http, set_member, doctor_id)
    second_patient = await create_patient(http, set_member, doctor_id)
    scheduled_at = (datetime.now(timezone.utc) + timedelta(days=14)).replace(
        second=0, microsecond=0
    )
    set_member("doctor", doctor_id)
    first = await http.post("/api/appointments", json={
        "patient_id": first_patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": scheduled_at.isoformat(),
        "reason": "Synthetic first booking",
    })
    assert first.status_code == 201, first.text

    cancelled = await http.post(
        f"/api/appointments/{first.json()['id']}/status",
        json={"to_status": "cancelled"},
    )
    assert cancelled.status_code == 200, cancelled.text

    replacement = await http.post("/api/appointments", json={
        "patient_id": second_patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": scheduled_at.isoformat(),
        "reason": "Synthetic replacement booking",
    })
    assert replacement.status_code == 201, replacement.text
    remaining = await db.appointment_slot_locks.count_documents({
        "doctor_id": doctor_id,
        "reservations.appointment_id": first.json()["id"],
    })
    assert remaining == 0


@pytest.mark.asyncio(loop_scope="module")
async def test_reschedule_moves_reservation_and_releases_original_slot(api):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    first_patient = await create_patient(http, set_member, doctor_id)
    old_slot_patient = await create_patient(http, set_member, doctor_id)
    conflict_patient = await create_patient(http, set_member, doctor_id)
    old_slot = (datetime.now(timezone.utc) + timedelta(days=18)).replace(
        second=0, microsecond=0
    )
    new_slot = old_slot + timedelta(hours=2)
    set_member("doctor", doctor_id)

    created = await http.post("/api/appointments", json={
        "patient_id": first_patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": old_slot.isoformat(),
        "reason": "Synthetic reschedule source",
    })
    assert created.status_code == 201, created.text
    appointment_id = created.json()["id"]

    moved = await http.post(
        f"/api/appointments/{appointment_id}/reschedule",
        json={"scheduled_at": new_slot.isoformat()},
    )
    assert moved.status_code == 200, moved.text
    moved_at = datetime.fromisoformat(moved.json()["scheduled_at"].replace("Z", "+00:00"))
    assert moved_at == new_slot

    locks = await db.appointment_slot_locks.find({
        "doctor_id": doctor_id,
        "reservations.appointment_id": appointment_id,
    }).to_list(10)
    reservations = [
        item for lock in locks for item in lock["reservations"]
        if item["appointment_id"] == appointment_id
    ]
    assert len(reservations) == 1
    stored_start = reservations[0]["start_at"]
    if stored_start.tzinfo is None:
        stored_start = stored_start.replace(tzinfo=timezone.utc)
    assert stored_start == new_slot

    old_slot_booking = await http.post("/api/appointments", json={
        "patient_id": old_slot_patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": old_slot.isoformat(),
        "reason": "Synthetic replacement for released slot",
    })
    assert old_slot_booking.status_code == 201, old_slot_booking.text

    new_slot_conflict = await http.post("/api/appointments", json={
        "patient_id": conflict_patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": new_slot.isoformat(),
        "reason": "Synthetic overlapping booking attempt",
    })
    assert new_slot_conflict.status_code == 409, new_slot_conflict.text


@pytest.mark.asyncio(loop_scope="module")
async def test_concurrent_waitlist_transitions_leave_one_compare_and_set_winner(api):
    http, set_member = api
    patient = await create_patient(http, set_member, "")
    requested_from = datetime.now(timezone.utc) + timedelta(days=10)
    requested_until = requested_from + timedelta(hours=2)
    set_member("admin", "synthetic-admin")
    created = await http.post("/api/waitlist", json={
        "patient_id": patient["id"],
        "requested_from": requested_from.isoformat(),
        "requested_until": requested_until.isoformat(),
        "priority": "routine",
        "notes": "Concurrent synthetic transition",
    })
    assert created.status_code == 201, created.text
    entry_id = created.json()["id"]

    set_member("front_desk", f"frontdesk-{uuid.uuid4()}")
    contacted, cancelled = await asyncio.gather(
        http.post(f"/api/waitlist/{entry_id}/status", json={"to_status": "contacted"}),
        http.post(f"/api/waitlist/{entry_id}/status", json={"to_status": "cancelled"}),
    )
    statuses = [contacted.status_code, cancelled.status_code]
    assert statuses.count(200) == 1, [(response.status_code, response.text) for response in (contacted, cancelled)]
    assert statuses.count(409) == 1, [(response.status_code, response.text) for response in (contacted, cancelled)]
    persisted = await db.appointment_waitlist.find_one({"id": entry_id})
    assert persisted["status"] in {"contacted", "cancelled"}


@pytest.mark.asyncio(loop_scope="module")
async def test_orphaned_slot_reservation_is_reconciled_after_grace_period(api):
    http, set_member = api
    doctor_id = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_id)
    patient = await create_patient(http, set_member, doctor_id)
    scheduled_at = (datetime.now(timezone.utc) + timedelta(days=22)).replace(
        second=0, microsecond=0
    )
    zone = ZoneInfo(os.getenv("APP_TZ", "Asia/Kolkata"))
    local_date = scheduled_at.astimezone(zone).date().isoformat()
    lock_id = f"{doctor_id}:{local_date}"
    now = datetime.now(timezone.utc)
    await db.appointment_slot_locks.insert_one({
        "_id": lock_id,
        "doctor_id": doctor_id,
        "local_date": local_date,
        "reservations": [{
            "reservation_id": "synthetic-orphan-reservation",
            "appointment_id": "synthetic-missing-appointment",
            "start_at": scheduled_at,
            "end_at": scheduled_at + timedelta(minutes=30),
            "reserved_at": now - timedelta(minutes=20),
        }],
        "updated_at": now - timedelta(minutes=20),
    })

    set_member("doctor", doctor_id)
    response = await http.post("/api/appointments", json={
        "patient_id": patient["id"],
        "doctor_id": doctor_id,
        "scheduled_at": scheduled_at.isoformat(),
        "reason": "Synthetic booking after orphan reconciliation",
    })
    assert response.status_code == 201, response.text
    lock = await db.appointment_slot_locks.find_one({"_id": lock_id})
    reservations = lock["reservations"]
    assert len(reservations) == 1
    assert reservations[0]["appointment_id"] == response.json()["id"]


@pytest.mark.asyncio(loop_scope="module")
async def test_doctor_cannot_enumerate_or_download_unassigned_patient_files(api):
    http, set_member = api
    doctor_a = f"doctor-{uuid.uuid4()}"
    doctor_b = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_a)
    await seed_doctor(doctor_b)
    patient = await create_patient(http, set_member, doctor_a)

    file_id = str(uuid.uuid4())
    await db.files.insert_one({
        "id": file_id,
        "patient_id": patient["id"],
        "patient_name": patient["full_name"],
        "category": "other",
        "storage_path": "synthetic/nonexistent-object.pdf",
        "original_filename": "synthetic-document.pdf",
        "content_type": "application/pdf",
        "size": 128,
        "is_deleted": False,
        "uploaded_by": doctor_a,
        "uploaded_by_name": "Synthetic uploader",
        "created_at": datetime.now(timezone.utc),
    })

    set_member("doctor", doctor_b)
    download = await http.get(f"/api/files/{file_id}/download")
    missing = await http.get(f"/api/files/{uuid.uuid4()}/download")
    delete = await http.delete(f"/api/files/{file_id}")

    assert download.status_code == 404
    assert missing.status_code == 404
    assert download.json()["detail"] == missing.json()["detail"] == "File not found"
    assert delete.status_code == 404
    assert delete.json()["detail"] == "File not found"

    # The object store lookup is only reached after patient-scope authorization.
    record = await db.files.find_one({"id": file_id})
    assert record is not None and record["is_deleted"] is False


@pytest.mark.asyncio(loop_scope="module")
async def test_authorized_file_download_is_audited_and_denied_download_is_not(api, monkeypatch):
    http, set_member = api
    doctor_a = f"doctor-{uuid.uuid4()}"
    doctor_b = f"doctor-{uuid.uuid4()}"
    await seed_doctor(doctor_a)
    await seed_doctor(doctor_b)
    patient = await create_patient(http, set_member, doctor_a)
    file_id = str(uuid.uuid4())
    await db.files.insert_one({
        "id": file_id,
        "patient_id": patient["id"],
        "patient_name": patient["full_name"],
        "category": "imaging",
        "storage_path": "synthetic/stub-object.pdf",
        "original_filename": "synthetic-imaging.pdf",
        "content_type": "application/pdf",
        "size": 27,
        "is_deleted": False,
        "uploaded_by": doctor_a,
        "uploaded_by_name": "Synthetic uploader",
        "created_at": datetime.now(timezone.utc),
    })

    from routers import files as files_router
    monkeypatch.setattr(
        files_router,
        "get_object",
        lambda _path: (b"%PDF-synthetic-document", "application/pdf"),
    )

    set_member("doctor", doctor_a)
    authorized = await http.get(f"/api/files/{file_id}/download")
    assert authorized.status_code == 200, authorized.text
    assert authorized.content == b"%PDF-synthetic-document"
    assert authorized.headers["x-content-type-options"] == "nosniff"

    success_audit = await db.audit_logs.find_one({
        "actor_id": doctor_a, "action": "download", "entity": "file", "entity_id": file_id,
    })
    assert success_audit is not None
    assert success_audit["details"] == {
        "patient_id": patient["id"],
        "category": "imaging",
        "size": 27,
        "content_type": "application/pdf",
    }

    set_member("doctor", doctor_b)
    denied = await http.get(f"/api/files/{file_id}/download")
    assert denied.status_code == 404
    assert denied.json()["detail"] == "File not found"
    denied_audit = await db.audit_logs.find_one({
        "actor_id": doctor_b, "action": "download", "entity": "file", "entity_id": file_id,
    })
    assert denied_audit is None

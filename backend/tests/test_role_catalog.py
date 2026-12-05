from lib.auth import ROLES, effective_role

def test_six_assessment_roles_are_registered():
    assert set(ROLES) == {"admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer"}
    assert effective_role("lab_technician") == "lab_technician"
    assert effective_role("billing_officer") == "billing_officer"

def test_unknown_role_falls_back_to_restricted_front_desk():
    assert effective_role("unexpected_role") == "front_desk"


import pytest
from fastapi import HTTPException

from routers.patients import list_patients, dashboard, _patient_or_404
from routers.appointments import list_appointments, _appt_or_404
from routers.files import list_all_files, _get_patient_for_file
from routers.resources import list_departments, list_wards, list_beds, list_doctor_availability
from routers.users import list_staff


@pytest.mark.parametrize("role", ["lab_technician", "billing_officer"])
@pytest.mark.asyncio
async def test_nonclinical_roles_cannot_read_patient_or_operational_directories(role):
    member = {"user_id": "synthetic-user", "role": role}
    denied_calls = [
        lambda: list_patients(member=member),
        lambda: dashboard(member=member),
        lambda: _patient_or_404("synthetic-patient", member),
        lambda: list_appointments(member=member),
        lambda: _appt_or_404("synthetic-appointment", member),
        lambda: list_all_files(member=member),
        lambda: _get_patient_for_file("synthetic-patient", member),
        lambda: list_departments(member=member),
        lambda: list_wards(member=member),
        lambda: list_beds(member=member),
        lambda: list_doctor_availability(member=member),
        lambda: list_staff(member=member),
    ]
    for call in denied_calls:
        with pytest.raises(HTTPException) as error:
            await call()
        assert error.value.status_code == 403


from routers.patients import create_patient, update_patient, change_patient_status, add_note
from routers.appointments import create_appointment, change_appointment_status, reschedule_appointment
from routers.clinical import (
    create_prescription, create_lab_order, list_admissions, admit_patient,
    discharge_patient, list_invoices, billing_patient_lookup,
)
from routers.consents import list_consents, record_consent, revoke_consent
from routers.fhir import export_patient_everything
from routers.waitlist import list_waitlist, add_waitlist_entry, transition_waitlist
from routers.analytics import operational_analytics
from routers.operations import report_summary, list_audit_logs


@pytest.mark.parametrize("role", ["lab_technician", "billing_officer"])
@pytest.mark.asyncio
async def test_nonclinical_roles_are_denied_from_patient_and_clinical_write_routes(role):
    member = {"user_id": "synthetic-user", "role": role}
    denied_calls = [
        lambda: create_patient(None, member),
        lambda: update_patient("synthetic-patient", None, member),
        lambda: change_patient_status("synthetic-patient", None, member),
        lambda: add_note("synthetic-patient", None, member),
        lambda: create_appointment(None, member),
        lambda: change_appointment_status("synthetic-appointment", None, member),
        lambda: reschedule_appointment("synthetic-appointment", None, member),
        lambda: create_prescription(None, member),
        lambda: create_lab_order(None, member),
        lambda: list_admissions(member=member),
        lambda: admit_patient(None, member),
        lambda: discharge_patient("synthetic-admission", member),
        lambda: list_consents("synthetic-patient", member),
        lambda: record_consent("synthetic-patient", None, member),
        lambda: revoke_consent("synthetic-patient", "interoperability", member),
        lambda: export_patient_everything("synthetic-patient", member),
        lambda: list_waitlist(member=member),
        lambda: add_waitlist_entry(None, member),
        lambda: transition_waitlist("synthetic-entry", None, member),
        lambda: operational_analytics(member=member),
        lambda: report_summary(member=member),
        lambda: list_audit_logs(member=member),
    ]
    for call in denied_calls:
        with pytest.raises(HTTPException) as error:
            await call()
        assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_laboratory_role_cannot_use_billing_endpoints():
    member = {"user_id": "synthetic-lab-user", "role": "lab_technician"}
    for call in (
        lambda: list_invoices(member=member),
        lambda: billing_patient_lookup(q="synthetic", member=member),
    ):
        with pytest.raises(HTTPException) as error:
            await call()
        assert error.value.status_code == 403


@pytest.mark.asyncio
async def test_billing_role_cannot_use_laboratory_queue_endpoint_for_writes():
    from routers.clinical import create_lab_order
    member = {"user_id": "synthetic-billing-user", "role": "billing_officer"}
    with pytest.raises(HTTPException) as error:
        await create_lab_order(None, member)
    assert error.value.status_code == 403


from lib.auth import ensure_patient_access


def test_doctor_patient_scope_returns_non_enumerating_404_for_unassigned_record():
    patient = {"id": "synthetic-patient-001", "assigned_doctor_id": "doctor-a"}
    ensure_patient_access({"user_id": "doctor-a", "role": "doctor"}, patient)
    with pytest.raises(HTTPException) as error:
        ensure_patient_access({"user_id": "doctor-b", "role": "doctor"}, patient)
    assert error.value.status_code == 404
    assert error.value.detail == "Patient not found"

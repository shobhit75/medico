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

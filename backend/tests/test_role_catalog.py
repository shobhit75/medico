from lib.auth import ROLES, effective_role

def test_six_assessment_roles_are_registered():
    assert set(ROLES) == {"admin", "doctor", "nurse", "front_desk", "lab_technician", "billing_officer"}
    assert effective_role("lab_technician") == "lab_technician"
    assert effective_role("billing_officer") == "billing_officer"

def test_unknown_role_falls_back_to_restricted_front_desk():
    assert effective_role("unexpected_role") == "front_desk"

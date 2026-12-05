from datetime import datetime, timezone
from postgres.preflight import validate_snapshot


def test_preflight_accepts_consistent_synthetic_relational_dataset():
    report = validate_snapshot({
        "users": [{"user_id":"doctor-1","role":"doctor"}],
        "departments": [{"id":"d-1","code":"CARD","name":"Cardiology","description":"Synthetic department"}],
        "wards": [{"id":"w-1","department_id":"d-1","name":"Ward A","description":"Synthetic ward"}],
        "beds": [{"id":"b-1","ward_id":"w-1","code":"A-01","category":"general"}],
        "patients": [{
            "id":"p-1","mrn":"MC-001","dob":"1990-01-01","sex":"female",
            "status":"active","assigned_doctor_id":"doctor-1"
        }],
        "appointments": [{
            "id":"a-1","patient_id":"p-1","doctor_id":"doctor-1",
            "scheduled_at":datetime.now(timezone.utc),"status":"scheduled"
        }],
        "lab_orders": [{"patient_id":"p-1","status":"ordered"}],
        "appointment_waitlist": [{"patient_id":"p-1","status":"waiting"}],
        "admissions": [{"patient_id":"p-1","status":"admitted","ward_id":"w-1","bed_id":"b-1"}],
        "invoices": [{"patient_id":"p-1","status":"issued","currency":"INR","total_minor":1000,"amount_paid_minor":0}],
        "prescriptions": [{"patient_id":"p-1","prescriber_id":"doctor-1"}],
        "consents": [{"patient_id":"p-1","scope":"interoperability"}],
        "files": [{"patient_id":"p-1"}],
        "events": [{"patient_id":"p-1","author_id":"doctor-1"}],
        "doctor_availability": [{"doctor_id":"doctor-1","weekday":1,"start_time":"09:00","end_time":"17:00","slot_minutes":30}],
        "notifications": [{"user_id":"doctor-1"}],
        "audit_logs": [{"actor_id":"doctor-1"}],
    })
    assert report["ready_for_review"] is True
    assert report["violation_total"] == 0
    assert report["source_counts"]["patients"] == 1


def test_preflight_reports_reference_and_data_quality_issues_without_ids():
    report = validate_snapshot({
        "users": [{"user_id":"nurse-1","role":"nurse"}],
        "departments": [{"id":"d-1","code":"DUP","name":"Department"}],
        "wards": [{"id":"w-1","department_id":"missing-department","name":"Ward"}],
        "beds": [{"id":"b-1","ward_id":"missing-ward","code":"B-1","category":"invalid"}],
        "patients": [
            {"id":"p-1","mrn":"DUP","dob":"bad-date","sex":"unknown","status":"broken","assigned_doctor_id":"missing-doctor"},
            {"id":"p-2","mrn":"DUP","dob":"1990-01-01","sex":"female","status":"active"},
        ],
        "appointments": [{
            "id":"a-1","patient_id":"missing-patient","doctor_id":"missing-doctor",
            "scheduled_at":"not-a-date","status":"unexpected"
        }],
        "lab_orders": [{"patient_id":"missing-patient","status":"bogus"}],
        "appointment_waitlist": [{"patient_id":"p-1","status":"booked","appointment_id":"missing-appointment"}],
        "admissions": [{"patient_id":"missing-patient","status":"admitted","bed_id":"missing-bed","ward_id":"missing-ward"}],
        "invoices": [{"patient_id":"missing-patient","status":"issued","currency":"XXX","total_minor":10,"amount_paid_minor":11}],
        "prescriptions": [{"patient_id":"missing-patient","prescriber_id":"missing-doctor"}],
        "consents": [{"patient_id":"missing-patient","scope":"unknown"}],
        "files": [{"patient_id":"missing-patient"}],
        "events": [{"patient_id":"missing-patient","author_id":"missing-user"}],
        "doctor_availability": [{"doctor_id":"missing-doctor","weekday":8,"start_time":"17:00","end_time":"09:00","slot_minutes":5}],
        "notifications": [{"user_id":"missing-user"}],
        "audit_logs": [{"actor_id":"missing-user"}],
    })
    assert report["ready_for_review"] is False
    assert report["violation_total"] > 10
    assert "patient_duplicate_mrn" in report["violations"]
    assert "appointment_unknown_patient" in report["violations"]
    assert "invoice_invalid_minor_unit_amounts" in report["violations"]
    assert "event_unknown_patient" in report["violations"]
    assert "availability_unknown_clinician" in report["violations"]
    assert "notification_unknown_user" in report["violations"]
    assert "ward_unknown_department" in report["violations"]
    assert "bed_unknown_ward" in report["violations"]
    assert "bed_invalid_category" in report["violations"]
    assert "admission_unknown_bed" in report["violations"]
    assert "DUP" not in str(report)
    assert "missing-patient" not in str(report)

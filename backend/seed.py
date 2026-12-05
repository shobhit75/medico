"""MediCore demo seed — realistic patients, timeline events and appointments.
Run: cd /app/backend && python seed.py  (idempotent: no-ops when patients exist)"""

import asyncio
from datetime import datetime, timedelta, timezone

from lib.db import db, ensure_indexes

UTC = timezone.utc


def at(hours: float, base: datetime) -> datetime:
    return base + timedelta(hours=hours)


PATIENTS = [
    dict(mrn="MC-2026-1001", full_name="Amara Okafor", dob="1982-03-14", sex="female", phone="+234 802 555 0147",
         email="amara.okafor@example.com", address="12 Palm Grove Rd, Lagos", blood_group="O+",
         allergies="Penicillin", chronic_conditions="Hypertension", primary_diagnosis="Stage 2 hypertension, uncontrolled",
         status="active", urgent=True),
    dict(mrn="MC-2026-1002", full_name="Liam Fitzgerald", dob="1969-11-02", sex="male", phone="+1 415 555 0193",
         email="liam.fitzgerald@example.com", address="88 Marina Blvd, San Francisco", blood_group="A-",
         allergies="", chronic_conditions="Type 2 diabetes", primary_diagnosis="Diabetic foot ulcer, left",
         status="active", urgent=False),
    dict(mrn="MC-2026-1003", full_name="Sofia Marino", dob="2017-06-21", sex="female", phone="+39 340 555 0112",
         email="marino.family@example.com", address="Via Roma 14, Milan", blood_group="B+",
         allergies="Peanuts (anaphylaxis)", chronic_conditions="Mild asthma", primary_diagnosis="Acute asthma exacerbation",
         status="intake", urgent=True),
    dict(mrn="MC-2026-1004", full_name="Henrik Sorensen", dob="1955-01-30", sex="male", phone="+45 20 555 033",
         email="henrik.sorensen@example.com", address="Strandvejen 9, Copenhagen", blood_group="AB+",
         allergies="Latex", chronic_conditions="Atrial fibrillation; osteoarthritis",
         primary_diagnosis="Elective total hip replacement — pre-op cleared", status="intake", urgent=False),
    dict(mrn="MC-2026-1005", full_name="Priya Raghavan", dob="1994-09-08", sex="female", phone="+91 98 555 20777",
         email="priya.raghavan@example.com", address="MG Road 42, Bengaluru", blood_group="O-",
         allergies="", chronic_conditions="Hypothyroidism", primary_diagnosis="Post-partum thyroiditis — stable",
         status="discharged", urgent=False),
    dict(mrn="MC-2026-1006", full_name="Daniel Mbeki", dob="1978-12-19", sex="male", phone="+27 71 555 0912",
         email="daniel.mbeki@example.com", address="14 Acacia St, Cape Town", blood_group="A+",
         allergies="Sulfa drugs", chronic_conditions="HIV (ART, viral load suppressed)",
         primary_diagnosis="Community-acquired pneumonia", status="active", urgent=False),
]

NOTES = {
    "MC-2026-1001": [
        ("Blood pressure 168/102 on repeat reading. Patient reports headaches and blurred vision. "
         "Adherent to amlodipine but missed doses over the holidays. Upped dose, recheck in 48h.", "review"),
        ("BP 152/94 — trending down. No visual changes today. Continue plan, reinforce adherence.", "follow-up"),
    ],
    "MC-2026-1002": [
        ("Foot ulcer 2x2 cm, clean base, no osteomyelitis on X-ray. Wound care daily, offload boot fitted.", "review"),
        ("Wound granulating well. HbA1c from last month 8.1% — endocrinology referral sent.", "follow-up"),
    ],
    "MC-2026-1003": [
        ("Salbutamol nebs x3 with good response, sats 97% on room air. Parents trained on spacer technique.", "review"),
    ],
    "MC-2026-1006": [
        ("CXR shows right lower lobe consolidation. Started co-amoxiclav (sulfa allergy noted — avoided TMP-SMX). "
         "CRP 96. Review in 24h.", "review"),
    ],
}

APPOINTMENTS = [
    # hours-from-now offsets, reason, status
    (1.5, "Hypertension review — repeat BP check", "scheduled"),
    (3.0, "Diabetic foot ulcer dressing", "checked_in"),
    (5.5, "Paediatric asthma follow-up", "scheduled"),
    (7.0, "Pre-op anaesthesia assessment", "scheduled"),
    (26.0, "Pneumonia review — repeat CRP", "scheduled"),
    (-3.0, "Thyroid function review", "completed"),
    (48.0, "Cardiology echo referral", "scheduled"),
]

DOCTORS = ["Dr. Rajesh Patel", "Dr. Elena Vasquez", "Dr. Naomi Osei"]


async def seed() -> None:
    if await db.patients.count_documents({}) > 0:
        print("Seed skipped — patients already exist")
        return

    now = datetime.now(UTC)
    patient_ids: dict[str, str] = {}

    for idx, p in enumerate(PATIENTS):
        doc = {
            **p,
            "assigned_doctor_id": "",
            "assigned_doctor_name": DOCTORS[idx % len(DOCTORS)],
            "created_by": "",
            "created_by_name": "Front Desk (seed)",
            "created_at": now - timedelta(days=7 - idx),
            "updated_at": now - timedelta(days=7 - idx),
        }
        pid = f"seed-patient-{idx + 1}"
        doc["id"] = pid
        await db.patients.insert_one(doc.copy())
        patient_ids[p["mrn"]] = pid

        timeline = [
            ("status_change", f"Patient registered — intake started ({p['mrn']})", 7 - idx),
        ]
        if p["status"] == "active":
            timeline.append(("status_change", "Care status changed: Intake → Active care", 5 - idx))
        if p["status"] == "discharged":
            timeline.append(("status_change", "Care status changed: Intake → Active care", 5))
            timeline.append(("status_change", "Care status changed: Active care → Discharged", 1))
        for type_, content, days_ago in timeline:
            await db.events.insert_one({
                "id": f"seed-ev-{p['mrn']}-{len(patient_ids)}-{days_ago}-{type_}-{content[:12]}",
                "patient_id": pid, "patient_name": p["full_name"], "type": type_, "content": content,
                "author_id": "", "author_name": DOCTORS[idx % len(DOCTORS)], "meta": {},
                "created_at": now - timedelta(days=days_ago),
            })
        for i, (content, kind) in enumerate(NOTES.get(p["mrn"], [])):
            await db.events.insert_one({
                "id": f"seed-note-{p['mrn']}-{i}",
                "patient_id": pid, "patient_name": p["full_name"], "type": "note", "content": content,
                "author_id": "", "author_name": DOCTORS[idx % len(DOCTORS)], "meta": {},
                "created_at": now - timedelta(days=4 - idx, hours=i * 6),
            })

    for i, (hours, reason, status) in enumerate(APPOINTMENTS):
        pid = list(patient_ids.values())[i % len(patient_ids)]
        patient = next(p for p in PATIENTS if patient_ids[p["mrn"]] == pid)
        appt = {
            "id": f"seed-appt-{i + 1}",
            "patient_id": pid, "patient_name": patient["full_name"],
            "doctor_id": "", "doctor_name": DOCTORS[i % len(DOCTORS)],
            "scheduled_at": at(hours, now).replace(minute=(i * 17) % 60, second=0, microsecond=0),
            "reason": reason, "status": status,
            "created_by": "", "created_by_name": "Front Desk (seed)",
            "created_at": now - timedelta(days=1),
        }
        await db.appointments.insert_one(appt.copy())

    print(f"Seeded {len(PATIENTS)} patients, {sum(len(v) for v in NOTES.values())} notes, "
          f"{len(APPOINTMENTS)} appointments")


async def main() -> None:
    await ensure_indexes()
    await seed()
    from lib.db import client
    client.close()


if __name__ == "__main__":
    asyncio.run(main())

"""Shared Mongo handle. Local development defaults to a local MongoDB instance."""
import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel

load_dotenv(Path(__file__).parent.parent / ".env")

MONGO_URL = os.getenv("MONGO_URL", "mongodb://127.0.0.1:27017")
DB_NAME = os.getenv("DB_NAME", "medicore")
client = AsyncIOMotorClient(MONGO_URL, serverSelectionTimeoutMS=5000, connectTimeoutMS=5000)
db = client[DB_NAME]
logger = logging.getLogger(__name__)

INDEXES: dict[str, list[IndexModel]] = {
    "users": [IndexModel([("user_id", ASCENDING)], name="user_id", unique=True)],
    "patients": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("mrn", ASCENDING)], name="mrn", unique=True),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
        IndexModel([("assigned_doctor_id", ASCENDING)], name="assigned_doctor"),
    ],
    "events": [IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created")],
    "appointments": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("scheduled_at", ASCENDING)], name="patient_sched"),
        IndexModel([("doctor_id", ASCENDING), ("scheduled_at", ASCENDING)], name="doctor_sched"),
        IndexModel([("status", ASCENDING), ("scheduled_at", ASCENDING)], name="status_sched"),
    ],
    "appointment_slot_locks": [
        IndexModel(
            [("doctor_id", ASCENDING), ("local_date", ASCENDING)],
            name="doctor_day",
            unique=True,
        ),
    ],
    "appointment_waitlist": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("status", ASCENDING), ("priority_rank", DESCENDING), ("created_at", ASCENDING)], name="waitlist_queue"),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_waitlist"),
    ],
    "consents": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("scope", ASCENDING), ("granted", ASCENDING), ("valid_until", ASCENDING)], name="patient_consent_lookup"),
    ],
    "files": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created"),
        IndexModel([("storage_path", ASCENDING)], name="storage_path"),
    ],
    "ai_messages": [IndexModel([("patient_id", ASCENDING), ("created_at", ASCENDING)], name="patient_created")],
    "prescriptions": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created"),
    ],
    "lab_orders": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created"),
        IndexModel([("status", ASCENDING), ("priority", ASCENDING)], name="status_priority"),
    ],
    "admissions": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel(
            [("patient_id", ASCENDING)], name="one_active_admission_per_patient", unique=True,
            partialFilterExpression={"status": "admitted"},
        ),
        IndexModel(
            [("ward", ASCENDING), ("bed", ASCENDING)], name="one_active_admission_per_bed", unique=True,
            partialFilterExpression={"status": "admitted"},
        ),
        IndexModel([("status", ASCENDING), ("admitted_at", DESCENDING)], name="status_admitted_at"),
    ],
    "invoices": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created"),
        IndexModel([("status", ASCENDING), ("created_at", DESCENDING)], name="status_created"),
    ],
    "departments": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("code", ASCENDING)], name="department_code", unique=True),
    ],
    "wards": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("department_id", ASCENDING), ("name", ASCENDING)], name="department_ward", unique=True),
    ],
    "beds": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("ward_id", ASCENDING), ("code", ASCENDING)], name="ward_bed_code", unique=True),
    ],
    "doctor_availability": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("doctor_id", ASCENDING), ("weekday", ASCENDING)], name="doctor_weekday", unique=True),
    ],
    "notifications": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("user_id", ASCENDING), ("read_at", ASCENDING), ("created_at", DESCENDING)], name="user_unread_created"),
    ],
    "integration_sandbox_messages": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("idempotency_key", ASCENDING)], name="sandbox_idempotency", unique=True),
    ],
    "audit_logs": [IndexModel([("entity", ASCENDING), ("entity_id", ASCENDING), ("created_at", DESCENDING)], name="entity_audit")],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:
                logger.error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)

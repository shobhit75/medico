"""Shared Mongo handle — import `client`/`db` from here (server.py, routers, seed.py)."""

import logging
import os
from pathlib import Path

from dotenv import load_dotenv
from motor.motor_asyncio import AsyncIOMotorClient
from pymongo import ASCENDING, DESCENDING, IndexModel

load_dotenv(Path(__file__).parent.parent / ".env")

mongo_url = os.environ["MONGO_URL"]
client = AsyncIOMotorClient(mongo_url)
db = client[os.environ["DB_NAME"]]

logger = logging.getLogger(__name__)

# One entry per collection: every field a route filters, sorts, or dedupes on. Applied by ensure_indexes() at startup.
INDEXES: dict[str, list[IndexModel]] = {
    "users": [IndexModel([("user_id", ASCENDING)], name="user_id", unique=True)],
    "patients": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("mrn", ASCENDING)], name="mrn"),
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
    "files": [
        IndexModel([("id", ASCENDING)], name="id", unique=True),
        IndexModel([("patient_id", ASCENDING), ("created_at", DESCENDING)], name="patient_created"),
        IndexModel([("storage_path", ASCENDING)], name="storage_path"),
    ],
    "ai_messages": [IndexModel([("patient_id", ASCENDING), ("created_at", ASCENDING)], name="patient_created")],
}


async def ensure_indexes() -> None:
    for collection, models in INDEXES.items():
        for model in models:  # one at a time so a bad spec skips only itself
            try:
                await db[collection].create_indexes([model])
            except Exception as exc:  # never block boot on an index; the log line names what to fix
                logger.error("ensure_indexes(%s.%s): %s", collection, model.document["name"], exc)

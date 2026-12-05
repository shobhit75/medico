"""Clinical document models (stored in Emergent object storage; records in Mongo)."""

import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field

from models.common import MongoAware


class FileRec(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    patient_name: str = ""
    category: Literal["lab_report", "prescription", "imaging", "consent", "other"] = "other"
    storage_path: str
    original_filename: str
    content_type: str = "application/octet-stream"
    size: int = 0
    is_deleted: bool = False
    uploaded_by: str = ""
    uploaded_by_name: str = ""
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))


class FileDelete(BaseModel):
    note: Optional[str] = None

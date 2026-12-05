"""AI assistant models: per-patient chat history and stream requests."""

import uuid
from datetime import datetime, timezone
from typing import Literal, Optional

from pydantic import BaseModel, Field

from models.common import MongoAware


class AiStreamRequest(BaseModel):
    intent: Literal["chat", "summary", "extract"] = "chat"
    question: str = ""
    file_id: Optional[str] = None


class AiMessage(MongoAware):
    id: str = Field(default_factory=lambda: str(uuid.uuid4()))
    patient_id: str
    role: Literal["user", "assistant"]
    content: str
    created_at: datetime = Field(default_factory=lambda: datetime.now(timezone.utc))

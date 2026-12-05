"""Shared Pydantic base: motor hands naive datetimes back from BSON — normalise to
aware UTC on read so Pydantic serialises with the offset and JS parses correctly."""

from datetime import datetime, timezone

from pydantic import BaseModel, field_validator


class MongoAware(BaseModel):
    @field_validator("*", mode="before")
    @classmethod
    def _naive_to_utc(cls, v):
        if isinstance(v, datetime) and v.tzinfo is None:
            return v.replace(tzinfo=timezone.utc)
        return v
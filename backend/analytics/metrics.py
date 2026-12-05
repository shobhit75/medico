"""Pure operational metric helpers; no patient-level payloads are returned."""
from __future__ import annotations
from datetime import datetime, timezone
from statistics import fmean
from typing import Iterable

def _utc(value: datetime) -> datetime:
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value.astimezone(timezone.utc)

def elapsed_minutes(start: datetime | None, end: datetime | None) -> float | None:
    if start is None or end is None:
        return None
    minutes=(_utc(end)-_utc(start)).total_seconds()/60
    return round(minutes,2) if minutes >= 0 else None

def average_minutes(values: Iterable[float]) -> float | None:
    data=list(values)
    return round(fmean(data),2) if data else None

def utilization_percent(used: int, capacity: int) -> float | None:
    if capacity <= 0:
        return None
    return round((used/capacity)*100,2)

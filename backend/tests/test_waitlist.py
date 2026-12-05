from datetime import datetime, timedelta, timezone
import pytest
from pydantic import ValidationError
from models.waitlist import WaitlistCreate, WAITLIST_TRANSITIONS

def test_waitlist_windows_must_be_timezone_aware():
    start = datetime.now(timezone.utc) + timedelta(days=1)
    end = start + timedelta(hours=2)
    with pytest.raises(ValidationError):
        WaitlistCreate(patient_id="p1", requested_from=start.replace(tzinfo=None), requested_until=end)
    request = WaitlistCreate(patient_id="p1", requested_from=start, requested_until=end)
    assert request.priority == "routine"

def test_waitlist_window_must_be_ordered_and_future():
    start = datetime.now(timezone.utc) + timedelta(days=1)
    with pytest.raises(ValidationError):
        WaitlistCreate(patient_id="p1", requested_from=start, requested_until=start - timedelta(minutes=1))
    with pytest.raises(ValidationError):
        WaitlistCreate(patient_id="p1", requested_from=start - timedelta(days=2), requested_until=start - timedelta(days=1))

def test_waitlist_state_graph_has_no_terminal_reopening():
    assert WAITLIST_TRANSITIONS["waiting"] == {"contacted", "cancelled"}
    assert WAITLIST_TRANSITIONS["contacted"] == {"waiting", "booked", "cancelled"}
    assert WAITLIST_TRANSITIONS["booked"] == set()
    assert WAITLIST_TRANSITIONS["cancelled"] == set()

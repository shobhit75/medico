from datetime import datetime,timedelta,timezone
from analytics.metrics import average_minutes,elapsed_minutes,utilization_percent

def test_elapsed_minutes_handles_naive_mongo_utc_and_negative():
 start=datetime(2026,1,1,10,0)
 assert elapsed_minutes(start,start+timedelta(minutes=12))==12.0
 assert elapsed_minutes(start,start-timedelta(seconds=1)) is None
 assert elapsed_minutes(None,start) is None

def test_average_and_utilization_are_defined_for_empty_and_zero_capacity():
 assert average_minutes([]) is None
 assert average_minutes([10,20])==15.0
 assert utilization_percent(3,4)==75.0
 assert utilization_percent(1,0) is None

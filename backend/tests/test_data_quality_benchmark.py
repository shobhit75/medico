import json
from pathlib import Path
import pytest
from clinical_data.cleaning import clean_lab_rows

FIXTURE = Path(__file__).parent / "fixtures" / "clinical_data_benchmark.json"

def test_synthetic_lab_benchmark_matches_expected_outputs():
    benchmark = json.loads(FIXTURE.read_text(encoding="utf-8"))
    result = clean_lab_rows(benchmark["rows"])
    assert result.metrics == benchmark["expected_metrics"]
    assert [issue.code for issue in result.issues] == benchmark["expected_issue_codes"]

    glucose, creatinine, pending = result.accepted
    assert glucose["result"] == pytest.approx(4.995)
    assert glucose["reference_low"] == pytest.approx(3.885)
    assert glucose["reference_high"] == pytest.approx(5.55)
    assert creatinine["result"] == pytest.approx(88.4)
    assert creatinine["reference_low"] == pytest.approx(53.04)
    assert creatinine["reference_high"] == pytest.approx(114.92)
    assert pending["result"] is None
    assert pending["quality_status"] == "pending"

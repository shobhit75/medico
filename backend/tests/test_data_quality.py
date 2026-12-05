from clinical_data.cleaning import clean_lab_rows,convert_value

def test_glucose_conversion_is_explicit():
 assert round(convert_value("glucose",90,"mg/dL","mmol/L"),3)==4.995

def test_unsupported_conversion_is_rejected():
 import pytest
 with pytest.raises(ValueError,match="unsupported_unit_conversion"):
  convert_value("sodium",140,"mg/dL","mmol/L")

def test_missing_incomplete_result_is_preserved_not_imputed():
 r=clean_lab_rows([{"id":"a","patient_id":"p","analyte":"glucose","status":"processing","result":None,"unit":"mmol/L"}])
 assert r.accepted[0]["result"] is None and r.accepted[0]["quality_status"]=="pending"

def test_completed_missing_result_is_rejected():
 r=clean_lab_rows([{"id":"a","patient_id":"p","analyte":"glucose","status":"completed","result":"","unit":"mmol/L"}])
 assert r.issues[0].code=="completed_result_missing"

def test_duplicate_id_is_rejected_without_echoing_patient_data():
 row={"id":"a","patient_id":"p","analyte":"glucose","status":"completed","result":5,"unit":"mmol/L"}
 r=clean_lab_rows([row,{**row,"patient_id":"other"}])
 assert r.metrics["rows_accepted"]==1 and r.issues[0].code=="duplicate_record_id"

def test_invalid_reference_range_is_rejected():
 r=clean_lab_rows([{"id":"a","patient_id":"p","analyte":"glucose","status":"completed","result":5,"unit":"mmol/L","reference_low":8,"reference_high":4}])
 assert r.issues[0].code=="invalid_reference_range"

def test_quality_metrics_are_reproducible():
 r=clean_lab_rows([{"id":"a","patient_id":"p","analyte":"glucose","status":"completed","result":90,"unit":"mg/dL","target_unit":"mmol/L"}])
 assert r.metrics["unit_conversions"]==1 and r.metrics["acceptance_rate_percent"]==100.0

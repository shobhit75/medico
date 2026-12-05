from clinical_data.cleaning import clean_lab_rows

def test_reference_ranges_are_converted_with_the_result_units():
    result = clean_lab_rows([{
        "id":"a","patient_id":"p","analyte":"glucose","status":"completed",
        "result":90,"unit":"mg/dL","target_unit":"mmol/L",
        "reference_low":70,"reference_high":100,
    }])
    row=result.accepted[0]
    assert round(row["result"],3)==4.995
    assert round(row["reference_low"],3)==3.885
    assert round(row["reference_high"],3)==5.55

"""Conservative lab dataset cleaning with explicit analyte-specific units."""
from __future__ import annotations
import math
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Iterable, Mapping

CONVERSIONS={
 ("glucose","mg/dL","mmol/L"):0.0555,
 ("cholesterol","mg/dL","mmol/L"):0.02586,
 ("creatinine","mg/dL","umol/L"):88.4,
 ("hemoglobin","g/dL","g/L"):10.0,
}
@dataclass(frozen=True)
class CleaningIssue:
 row_number:int
 code:str
@dataclass(frozen=True)
class CleaningResult:
 accepted:tuple[dict[str,Any],...]
 issues:tuple[CleaningIssue,...]
 metrics:dict[str,float|int]

def convert_value(analyte:str,value:float,source_unit:str,target_unit:str)->float:
 if not math.isfinite(value): raise ValueError("non_finite_value")
 if source_unit==target_unit: return value
 factor=CONVERSIONS.get((analyte.strip().lower(),source_unit,target_unit))
 if factor is None: raise ValueError("unsupported_unit_conversion")
 output=value*factor
 if not math.isfinite(output): raise ValueError("non_finite_value")
 return output

def clean_lab_rows(rows:Iterable[Mapping[str,Any]])->CleaningResult:
 accepted=[]; issues=[]; seen=set()
 total=missing=converted=valid=0
 for number,source in enumerate(rows,start=1):
  total+=1; row=dict(source)
  rid=str(row.get("id") or "").strip(); pid=str(row.get("patient_id") or "").strip()
  analyte=str(row.get("analyte") or "").strip().lower()
  status=str(row.get("status") or "").strip().lower()
  unit=str(row.get("unit") or "").strip(); target=str(row.get("target_unit") or unit).strip()
  result=row.get("result")
  if not rid or not pid or not analyte or not status:
   issues.append(CleaningIssue(number,"missing_required_field")); continue
  if rid in seen:
   issues.append(CleaningIssue(number,"duplicate_record_id")); continue
  seen.add(rid)
  observed=row.get("observed_at")
  if observed is not None:
   try:
    parsed=datetime.fromisoformat(str(observed).replace("Z","+00:00"))
    if parsed.tzinfo is None or parsed.utcoffset() is None: raise ValueError
   except (TypeError,ValueError):
    issues.append(CleaningIssue(number,"invalid_observed_at")); continue
  if result is None or (isinstance(result,str) and not result.strip()):
   missing+=1
   if status=="completed":
    issues.append(CleaningIssue(number,"completed_result_missing")); continue
   accepted.append({**row,"result":None,"unit":target,"quality_status":"pending"}); continue
  if not unit or not target:
   issues.append(CleaningIssue(number,"missing_unit")); continue
  try:
   numeric=float(result); value=convert_value(analyte,numeric,unit,target)
  except (TypeError,ValueError) as exc:
   code=str(exc) if str(exc) in {"non_finite_value","unsupported_unit_conversion"} else "invalid_numeric_result"
   issues.append(CleaningIssue(number,code)); continue
  try:
   low=convert_value(analyte,float(row["reference_low"]),unit,target) if row.get("reference_low") is not None else None
   high=convert_value(analyte,float(row["reference_high"]),unit,target) if row.get("reference_high") is not None else None
   if ((low is not None and not math.isfinite(low)) or (high is not None and not math.isfinite(high)) or
       (low is not None and high is not None and low>high)): raise ValueError
  except (TypeError,ValueError):
   issues.append(CleaningIssue(number,"invalid_reference_range")); continue
  valid+=1; converted+=int(unit!=target)
  accepted.append({**row,"result":value,"unit":target,"reference_low":low,"reference_high":high,"quality_status":"validated"})
 metrics={"rows_received":total,"rows_accepted":len(accepted),"rows_rejected":len(issues),
  "missing_results":missing,"validated_numeric_results":valid,"unit_conversions":converted,
  "acceptance_rate_percent":round(len(accepted)/total*100,2) if total else 100.0}
 return CleaningResult(tuple(accepted),tuple(issues),metrics)

"""Role-protected hospital operations: prescriptions, diagnostics, admissions and billing."""
import logging
import re
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notifications import notify_user
from models.clinical import (
    Admission, AdmissionCreate, Invoice, InvoiceCreate, LabOrder, LabOrderCreate,
    LabOrderUpdate, PaymentCreate, PaymentRecord, Prescription, PrescriptionCreate,
)
from models.patients import PatientEvent

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)
CLINICAL = {"admin", "doctor", "nurse"}
PRESCRIBE = {"admin", "doctor"}
BILLING = {"admin", "front_desk", "billing_officer"}
LAB_STAFF = CLINICAL | {"lab_technician"}


async def _patient(patient_id: str, member: dict | None = None) -> dict:
    patient = await db.patients.find_one({"id": patient_id})
    if patient is None:
        raise HTTPException(status_code=404, detail="Patient not found")
    if member is not None:
        ensure_patient_access(member, patient)
    return patient


def _require(member: dict, roles: set[str]) -> None:
    if member.get("role") not in roles:
        raise HTTPException(status_code=403, detail="Not allowed for your role")


async def _audit(member: dict, action: str, entity: str, entity_id: str, details: dict | None = None) -> None:
    """Append-only operational audit entry; never include full clinical payloads or secrets."""
    await db.audit_logs.insert_one({
        "actor_id": member.get("user_id", ""), "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": action, "entity": entity,
        "entity_id": entity_id, "details": details or {}, "created_at": datetime.now(timezone.utc),
    })


async def _event(patient: dict, member: dict, type_: str, content: str, meta: dict | None = None) -> None:
    record = PatientEvent(
        patient_id=patient["id"], patient_name=patient.get("full_name", ""),
        type=type_, content=content, author_id=member.get("user_id", ""),
        author_name=member.get("name", ""), meta=meta or {},
    )
    await db.events.insert_one(record.model_dump())
    doctor_id = patient.get("assigned_doctor_id", "")
    if doctor_id and doctor_id != member.get("user_id"):
        await notify_user(
            doctor_id, type_, "Clinical record updated",
            f"A {type_.replace('_', ' ')} update was added to an assigned patient record.",
            f"/patients/{patient['id']}",
        )


@router.get("/prescriptions", response_model=list[Prescription])
async def list_prescriptions(patient_id: str | None = None, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    query = {"patient_id": patient_id} if patient_id else {}
    if member["role"] == "doctor":
        assigned = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        query["patient_id"] = {"$in": assigned}
    docs = await db.prescriptions.find(query).sort("created_at", -1).to_list(500)
    return [Prescription(**doc) for doc in docs]


@router.post("/prescriptions", response_model=Prescription, status_code=201)
async def create_prescription(body: PrescriptionCreate, member: dict = Depends(current_member)):
    _require(member, PRESCRIBE)
    patient = await _patient(body.patient_id, member)
    if patient.get("status") == "discharged":
        raise HTTPException(status_code=409, detail="Cannot prescribe for a discharged patient")
    record = Prescription(
        patient_id=patient["id"], patient_name=patient["full_name"], diagnosis=body.diagnosis.strip(),
        items=body.items, prescriber_id=member["user_id"], prescriber_name=member.get("name", ""),
    )
    await db.prescriptions.insert_one(record.model_dump())
    await _event(patient, member, "prescription", f"Prescription issued with {len(record.items)} medication item(s)",
                 {"prescription_id": record.id})
    await _audit(member, "create", "prescription", record.id, {"patient_id": patient["id"], "item_count": len(record.items)})
    return record


@router.post("/prescriptions/{prescription_id}/discontinue", response_model=Prescription)
async def discontinue_prescription(prescription_id: str, member: dict = Depends(current_member)):
    _require(member, PRESCRIBE)
    now = datetime.now(timezone.utc)
    existing = await db.prescriptions.find_one({"id": prescription_id, "status": "issued"})
    if existing is None:
        raise HTTPException(status_code=404, detail="Issued prescription not found")
    patient = await _patient(existing["patient_id"], member)
    doc = await db.prescriptions.find_one_and_update(
        {"id": prescription_id, "status": "issued"},
        {"$set": {"status": "discontinued", "updated_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=409, detail="Prescription changed; refresh and retry")
    await _event(patient, member, "prescription", "Prescription discontinued", {"prescription_id": prescription_id})
    await _audit(member, "discontinue", "prescription", prescription_id)
    return Prescription(**doc)


@router.get("/lab-orders", response_model=list[LabOrder])
async def list_lab_orders(patient_id: str | None = None, status: str | None = None, member: dict = Depends(current_member)):
    _require(member, LAB_STAFF)
    query: dict = {}
    if patient_id:
        query["patient_id"] = patient_id
    if status in {"ordered", "collected", "processing", "completed", "cancelled"}:
        query["status"] = status
    if member["role"] == "doctor":
        assigned = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        query["patient_id"] = {"$in": assigned}
    docs = await db.lab_orders.find(query).sort("created_at", -1).to_list(500)
    return [LabOrder(**doc) for doc in docs]


@router.post("/lab-orders", response_model=LabOrder, status_code=201)
async def create_lab_order(body: LabOrderCreate, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    patient = await _patient(body.patient_id, member)
    order = LabOrder(
        patient_id=patient["id"], patient_name=patient["full_name"], test_name=body.test_name.strip(),
        specimen=body.specimen.strip(), priority=body.priority, notes=body.notes.strip(),
        ordered_by=member["user_id"], ordered_by_name=member.get("name", ""),
    )
    await db.lab_orders.insert_one(order.model_dump())
    await _event(patient, member, "lab_order", f"Diagnostic order placed: {order.test_name}",
                 {"lab_order_id": order.id, "priority": order.priority})
    await _audit(member, "create", "lab_order", order.id, {"patient_id": patient["id"], "priority": order.priority})
    return order


@router.patch("/lab-orders/{order_id}", response_model=LabOrder)
async def update_lab_order(order_id: str, body: LabOrderUpdate, member: dict = Depends(current_member)):
    _require(member, LAB_STAFF)
    updates = body.model_dump(exclude_unset=True, exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="Provide a status or result update")
    current = await db.lab_orders.find_one({"id": order_id})
    if current is None:
        raise HTTPException(status_code=404, detail="Lab order not found")
    patient = await _patient(current["patient_id"], member)
    transitions = {
        "ordered": {"collected", "cancelled"}, "collected": {"processing", "cancelled"},
        "processing": {"completed", "cancelled"}, "completed": set(), "cancelled": set(),
    }
    if "status" in updates and updates["status"] != current["status"] and updates["status"] not in transitions[current["status"]]:
        raise HTTPException(status_code=409, detail=f"Invalid lab status transition: {current['status']} → {updates['status']}")
    now = datetime.now(timezone.utc)
    updates["updated_at"] = now
    if updates.get("status") == "completed":
        updates["completed_at"] = now
    doc = await db.lab_orders.find_one_and_update(
        {"id": order_id, "status": current["status"]},
        {"$set": updates}, return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=409, detail="Lab order changed; refresh and retry")
    if updates.get("status"):
        await _event(patient, member, "lab_order", f"Diagnostic order status changed to {updates['status']}",
                     {"lab_order_id": order_id, "status": updates["status"]})
    elif "result_summary" in updates:
        await _event(patient, member, "lab_order", f"Diagnostic result recorded for {doc['test_name']}",
                     {"lab_order_id": order_id})
    await _audit(member, "update", "lab_order", order_id, {"changed_fields": sorted(updates)})
    return LabOrder(**doc)


@router.get("/admissions", response_model=list[Admission])
async def list_admissions(status: str | None = "admitted", member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    query = {"status": status} if status in {"admitted", "discharged"} else {}
    if member["role"] == "doctor":
        assigned = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        query["patient_id"] = {"$in": assigned}
    docs = await db.admissions.find(query).sort("admitted_at", -1).to_list(500)
    return [Admission(**doc) for doc in docs]


@router.post("/admissions", response_model=Admission, status_code=201)
async def admit_patient(body: AdmissionCreate, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    patient = await _patient(body.patient_id, member)
    if patient.get("status") == "discharged":
        raise HTTPException(status_code=409, detail="Reactivate the patient record before admission")
    active = await db.admissions.find_one({"patient_id": body.patient_id, "status": "admitted"})
    if active:
        raise HTTPException(status_code=409, detail="Patient already has an active admission")

    # When the hospital has configured its master directory, admission must use
    # a registered active ward and bed. Legacy deployments with no directory
    # configured can still enter the old text fields while they migrate.
    ward_query = {"name": {"$regex": f"^{re.escape(body.ward.strip())}$", "$options": "i"}, "active": True}
    ward = await db.wards.find_one(ward_query)
    configured_wards = await db.wards.count_documents({"active": True})
    if configured_wards and not ward:
        raise HTTPException(status_code=422, detail="Select a registered active ward")
    bed_record = None
    if ward:
        bed_record = await db.beds.find_one({
            "ward_id": ward["id"], "code": body.bed.strip().upper(), "active": True,
        })
        if not bed_record:
            raise HTTPException(status_code=422, detail="Select an active bed belonging to this ward")
    ward_name = ward["name"] if ward else body.ward.strip()
    bed_code = bed_record["code"] if bed_record else body.bed.strip()
    occupied_query = {"ward": ward_name, "bed": bed_code, "status": "admitted"}
    if await db.admissions.find_one(occupied_query):
        raise HTTPException(status_code=409, detail="That bed is already occupied")
    record = Admission(
        patient_id=patient["id"], patient_name=patient["full_name"], ward=ward_name,
        bed=bed_code, ward_id=ward["id"] if ward else "", bed_id=bed_record["id"] if bed_record else "",
        diagnosis=body.diagnosis.strip(), notes=body.notes.strip(),
        admitted_by=member["user_id"], admitted_by_name=member.get("name", ""),
    )
    try:
        await db.admissions.insert_one(record.model_dump())
    except DuplicateKeyError:
        raise HTTPException(status_code=409, detail="Patient or bed already has an active admission")
    await db.patients.update_one(
        {"id": patient["id"], "status": {"$ne": "discharged"}},
        {"$set": {"status": "active", "updated_at": record.admitted_at}},
    )
    await _event(patient, member, "admission", f"Admitted to {record.ward}, bed {record.bed}",
                 {"admission_id": record.id})
    await _audit(member, "admit", "admission", record.id, {"patient_id": patient["id"], "ward": record.ward, "bed": record.bed})
    return record


@router.post("/admissions/{admission_id}/discharge", response_model=Admission)
async def discharge_patient(admission_id: str, member: dict = Depends(current_member)):
    _require(member, {"admin", "doctor"})
    existing = await db.admissions.find_one({"id": admission_id, "status": "admitted"})
    if existing is None:
        raise HTTPException(status_code=404, detail="Active admission not found")
    patient_before = await _patient(existing["patient_id"], member)
    now = datetime.now(timezone.utc)
    doc = await db.admissions.find_one_and_update(
        {"id": admission_id, "status": "admitted"},
        {"$set": {"status": "discharged", "discharged_by": member["user_id"], "discharged_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Active admission not found")
    await db.patients.update_one(
        {"id": doc["patient_id"], "status": "active"},
        {"$set": {"status": "discharged", "updated_at": now}},
    )
    await _event(patient_before, member, "discharge", f"Discharged from {doc['ward']}, bed {doc['bed']}",
                 {"admission_id": admission_id})
    await _audit(member, "discharge", "admission", admission_id, {"patient_id": doc["patient_id"]})
    return Admission(**doc)


@router.get("/billing/patients")
async def billing_patient_lookup(q: str, member: dict = Depends(current_member)):
    _require(member, BILLING)
    term = q.strip()
    if len(term) < 2 or len(term) > 80:
        raise HTTPException(status_code=422, detail="Search text must contain 2–80 characters")
    safe = re.escape(term)
    docs = await db.patients.find(
        {"$or": [
            {"full_name": {"$regex": safe, "$options": "i"}},
            {"mrn": {"$regex": safe, "$options": "i"}},
        ]},
        {"_id": 0, "id": 1, "mrn": 1, "full_name": 1},
    ).sort("full_name", 1).to_list(50)
    # Record that a billing user searched the patient index without copying
    # the search term or patient identifiers into the audit trail.
    await _audit(member, "lookup", "patient_registry", "billing", {
        "query_length": len(term), "result_count": len(docs),
    })
    return docs


@router.get("/invoices", response_model=list[Invoice])
async def list_invoices(patient_id: str | None = None, member: dict = Depends(current_member)):
    _require(member, BILLING)
    query = {"patient_id": patient_id} if patient_id else {}
    docs = await db.invoices.find(query).sort("created_at", -1).to_list(500)
    return [Invoice(**doc) for doc in docs]


@router.post("/invoices", response_model=Invoice, status_code=201)
async def create_invoice(body: InvoiceCreate, member: dict = Depends(current_member)):
    _require(member, BILLING)
    patient = await _patient(body.patient_id, member)
    total = sum(line.quantity * line.unit_price_minor for line in body.lines)
    if total > 1_000_000_000:
        raise HTTPException(status_code=422, detail="Invoice total exceeds the allowed limit")
    invoice = Invoice(
        patient_id=patient["id"], patient_name=patient["full_name"], currency=body.currency,
        lines=body.lines, total_minor=total, due_date=body.due_date, notes=body.notes.strip(),
        created_by=member["user_id"], created_by_name=member.get("name", ""),
    )
    await db.invoices.insert_one(invoice.model_dump())
    await _event(patient, member, "billing", f"Draft invoice created: {invoice.currency} {invoice.total_minor / 100:.2f}",
                 {"invoice_id": invoice.id})
    await _audit(member, "create", "invoice", invoice.id, {"patient_id": patient["id"], "total_minor": total, "currency": body.currency})
    return invoice


@router.post("/invoices/{invoice_id}/issue", response_model=Invoice)
async def issue_invoice(invoice_id: str, member: dict = Depends(current_member)):
    _require(member, BILLING)
    doc = await db.invoices.find_one_and_update(
        {"id": invoice_id, "status": "draft"},
        {"$set": {"status": "issued", "updated_at": datetime.now(timezone.utc)}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=409, detail="Draft invoice not found or already issued")
    patient = await _patient(doc["patient_id"], member)
    await _event(patient, member, "billing", f"Invoice issued: {doc['currency']} {doc['total_minor'] / 100:.2f}",
                 {"invoice_id": invoice_id})
    await _audit(member, "issue", "invoice", invoice_id)
    return Invoice(**doc)


@router.post("/invoices/{invoice_id}/payments", response_model=Invoice, status_code=201)
async def record_payment(invoice_id: str, body: PaymentCreate, member: dict = Depends(current_member)):
    _require(member, BILLING)
    current = await db.invoices.find_one({"id": invoice_id})
    if current is None or current["status"] in {"draft", "void", "paid"}:
        raise HTTPException(status_code=404, detail="Payable invoice not found")
    outstanding = current["total_minor"] - current["amount_paid_minor"]
    if body.amount_minor > outstanding:
        raise HTTPException(status_code=409, detail="Payment exceeds the outstanding balance")
    payment = PaymentRecord(
        amount_minor=body.amount_minor, method=body.method, reference=body.reference.strip(),
        received_by=member["user_id"], received_by_name=member.get("name", ""),
    )
    new_paid = current["amount_paid_minor"] + payment.amount_minor
    new_status = "paid" if new_paid == current["total_minor"] else "part_paid"
    doc = await db.invoices.find_one_and_update(
        {"id": invoice_id, "amount_paid_minor": current["amount_paid_minor"], "status": current["status"]},
        {"$inc": {"amount_paid_minor": payment.amount_minor}, "$push": {"payments": payment.model_dump()},
         "$set": {"status": new_status, "updated_at": payment.received_at}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=409, detail="Invoice changed; refresh before retrying payment")
    patient = await _patient(doc["patient_id"], member)
    await _event(patient, member, "billing", f"Payment recorded: {doc['currency']} {payment.amount_minor / 100:.2f}",
                 {"invoice_id": invoice_id, "payment_id": payment.id})
    await _audit(member, "payment", "invoice", invoice_id, {"amount_minor": payment.amount_minor, "method": payment.method})
    return Invoice(**doc)

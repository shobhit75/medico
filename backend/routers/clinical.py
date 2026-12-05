"""Role-protected hospital operations: prescriptions, diagnostics, admissions and billing."""
import logging
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pymongo import ReturnDocument

from lib.auth import current_member
from lib.db import db
from models.clinical import (
    Admission, AdmissionCreate, Invoice, InvoiceCreate, LabOrder, LabOrderCreate,
    LabOrderUpdate, PaymentCreate, PaymentRecord, Prescription, PrescriptionCreate,
)

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

CLINICAL = {"admin", "doctor", "nurse"}
PRESCRIBE = {"admin", "doctor"}
BILLING = {"admin", "front_desk"}


async def _patient(patient_id: str) -> dict:
    patient = await db.patients.find_one({"id": patient_id})
    if patient is None:
        raise HTTPException(status_code=404, detail="Patient not found")
    return patient


async def _audit(member: dict, action: str, entity: str, entity_id: str, details: dict | None = None) -> None:
    """Append-only operational audit entry; never put secrets or full clinical payloads here."""
    await db.audit_logs.insert_one({
        "actor_id": member.get("user_id", ""),
        "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""),
        "action": action,
        "entity": entity,
        "entity_id": entity_id,
        "details": details or {},
        "created_at": datetime.now(timezone.utc),
    })


def _require(member: dict, roles: set[str]) -> None:
    if member.get("role") not in roles:
        raise HTTPException(status_code=403, detail="Not allowed for your role")


@router.get("/prescriptions", response_model=list[Prescription])
async def list_prescriptions(patient_id: str | None = None, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    query = {"patient_id": patient_id} if patient_id else {}
    docs = await db.prescriptions.find(query).sort("created_at", -1).to_list(500)
    return [Prescription(**doc) for doc in docs]


@router.post("/prescriptions", response_model=Prescription, status_code=201)
async def create_prescription(body: PrescriptionCreate, member: dict = Depends(current_member)):
    _require(member, PRESCRIBE)
    patient = await _patient(body.patient_id)
    if patient.get("status") == "discharged":
        raise HTTPException(status_code=409, detail="Cannot prescribe for a discharged patient")
    record = Prescription(
        patient_id=patient["id"], patient_name=patient["full_name"], diagnosis=body.diagnosis.strip(),
        items=body.items, prescriber_id=member["user_id"], prescriber_name=member.get("name", ""),
    )
    await db.prescriptions.insert_one(record.model_dump())
    await db.events.insert_one({
        "id": f"rx-{record.id}", "patient_id": patient["id"], "patient_name": patient["full_name"],
        "type": "prescription", "content": f"Prescription issued with {len(record.items)} medication item(s)",
        "author_id": member["user_id"], "author_name": member.get("name", ""), "meta": {"prescription_id": record.id},
        "created_at": record.created_at,
    })
    await _audit(member, "create", "prescription", record.id, {"patient_id": patient["id"], "item_count": len(record.items)})
    return record


@router.post("/prescriptions/{prescription_id}/discontinue", response_model=Prescription)
async def discontinue_prescription(prescription_id: str, member: dict = Depends(current_member)):
    _require(member, PRESCRIBE)
    now = datetime.now(timezone.utc)
    doc = await db.prescriptions.find_one_and_update(
        {"id": prescription_id, "status": "issued"},
        {"$set": {"status": "discontinued", "updated_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Issued prescription not found")
    await _audit(member, "discontinue", "prescription", prescription_id)
    return Prescription(**doc)


@router.get("/lab-orders", response_model=list[LabOrder])
async def list_lab_orders(patient_id: str | None = None, status: str | None = None, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    query: dict = {}
    if patient_id:
        query["patient_id"] = patient_id
    if status in {"ordered", "collected", "processing", "completed", "cancelled"}:
        query["status"] = status
    docs = await db.lab_orders.find(query).sort("created_at", -1).to_list(500)
    return [LabOrder(**doc) for doc in docs]


@router.post("/lab-orders", response_model=LabOrder, status_code=201)
async def create_lab_order(body: LabOrderCreate, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    patient = await _patient(body.patient_id)
    order = LabOrder(
        patient_id=patient["id"], patient_name=patient["full_name"], test_name=body.test_name.strip(),
        specimen=body.specimen.strip(), priority=body.priority, notes=body.notes.strip(),
        ordered_by=member["user_id"], ordered_by_name=member.get("name", ""),
    )
    await db.lab_orders.insert_one(order.model_dump())
    await _audit(member, "create", "lab_order", order.id, {"patient_id": patient["id"], "priority": order.priority})
    return order


@router.patch("/lab-orders/{order_id}", response_model=LabOrder)
async def update_lab_order(order_id: str, body: LabOrderUpdate, member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    updates = body.model_dump(exclude_unset=True, exclude_none=True)
    if not updates:
        raise HTTPException(status_code=422, detail="Provide a status or result update")
    current = await db.lab_orders.find_one({"id": order_id})
    if current is None:
        raise HTTPException(status_code=404, detail="Lab order not found")
    transitions = {
        "ordered": {"collected", "cancelled"}, "collected": {"processing", "cancelled"},
        "processing": {"completed", "cancelled"}, "completed": set(), "cancelled": set(),
    }
    if "status" in updates and updates["status"] != current["status"] and updates["status"] not in transitions[current["status"]]:
        raise HTTPException(status_code=409, detail=f"Invalid lab status transition: {current['status']} → {updates['status']}")
    if "result_summary" in updates and member["role"] not in {"admin", "doctor", "nurse"}:
        raise HTTPException(status_code=403, detail="Only clinical staff can enter results")
    now = datetime.now(timezone.utc)
    updates["updated_at"] = now
    if updates.get("status") == "completed":
        updates["completed_at"] = now
    doc = await db.lab_orders.find_one_and_update({"id": order_id}, {"$set": updates}, return_document=ReturnDocument.AFTER)
    await _audit(member, "update", "lab_order", order_id, {"changed_fields": sorted(updates)})
    return LabOrder(**doc)


@router.get("/admissions", response_model=list[Admission])
async def list_admissions(status: str | None = "admitted", member: dict = Depends(current_member)):
    _require(member, CLINICAL)
    query = {"status": status} if status in {"admitted", "discharged"} else {}
    docs = await db.admissions.find(query).sort("admitted_at", -1).to_list(500)
    return [Admission(**doc) for doc in docs]


@router.post("/admissions", response_model=Admission, status_code=201)
async def admit_patient(body: AdmissionCreate, member: dict = Depends(current_member)):
    _require(member, {"admin", "doctor", "nurse"})
    patient = await _patient(body.patient_id)
    active = await db.admissions.find_one({"patient_id": body.patient_id, "status": "admitted"})
    if active:
        raise HTTPException(status_code=409, detail="Patient already has an active admission")
    occupied = await db.admissions.find_one({"ward": body.ward.strip(), "bed": body.bed.strip(), "status": "admitted"})
    if occupied:
        raise HTTPException(status_code=409, detail="That bed is already occupied")
    record = Admission(
        patient_id=patient["id"], patient_name=patient["full_name"], ward=body.ward.strip(),
        bed=body.bed.strip(), diagnosis=body.diagnosis.strip(), notes=body.notes.strip(),
        admitted_by=member["user_id"], admitted_by_name=member.get("name", ""),
    )
    await db.admissions.insert_one(record.model_dump())
    await db.patients.update_one({"id": patient["id"]}, {"$set": {"status": "active", "updated_at": record.admitted_at}})
    await db.events.insert_one({
        "id": f"admission-{record.id}", "patient_id": patient["id"], "patient_name": patient["full_name"],
        "type": "admission", "content": f"Admitted to {record.ward}, bed {record.bed}",
        "author_id": member["user_id"], "author_name": member.get("name", ""), "meta": {"admission_id": record.id},
        "created_at": record.admitted_at,
    })
    await _audit(member, "admit", "admission", record.id, {"patient_id": patient["id"], "ward": record.ward, "bed": record.bed})
    return record


@router.post("/admissions/{admission_id}/discharge", response_model=Admission)
async def discharge_patient(admission_id: str, member: dict = Depends(current_member)):
    _require(member, {"admin", "doctor"})
    now = datetime.now(timezone.utc)
    doc = await db.admissions.find_one_and_update(
        {"id": admission_id, "status": "admitted"},
        {"$set": {"status": "discharged", "discharged_by": member["user_id"], "discharged_at": now}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=404, detail="Active admission not found")
    await _audit(member, "discharge", "admission", admission_id, {"patient_id": doc["patient_id"]})
    return Admission(**doc)


@router.get("/invoices", response_model=list[Invoice])
async def list_invoices(patient_id: str | None = None, member: dict = Depends(current_member)):
    _require(member, BILLING)
    query = {"patient_id": patient_id} if patient_id else {}
    docs = await db.invoices.find(query).sort("created_at", -1).to_list(500)
    return [Invoice(**doc) for doc in docs]


@router.post("/invoices", response_model=Invoice, status_code=201)
async def create_invoice(body: InvoiceCreate, member: dict = Depends(current_member)):
    _require(member, BILLING)
    patient = await _patient(body.patient_id)
    total = sum(line.quantity * line.unit_price_minor for line in body.lines)
    if total > 1000000000:
        raise HTTPException(status_code=422, detail="Invoice total exceeds the allowed limit")
    invoice = Invoice(
        patient_id=patient["id"], patient_name=patient["full_name"], currency=body.currency,
        lines=body.lines, total_minor=total, due_date=body.due_date, notes=body.notes.strip(),
        created_by=member["user_id"], created_by_name=member.get("name", ""),
    )
    await db.invoices.insert_one(invoice.model_dump())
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
    # Conditional update prevents concurrent payments from overwriting one another.
    doc = await db.invoices.find_one_and_update(
        {"id": invoice_id, "amount_paid_minor": current["amount_paid_minor"], "status": current["status"]},
        {"$inc": {"amount_paid_minor": payment.amount_minor}, "$push": {"payments": payment.model_dump()},
         "$set": {"status": new_status, "updated_at": payment.received_at}},
        return_document=ReturnDocument.AFTER,
    )
    if doc is None:
        raise HTTPException(status_code=409, detail="Invoice changed; refresh before retrying payment")
    await _audit(member, "payment", "invoice", invoice_id, {"amount_minor": payment.amount_minor, "method": payment.method})
    return Invoice(**doc)

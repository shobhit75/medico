"""Clinical document storage with authenticated access and strict upload validation."""
import json
import logging
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from starlette.concurrency import run_in_threadpool

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from lib.notifications import notify_user
from models.files import FileRec
from routers.patients import add_event
from storage import APP_NAME, get_object, put_object

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

MAX_BYTES = 20 * 1024 * 1024
MIME_TYPES: dict[str, str] = {
    "pdf": "application/pdf", "txt": "text/plain", "csv": "text/csv",
    "json": "application/json", "md": "text/markdown",
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
}
CATEGORIES = ("lab_report", "prescription", "imaging", "consent", "other")
ClinicalCategory = Literal["lab_report", "prescription", "imaging", "consent", "other"]


def _doc_text(data: bytes, content_type: str, filename: str) -> str:
    """Best-effort extraction for selectable-text PDFs and allow-listed text documents."""
    if content_type == "application/pdf" or filename.lower().endswith(".pdf"):
        try:
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            if reader.is_encrypted:
                return ""
            return "\n".join((page.extract_text() or "") for page in reader.pages).strip()
        except Exception:
            return ""
    if content_type.startswith("text/") or content_type in {"application/json"}:
        return data.decode("utf-8", errors="replace").strip()
    return ""


def _validate_payload(ext: str, data: bytes) -> None:
    """Reject extension-spoofed and malformed files before sending them to object storage."""
    if ext == "pdf":
        if not data.startswith(b"%PDF-"):
            raise HTTPException(status_code=415, detail="The uploaded file is not a valid PDF")
        try:
            import io
            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data), strict=True)
            if reader.is_encrypted:
                raise HTTPException(status_code=415, detail="Encrypted PDFs are not accepted")
            if len(reader.pages) > 300:
                raise HTTPException(status_code=413, detail="PDF exceeds the 300-page limit")
        except HTTPException:
            raise
        except Exception:
            raise HTTPException(status_code=415, detail="The uploaded PDF could not be validated")
    elif ext == "png" and not data.startswith(b"\x89PNG\r\n\x1a\n"):
        raise HTTPException(status_code=415, detail="PNG file signature is invalid")
    elif ext in {"jpg", "jpeg"} and not data.startswith(b"\xff\xd8\xff"):
        raise HTTPException(status_code=415, detail="JPEG file signature is invalid")
    elif ext == "webp" and not (data.startswith(b"RIFF") and data[8:12] == b"WEBP"):
        raise HTTPException(status_code=415, detail="WebP file signature is invalid")
    elif ext in {"txt", "csv", "md", "json"}:
        try:
            decoded = data.decode("utf-8-sig", errors="strict")
        except UnicodeDecodeError:
            raise HTTPException(status_code=415, detail="Text documents must use UTF-8 encoding")
        if ext == "json":
            try:
                json.loads(decoded)
            except json.JSONDecodeError:
                raise HTTPException(status_code=415, detail="The JSON document is malformed")


async def _get_patient_for_file(patient_id: str, member: dict) -> dict:
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access clinical documents")
    patient = await db.patients.find_one({"id": patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    ensure_patient_access(member, patient)
    return patient


@router.post(
    "/patients/{patient_id}/files",
    response_model=FileRec,
    response_model_exclude={"storage_path"},
    status_code=201,
)
async def upload_file(
    patient_id: str,
    file: UploadFile = File(...),
    category: ClinicalCategory = Form("other"),
    member: dict = Depends(current_member),
):
    if member["role"] not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Not allowed for your role")
    patient = await _get_patient_for_file(patient_id, member)
    filename = Path(file.filename or "upload").name
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    if ext not in MIME_TYPES:
        raise HTTPException(status_code=415, detail="Unsupported document type")
    expected_type = MIME_TYPES[ext]
    supplied_type = (file.content_type or "").lower()
    if supplied_type and supplied_type not in {expected_type, "application/octet-stream"}:
        raise HTTPException(status_code=415, detail="File extension and content type do not match")
    data = await file.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="File is too large (20 MB limit)")
    if not data:
        raise HTTPException(status_code=422, detail="The selected file is empty")
    await run_in_threadpool(_validate_payload, ext, data)
    content_type = expected_type
    path = f"{APP_NAME}/patients/{patient_id}/{uuid.uuid4()}.{ext}"
    result = await run_in_threadpool(put_object, path, data, content_type)
    record = FileRec(
        patient_id=patient_id, patient_name=patient.get("full_name", ""), category=category,
        storage_path=result["path"], original_filename=filename, content_type=content_type,
        size=result["size"], uploaded_by=member["user_id"], uploaded_by_name=member.get("name", ""),
    )
    await db.files.insert_one(record.model_dump())
    await db.audit_logs.insert_one({
        "actor_id": member["user_id"], "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "upload", "entity": "file",
        "entity_id": record.id, "details": {"patient_id": patient_id, "category": category, "size": record.size},
        "created_at": record.created_at,
    })
    doctor_id = patient.get("assigned_doctor_id", "")
    if doctor_id and doctor_id != member.get("user_id"):
        await notify_user(doctor_id, "document", "Patient document uploaded", "A document was added to an assigned patient record.", f"/patients/{patient_id}")
    await add_event(
        patient, "document", f"Document uploaded: {record.original_filename} ({record.category.replace('_', ' ')})",
        member, meta={"file_id": record.id, "category": record.category},
    )
    return record


@router.get(
    "/patients/{patient_id}/files",
    response_model=list[FileRec],
    response_model_exclude={"storage_path"},
)
async def list_files(patient_id: str, member: dict = Depends(current_member)):
    await _get_patient_for_file(patient_id, member)
    docs = await db.files.find(
        {"patient_id": patient_id, "is_deleted": False}
    ).sort("created_at", -1).to_list(500)
    return [FileRec(**doc) for doc in docs]


@router.get("/files", response_model=list[FileRec], response_model_exclude={"storage_path"})
async def list_all_files(category: Optional[str] = None, member: dict = Depends(current_member)):
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access clinical documents")
    query: dict = {"is_deleted": False}
    if category in CATEGORIES:
        query["category"] = category
    if member["role"] == "doctor":
        patient_ids = await db.patients.distinct("id", {"assigned_doctor_id": member["user_id"]})
        query["patient_id"] = {"$in": patient_ids}
    docs = await db.files.find(query).sort("created_at", -1).to_list(500)
    return [FileRec(**doc) for doc in docs]


@router.get("/files/{file_id}/download")
async def download_file(file_id: str, member: dict = Depends(current_member)):
    rec = await db.files.find_one({"id": file_id, "is_deleted": False})
    if not rec:
        raise HTTPException(status_code=404, detail="File not found")
    try:
        await _get_patient_for_file(rec["patient_id"], member)
    except HTTPException as exc:
        # For doctors, a file belonging to an unassigned patient must be
        # indistinguishable from a missing file identifier.
        if member.get("role") == "doctor" and exc.status_code == 404:
            raise HTTPException(status_code=404, detail="File not found") from None
        raise
    data, content_type = await run_in_threadpool(get_object, rec["storage_path"])
    safe_name = re.sub(r"[^A-Za-z0-9._ -]", "_", Path(rec["original_filename"]).name) or "document"
    await db.audit_logs.insert_one({
        "actor_id": member.get("user_id", ""),
        "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""),
        "action": "download",
        "entity": "file",
        "entity_id": file_id,
        "details": {
            "patient_id": rec["patient_id"],
            "category": rec.get("category", "other"),
            "size": rec.get("size", len(data)),
            "content_type": rec.get("content_type", content_type),
        },
        "created_at": datetime.now(timezone.utc),
    })
    return Response(
        content=data, media_type=rec.get("content_type", content_type),
        headers={"Content-Disposition": f'attachment; filename="{safe_name}"', "X-Content-Type-Options": "nosniff"},
    )


@router.delete("/files/{file_id}")
async def delete_file(file_id: str, member: dict = Depends(current_member)):
    rec = await db.files.find_one({"id": file_id, "is_deleted": False})
    if not rec:
        raise HTTPException(status_code=404, detail="File not found")
    try:
        await _get_patient_for_file(rec["patient_id"], member)
    except HTTPException as exc:
        if member.get("role") == "doctor" and exc.status_code == 404:
            raise HTTPException(status_code=404, detail="File not found") from None
        raise
    if member["role"] != "admin" and rec.get("uploaded_by") != member["user_id"]:
        raise HTTPException(status_code=403, detail="Only the uploader or an admin can delete a document")
    await db.files.update_one({"id": file_id, "is_deleted": False}, {"$set": {"is_deleted": True}})
    await db.audit_logs.insert_one({
        "actor_id": member.get("user_id", ""), "actor_name": member.get("name", ""),
        "actor_role": member.get("role", ""), "action": "delete", "entity": "file",
        "entity_id": file_id, "details": {"patient_id": rec["patient_id"]},
    })
    return {"status": "deleted"}

"""Clinical documents: upload to Emergent object storage, records in Mongo,
download through the backend (never a raw storage URL)."""

import logging
import re
import uuid
from typing import Literal, Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Response, UploadFile
from starlette.concurrency import run_in_threadpool

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from models.files import FileRec
from routers.patients import add_event
from storage import APP_NAME, get_object, put_object

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

MAX_BYTES = 20 * 1024 * 1024  # a request over 60 s is cut by the proxy

MIME_TYPES: dict[str, str] = {
    "pdf": "application/pdf", "txt": "text/plain", "csv": "text/csv",
    "json": "application/json", "md": "text/markdown",
    "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp",
}

CATEGORIES = ("lab_report", "prescription", "imaging", "consent", "other")


def _doc_text(data: bytes, content_type: str, filename: str) -> str:
    """Best-effort text extraction for the AI document reader."""
    if content_type == "application/pdf" or filename.lower().endswith(".pdf"):
        try:
            import io

            from pypdf import PdfReader
            reader = PdfReader(io.BytesIO(data))
            return "\n".join((page.extract_text() or "") for page in reader.pages).strip()
        except Exception:
            return ""
    try:
        return data.decode("utf-8", errors="replace").strip()
    except Exception:
        return ""


@router.post("/patients/{patient_id}/files", response_model=FileRec, response_model_exclude={"storage_path"}, status_code=201)
async def upload_file(patient_id: str, file: UploadFile = File(...),
                      category: Literal["lab_report", "prescription", "imaging", "consent", "other"] = Form("other"),
                      member: dict = Depends(current_member)):
    patient = await db.patients.find_one({"id": patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    data = await file.read()
    if len(data) > MAX_BYTES:
        raise HTTPException(status_code=413, detail="File is too large (20 MB limit)")
    filename = file.filename or "upload"
    ext = filename.rsplit(".", 1)[-1].lower() if "." in filename else ""
    ext = ext if ext in MIME_TYPES else "bin"  # never put a raw client extension in the path
    content_type = file.content_type or MIME_TYPES.get(ext, "application/octet-stream")
    path = f"{APP_NAME}/patients/{patient_id}/{uuid.uuid4()}.{ext}"
    result = await run_in_threadpool(put_object, path, data, content_type)
    record = FileRec(patient_id=patient_id, patient_name=patient.get("full_name", ""),
                     category=category if category in CATEGORIES else "other",
                     storage_path=result["path"], original_filename=filename, content_type=content_type,
                     size=result["size"], uploaded_by=member["user_id"], uploaded_by_name=member.get("name", ""))
    await db.files.insert_one(record.model_dump())
    await add_event(patient, "document", f"Document uploaded: {record.original_filename} "
                                          f"({record.category.replace('_', ' ')})", member,
                    meta={"file_id": record.id, "category": record.category})
    return record


@router.get("/patients/{patient_id}/files", response_model=list[FileRec], response_model_exclude={"storage_path"})
async def list_files(patient_id: str, member: dict = Depends(current_member)):
    docs = await db.files.find({"patient_id": patient_id, "is_deleted": False}).sort("created_at", -1).to_list(500)
    return [FileRec(**doc) for doc in docs]


@router.get("/files", response_model=list[FileRec], response_model_exclude={"storage_path"})
async def list_all_files(category: Optional[str] = None, member: dict = Depends(current_member)):
    """Repository-wide document list (patient name is denormalised on each record)."""
    query: dict = {"is_deleted": False}
    if category in CATEGORIES:
        query["category"] = category
    docs = await db.files.find(query).sort("created_at", -1).to_list(500)
    return [FileRec(**doc) for doc in docs]


@router.get("/files/{file_id}/download")
async def download_file(file_id: str, member: dict = Depends(current_member)):
    rec = await db.files.find_one({"id": file_id, "is_deleted": False})
    if not rec:
        raise HTTPException(status_code=404, detail="File not found")
    data, content_type = await run_in_threadpool(get_object, rec["storage_path"])
    safe_name = re.sub(r'[^A-Za-z0-9._ -]', '_', rec["original_filename"]) or "document"
    return Response(content=data, media_type=rec.get("content_type", content_type),
                    headers={"Content-Disposition": f'attachment; filename="{safe_name}"'})


@router.delete("/files/{file_id}")
async def delete_file(file_id: str, member: dict = Depends(current_member)):
    rec = await db.files.find_one({"id": file_id, "is_deleted": False})
    if not rec:
        raise HTTPException(status_code=404, detail="File not found")
    if member["role"] != "admin" and rec.get("uploaded_by") != member["user_id"]:
        raise HTTPException(status_code=403, detail="Only the uploader or an admin can delete a document")
    await db.files.update_one({"id": file_id}, {"$set": {"is_deleted": True}})
    return {"status": "deleted"}

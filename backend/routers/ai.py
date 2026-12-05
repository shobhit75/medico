"""MediCore clinical AI: patient-scoped streaming assistant (record summaries,
document extraction, next-action suggestions). Clinical aid only — final
decisions rest with the attending medical team."""

import json
import logging
import os
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from lib.auth import current_member, ensure_patient_access
from lib.db import db
from models.ai import AiMessage, AiStreamRequest
from models.patients import PatientEvent
from routers.files import _doc_text
from routers.patients import add_event
from storage import get_object

try:  # private Emergent package; the rest of the app runs without it
    from emergentintegrations.llm.chat import LlmChat, StreamDone, TextDelta, UserMessage
except ImportError:
    LlmChat = None

router = APIRouter(prefix="/api")
logger = logging.getLogger(__name__)

AI_ROLES = ("admin", "doctor", "nurse")
MODEL_PROVIDER, MODEL_NAME = "openai", "gpt-5.4"
MAX_HISTORY = 20

SYSTEM_PROMPT = (
    "You are MediCore's clinical AI assistant inside a hospital patient-care platform. "
    "You help clinical staff review patient records, summarise histories, extract details from "
    "documents, and suggest next actions. You are a clinical aid only — final decisions rest with "
    "the attending medical team. Be concise, factual and structured (short sections or bullets). "
    "Never invent clinical data that is not in the record; if information is missing, say what is missing."
)

SUMMARY_PROMPT = (
    "Produce a concise clinical summary of this patient record: presenting problems, key history, "
    "current status, recent findings from the timeline, and a short list of suggested next actions. "
    "Note any red flags that need clinician attention. This is a clinical aid only; final decisions "
    "rest with the attending medical team."
)

EXTRACT_PROMPT = (
    "Extract clinically useful details from the document below (lab values with units, medications, "
    "diagnoses, dates, allergies). Present them as structured bullet points, flag anything abnormal, "
    "and end with one line on what the care team should look at next. This is a clinical aid only."
)


def _patient_context(patient: dict, events: list[dict], file_rec: dict | None, file_text: str | None) -> str:
    ctx: dict = {
        "patient": {k: patient.get(k) for k in (
            "mrn", "full_name", "dob", "sex", "blood_group", "allergies", "chronic_conditions",
            "primary_diagnosis", "status", "urgent")},
        "recent_timeline": [{"type": e.get("type"), "content": e.get("content"),
                             "date": str(e.get("created_at"))} for e in events],
    }
    if file_rec is not None:
        ctx["document"] = {"filename": file_rec.get("original_filename"),
                           "category": file_rec.get("category"), "text": (file_text or "")[:12000]}
    return json.dumps(ctx, default=str, ensure_ascii=False)


async def _events_stream(patient_id: str, body: AiStreamRequest, member: dict):
    reply: list[str] = []
    try:
        patient = await db.patients.find_one({"id": patient_id})
        if not patient:
            raise ValueError("Patient not found")
        events = await db.events.find({"patient_id": patient_id}).sort("created_at", -1).limit(10).to_list(10)

        file_rec = file_text = None
        if body.intent == "extract":
            if not body.file_id:
                raise ValueError("Choose a document to extract from")
            file_rec = await db.files.find_one({"id": body.file_id, "patient_id": patient_id, "is_deleted": False})
            if not file_rec:
                raise ValueError("Document not found")
            data, content_type = await run_in_threadpool(get_object, file_rec["storage_path"])
            file_text = await run_in_threadpool(_doc_text, data, content_type, file_rec["original_filename"])
            if not file_text:
                raise ValueError("The document text could not be read (scanned images are not supported yet)")

        prompt = {
            "chat": body.question.strip() or "Summarise this patient's current situation and suggest next actions.",
            "summary": SUMMARY_PROMPT,
            "extract": EXTRACT_PROMPT,
        }[body.intent]

        history: list[dict] = []
        if body.intent == "chat":
            msgs = await db.ai_messages.find({"patient_id": patient_id}).sort("created_at", -1).limit(MAX_HISTORY).to_list(MAX_HISTORY)
            history = [{"role": m["role"], "content": m["content"]} for m in reversed(msgs)]
            await db.ai_messages.insert_one(AiMessage(patient_id=patient_id, role="user", content=prompt).model_dump())

        if LlmChat is None:
            raise ValueError("AI features are unavailable: the emergentintegrations package is not installed")

        system = SYSTEM_PROMPT + "\n\nPatient record (JSON):\n" + _patient_context(patient, events, file_rec, file_text)
        chat = LlmChat(
            api_key=os.environ["EMERGENT_LLM_KEY"],
            session_id=f"medicore-{patient_id}",
            system_message=system,
            initial_messages=[{"role": "system", "content": system}, *history],
        ).with_model(MODEL_PROVIDER, MODEL_NAME)

        async for ev in chat.stream_message(UserMessage(text=prompt)):
            if isinstance(ev, TextDelta):
                reply.append(ev.content)
                yield f"data: {json.dumps({'delta': ev.content})}\n\n"
            elif isinstance(ev, StreamDone):
                break
    except Exception as exc:
        logger.warning("AI stream failed: %s", exc)
        yield f"data: {json.dumps({'error': str(exc)})}\n\n"
        return

    text = "".join(reply)
    now = datetime.now(timezone.utc)
    try:
        if body.intent == "chat":
            await db.ai_messages.insert_one(AiMessage(patient_id=patient_id, role="assistant", content=text, created_at=now).model_dump())
        elif body.intent == "summary":
            patient = await db.patients.find_one({"id": patient_id})
            if patient:
                await add_event(patient, "ai_summary", text, member, meta={})
        elif body.intent == "extract":
            patient = await db.patients.find_one({"id": patient_id})
            if patient:
                await add_event(patient, "ai_extract", text, member, meta={"file_id": body.file_id or ""})
    except Exception as exc:
        logger.warning("AI result not persisted: %s", exc)
    yield f"data: {json.dumps({'done': True})}\n\n"


@router.post("/patients/{patient_id}/ai/stream")
async def ai_stream(patient_id: str, body: AiStreamRequest, member: dict = Depends(current_member)):
    if member["role"] not in AI_ROLES:
        raise HTTPException(status_code=403, detail="AI assistance is reserved for clinical staff")
    patient = await db.patients.find_one({"id": patient_id})
    if not patient:
        raise HTTPException(status_code=404, detail="Patient not found")
    return StreamingResponse(_events_stream(patient_id, body, member), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.get("/patients/{patient_id}/ai/messages", response_model=list[AiMessage])
async def ai_messages(patient_id: str, member: dict = Depends(current_member)):
    if member["role"] not in AI_ROLES:
        raise HTTPException(status_code=403, detail="AI assistance is reserved for clinical staff")
    patient = await db.patients.find_one({"id": patient_id})\n    if not patient:\n        raise HTTPException(status_code=404, detail="Patient not found")\n    ensure_patient_access(member, patient)\n    docs = await db.ai_messages.find({"patient_id": patient_id}).sort("created_at", 1).to_list(200)
    return [AiMessage(**doc) for doc in docs]

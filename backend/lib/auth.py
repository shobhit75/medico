"""Role-based access: roles are code, assignments are user data keyed by Clerk id."""
import os

import requests
from fastapi import Depends, HTTPException
from pymongo import ReturnDocument
from starlette.concurrency import run_in_threadpool

try:
    from clerk_auth import require_user
except ModuleNotFoundError:
    from backend.clerk_auth import require_user

from lib.db import db

ROLES = ["admin", "doctor", "nurse", "lab_technician", "billing_officer", "front_desk"]
DEFAULT_ROLE = "front_desk"
RETIRED_ROLES: dict[str, str] = {}
RANK = {r: len(ROLES) - i for i, r in enumerate(ROLES)}
ENV = "live" if os.environ.get("CLERK_PUBLISHABLE_KEY", "").startswith("pk_live_") else "preview"
IN_ENV = {"env": {"$in": [ENV, None]}}


def effective_role(role) -> str:
    role = RETIRED_ROLES.get(role, role)
    return role if role in ROLES else DEFAULT_ROLE


def _clerk_user(user_id: str) -> dict:
    secret = os.environ.get("CLERK_SECRET_KEY", "")
    if not secret:
        raise RuntimeError("CLERK_SECRET_KEY is not configured")
    response = requests.get(
        f"https://api.clerk.com/v1/users/{user_id}", timeout=10,
        headers={"Authorization": f"Bearer {secret}", "User-Agent": "medicore"},
    )
    response.raise_for_status()
    return response.json()


def _is_admin_email(clerk_user: dict) -> bool:
    admins = {e.strip().lower() for e in os.environ.get("ADMIN_EMAIL", "").split(",") if e.strip()}
    return any(
        e.get("email_address", "").lower() in admins
        and (e.get("verification") or {}).get("status") == "verified"
        for e in clerk_user.get("email_addresses", [])
    )


async def current_member(user: dict = Depends(require_user)) -> dict:
    uid = user["user_id"]
    member = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if member is None or not member.get("role"):
        name, email, is_admin = "", "", False
        try:
            clerk_record = await run_in_threadpool(_clerk_user, uid)
            email = next((e["email_address"] for e in clerk_record.get("email_addresses", [])), "")
            name = " ".join(filter(None, [clerk_record.get("first_name"), clerk_record.get("last_name")])).strip() or email
            is_admin = _is_admin_email(clerk_record)
        except Exception:
            pass
        role = "admin" if is_admin else DEFAULT_ROLE
        member = await db.users.find_one_and_update(
            {"user_id": uid},
            {"$setOnInsert": {"user_id": uid, "name": name, "email": email, "role": role, "env": ENV}},
            upsert=True, projection={"_id": 0}, return_document=ReturnDocument.AFTER,
        )
    if member.get("env") != ENV:
        await db.users.update_one({"user_id": uid}, {"$set": {"env": ENV}})
    return {**member, "env": ENV, "role": effective_role(member.get("role"))}


def require_role(*roles: str):
    async def check(member: dict = Depends(current_member)) -> dict:
        if member["role"] not in roles:
            raise HTTPException(status_code=403, detail="Not allowed for your role")
        return member
    return check


async def move_retired_roles() -> None:
    for old, new in RETIRED_ROLES.items():
        await db.users.update_many({"role": old}, {"$set": {"role": new}})


def ensure_patient_access(member: dict, patient: dict) -> None:
    """Doctors are restricted to the patients assigned to their authenticated account."""
    if member.get("role") == "doctor" and patient.get("assigned_doctor_id") != member.get("user_id"):
        # 404 avoids confirming the existence of a patient outside the doctor's care.
        raise HTTPException(status_code=404, detail="Patient not found")

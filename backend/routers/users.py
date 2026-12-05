"""Staff directory and role management (admin)."""

import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from pymongo import ReturnDocument

from lib.auth import IN_ENV, ROLES, RANK, DEFAULT_ROLE, RETIRED_ROLES, current_member, effective_role, require_role
from lib.db import db
from lib.notifications import notify_user

router = APIRouter(prefix="/api")


@router.get("/me")
async def me(member: dict = Depends(current_member)):
    return member


@router.get("/staff")
async def list_staff(member: dict = Depends(current_member)):
    """Minimal directory for patient-facing staff: doctor assignment dropdowns."""
    if member.get("role") not in {"admin", "doctor", "nurse", "front_desk"}:
        raise HTTPException(status_code=403, detail="Your role cannot access the staff directory")
    people = await db.users.find(IN_ENV, {"_id": 0, "user_id": 1, "name": 1, "email": 1, "role": 1}).to_list(1000)
    return {"staff": people}


@router.get("/users")
async def list_users(admin: dict = Depends(require_role("admin"))):
    people = await db.users.find(IN_ENV, {"_id": 0}).sort("created_at", -1).to_list(1000)
    return {"roles": [r for r in ROLES if RANK[r] <= RANK[admin["role"]]],
            "users": [{**p, "role": effective_role(p.get("role"))} for p in people]}


class RoleIn(BaseModel):
    role: str


@router.patch("/users/{user_id}/role")
async def set_role(user_id: str, body: RoleIn, admin: dict = Depends(require_role("admin"))):
    if body.role not in ROLES or RANK[body.role] > RANK[admin["role"]]:
        raise HTTPException(status_code=403, detail="Not allowed")
    target = await db.users.find_one({"user_id": user_id, **IN_ENV}, {"_id": 0})
    if target is None:
        raise HTTPException(status_code=404, detail="Not found")
    if (effective_role(target.get("role")) == "admin" and body.role != "admin"
            and await db.users.count_documents({"role": "admin", **IN_ENV}) <= 1):
        raise HTTPException(status_code=409, detail="Keep at least one admin")
    await db.users.update_one({"user_id": user_id}, {"$set": {"role": body.role}})
    await db.audit_logs.insert_one({
        "actor_id": admin["user_id"], "actor_name": admin.get("name", ""),
        "actor_role": admin.get("role", ""), "action": "change_role", "entity": "user",
        "entity_id": user_id, "details": {"old_role": effective_role(target.get("role")), "new_role": body.role},
        "created_at": datetime.now(timezone.utc),
    })
    await notify_user(user_id, "access", "Your staff access changed", f"Your MediCore role is now {body.role}.")
    return {"user_id": user_id, "role": body.role}

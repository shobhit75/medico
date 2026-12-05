"""Role-based access: the role list is CODE (ships on every publish), each person's
role is DATA (a `users` doc keyed by the Clerk user id)."""

import os

import requests
from fastapi import Depends, HTTPException
from pymongo import ReturnDocument

from clerk_auth import require_user
from lib.db import db

# Highest first; keep `admin`.
ROLES = ["admin", "doctor", "nurse", "front_desk"]
DEFAULT_ROLE = "front_desk"
RETIRED_ROLES: dict[str, str] = {}  # removed role -> role its people move to
RANK = {r: len(ROLES) - i for i, r in enumerate(ROLES)}

# Which Clerk instance signed the person in: the first publish copies preview users into Live's database.
ENV = "live" if os.environ.get("CLERK_PUBLISHABLE_KEY", "").startswith("pk_live_") else "preview"
IN_ENV = {"env": {"$in": [ENV, None]}}


def effective_role(role) -> str:
    role = RETIRED_ROLES.get(role, role)
    return role if role in ROLES else DEFAULT_ROLE


def _clerk_user(user_id: str) -> dict:
    r = requests.get(f"https://api.clerk.com/v1/users/{user_id}", timeout=10,
                     headers={"Authorization": f"Bearer {os.environ.get('CLERK_SECRET_KEY', '')}",
                              "User-Agent": "emergent-app"})
    r.raise_for_status()
    return r.json()


def _is_admin_email(clerk_user: dict) -> bool:
    admins = {e.strip().lower() for e in os.environ.get("ADMIN_EMAIL", "").split(",") if e.strip()}
    return any(e["email_address"].lower() in admins and (e.get("verification") or {}).get("status") == "verified"
               for e in clerk_user.get("email_addresses", []))


async def current_member(user: dict = Depends(require_user)) -> dict:
    """The signed-in person's app record; created on first sign-in (admin if ADMIN_EMAIL matches)."""
    uid = user["user_id"]
    member = await db.users.find_one({"user_id": uid}, {"_id": 0})
    if member is None or not member.get("role"):
        # First sign-in: one Clerk lookup for email/name and the admin decision.
        name, email, is_admin = "", "", False
        try:
            cu = _clerk_user(uid)
            email = next((e["email_address"] for e in cu.get("email_addresses", [])), "")
            name = " ".join(filter(None, [cu.get("first_name"), cu.get("last_name")])).strip() or email
            is_admin = _is_admin_email(cu)
        except Exception:
            pass
        role = "admin" if is_admin else DEFAULT_ROLE
        member = await db.users.find_one_and_update(
            {"user_id": uid},
            {"$setOnInsert": {"user_id": uid, "name": name, "email": email, "role": role}},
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

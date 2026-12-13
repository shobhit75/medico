"""Role-based access: the role list is CODE (ships on every publish), each person's
role is DATA (a `users` doc keyed by the Clerk user id)."""

import hashlib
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

# Which Clerk instance signed the person in: preview and live users are separate.
ENV = "live" if os.environ.get("CLERK_PUBLISHABLE_KEY", "").startswith("pk_live_") else "preview"
IN_ENV = {"env": {"$in": [ENV, None]}}
_ADMIN_POLICY_FIELD = "_admin_email_policy"


def effective_role(role) -> str:
    role = RETIRED_ROLES.get(role, role)
    return role if role in ROLES else DEFAULT_ROLE


def _admin_policy_key() -> str:
    """Fingerprint the allowlist so existing accounts are rechecked when it changes."""
    emails = sorted({
        item.strip().lower()
        for item in os.environ.get("ADMIN_EMAIL", "").split(",")
        if item.strip()
    })
    if not emails:
        return ""
    return hashlib.sha256(",".join(emails).encode("utf-8")).hexdigest()


def _clerk_user(user_id: str) -> dict:
    r = requests.get(
        f"https://api.clerk.com/v1/users/{user_id}",
        timeout=10,
        headers={
            "Authorization": f"Bearer {os.environ.get('CLERK_SECRET_KEY', '')}",
            "User-Agent": "emergent-app",
        },
    )
    r.raise_for_status()
    return r.json()


def _is_admin_email(clerk_user: dict) -> bool:
    admins = {
        e.strip().lower()
        for e in os.environ.get("ADMIN_EMAIL", "").split(",")
        if e.strip()
    }
    return any(
        e.get("email_address", "").lower() in admins
        and (e.get("verification") or {}).get("status") == "verified"
        for e in clerk_user.get("email_addresses", [])
    )


def _has_allowlisted_email(clerk_user: dict) -> bool:
    """Whether Clerk has an allowlisted address, even if it is not verified yet."""
    admins = {
        e.strip().lower()
        for e in os.environ.get("ADMIN_EMAIL", "").split(",")
        if e.strip()
    }
    return any(
        e.get("email_address", "").lower() in admins
        for e in clerk_user.get("email_addresses", [])
    )


async def current_member(user: dict = Depends(require_user)) -> dict:
    """Load the app role and safely bootstrap verified allowlisted admins."""
    uid = user["user_id"]
    policy_key = _admin_policy_key()
    member = await db.users.find_one({"user_id": uid}, {"_id": 0})

    if member is None or not member.get("role"):
        # First sign-in: fetch Clerk identity and assign admin only for a verified allowlisted email.
        name, email, is_admin = "", "", False
        clerk_checked = False
        allowlisted_but_unverified = False
        try:
            cu = _clerk_user(uid)
            clerk_checked = True
            email = next((e.get("email_address", "") for e in cu.get("email_addresses", [])), "")
            name = " ".join(filter(None, [cu.get("first_name"), cu.get("last_name")])).strip() or email
            is_admin = _is_admin_email(cu)
            allowlisted_but_unverified = _has_allowlisted_email(cu) and not is_admin
        except Exception:
            pass

        insert_doc = {"user_id": uid, "name": name, "email": email,
                      "role": "admin" if is_admin else DEFAULT_ROLE}
        # Cache a completed non-admin check, but retry if Clerk could not be reached or
        # the matching address is still awaiting verification.
        if clerk_checked and policy_key and not allowlisted_but_unverified:
            insert_doc[_ADMIN_POLICY_FIELD] = policy_key
        member = await db.users.find_one_and_update(
            {"user_id": uid},
            {"$setOnInsert": insert_doc},
            upsert=True,
            projection={"_id": 0},
            return_document=ReturnDocument.AFTER,
        )

    # Existing records created before ADMIN_EMAIL was corrected were never promoted:
    # the old code only checked the allowlist during first-user creation.
    if (
        policy_key
        and member.get("role") != "admin"
        and member.get(_ADMIN_POLICY_FIELD) != policy_key
    ):
        try:
            cu = _clerk_user(uid)
            if _is_admin_email(cu):
                await db.users.update_one(
                    {"user_id": uid},
                    {"$set": {"role": "admin", _ADMIN_POLICY_FIELD: policy_key}},
                )
                member["role"] = "admin"
            elif not _has_allowlisted_email(cu):
                await db.users.update_one(
                    {"user_id": uid},
                    {"$set": {_ADMIN_POLICY_FIELD: policy_key}},
                )
            # If an allowlisted address exists but is unverified, leave it unchecked.
            # The next request after verification will evaluate it again.
        except Exception:
            # Fail closed: preserve the current role if Clerk cannot be verified.
            pass

    if member.get("env") != ENV:
        await db.users.update_one({"user_id": uid}, {"$set": {"env": ENV}})

    # Never expose the internal allowlist fingerprint to the frontend.
    member.pop(_ADMIN_POLICY_FIELD, None)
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

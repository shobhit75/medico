"""Per-user in-app notifications. Users can only read/update their own items."""
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pymongo import ReturnDocument

from lib.auth import current_member
from lib.db import db

router = APIRouter(prefix="/api")


@router.get("/notifications")
async def list_notifications(
    unread_only: bool = False,
    limit: int = Query(default=50, ge=1, le=100),
    member: dict = Depends(current_member),
):
    query: dict = {"user_id": member["user_id"]}
    if unread_only:
        query["read_at"] = None
    items = await db.notifications.find(query, {"_id": 0}).sort("created_at", -1).limit(limit).to_list(limit)
    unread_count = await db.notifications.count_documents({"user_id": member["user_id"], "read_at": None})
    return {"items": items, "unread_count": unread_count}


@router.post("/notifications/{notification_id}/read")
async def mark_notification_read(notification_id: str, member: dict = Depends(current_member)):
    item = await db.notifications.find_one_and_update(
        {"id": notification_id, "user_id": member["user_id"]},
        {"$set": {"read_at": datetime.now(timezone.utc)}},
        return_document=ReturnDocument.AFTER,
        projection={"_id": 0},
    )
    if item is None:
        raise HTTPException(status_code=404, detail="Notification not found")
    return item


@router.post("/notifications/read-all")
async def mark_all_notifications_read(member: dict = Depends(current_member)):
    now = datetime.now(timezone.utc)
    result = await db.notifications.update_many(
        {"user_id": member["user_id"], "read_at": None},
        {"$set": {"read_at": now}},
    )
    return {"marked_read": result.modified_count}

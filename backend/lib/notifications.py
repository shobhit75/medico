"""Small, privacy-minimising in-app notification helper."""
from datetime import datetime, timezone
import uuid

from lib.db import db


async def notify_user(
    user_id: str,
    kind: str,
    title: str,
    message: str,
    link: str = "",
) -> None:
    if not user_id:
        return
    await db.notifications.insert_one({
        "id": str(uuid.uuid4()),
        "user_id": user_id,
        "kind": kind,
        "title": title[:120],
        "message": message[:300],
        "link": link[:300],
        "created_at": datetime.now(timezone.utc),
        "read_at": None,
    })

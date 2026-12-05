"""MongoDB logical archive integration test using synthetic documents only."""
import os
import uuid
from datetime import datetime, timezone

import pytest
from pymongo import MongoClient

from scripts.mongo_archive import backup_database, restore_database

MONGO_URL = os.getenv("MONGO_URL")
pytestmark = pytest.mark.skipif(
    os.getenv("MEDICORE_MONGO_INTEGRATION") != "1" or not MONGO_URL,
    reason="Requires the disposable MongoDB CI service",
)


def test_logical_archive_restores_documents_bson_dates_and_indexes(tmp_path):
    suffix = uuid.uuid4().hex
    source_name = f"medicore_archive_source_{suffix}"
    target_name = f"medicore_archive_target_{suffix}"
    archive_path = tmp_path / "medicore-synthetic-backup.jsonl.gz"
    created_at = datetime(2026, 1, 2, 3, 4, 5, tzinfo=timezone.utc)

    with MongoClient(MONGO_URL, serverSelectionTimeoutMS=5000) as client:
        try:
            source = client[source_name]
            source.synthetic_records.insert_many([
                {"_id": "record-1", "kind": "synthetic", "created_at": created_at, "amount": 12},
                {"_id": "record-2", "kind": "synthetic", "created_at": created_at, "amount": 34},
            ])
            source.synthetic_records.create_index(
                [("kind", 1)], name="synthetic_kind", unique=False
            )

            backup = backup_database(MONGO_URL, source_name, archive_path)
            restored = restore_database(MONGO_URL, archive_path, target_name)

            target = client[target_name]
            documents = list(target.synthetic_records.find({}).sort("_id", 1))
            assert backup == {"collections": 1, "documents": 2}
            assert restored == {"collections": 1, "documents": 2}
            assert [item["_id"] for item in documents] == ["record-1", "record-2"]
            assert documents[0]["created_at"].replace(tzinfo=timezone.utc) == created_at
            indexes = target.synthetic_records.index_information()
            assert "synthetic_kind" in indexes
            assert indexes["synthetic_kind"]["key"] == [("kind", 1)]
        finally:
            client.drop_database(source_name)
            client.drop_database(target_name)

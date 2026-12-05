"""Stream a BSON-preserving logical backup of one MongoDB database.

This logical archive is for controlled development/assessment recovery. It
preserves documents, BSON scalar types and standard collection indexes. It does
not back up MongoDB users/roles, cluster configuration, oplog history or every
advanced collection option; use a managed/off-host backup service for production.
"""
from __future__ import annotations

import argparse
import gzip
import os
from pathlib import Path
from typing import Any

from bson import json_util
from pymongo import IndexModel, MongoClient

ARCHIVE_FORMAT = "medicore-mongodb-logical-archive"
ARCHIVE_VERSION = 1
BATCH_SIZE = 500
INDEX_OPTIONS = {
    "name",
    "unique",
    "sparse",
    "expireAfterSeconds",
    "partialFilterExpression",
    "collation",
    "wildcardProjection",
}


def _collections(database: Any) -> list[str]:
    return sorted(name for name in database.list_collection_names() if not name.startswith("system."))


def _index_definitions(collection: Any) -> list[dict[str, Any]]:
    definitions = []
    for name, spec in collection.index_information().items():
        if name == "_id_":
            continue
        options = {key: spec[key] for key in INDEX_OPTIONS if key in spec}
        options.setdefault("name", name)
        definitions.append({"keys": spec["key"], "options": options})
    return definitions


def backup_database(mongo_url: str, database_name: str, output: Path) -> dict[str, int]:
    """Write a streaming gzip JSONL archive using MongoDB Extended JSON."""
    if not mongo_url or not database_name.strip():
        raise ValueError("MongoDB connection and database name are required")
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = output.with_name(output.name + ".partial")
    total_documents = 0

    try:
        with MongoClient(
            mongo_url,
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
        ) as client:
            client.admin.command("ping")
            database = client[database_name]
            collection_names = _collections(database)
            header = {
                "format": ARCHIVE_FORMAT,
                "version": ARCHIVE_VERSION,
                "source_database": database_name,
                "collections": [
                    {
                        "name": name,
                        "indexes": _index_definitions(database[name]),
                    }
                    for name in collection_names
                ],
            }
            with gzip.open(temporary, "wt", encoding="utf-8", newline="\n") as archive:
                archive.write(json_util.dumps(header, separators=(",", ":")) + "\n")
                for name in collection_names:
                    cursor = database[name].find({}).batch_size(BATCH_SIZE)
                    for document in cursor:
                        archive.write(
                            json_util.dumps(
                                {"collection": name, "document": document},
                                separators=(",", ":"),
                            ) + "\n"
                        )
                        total_documents += 1
        temporary.replace(output)
    except Exception:
        temporary.unlink(missing_ok=True)
        raise

    return {"collections": len(collection_names), "documents": total_documents}


def restore_database(
    mongo_url: str,
    archive_path: Path,
    target_database_name: str,
    replace_existing: bool = False,
) -> dict[str, int]:
    """Restore an archive into a separate, preferably empty MongoDB database."""
    if not mongo_url or not target_database_name.strip():
        raise ValueError("MongoDB connection and target database are required")
    total_documents = 0

    with gzip.open(Path(archive_path), "rt", encoding="utf-8") as archive:
        first_line = archive.readline()
        if not first_line:
            raise ValueError("Archive is empty")
        header = json_util.loads(first_line)
        if header.get("format") != ARCHIVE_FORMAT or header.get("version") != ARCHIVE_VERSION:
            raise ValueError("Unsupported MongoDB archive format or version")
        source_database = header.get("source_database")
        if target_database_name == source_database:
            raise ValueError("Refusing to restore over the source database")

        collection_metadata = header.get("collections")
        if not isinstance(collection_metadata, list):
            raise ValueError("Archive collection inventory is invalid")
        allowed_collections = {item.get("name") for item in collection_metadata}
        if None in allowed_collections or any(
            not isinstance(name, str) or name.startswith("system.")
            for name in allowed_collections
        ):
            raise ValueError("Archive contains an invalid collection name")

        with MongoClient(
            mongo_url,
            serverSelectionTimeoutMS=5000,
            connectTimeoutMS=5000,
        ) as client:
            client.admin.command("ping")
            target = client[target_database_name]
            existing = set(target.list_collection_names())
            if existing and not replace_existing:
                raise ValueError(
                    "Target database is not empty; use --replace-existing only for a disposable restore target"
                )
            if replace_existing:
                client.drop_database(target_database_name)
                target = client[target_database_name]

            try:
                for item in collection_metadata:
                    target.create_collection(item["name"])

                batches: dict[str, list[dict[str, Any]]] = {}
                for line in archive:
                    if not line.strip():
                        continue
                    envelope = json_util.loads(line)
                    name = envelope.get("collection")
                    document = envelope.get("document")
                    if name not in allowed_collections or not isinstance(document, dict):
                        raise ValueError("Archive contains an invalid document record")
                    batch = batches.setdefault(name, [])
                    batch.append(document)
                    if len(batch) >= BATCH_SIZE:
                        target[name].insert_many(batch, ordered=True)
                        total_documents += len(batch)
                        batches[name] = []

                for name, batch in batches.items():
                    if batch:
                        target[name].insert_many(batch, ordered=True)
                        total_documents += len(batch)

                for item in collection_metadata:
                    models = [
                        IndexModel(definition["keys"], **definition.get("options", {}))
                        for definition in item.get("indexes", [])
                    ]
                    if models:
                        target[item["name"]].create_indexes(models)
            except Exception:
                client.drop_database(target_database_name)
                raise

    return {"collections": len(collection_metadata), "documents": total_documents}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--mongo-url", default=os.getenv("MONGO_URL"))
    subparsers = parser.add_subparsers(dest="command", required=True)

    dump_parser = subparsers.add_parser("dump", help="Create a gzip logical archive")
    dump_parser.add_argument("--database", default=os.getenv("DB_NAME", "medicore"))
    dump_parser.add_argument("--output", type=Path, required=True)

    restore_parser = subparsers.add_parser("restore", help="Restore into a separate database")
    restore_parser.add_argument("--archive", type=Path, required=True)
    restore_parser.add_argument("--target-database", required=True)
    restore_parser.add_argument("--replace-existing", action="store_true")

    args = parser.parse_args()
    if not args.mongo_url:
        raise SystemExit("Set MONGO_URL or pass --mongo-url; credentials are not printed")
    try:
        if args.command == "dump":
            report = backup_database(args.mongo_url, args.database, args.output)
            print(
                f"MongoDB archive written: {report['collections']} collections, "
                f"{report['documents']} documents"
            )
        else:
            report = restore_database(
                args.mongo_url,
                args.archive,
                args.target_database,
                replace_existing=args.replace_existing,
            )
            print(
                f"MongoDB archive restored: {report['collections']} collections, "
                f"{report['documents']} documents"
            )
    except Exception as exc:
        raise SystemExit(
            f"MongoDB archive operation failed ({type(exc).__name__}); check connectivity, archive and target"
        ) from None
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

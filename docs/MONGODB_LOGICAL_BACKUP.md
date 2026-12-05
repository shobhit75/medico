# MongoDB logical backup and restore

The live application database is MongoDB. The repository provides a streaming gzip/Extended JSON logical archive tool for controlled development and assessment recovery:

```bash
cd backend
python scripts/mongo_archive.py dump --database medicore --output /secure/backup/medicore-mongo.jsonl.gz
python scripts/mongo_archive.py restore --archive /secure/backup/medicore-mongo.jsonl.gz --target-database medicore_restore_check
```

The tool preserves BSON values in documents, collection names and standard index definitions. It refuses to restore over the source database and refuses to restore into a non-empty target unless the explicit `--replace-existing` flag is supplied. It streams documents in batches instead of loading the entire database into memory.

CI seeds only a synthetic marker in the disposable Compose MongoDB, writes an archive, restores it into a separate database, verifies the marker, and drops the restore target. A separate integration test checks BSON dates and index restoration.

## Limits

This is a logical database content/index archive, not a complete MongoDB cluster backup. It does not capture MongoDB users/roles, replica-set configuration, oplog/point-in-time recovery, all advanced collection options or cluster metadata. It does not encrypt the archive. Production backups still require a managed or separately secured off-host system, encryption, restricted access, retention and a documented restore drill with RPO/RTO targets.

Never store archives containing real patient information in CI artifacts, source control, public object storage or an unapproved workstation. The CI backup fixture is synthetic only.

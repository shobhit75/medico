# Scheduling concurrency and reservation recovery

## Runtime reservation protocol

MediCore's live appointment store is MongoDB. A read-before-write slot check is useful for a clear conflict response, but it is not sufficient against concurrent API workers. The live booking path therefore uses a second atomic reservation boundary.

- A lock document is keyed by clinician ID and local calendar date (the application timezone).
- Reservations contain a unique reservation ID, appointment ID, and UTC half-open interval `[start_at, end_at)`.
- A single-document `update_one` pushes a reservation only when its embedded array contains no overlapping interval. MongoDB re-evaluates the filter atomically against the document.
- When two workers race to create the first lock document, the unique day key elects one upsert winner. A duplicate-key loser retries without upsert and receives a 409 if the overlap predicate still fails.
- Slots that span local midnight reserve both local-day documents; if the second day cannot be reserved, the first-day reservation is rolled back.
- A reschedule reserves the new time first, then compare-and-set updates the appointment's old status and scheduled time. Only after the appointment update succeeds are the old reservations removed.
- Completed, cancelled and no-show appointments release their reservations. Checked-in and in-consultation appointments retain their slot until terminal status.

## Abandoned-reservation recovery

A process can stop after reserving a slot but before inserting the corresponding appointment. To avoid a permanent orphan lock, the next booking on that clinician/day runs a reconciliation pass:

- Reservations younger than ten minutes are left alone to avoid interfering with an in-flight request.
- Older reservations are checked against the appointments collection. A reservation for a missing appointment or a terminal appointment is removed.
- Reservations linked to an active appointment remain in place.

The ten-minute grace period is a recovery heuristic for a crashed worker, not a distributed transaction. All appointment writers must use the API reservation path; direct writes to the appointments collection bypass the lock.

## Verification

CI runs a disposable MongoDB integration suite for:
- two simultaneous requests for the same clinician slot (exactly one 201 and one 409)
- reuse of a slot after cancellation
- reservation movement after rescheduling, including freeing the old slot
- stale orphan reservation reconciliation after the grace period
- competing wait-list state transitions using compare-and-set updates

The PostgreSQL target independently enforces overlapping appointment exclusion with a database constraint. The production application has not yet cut over to PostgreSQL; MongoDB remains the runtime store.

# MediCore Analytics Service

A bounded FastAPI service for operational and population-level analytics. It is separate from the Express business API and does not diagnose patients or recommend treatment.

## Runtime

- Container port: 8003 (private Compose network; not published to the host).
- PostgreSQL connection: the dedicated `medicore_analytics` login.
- Authentication: Clerk RS256 session verification, followed by a database-side identity/role resolver.
- Data access: aggregate-only PostgreSQL views. The login has no direct SELECT permission on patient, appointment, laboratory, billing, or identity tables.
- Health: `GET /health/live` and `GET /health/ready`.
- OpenAPI: `/openapi.json`; interactive docs: `/docs`.

## Endpoints

| Endpoint | Output |
|---|---|
| `GET /api/analytics/operations` | Appointment, admission, bed, wait-list, laboratory and outstanding-invoice counts |
| `GET /api/analytics/appointments/trends` | Daily appointment totals and completion/cancellation/no-show counts |
| `GET /api/analytics/labs/turnaround` | Completed laboratory order count, median and p90 turnaround hours |
| `GET /api/analytics/population/summary` | Age-band and sex group counts; cohorts smaller than five are suppressed |

Date-range endpoints accept `start_date` and `end_date` in ISO date format, reject reversed ranges and cap requests at 366 days. Appointment service dates are grouped in Asia/Kolkata time. Lab turnaround uses completion samples created within the requested date range.

## Database security boundary

Migration `016_analytics_read_models.sql` creates the aggregate views and a narrowly scoped `SECURITY DEFINER` identity resolver. The resolver returns only the internal user ID, active flag and role codes for a supplied Clerk subject. The non-login role `medicore_analytics_reader` can execute that function and read the four approved views; it cannot query the underlying clinical tables. The Compose initialization script creates a separate login and grants membership in this role.

For an existing PostgreSQL volume, Docker initialization scripts are not replayed. Provision the analytics login and membership as the database administrator, then apply migrations through `python -m postgres.migrate`. Never reuse the PostgreSQL owner or Express application credentials for analytics.

## Local tests

From this directory:

```powershell
python -m pip install -r requirements-dev.txt
$env:DATABASE_URL = "postgresql://analytics_test:analytics_test@127.0.0.1:1/unused"
pytest -q
```

The unit/API tests use a fake repository and synthetic identities. They do not claim a live Clerk tenant or production analytics validation.

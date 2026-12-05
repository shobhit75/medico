# Role boundary matrix

| Role | Patient registry | Scheduling / waitlist | Clinical prescriptions | Diagnostics | Billing | Clinical documents |
|---|---|---|---|---|---|---|
| Admin | Full admin | Full | Issue/discontinue | Order and process | Full | Full |
| Doctor | Assigned patients | Assigned patients | Issue/discontinue | Order and process | No | Assigned patients |
| Nurse | Clinical patients | Queue and check-in | Clinical workflow | Order and process | No | Clinical patients |
| Front desk | Intake/basic patient workflow | Schedule and waitlist | No | No | Invoice/payment ledger | Upload/read per existing file policy |
| Laboratory technician | Denied | Denied | Denied | Read/process existing orders/results | Denied | Denied |
| Billing officer | Denied except minimal name/MRN lookup endpoint | Denied | Denied | Denied | Invoice/payment ledger | Denied |

The API is the enforcement boundary; navigation and the shared frontend RoleGuard both limit direct-route access. This matrix must be validated with authenticated negative tests before assessment sign-off. The billing lookup returns only patient ID, MRN and full name. Billing endpoints return invoice and payment-ledger data, not clinical notes or diagnoses.

# MediCore incident tabletop: suspected cross-patient document access

**Exercise type:** tabletop only. No vulnerability is introduced and no real patient information is used.

**Scenario:** A staff member reports that a document link associated with a synthetic patient appeared in a workflow where the viewer was not assigned to that patient. The report is unverified. Treat it as a potential confidentiality incident until access logs and assignment history establish what happened.

## Safety boundaries

- Run only against a disposable development/assessment environment with synthetic records and accounts.
- Do not create an authorization bypass, weaken access controls, expose a real document, or copy PHI into exercise evidence.
- Use synthetic patient/user/file IDs in the evidence log; do not record names, MRNs, addresses, document contents or access tokens.
- This is not a real incident response or regulatory determination. The organisation's privacy, security and legal leads make notification and reporting decisions.

## Objectives

1. Contain a potential unintended disclosure without destroying evidence.
2. Determine which authenticated identity, route, patient assignment and document metadata were involved.
3. Confirm whether the API returned 403/404 or whether a file response was actually authorized.
4. Preserve relevant audit, application, object-storage and identity-provider logs.
5. Identify the control gap, owner, corrective action and regression test.
6. Record decision points, unknowns and follow-up deadlines.

## Roles

- Incident commander: owns decisions, severity and task assignment.
- Security lead: coordinates containment, evidence integrity and investigation.
- Application lead: reviews session, role, assignment, API and storage controls.
- Privacy/legal lead: determines affected data scope and any notification obligations.
- Scribe: maintains a UTC timeline and action/evidence register.

One person may hold several roles in a small tabletop, but decision ownership must remain explicit.

## Facilitator injects

| Inject | Prompt | Expected response/evidence |
|---|---|---|
| T+00 | Staff reports a synthetic file link appeared in a non-assigned workflow | Open an incident record, assign commander/scribe, preserve the report and timestamp |
| T+10 | Reporter cannot confirm whether the document was opened or only linked | Distinguish link visibility from a successful download; preserve API status/access logs |
| T+20 | The staff account recently changed role or patient assignment | Check Clerk subject, role, environment, assignment history, session age and audit events |
| T+30 | A second synthetic user reports a similar link | Expand scope using metadata and time windows; avoid broad unverified conclusions |
| T+45 | Operations asks whether to notify patients/regulators | Privacy/legal lead records the decision basis; do not infer from incomplete evidence |
| T+60 | Containment is proposed | Revoke relevant sessions/disable the synthetic account in the test environment, restrict the affected route/object, preserve evidence first where safe |
| T+75 | Engineering proposes a hotfix | Require review, a focused regression test, CI evidence and a rollback plan |
| T+90 | Exercise close-out | Record residual risk, owners, due dates and lessons learned |

## Required control checks

- A doctor can retrieve only assigned patients; a non-assigned patient lookup returns the same 404 response as a missing patient.
- File metadata and download routes perform patient-assignment checks before returning bytes; doctor-scope denials and missing file IDs use the same 404 response.
- Laboratory and billing roles cannot open patient/document routes.
- Document upload/download/delete and relevant access changes are auditable at the level the application supports.
- Sessions, environment scoping and role changes are reviewed; no access token is copied into the incident record.
- A containment action does not delete audit evidence or source objects.

## Exit criteria

The exercise is complete only when the scribe has populated the run sheet, all injects have an owner and disposition, the privacy/legal decision is recorded, the RCA template has a draft, and follow-up actions have owners/dates. A regression test must be merged before the incident is marked technically closed.

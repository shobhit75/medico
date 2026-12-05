# MediCore incident RCA and corrective-action worksheet

Complete this worksheet only after an exercise or real incident. Do not invent timestamps, impact, causes or evidence. Keep development exercise identifiers synthetic; store sensitive real-incident evidence only in the organisation's approved restricted incident system.

## 1. Incident summary

- Incident/exercise ID:
- Detection time (UTC):
- Start/end time (UTC), or unknown:
- Environment/build/commit:
- Severity and rationale:
- Current status:
- Incident commander:

## 2. Impact and scope

- Data classes potentially involved:
- Synthetic patients/users/files in a tabletop:
- Number of records/accounts in scope (only if evidenced):
- Whether an unauthorized response/download was confirmed:
- What remains unknown:
- Explicitly excluded scope and why:

## 3. Timeline

| Time UTC | Event | Evidence reference | Confidence |
|---|---|---|---|
| | | | |

## 4. Detection and response

- Detection source:
- Containment action and owner:
- Session/account controls applied:
- API/object-storage controls applied:
- Evidence preservation and integrity checks:
- Privacy/legal review and decision owner:
- Communications/notification decision and rationale:

## 5. Root cause analysis

- Direct technical cause (evidence-backed):
- Contributing conditions:
- Missing/delayed control:
- Why existing tests/monitoring did not prevent or detect it:
- Alternative hypotheses examined:
- Evidence that supports or contradicts each hypothesis:

## 6. Corrective and preventive actions

| Action | Type (containment/correction/prevention/detection) | Owner | Due date | Verification criterion | Status |
|---|---|---|---|---|---|
| | | | | | |

## 7. Regression prevention

- Regression test file/name:
- Expected authorization/result:
- CI run URL and commit:
- Monitoring/alert change:
- Documentation/training change:
- Rollback or residual-risk decision:

## 8. Lessons and sign-off

- What worked:
- What failed:
- What remains unresolved:
- Residual risk accepted by:
- Security lead sign-off:
- Privacy/legal sign-off:
- Clinical/data-owner sign-off:
- Closure date (UTC):

**Do not mark a real incident closed solely because a test passes.**

# Incident-response simulation — unauthorized patient-record access

**Status:** an automated synthetic regression simulation runs in backend CI. This is not a real breach, a human tabletop exercise or proof that a production incident-response team has been exercised.

## Scenario

A staff account attempts to open a patient record outside its assigned care scope. The API should return a non-enumerating 404 for the doctor-scope denial. The exercise tests detection, containment, evidence preservation, root-cause review and regression prevention.

## Exercise injects

1. A doctor account is assigned Patient A but submits a request for Patient B.
2. The API returns a non-enumerating 404 and records a privacy-minimizing `access_denied` audit event containing actor, time, route category and reason—but not the target patient ID, MRN, name or clinical content.
3. The team checks whether any data was returned, whether an access-denial event is observable, and whether unrelated operations remain available.
4. The incident lead disables the synthetic account or removes its role using the approved identity workflow.
5. The automated regression verifies that the denied request contains no patient payload, the audit event contains no target-patient identifiers, and an authorized doctor can still retrieve the assigned patient record.

## Evidence to capture

- Exercise date, environment, participants and synthetic account IDs.
- Redacted request/response, status code and correlation identifier.
- Relevant audit/security logs and their retention location.
- Containment actions and timestamps.
- Confirmed data exposure (yes/no/unknown) and justification.

## Root-cause analysis worksheet

- What happened?
- Which control should have prevented or detected it?
- Did the control work as designed?
- Was any data accessed or disclosed?
- Five-whys summary:
- Corrective action, owner and due date:
- Regression test added:
- Reviewer sign-off:

Do not use real patient data or include patient names, MRNs, credentials or tokens in exercise evidence.


## Automated CI evidence

The synthetic scenario is executed by `backend/tests/test_mongo_workflows.py::test_patient_assignment_and_doctor_idor_boundary` against the disposable MongoDB service. It verifies assigned-doctor access, a generic HTTP 404 for a different doctor, absence of patient identifiers in the response, and an `access_denied` audit record with the generic `patient_scope_guard` entity ID. The audit details contain only the denial reason and route category.

This test does not exercise real identity-provider containment, on-call escalation, external notification, evidence retention policy, human root-cause review or reviewer sign-off. Those remain part of the manual tabletop exercise.

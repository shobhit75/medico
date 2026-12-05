# Incident-response simulation — unauthorized patient-record access

**Status:** exercise worksheet only. This scenario has not been executed and no incident is claimed.

## Scenario

A staff account attempts to open a patient record outside its assigned care scope. The API should return a non-enumerating 404 for the doctor-scope denial. The exercise tests detection, containment, evidence preservation, root-cause review and regression prevention.

## Exercise injects

1. A doctor account is assigned Patient A but submits a request for Patient B.
2. The observer records timestamp, request ID, authenticated actor, route and response code using synthetic records only.
3. The team checks whether any data was returned, whether an access-denial event is observable, and whether unrelated operations remain available.
4. The incident lead disables the synthetic account or removes its role using the approved identity workflow.
5. The team verifies that repeated access attempts remain denied and that legitimate assigned-patient access still works.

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

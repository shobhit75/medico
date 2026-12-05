from scripts.export_postman_collection import build_collection


def test_collection_groups_routes_and_converts_path_parameters():
    schema = {
        "info": {"version": "0.8.0"},
        "paths": {
            "/api/patients/{patient_id}": {
                "get": {
                    "tags": ["Patients"],
                    "summary": "Get patient",
                    "operationId": "get_patient",
                    "security": [{"HTTPBearer": []}],
                    "parameters": [{
                        "name": "patient_id", "in": "path", "required": True,
                        "schema": {"type": "string"},
                    }],
                }
            },
            "/healthz": {
                "get": {"tags": ["Health"], "summary": "Health probe", "operationId": "healthz"}
            },
        },
    }
    collection = build_collection(schema)
    assert collection["info"]["version"] == "0.8.0"
    assert sum(len(folder["item"]) for folder in collection["item"]) == 2
    patients = next(folder for folder in collection["item"] if folder["name"] == "Patients")
    request = patients["item"][0]["request"]
    assert request["url"]["raw"] == "{{baseUrl}}/api/patients/:patient_id"
    assert request["url"]["variable"][0]["key"] == "patient_id"
    assert request["auth"]["type"] == "bearer"
    health = next(folder for folder in collection["item"] if folder["name"] == "Health")
    assert health["item"][0]["request"]["auth"]["type"] == "noauth"


def test_collection_ignores_openapi_non_http_extensions():
    schema = {
        "info": {"version": "1.0"},
        "paths": {
            "/api/patients": {
                "parameters": [{"name": "shared", "in": "query"}],
                "get": {"tags": ["Patients"], "operationId": "list_patients"},
                "x-internal-note": {"do_not_export": True},
            }
        },
    }
    collection = build_collection(schema)
    assert sum(len(folder["item"]) for folder in collection["item"]) == 1
    assert len(collection["item"]) == 1

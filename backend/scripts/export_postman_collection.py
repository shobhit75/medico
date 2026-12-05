"""Generate a versioned Postman collection from MediCore's FastAPI OpenAPI schema.

Run from backend/: python scripts/export_postman_collection.py --output ../MediCore.postman_collection.json
No database connection or patient data is required.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from collections import OrderedDict
from pathlib import Path
from typing import Any

POSTMAN_SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"
HTTP_METHODS = {"get", "post", "put", "patch", "delete", "options", "head"}


def _postman_path(path: str) -> tuple[str, list[dict[str, str]]]:
    variables: list[dict[str, str]] = []

    def replace(match: re.Match[str]) -> str:
        name = match.group(1)
        variables.append({
            "key": name,
            "value": "{{" + name + "}}",
            "description": "Set this path parameter before sending the request.",
        })
        return ":" + name

    return re.sub(r"\{([^{}]+)\}", replace, path), variables


def _operation_request(path: str, method: str, operation: dict[str, Any]) -> dict[str, Any]:
    converted_path, path_variables = _postman_path(path)
    raw_url = "{{baseUrl}}" + (converted_path if converted_path.startswith("/") else "/" + converted_path)
    query = []
    headers = []

    for parameter in operation.get("parameters", []):
        name = parameter.get("name", "parameter")
        location = parameter.get("in")
        if location == "path":
            continue
        if location == "query":
            query.append({
                "key": name,
                "value": "{{" + name + "}}",
                "description": parameter.get("description", "Set this parameter before sending the request."),
            })
        elif location == "header":
            headers.append({"key": name, "value": "{{" + name + "}}"})

    request: dict[str, Any] = {
        "method": method.upper(),
        "header": headers,
        "url": {
            "raw": raw_url,
            "host": ["{{baseUrl}}"],
            "path": [part for part in converted_path.strip("/").split("/") if part],
            "variable": path_variables,
            "query": query,
        },
        "description": "\n".join(filter(None, [
            operation.get("summary", ""),
            operation.get("description", ""),
            "OpenAPI operationId: " + operation.get("operationId", "not-defined"),
            "Request and response contracts are defined in the generated OpenAPI schema.",
        ])),
    }

    request_body = operation.get("requestBody", {})
    content_types = list(request_body.get("content", {}).keys())
    if "application/json" in content_types:
        request["header"].append({"key": "Content-Type", "value": "application/json"})
        request["description"] += "\nRequest body schema: application/json (see OpenAPI for required fields and examples)."
    elif content_types:
        request["description"] += "\nRequest content types: " + ", ".join(content_types)

    if operation.get("security"):
        request["auth"] = {
            "type": "bearer",
            "bearer": [{"key": "token", "value": "{{clerkSessionToken}}", "type": "string"}],
        }
    else:
        request["auth"] = {"type": "noauth"}

    return {
        "name": operation.get("summary") or f"{method.upper()} {path}",
        "request": request,
        "response": [],
    }


def build_collection(openapi: dict[str, Any]) -> dict[str, Any]:
    """Build a Postman v2.1 collection without writing it to disk."""
    groups: OrderedDict[str, list[dict[str, Any]]] = OrderedDict()
    operations_seen: set[tuple[str, str]] = set()
    for path in sorted(openapi.get("paths", {})):
        path_item = openapi["paths"][path]
        for method in sorted(HTTP_METHODS):
            operation = path_item.get(method)
            if not isinstance(operation, dict):
                continue
            identity = (method, path)
            if identity in operations_seen:
                raise ValueError(f"Duplicate OpenAPI operation: {method.upper()} {path}")
            operations_seen.add(identity)
            tag = str((operation.get("tags") or ["Other"])[0])
            groups.setdefault(tag, []).append(_operation_request(path, method, operation))

    return {
        "info": {
            "name": "MediCore API",
            "description": f"Versioned collection generated from MediCore FastAPI OpenAPI. Use synthetic data only in development. Includes {len(operations_seen)} HTTP operations.",
            "schema": POSTMAN_SCHEMA,
            "version": str(openapi.get("info", {}).get("version", "1.0.0")),
        },
        "auth": {
            "type": "bearer",
            "bearer": [{"key": "token", "value": "{{clerkSessionToken}}", "type": "string"}],
        },
        "variable": [
            {"key": "baseUrl", "value": "http://localhost:8001"},
            {"key": "clerkSessionToken", "value": "replace-with-a-short-lived-development-session-token"},
        ],
        "item": [{"name": name, "item": items} for name, items in groups.items()],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=Path("../MediCore.postman_collection.json"))
    args = parser.parse_args()

    backend_root = Path(__file__).resolve().parents[1]
    if str(backend_root) not in sys.path:
        sys.path.insert(0, str(backend_root))
    from server import app

    collection = build_collection(app.openapi())
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(collection, indent=2) + "\n", encoding="utf-8")
    operation_count = sum(len(folder["item"]) for folder in collection["item"])
    print(f"Exported {operation_count} operations to {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

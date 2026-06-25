#!/usr/bin/env python3
"""Serve the ADA program site with shared edit history API."""

from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).parent
HISTORY_DIR = ROOT / "data" / "edit-history"
VERSIONS_DIR = HISTORY_DIR / "versions"
MANIFEST_PATH = HISTORY_DIR / "manifest.json"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def read_manifest() -> dict:
    if not MANIFEST_PATH.exists():
        return {"currentVersionId": None, "versions": []}
    return json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))


def write_manifest(manifest: dict) -> None:
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    VERSIONS_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def read_version(version_id: str) -> dict | None:
    path = VERSIONS_DIR / f"{version_id}.json"
    if not path.exists():
        return None
    return json.loads(path.read_text(encoding="utf-8"))


def write_version(version_id: str, payload: dict) -> None:
    VERSIONS_DIR.mkdir(parents=True, exist_ok=True)
    path = VERSIONS_DIR / f"{version_id}.json"
    path.write_text(json.dumps(payload, indent=2), encoding="utf-8")


def count_non_empty(fields: dict) -> int:
    return sum(1 for value in fields.values() if str(value).strip())


def diff_fields(previous: dict | None, current: dict) -> int:
    if not previous:
        return count_non_empty(current)
    changed = 0
    keys = set(previous.keys()) | set(current.keys())
    for key in keys:
        if (previous.get(key) or "") != (current.get(key) or ""):
            changed += 1
    return changed


def ensure_initial_version() -> None:
    manifest = read_manifest()
    if manifest.get("currentVersionId"):
        return

    version_id = str(uuid.uuid4())
    fields: dict = {}
    write_version(
        version_id,
        {
            "id": version_id,
            "createdAt": utc_now(),
            "source": "initial",
            "author": "System",
            "label": "Initial blank version",
            "fields": fields,
        },
    )
    manifest = {
        "currentVersionId": version_id,
        "versions": [
            {
                "id": version_id,
                "createdAt": utc_now(),
                "source": "initial",
                "author": "System",
                "label": "Initial blank version",
                "fieldCount": 0,
                "changedFields": 0,
            }
        ],
    }
    write_manifest(manifest)


def create_version(fields: dict, source: str, author: str, label: str) -> dict:
    manifest = read_manifest()
    current_id = manifest.get("currentVersionId")
    previous = read_version(current_id) if current_id else None
    previous_fields = previous.get("fields", {}) if previous else {}

    if source == "edit" and previous_fields == fields:
        return {"version": manifest["versions"][0] if manifest["versions"] else None, "unchanged": True}

    version_id = str(uuid.uuid4())
    created_at = utc_now()
    changed_fields = diff_fields(previous_fields, fields)

    version_record = {
        "id": version_id,
        "createdAt": created_at,
        "source": source,
        "author": author or "Anonymous",
        "label": label,
        "fieldCount": count_non_empty(fields),
        "changedFields": changed_fields,
    }

    write_version(
        version_id,
        {
            **version_record,
            "fields": fields,
        },
    )

    manifest["currentVersionId"] = version_id
    manifest.setdefault("versions", [])
    manifest["versions"].insert(0, version_record)
    write_manifest(manifest)
    return {"version": version_record, "unchanged": False}


class ProgramHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def end_headers(self) -> None:
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/history":
            self.send_json(200, {"versions": read_manifest().get("versions", [])})
            return
        if parsed.path == "/api/history/current":
            manifest = read_manifest()
            current_id = manifest.get("currentVersionId")
            if not current_id:
                self.send_json(404, {"error": "No current version"})
                return
            version = read_version(current_id)
            if not version:
                self.send_json(404, {"error": "Current version not found"})
                return
            self.send_json(
                200,
                {
                    "version": {k: v for k, v in version.items() if k != "fields"},
                    "fields": version.get("fields", {}),
                },
            )
            return
        if parsed.path.startswith("/api/history/"):
            version_id = parsed.path.rsplit("/", 1)[-1]
            version = read_version(version_id)
            if not version:
                self.send_json(404, {"error": "Version not found"})
                return
            self.send_json(200, version)
            return
        super().do_GET()

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        length = int(self.headers.get("Content-Length", 0))
        body = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(body.decode("utf-8") or "{}")
        except json.JSONDecodeError:
            self.send_json(400, {"error": "Invalid JSON body"})
            return

        if parsed.path == "/api/history":
            fields = payload.get("fields")
            if not isinstance(fields, dict):
                self.send_json(400, {"error": "fields object is required"})
                return
            result = create_version(
                fields=fields,
                source=payload.get("source", "edit"),
                author=payload.get("author", "Anonymous"),
                label=payload.get("label", "Auto-save"),
            )
            self.send_json(200, result)
            return

        if parsed.path == "/api/history/upload":
            fields = payload.get("fields")
            if not isinstance(fields, dict):
                self.send_json(400, {"error": "fields object is required"})
                return
            result = create_version(
                fields=fields,
                source="upload",
                author=payload.get("author", "Anonymous"),
                label=payload.get("label", "Uploaded previous version"),
            )
            self.send_json(200, result)
            return

        if parsed.path.endswith("/restore") and parsed.path.startswith("/api/history/"):
            version_id = parsed.path.split("/")[3]
            version = read_version(version_id)
            if not version:
                self.send_json(404, {"error": "Version not found"})
                return
            label = payload.get("label") or f"Restored version from {version.get('createdAt', version_id)}"
            result = create_version(
                fields=version.get("fields", {}),
                source="restore",
                author=payload.get("author", "Anonymous"),
                label=label,
            )
            self.send_json(
                200,
                {
                    **result,
                    "fields": version.get("fields", {}),
                },
            )
            return

        self.send_json(404, {"error": "Not found"})

    def send_json(self, status: int, payload: dict) -> None:
        data = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, format: str, *args) -> None:
        if str(args[0]).startswith("GET /api/") or str(args[0]).startswith("POST /api/"):
            super().log_message(format, *args)


def main() -> None:
    ensure_initial_version()
    port = 8765
    server = ThreadingHTTPServer(("127.0.0.1", port), ProgramHandler)
    print(f"Serving ADA program site at http://127.0.0.1:{port}")
    print("Edit history API enabled.")
    server.serve_forever()


if __name__ == "__main__":
    main()

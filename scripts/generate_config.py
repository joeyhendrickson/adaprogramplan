#!/usr/bin/env python3
"""Generate frontend Supabase config from .env.local."""

import json
import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ENV_PATH = ROOT / ".env.local"
OUTPUT = ROOT / "assets" / "js" / "supabase-config.js"


def load_env(path: Path) -> dict[str, str]:
    env: dict[str, str] = {}

    if path.exists():
        for line in path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            env[key.strip()] = value.strip()

    for key, value in os.environ.items():
        if value and key not in env:
            env[key] = value

    return env


def main() -> None:
    env = load_env(ENV_PATH)
    config = {
        "url": env.get("NEXT_PUBLIC_SUPABASE_URL") or env.get("SUPABASE_URL", ""),
        "anonKey": env.get("NEXT_PUBLIC_SUPABASE_ANON_KEY", ""),
        "projectId": env.get("SUPABASE_PROJECT_ID", ""),
        "projectName": env.get("SUPABASE_PROJECT_NAME", ""),
        "region": env.get("SUPABASE_REGION", ""),
    }

    if not config["url"] or not config["anonKey"]:
        raise SystemExit("Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY")

    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(
        "window.__SUPABASE_CONFIG__ = "
        + json.dumps(config, indent=2)
        + ";\n",
        encoding="utf-8",
    )
    print(f"Generated {OUTPUT}")


if __name__ == "__main__":
    main()

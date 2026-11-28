#!/usr/bin/env python3
"""Build a deterministic marketplace zip and print its release metadata.

Usage: python3 tools/package_plugin.py packages/template --out my-plugin-0.1.0.zip
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import zipfile
from pathlib import Path

MAX_MAIN_SOURCE = 120000
MAX_ARCHIVE_BYTES = 1024 * 1024
PACKAGE_FILES = ("plugin.json", "main.js", "README.md")


def package_plugin(source: Path, output: Path) -> dict[str, object]:
    source = source.resolve()
    output = output.resolve()
    try:
        descriptor = json.loads((source / "plugin.json").read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError(f"invalid plugin.json: {exc}") from exc
    if not isinstance(descriptor, dict):
        raise ValueError("plugin.json must be an object")
    if not isinstance(descriptor.get("id"), str) or not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,63}", descriptor["id"]):
        raise ValueError("plugin.json id must be lowercase kebab-case")
    if not isinstance(descriptor.get("name"), str) or not descriptor["name"].strip():
        raise ValueError("plugin.json name is required")
    if not isinstance(descriptor.get("version"), str) or not re.fullmatch(r"\d+\.\d+\.\d+", descriptor["version"]):
        raise ValueError("plugin.json version must be X.Y.Z")
    if descriptor.get("entry") != "main.js":
        raise ValueError("plugin.json entry must be main.js")
    if not isinstance(descriptor.get("capabilities"), list) or not all(isinstance(item, str) for item in descriptor["capabilities"]):
        raise ValueError("plugin.json capabilities must be a string array")

    contents: dict[str, bytes] = {}
    for name in PACKAGE_FILES:
        try:
            contents[name] = (source / name).read_bytes()
        except OSError as exc:
            raise ValueError(f"missing package file {name}: {exc}") from exc
    if len(contents["main.js"]) > MAX_MAIN_SOURCE:
        raise ValueError("main.js exceeds 120000 bytes")

    output.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output, "w") as archive:
        for name in PACKAGE_FILES:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, contents[name])
    data = output.read_bytes()
    if len(data) > MAX_ARCHIVE_BYTES:
        output.unlink(missing_ok=True)
        raise ValueError("package exceeds the 1 MiB marketplace limit")
    return {"path": output, "sizeBytes": len(data), "sha256": hashlib.sha256(data).hexdigest(), "id": descriptor["id"], "version": descriptor["version"]}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, help="directory containing plugin.json, main.js and README.md")
    parser.add_argument("--out", type=Path, help="output zip (default: <id>-<version>.zip in the current directory)")
    args = parser.parse_args()
    output = args.out
    if output is None:
        try:
            descriptor = json.loads((args.source / "plugin.json").read_text(encoding="utf-8"))
            output = Path(f"{descriptor['id']}-{descriptor['version']}.zip")
        except Exception as exc:
            parser.error(f"cannot derive output name: {exc}")
    try:
        result = package_plugin(args.source, output)
    except ValueError as exc:
        parser.exit(1, f"package failed: {exc}\n")
    print(f"PACKAGE={result['path']}")
    print(f"SIZE_BYTES={result['sizeBytes']}")
    print(f"SHA256={result['sha256']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

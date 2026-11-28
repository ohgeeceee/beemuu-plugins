#!/usr/bin/env python3
"""Tests for the deterministic marketplace plugin packager."""
import hashlib
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

from package_plugin import PACKAGE_FILES, package_plugin

ROOT = Path(__file__).resolve().parent.parent


class PackagePluginTests(unittest.TestCase):
    def test_repository_template_is_valid_and_reproducible(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            first = Path(directory) / "first.zip"
            second = Path(directory) / "second.zip"
            one = package_plugin(ROOT / "packages" / "template", first)
            two = package_plugin(ROOT / "packages" / "template", second)
            self.assertEqual(first.read_bytes(), second.read_bytes())
            self.assertEqual(one["sha256"], hashlib.sha256(first.read_bytes()).hexdigest())
            self.assertEqual(one["sizeBytes"], first.stat().st_size)
            self.assertEqual(one["id"], "my-plugin")
            with zipfile.ZipFile(first) as archive:
                self.assertEqual(archive.namelist(), list(PACKAGE_FILES))
                descriptor = json.loads(archive.read("plugin.json"))
                self.assertEqual(descriptor["entry"], "main.js")

    def test_rejects_invalid_descriptor(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source"
            source.mkdir()
            (source / "plugin.json").write_text(json.dumps({"id": "Bad ID", "version": "1.0.0", "entry": "main.js", "capabilities": []}), encoding="utf-8")
            (source / "main.js").write_text("export function activate() {}", encoding="utf-8")
            (source / "README.md").write_text("Bad package", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "kebab-case"):
                package_plugin(source, Path(directory) / "bad.zip")

    def test_rejects_missing_source_and_oversized_main(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "source"
            source.mkdir()
            (source / "plugin.json").write_text(json.dumps({"id": "valid-id", "name": "Valid", "version": "1.0.0", "entry": "main.js", "capabilities": []}), encoding="utf-8")
            (source / "README.md").write_text("Valid", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "missing package file main.js"):
                package_plugin(source, Path(directory) / "missing.zip")
            (source / "main.js").write_bytes(b"x" * 120001)
            with self.assertRaisesRegex(ValueError, "120000"):
                package_plugin(source, Path(directory) / "large.zip")


if __name__ == "__main__":
    unittest.main()

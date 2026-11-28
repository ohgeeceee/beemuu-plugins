#!/usr/bin/env python3
"""Unit tests for the registry signer (requires PyNaCl)."""
from __future__ import annotations

import base64
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

from nacl.exceptions import BadSignatureError
from nacl.signing import SigningKey

from sign_registry import sign_file, signature_document


class RegistrySigningTests(unittest.TestCase):
    def setUp(self) -> None:
        self.seed = bytes(range(32))
        self.seed_b64 = base64.b64encode(self.seed).decode("ascii")
        self.payload = b'{"schemaVersion":1,"plugins":[]}\n'

    def test_signs_exact_bytes_and_derives_key_id(self) -> None:
        document = signature_document(self.payload, self.seed_b64)
        public_key = bytes(SigningKey(self.seed).verify_key)
        self.assertEqual(document["v"], 1)
        self.assertEqual(document["keyId"], hashlib.sha256(public_key).digest()[:8].hex())
        signature = base64.b64decode(document["sig"], validate=True)
        self.assertEqual(len(signature), 64)
        SigningKey(self.seed).verify_key.verify(self.payload, signature)
        with self.assertRaises(BadSignatureError):
            SigningKey(self.seed).verify_key.verify(self.payload + b"\n", signature)

    def test_file_round_trip_uses_unchanged_registry_bytes(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            registry = Path(directory) / "registry.json"
            signature = Path(directory) / "registry.json.sig"
            registry.write_bytes(self.payload)
            document = sign_file(registry, signature, self.seed_b64)
            self.assertEqual(registry.read_bytes(), self.payload)
            self.assertEqual(json.loads(signature.read_text(encoding="utf-8")), document)

    def test_rejects_missing_malformed_and_wrong_length_seeds(self) -> None:
        for seed in ("", "not base64!", base64.b64encode(b"short").decode("ascii")):
            with self.subTest(seed=seed), self.assertRaises(ValueError):
                signature_document(self.payload, seed)


if __name__ == "__main__":
    unittest.main()

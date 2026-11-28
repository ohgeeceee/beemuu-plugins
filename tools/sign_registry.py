#!/usr/bin/env python3
"""Sign the exact registry.json bytes with the marketplace Ed25519 key.

The private seed is read from REGISTRY_SIGNING_PRIVATE_KEY as base64-encoded
32-byte Ed25519 seed. The JSON signature document is compatible with the
BeeEmUu app's WebCrypto verifier; it is not a minisign/Ed25519ph signature.

Usage: python3 tools/sign_registry.py _site/registry.json _site/registry.json.sig
"""
from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import json
import os
from pathlib import Path

from nacl.signing import SigningKey


def signature_document(payload: bytes, seed_b64: str) -> dict[str, object]:
    """Return a signature document without ever serializing the payload."""
    try:
        seed = base64.b64decode(seed_b64.strip(), validate=True)
    except (binascii.Error, ValueError) as exc:
        raise ValueError("REGISTRY_SIGNING_PRIVATE_KEY must be valid base64") from exc
    if len(seed) != 32:
        raise ValueError("REGISTRY_SIGNING_PRIVATE_KEY must decode to a 32-byte Ed25519 seed")

    signing_key = SigningKey(seed)
    public_key = bytes(signing_key.verify_key)
    signature = signing_key.sign(payload).signature
    return {
        "v": 1,
        "keyId": hashlib.sha256(public_key).digest()[:8].hex(),
        "sig": base64.b64encode(signature).decode("ascii"),
    }


def sign_file(registry_path: Path, signature_path: Path, seed_b64: str) -> dict[str, object]:
    document = signature_document(registry_path.read_bytes(), seed_b64)
    signature_path.write_text(json.dumps(document, indent=2) + "\n", encoding="utf-8")
    return document


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("registry", type=Path, help="registry.json whose exact bytes will be signed")
    parser.add_argument("signature", type=Path, help="destination registry.json.sig")
    args = parser.parse_args()

    seed_b64 = os.environ.get("REGISTRY_SIGNING_PRIVATE_KEY", "")
    if not seed_b64.strip():
        parser.error("REGISTRY_SIGNING_PRIVATE_KEY is required")
    try:
        document = sign_file(args.registry, args.signature, seed_b64)
    except (OSError, ValueError) as exc:
        parser.exit(1, f"registry signing failed: {exc}\n")
    print(f"Signed {args.registry} -> {args.signature} (keyId {document['keyId']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

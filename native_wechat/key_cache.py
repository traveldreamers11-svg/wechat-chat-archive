"""Optional DPAPI-protected database-key cache for offline text export.

Keys are stored only after a successful live memory acquisition or a verified
cached-key read.  Each key is revalidated against the current database first
page before use; rotated salts or replaced databases never reuse stale keys.
"""
from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path

from .sqlcipher import verify_enc_key

KEY_CACHE_VERSION = 1
KEY_ENTROPY = b"chat-export-studio/native-db-keys/v1"
KEY_DESCRIPTION = "聊天导出助手 · 微信数据库离线密钥"


def _key_path(cache_dir: Path, folder: str) -> Path:
    digest = hashlib.sha256(folder.encode("utf-8")).hexdigest()[:20]
    return Path(cache_dir) / f"keys-{digest}.dpapi"


def save_account_keys(cache_dir: Path, folder: str, keys: dict[bytes, bytes]) -> int:
    from .win_crypto import dpapi_protect

    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    payload = {
        "version": KEY_CACHE_VERSION, "folder": folder, "savedAt": int(time.time()),
        # Hex is transient inside the DPAPI plaintext; the on-disk file is encrypted.
        "keys": [{"salt": salt.hex(), "key": key.hex()} for salt, key in keys.items()],
    }
    raw = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    encrypted = dpapi_protect(raw, KEY_ENTROPY, KEY_DESCRIPTION)
    target = _key_path(cache_dir, folder)
    temporary = target.with_name(target.name + f".{os.getpid()}.tmp")
    temporary.write_bytes(encrypted)
    os.replace(temporary, target)
    return len(keys)


def load_account_keys(cache_dir: Path | None, folder: str, pages: dict[bytes, bytes]) -> dict[bytes, bytes]:
    """Return only keys whose HMAC still matches the current on-disk page 1."""
    if cache_dir is None:
        return {}
    from .win_crypto import dpapi_unprotect

    path = _key_path(Path(cache_dir), folder)
    try:
        raw = dpapi_unprotect(path.read_bytes(), KEY_ENTROPY)
        payload = json.loads(raw.decode("utf-8"))
        if payload.get("version") != KEY_CACHE_VERSION or payload.get("folder") != folder:
            return {}
        valid: dict[bytes, bytes] = {}
        for item in payload.get("keys", []):
            salt_hex, key_hex = item.get("salt", ""), item.get("key", "")
            if len(salt_hex) != 32 or len(key_hex) != 64:
                continue
            salt, key = bytes.fromhex(salt_hex), bytes.fromhex(key_hex)
            page1 = pages.get(salt)
            if page1 is not None and verify_enc_key(key, page1):
                valid[salt] = key
        return valid
    except Exception:
        # Missing, damaged, foreign-user or rotated-key cache: require a live read.
        return {}


def cached_key_accounts(cache_dir: Path | None) -> set[str]:
    """Return account folders with a decryptable key-cache envelope."""
    if cache_dir is None:
        return set()
    from .win_crypto import dpapi_unprotect

    accounts: set[str] = set()
    for path in sorted(Path(cache_dir).glob("keys-*.dpapi")):
        try:
            payload = json.loads(dpapi_unprotect(path.read_bytes(), KEY_ENTROPY).decode("utf-8"))
            if payload.get("version") == KEY_CACHE_VERSION and isinstance(payload.get("keys"), list) and payload["keys"]:
                accounts.add(str(payload.get("folder") or ""))
        except Exception:
            continue
    accounts.discard("")
    return accounts

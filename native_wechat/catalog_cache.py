"""DPAPI-protected, on-demand cache of the conversation browser.

Only catalog metadata, the latest preview messages and avatars are cached.
Database/media keys, decrypted databases and full message histories are never
stored here.  Reading the cache performs no process-memory scan; only an
explicit "read WeChat" action refreshes an account's entry.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import time
from pathlib import Path

CACHE_VERSION = 1
ENTROPY = b"chat-export-studio/native-catalog/v1"
DESCRIPTION = "聊天导出助手 · 本机微信读取缓存"


def account_label(folder: str) -> str:
    """Readable account label derived from WeChat's data folder, without exposing keys."""
    return re.sub(r"_[0-9a-fA-F]{4}$", "", folder) or folder


def _entry_path(cache_dir: Path, folder: str) -> Path:
    digest = hashlib.sha256(folder.encode("utf-8")).hexdigest()[:20]
    return Path(cache_dir) / f"account-{digest}.dpapi"


def save_account_catalog(cache_dir: Path, folder: str, items: list[dict],
                         read_at: int | None = None) -> dict:
    from .win_crypto import dpapi_protect

    cache_dir = Path(cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    read_at = int(read_at if read_at is not None else time.time())
    payload = {
        "version": CACHE_VERSION, "folder": folder, "label": account_label(folder),
        "lastReadAt": read_at, "items": items,
    }
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    encrypted = dpapi_protect(raw, ENTROPY, DESCRIPTION)
    target = _entry_path(cache_dir, folder)
    temporary = target.with_name(target.name + f".{os.getpid()}.tmp")
    temporary.write_bytes(encrypted)
    os.replace(temporary, target)
    return {"id": folder, "label": account_label(folder), "itemCount": len(items), "lastReadAt": read_at}


def load_account_catalogs(cache_dir: Path) -> list[dict]:
    from .win_crypto import dpapi_unprotect

    cache_dir = Path(cache_dir)
    if not cache_dir.is_dir():
        return []
    accounts: list[dict] = []
    for path in sorted(cache_dir.glob("account-*.dpapi")):
        try:
            raw = dpapi_unprotect(path.read_bytes(), ENTROPY)
            payload = json.loads(raw.decode("utf-8"))
            if payload.get("version") != CACHE_VERSION or not isinstance(payload.get("items"), list):
                continue
            folder = str(payload.get("folder") or "")
            if not folder or not all(isinstance(item, dict) and item.get("id") for item in payload["items"]):
                continue
            accounts.append({
                "id": folder, "label": str(payload.get("label") or account_label(folder)),
                "lastReadAt": int(payload.get("lastReadAt") or 0), "items": payload["items"],
            })
        except Exception:
            # A cache from another Windows user or a damaged entry is simply ignored;
            # a manual read recreates it from WeChat's local data.
            continue
    accounts.sort(key=lambda account: (-account["lastReadAt"], account["label"]))
    return accounts


def assemble_library(cached: list[dict], unlocked: dict[str, list[dict]],
                     offline_ids: set[str] | None = None) -> dict:
    """Merge refreshed accounts over cache and return account-separated libraries."""
    now = int(time.time())
    offline_ids = offline_ids or set()
    by_folder: dict[str, dict] = {
        entry["id"]: dict(entry, status="offline" if entry["id"] in offline_ids else "cached", refreshed=False)
        for entry in cached
    }
    for folder, items in unlocked.items():
        by_folder[folder] = {
            "id": folder, "label": account_label(folder), "lastReadAt": now,
            "items": items, "status": "offline" if folder in offline_ids else "unlocked", "refreshed": True,
        }
    accounts = sorted(by_folder.values(), key=lambda account: (
        0 if account["status"] == "unlocked" else 1 if account["status"] == "offline" else 2,
        -account["lastReadAt"], account["label"]))
    all_items: list[dict] = []
    summaries: list[dict] = []
    for account in accounts:
        folder, label = account["id"], account["label"]
        for item in account["items"]:
            item["accountId"] = folder
            item["accountLabel"] = label
            all_items.append(item)
        summaries.append({"id": folder, "label": label, "itemCount": len(account["items"]),
                          "lastReadAt": account["lastReadAt"], "status": account["status"]})
    return {"items": all_items, "accounts": summaries,
            "formats": ["html", "xlsx", "txt", "json", "csv", "markdown"]}


def load_cached_library(cache_dir: Path) -> dict:
    from .key_cache import cached_key_accounts
    result = assemble_library(load_account_catalogs(cache_dir), {}, cached_key_accounts(cache_dir))
    result["warnings"] = ["已载入上次读取的账号列表；此操作不扫描微信，只有手动「重新读取本机微信」才会更新。"] if result["items"] else []
    return result

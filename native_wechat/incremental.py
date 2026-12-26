"""Persistent, idempotent incremental archive for locally read WeChat data.

Each sync compares the current decrypted snapshot with a stable SQLite message
warehouse, inserts only unseen rows and updates changed rows.  The readable
output (HTML/Excel/JSON/...) is then regenerated atomically from the complete
warehouse into the same files, so repeated syncs never create timestamped
copies or duplicate messages.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sqlite3
import tempfile
import time
from dataclasses import replace
from pathlib import Path
from typing import Callable, Iterable

from .exporter import (_decrypt_account, _display_name, _parse_native_id, _read_contacts,
                       _row_to_time, NativeExportError, Progress, read_conversation, unlock_library)

ARCHIVE_DB_NAME = "wechat_archive.sqlite3"
ARCHIVE_FOLDER_NAME = "微信增量归档"
SCHEMA_VERSION = 1


def connect_archive(path: Path) -> sqlite3.Connection:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(path, timeout=30)
    connection.row_factory = sqlite3.Row
    connection.executescript("""
        PRAGMA journal_mode=DELETE;
        PRAGMA synchronous=NORMAL;
        CREATE TABLE IF NOT EXISTS meta (
            key TEXT PRIMARY KEY, value TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS conversations (
            account_id TEXT NOT NULL, username TEXT NOT NULL,
            display_name TEXT NOT NULL, kind TEXT NOT NULL,
            first_time INTEGER, last_time INTEGER, message_count INTEGER NOT NULL DEFAULT 0,
            last_sync_at INTEGER NOT NULL, last_local_id INTEGER,
            PRIMARY KEY (account_id, username)
        );
        CREATE TABLE IF NOT EXISTS messages (
            account_id TEXT NOT NULL, username TEXT NOT NULL, message_key TEXT NOT NULL,
            local_id INTEGER, server_id INTEGER, local_type INTEGER, create_time INTEGER NOT NULL,
            sender_username TEXT, sender_name TEXT, semantic_type TEXT NOT NULL,
            body TEXT NOT NULL, links_json TEXT NOT NULL,
            first_seen_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
            PRIMARY KEY (account_id, username, message_key)
        );
        CREATE INDEX IF NOT EXISTS messages_timeline
            ON messages(create_time, local_id);
        CREATE INDEX IF NOT EXISTS messages_conversation
            ON messages(account_id, username, create_time);
        CREATE TABLE IF NOT EXISTS sync_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER NOT NULL,
            finished_at INTEGER NOT NULL, account_id TEXT, conversation_count INTEGER NOT NULL,
            added INTEGER NOT NULL, updated INTEGER NOT NULL, unchanged INTEGER NOT NULL
        );
    """)
    existing = connection.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
    if existing is None:
        connection.execute("INSERT INTO meta(key,value) VALUES('schema_version',?)", (str(SCHEMA_VERSION),))
        connection.commit()
    elif int(existing[0]) != SCHEMA_VERSION:
        connection.close()
        raise NativeExportError("增量归档数据库版本不兼容，请更换保存目录。")
    return connection


def stable_message_key(*, local_id: int, server_id: int, create_time: int, local_type: int,
                       body: str, links: list[str]) -> str:
    """Stable across snapshots; unlike local_id alone it survives resets for server rows."""
    if server_id:
        return "s:" + str(server_id)
    material = "\x00".join((str(local_id), str(create_time), str(local_type), body, "\x1f".join(links)))
    return "l:" + hashlib.sha256(material.encode("utf-8")).hexdigest()[:24]


def sync_message_rows(connection: sqlite3.Connection, *, account_id: str, username: str,
                      raw_rows: list[dict], messages: list[dict], now: int | None = None) -> dict:
    """Upsert one conversation snapshot and return added/updated/unchanged counts."""
    if len(raw_rows) != len(messages):
        raise NativeExportError("消息快照结构不一致。")
    now = int(now if now is not None else time.time())
    existing = {
        row["message_key"]: (row["body"], row["links_json"], row["sender_username"], row["sender_name"],
                             row["semantic_type"], row["local_id"], row["server_id"], row["create_time"],
                             row["local_type"])
        for row in connection.execute(
            "SELECT message_key,body,links_json,sender_username,sender_name,semantic_type,"
            "local_id,server_id,create_time,local_type FROM messages WHERE account_id=? AND username=?",
            (account_id, username))
    }
    added = updated = unchanged = 0
    for raw, message in zip(raw_rows, messages):
        links = [str(item) for item in (raw.get("links") or [])]
        links_json = json.dumps(links, ensure_ascii=False, separators=(",", ":"))
        sender_name = str(message.get("accountName") or "")
        sender_username = str(raw.get("sender_username") or "")
        semantic_type = str(message.get("type") or "other")
        stable = stable_message_key(local_id=int(raw["local_id"]), server_id=int(raw["server_id"]),
                                    create_time=int(raw["create_time"]), local_type=int(raw["local_type"]),
                                    body=str(raw.get("body") or ""), links=links)
        values = (str(raw.get("body") or ""), links_json, sender_username, sender_name, semantic_type,
                  int(raw["local_id"]), int(raw["server_id"]), int(raw["create_time"]), int(raw["local_type"]))
        previous = existing.get(stable)
        if previous is None:
            connection.execute(
                "INSERT INTO messages(account_id,username,message_key,body,links_json,sender_username,"
                "sender_name,semantic_type,local_id,server_id,create_time,local_type,first_seen_at,updated_at) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (account_id, username, stable, *values, now, now))
            existing[stable] = values
            added += 1
        elif previous != values:
            connection.execute(
                "UPDATE messages SET body=?,links_json=?,sender_username=?,sender_name=?,semantic_type=?,"
                "local_id=?,server_id=?,create_time=?,local_type=?,updated_at=? "
                "WHERE account_id=? AND username=? AND message_key=?",
                (*values, now, account_id, username, stable))
            existing[stable] = values
            updated += 1
        else:
            unchanged += 1
    return {"added": added, "updated": updated, "unchanged": unchanged}


def _update_conversation(connection: sqlite3.Connection, *, account_id: str, username: str,
                         display_name: str, kind: str, now: int, latest_local_id: int | None) -> int:
    total, first, last = connection.execute(
        "SELECT COUNT(*),MIN(create_time),MAX(create_time) FROM messages WHERE account_id=? AND username=?",
        (account_id, username)).fetchone()
    connection.execute(
        "INSERT INTO conversations(account_id,username,display_name,kind,first_time,last_time,message_count,"
        "last_sync_at,last_local_id) VALUES(?,?,?,?,?,?,?,?,?) "
        "ON CONFLICT(account_id,username) DO UPDATE SET display_name=excluded.display_name,kind=excluded.kind,"
        "first_time=excluded.first_time,last_time=excluded.last_time,message_count=excluded.message_count,"
        "last_sync_at=excluded.last_sync_at,last_local_id=excluded.last_local_id",
        (account_id, username, display_name, kind, first, last, int(total), now, latest_local_id))
    return int(total)


def render_persistent_archive(connection: sqlite3.Connection, archive_dir: Path, options,
                              emit: Progress | None = None) -> dict:
    """Regenerate the selected readable format in place from the whole warehouse."""
    from archive import build

    rows = connection.execute(
        "SELECT m.*,c.display_name,c.kind FROM messages m JOIN conversations c "
        "ON c.account_id=m.account_id AND c.username=m.username "
        "ORDER BY m.create_time,m.local_id,m.account_id,m.username,m.message_key").fetchall()
    if not rows:
        raise NativeExportError("增量归档中还没有消息。")
    messages: list[dict] = []
    for row in rows:
        links = json.loads(row["links_json"] or "[]")
        item = {
            "sender": row["sender_username"] or row["sender_name"] or "未知",
            "accountName": row["sender_name"] or row["sender_username"] or "未知",
            "timestamp": _row_to_time(row["create_time"]),
            "platformMessageId": str(row["server_id"] or row["local_id"]),
            "content": row["body"], "type": row["semantic_type"],
            "conversationName": row["display_name"],
        }
        if links:
            item["links"] = links
        messages.append(item)
    conversations = int(connection.execute("SELECT COUNT(*) FROM conversations").fetchone()[0])
    chatlab = {"meta": {"platform": "wechat", "type": "group", "name": f"微信增量归档 · {conversations} 个会话"},
               "messages": messages}
    render_options = replace(options, images=False, voice=False, emoji=False, video=False, files=False,
                             transcribe=False, ocr=False, articles=False, start="", end="")
    final_issues = 0

    def bridge(phase, current, total, issues=0):
        nonlocal final_issues
        if phase == "finished":
            final_issues = int(issues)
        if emit:
            emit({"phase": phase, "current": current, "total": total, "messages": len(messages)})

    with tempfile.TemporaryDirectory(prefix="chat-export-incremental-") as staging_text:
        source = Path(staging_text) / "增量归档.json"
        source.write_text(json.dumps(chatlab, ensure_ascii=False, indent=2), encoding="utf-8")
        final = build(source, None, None, options=render_options, output_dir=Path(archive_dir), progress=bridge)
    return {"file": final.name, "count": len(messages), "conversations": conversations, "issues": final_issues}


def sync_incremental(root: Path | None, ids: list[str], archive_dir: Path, options, *,
                     progress: Callable[[str], None] | None = None, emit: Progress | None = None,
                     work_dir: Path | None = None, key_cache_dir: Path | None = None) -> dict:
    """Unlock/decrypt, upsert selected conversations, then rewrite the same output files."""
    if not isinstance(ids, list) or not ids:
        raise NativeExportError("请至少选择一个微信会话。")
    requested = [_parse_native_id(value) for value in ids]
    folders = {folder for folder, _username in requested}
    if len(folders) != 1:
        raise NativeExportError("多个微信账号请分开选择、分别导出；每次增量同步只处理一个账号。")
    account_id = next(iter(folders))
    unlocked = unlock_library(root, progress=progress, key_cache_dir=key_cache_dir)
    accounts = {account.folder: account for account in unlocked.accounts}
    missing = sorted({folder for folder, _ in requested if folder not in accounts})
    if missing:
        raise NativeExportError("该微信账号没有可用的数据库密钥。请登录该微信账号并手动重新读取，成功后会自动保存离线密钥。")
    # Each WeChat account owns an independent warehouse and readable output.
    archive_dir = Path(archive_dir) / account_id
    archive_dir.mkdir(parents=True, exist_ok=True)
    if work_dir is not None:
        workspace = Path(work_dir)
        workspace.mkdir(parents=True, exist_ok=True)
        cleanup = False
    else:
        temporary_context = tempfile.TemporaryDirectory(prefix="chat-export-native-")
        workspace = Path(temporary_context.name)
        cleanup = True
    started = int(time.time())
    added = updated = unchanged = 0
    try:
        for account in unlocked.accounts:
            if any(folder == account.folder for folder, _ in requested):
                _decrypt_account(account, workspace, emit)
        account_workspaces = {account.folder: workspace / account.folder for account in unlocked.accounts}
        connection = connect_archive(archive_dir / ARCHIVE_DB_NAME)
        try:
            with connection:
                for index, ((folder, username), identifier) in enumerate(zip(requested, ids), 1):
                    account = accounts[folder]
                    account_space = account_workspaces[folder]
                    contacts = _read_contacts(account_space / "contact" / "contact.db")
                    display = _display_name(username, contacts)
                    if emit:
                        emit({"phase": "writing", "current": index, "total": len(requested),
                              "detail": display, "messages": index - 1})
                    chatlab, raw_rows = read_conversation(account, account_space, username=username, contacts=contacts)
                    counts = sync_message_rows(connection, account_id=folder, username=username,
                                               raw_rows=raw_rows, messages=chatlab["messages"], now=started)
                    added += counts["added"]
                    updated += counts["updated"]
                    unchanged += counts["unchanged"]
                    kind = "group" if username.endswith("@chatroom") else "official" if username.startswith("gh_") else "direct"
                    _update_conversation(connection, account_id=folder, username=username,
                                         display_name=display, kind=kind, now=started,
                                         latest_local_id=max((row["local_id"] for row in raw_rows), default=None))
                connection.execute(
                    "INSERT INTO sync_runs(started_at,finished_at,account_id,conversation_count,added,updated,unchanged) "
                    "VALUES(?,?,?,?,?,?,?)",
                    (started, int(time.time()), ",".join(sorted({folder for folder, _ in requested})),
                     len(requested), added, updated, unchanged))
            rendered = render_persistent_archive(connection, archive_dir, options, emit)
        finally:
            connection.close()
    finally:
        if cleanup:
            temporary_context.cleanup()
        elif work_dir is not None:
            shutil.rmtree(Path(work_dir), ignore_errors=True)
    return {
        "file": rendered["file"], "count": rendered["count"], "conversations": rendered["conversations"],
        "issues": rendered["issues"], "added": added, "updated": updated, "unchanged": unchanged,
        "synced": len(requested), "archiveDb": ARCHIVE_DB_NAME, "archiveDir": str(archive_dir),
    }

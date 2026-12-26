"""Turn verified, locally decrypted WeChat 4.x databases into a local archive."""
from __future__ import annotations

import hashlib
import html
import json
import os
import re
import shutil
import sqlite3
import tempfile
import unicodedata
import base64
import sys
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Callable, Iterable

from .sqlcipher import PAGE_SIZE, decrypt_database_snapshot, verify_enc_key
from .winmem import KeyScanStats, scan_database_keys

NATIVE_PREFIX = "native:"
GROUP_SUFFIX = "@chatroom"
URL_PATTERN = re.compile(r"^https?://", re.I)
GROUP_PREFIX = re.compile(r"^([A-Za-z0-9_@.\-]{3,80}):\n(.*)$", re.S)
Progress = Callable[[dict], None]


class NativeExportError(RuntimeError):
    pass


@dataclass
class NativeAccount:
    folder: str
    data_dir: Path
    db_dir: Path
    keys: dict[bytes, bytes] = field(default_factory=dict)


@dataclass
class UnlockedLibrary:
    root: Path
    accounts: list[NativeAccount]
    stats: KeyScanStats
    locked: list[str] = field(default_factory=list)
    offline: set[str] = field(default_factory=set)


@dataclass
class DecryptedAccount:
    account: NativeAccount
    source_dir: Path
    workspace: Path


WINDOWS_STORAGE_CONFIG = "51a1fffea11325a1e4104c6b3de47af7.ini"


def _windows_documents_dirs() -> list[Path]:
    home = Path.home()
    found = [home / "Documents"]
    if os.environ.get("OneDrive"):
        found.append(Path(os.environ["OneDrive"]) / "Documents")
    found.append(home / "OneDrive" / "Documents")
    if sys.platform == "win32":
        try:
            import winreg
            for key_name in ("User Shell Folders", "Shell Folders"):
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,
                                        r"Software\Microsoft\Windows\CurrentVersion\Explorer" + "\\" + key_name) as key:
                        value, _kind = winreg.QueryValueEx(key, "Personal")
                        found.insert(0, Path(os.path.expandvars(str(value))))
                except OSError:
                    pass
        except ImportError:
            pass
    output: list[Path] = []
    seen: set[str] = set()
    for path in found:
        key = os.path.normcase(os.path.normpath(str(path)))
        if key not in seen:
            seen.add(key)
            output.append(path)
    return output


def _roots_from_config_value(value: str, documents: list[Path]) -> list[Path]:
    value = value.strip().strip('"').strip()
    if not value:
        return []
    token = re.fullmatch(r"mydocument(?::\d*)?", value, re.I)
    if token:
        return [directory / "xwechat_files" for directory in documents]
    try:
        base = Path(os.path.expandvars(value)).expanduser()
    except (OSError, ValueError):
        return []
    if not base.is_absolute():
        return []
    roots = [base]
    if base.name.lower() != "xwechat_files":
        roots.insert(0, base / "xwechat_files")
    return roots


def _configured_wechat_roots(documents: list[Path]) -> tuple[list[Path], str]:
    appdata = os.environ.get("APPDATA")
    if not appdata:
        return [], ""
    config = Path(appdata) / "Tencent" / "xwechat" / "config" / WINDOWS_STORAGE_CONFIG
    try:
        raw = config.read_bytes()
    except OSError:
        return [], ""
    if len(raw) > 8192:
        return [], ""
    try:
        if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            value = raw.decode("utf-16")
        else:
            value = raw.decode("utf-8-sig")
    except UnicodeError:
        return [], ""
    return _roots_from_config_value(value, documents), value.strip()


def wechat_data_root_candidates() -> tuple[list[Path], str]:
    r"""Return candidate data roots in priority order plus the raw WeChat config value.

    Weixin can move xwechat_files away from Documents and remembers it in
    %APPDATA%\Tencent\xwechat\config\<fixed MD5 filename>.ini.  OneDrive Known
    Folder Move can also redirect Documents, so consult the Windows known
    folder before falling back to %USERPROFILE%\Documents.
    """
    override = os.environ.get("WECHAT_NATIVE_ROOT")
    if override:
        return [Path(override).expanduser()], "WECHAT_NATIVE_ROOT"
    documents = _windows_documents_dirs()
    configured, raw_value = _configured_wechat_roots(documents)
    home = Path.home()
    candidates = configured + [directory / "xwechat_files" for directory in documents]
    candidates += [home / "xwechat_files", home / "Documents" / "xwechat_files"]
    output: list[Path] = []
    seen: set[str] = set()
    for path in candidates:
        key = os.path.normcase(os.path.normpath(str(path)))
        if key not in seen:
            seen.add(key)
            output.append(path)
    return output, raw_value


def default_wechat_root() -> Path:
    candidates, _configured = wechat_data_root_candidates()
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    return candidates[0]


def discover_accounts(root: Path | None = None) -> list[NativeAccount]:
    accounts: list[NativeAccount] = []
    if root:
        raw_root = Path(root)
        roots = [raw_root] if raw_root.name.lower() == "xwechat_files" else [raw_root / "xwechat_files", raw_root]
    else:
        roots = wechat_data_root_candidates()[0]
    seen: set[str] = set()
    for base in roots:
        if not base.is_dir():
            continue
        try:
            entries = sorted(base.iterdir(), key=lambda path: path.name.casefold())
        except OSError:
            continue
        for candidate in entries:
            db_dir = candidate / "db_storage"
            if candidate.is_dir() and (db_dir / "message").is_dir() and (db_dir / "contact").is_dir():
                key = os.path.normcase(os.path.realpath(candidate))
                if key not in seen:
                    seen.add(key)
                    accounts.append(NativeAccount(candidate.name, candidate, db_dir))
    return accounts


def _encrypted_catalog(account: NativeAccount) -> dict[bytes, bytes]:
    pages: dict[bytes, bytes] = {}
    for path in sorted(account.db_dir.rglob("*.db")):
        try:
            if path.stat().st_size < PAGE_SIZE:
                continue
            with path.open("rb") as stream:
                page1 = stream.read(PAGE_SIZE)
        except OSError:
            continue
        if len(page1) == PAGE_SIZE and not page1.startswith(b"SQLite format 3\x00"):
            pages.setdefault(page1[:16], page1)
    return pages


def unlock_library(root: Path | None = None, *, progress: Callable[[str], None] | None = None,
                   pids: Iterable[int] | None = None, key_cache_dir: Path | None = None) -> UnlockedLibrary:
    """Discover local accounts, preferring live WCDB keys then verified DPAPI cache."""
    resolved = Path(root) if root else default_wechat_root()
    accounts = discover_accounts(resolved)
    if not accounts:
        candidates, configured = wechat_data_root_candidates()
        checked = "；".join(str(path) for path in candidates[:6])
        if configured == "WECHAT_NATIVE_ROOT":
            hint = "当前由环境变量 WECHAT_NATIVE_ROOT 覆盖，请确认它指向含账号子目录的 xwechat_files 或其父目录。"
        else:
            hint = f"微信迁移配置指向：{configured}。" if configured else "未读到微信迁移配置。"
        raise NativeExportError(
            "未找到微信4.x账号数据库（需要账号目录下的 db_storage/message 和 db_storage/contact）。"
            f"已检查：{checked}。{hint}请先登录电脑微信并确认文件保存位置；若使用自定义目录，可设置环境变量 WECHAT_NATIVE_ROOT 指向 xwechat_files 或其父目录。")
    pages: dict[bytes, bytes] = {}
    account_pages: dict[str, dict[bytes, bytes]] = {}
    for account in accounts:
        catalog = _encrypted_catalog(account)
        account_pages[account.folder] = catalog
        for salt, page1 in catalog.items():
            pages.setdefault(salt, page1)
    if progress:
        progress(f"已发现 {len(accounts)} 个微信账号资料目录，正在只读扫描微信进程内存…")
    scan = scan_database_keys(pages, progress=progress, pids=pids)
    unlocked: list[NativeAccount] = []
    locked: list[str] = []
    offline: set[str] = set()
    required = ("message/message_0.db", "contact/contact.db", "session/session.db")
    from .key_cache import load_account_keys, save_account_keys
    for account in accounts:
        catalog = account_pages[account.folder]
        live_keys = {salt: scan.keys[salt] for salt in catalog if salt in scan.keys}
        cached_keys = load_account_keys(key_cache_dir, account.folder, catalog) if key_cache_dir else {}
        merged = dict(cached_keys)
        merged.update(live_keys)
        account.keys = {salt: merged[salt] for salt in catalog if salt in merged}
        # A usable account needs the common entry points, not merely one old shard.
        core_salts = {_file_salt(account.db_dir / rel) for rel in required if (account.db_dir / rel).is_file()}
        ok = len(core_salts) == len(required) and all(salt in account.keys for salt in core_salts)
        if ok:
            unlocked.append(account)
            if not all(salt in live_keys for salt in core_salts):
                offline.add(account.folder)
            if key_cache_dir and live_keys:
                try:
                    save_account_keys(key_cache_dir, account.folder, account.keys)
                except Exception:
                    # Live export remains available even if the optional DPAPI cache cannot be written.
                    pass
        else:
            locked.append(account.folder)
    return UnlockedLibrary(resolved, unlocked, scan.stats, locked, offline)


def _file_salt(path: Path) -> bytes | None:
    try:
        with path.open("rb") as stream:
            header = stream.read(16)
        return header if len(header) == 16 else None
    except OSError:
        return None


def _decrypt_account(account: NativeAccount, workspace: Path, progress: Progress | None) -> Path:
    output = workspace / account.folder
    verified = 0
    for source in sorted(account.db_dir.rglob("*.db")):
        rel = source.relative_to(account.db_dir)
        salt = _file_salt(source)
        key = account.keys.get(salt) if salt is not None else None
        if key is None:
            continue
        destination = output / rel
        info = decrypt_database_snapshot(source, destination, key, include_wal=True)
        verified += 1
        if progress:
            progress({"phase": "export", "detail": f"解密 {rel.as_posix()}", "current": info["wal_applied"],
                      "messages": 0})
    if not verified:
        raise NativeExportError("该微信账号的内存密钥已失效，请保持微信登录后重试。")
    return output


def _row_to_time(value):
    if value is None or value == "":
        return ""
    try:
        number = float(value)
        if number > 1e11:
            number /= 1000
        return datetime.fromtimestamp(number).isoformat(timespec="seconds")
    except (ValueError, TypeError, OverflowError, OSError):
        try:
            return datetime.fromisoformat(str(value)).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
        except (ValueError, OSError, OverflowError):
            return ""


def _local_day(epoch_seconds: int | float | None) -> str:
    if not epoch_seconds:
        return ""
    try:
        return datetime.fromtimestamp(epoch_seconds).strftime("%Y-%m-%d")
    except (ValueError, OverflowError, OSError):
        return ""


def _display_name(username: str, contacts: dict[str, str]) -> str:
    return contacts.get(username) or username


def _read_contacts(path: Path) -> dict[str, str]:
    output: dict[str, str] = {}
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        for username, remark, nick_name, alias in connection.execute(
                "SELECT username, remark, nick_name, alias FROM contact"):
            if not username:
                continue
            output[str(username)] = (str(remark).strip() or str(nick_name).strip()
                                     or str(alias).strip() or str(username))
    finally:
        connection.close()
    return output


def _read_avatars(workspace: Path) -> dict[str, str]:
    """Read local contact avatars from WeChat's own head_image cache."""
    path = workspace / "head_image" / "head_image.db"
    output: dict[str, str] = {}
    if not path.is_file():
        return output
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        for username, buffer in connection.execute("SELECT username,image_buffer FROM head_image ORDER BY update_time"):
            if not username or not isinstance(buffer, (bytes, bytearray)) or not 32 <= len(buffer) <= 2_000_000:
                continue
            if buffer.startswith(b"\xff\xd8\xff"):
                mime = "image/jpeg"
            elif buffer.startswith(b"\x89PNG\r\n\x1a\n"):
                mime = "image/png"
            elif buffer.startswith((b"GIF87a", b"GIF89a")):
                mime = "image/gif"
            elif buffer.startswith(b"RIFF") and buffer[8:12] == b"WEBP":
                mime = "image/webp"
            else:
                continue
            output[str(username)] = "data:" + mime + ";base64," + base64.b64encode(bytes(buffer)).decode("ascii")
    except sqlite3.DatabaseError:
        pass
    finally:
        connection.close()
    return output


def _message_shards(workspace: Path) -> list[Path]:
    directory = workspace / "message"
    if not directory.is_dir():
        return []
    return sorted((p for p in directory.iterdir()
                   if re.fullmatch(r"message_\d+\.db", p.name, re.I)), key=lambda p: p.name)


def _message_sources(workspace: Path) -> dict[str, tuple[Path, str]]:
    """Map conversation username -> (message shard, Msg_<md5> table)."""
    mapping: dict[str, tuple[Path, str]] = {}
    for shard in _message_shards(workspace):
        connection = sqlite3.connect(f"file:{shard.as_posix()}?mode=ro", uri=True)
        try:
            tables = {row[0] for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'Msg_%'")}
            try:
                usernames = [row[0] for row in connection.execute("SELECT user_name FROM Name2Id")]
            except sqlite3.DatabaseError:
                usernames = []
            for username in usernames:
                table = "Msg_" + hashlib.md5(str(username).encode("utf-8")).hexdigest()
                if table in tables:
                    mapping[str(username)] = (shard, table)
        finally:
            connection.close()
    return mapping


def read_image_resources(workspace: Path, username: str) -> dict[int, str]:
    """Map message local_id -> encrypted .dat MD5 via message_resource.db.

    Weixin 4.x stores a 36-byte protobuf fragment:
    ``12 22 0a 20`` followed by 32 ASCII hex characters.  These name the
    locally cached media files; the MD5 in an image message's XML is a
    different (original asset) identifier and generally does not match them.
    """
    path = workspace / "message" / "message_resource.db"
    if not path.is_file():
        return {}
    mapping: dict[int, str] = {}
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        chat_id = None
        for row_id, name in connection.execute("SELECT rowid,user_name FROM ChatName2Id"):
            if name == username:
                chat_id = row_id
                break
        if chat_id is None:
            return {}
        for local_id, packed in connection.execute(
                "SELECT message_local_id,packed_info FROM MessageResourceInfo WHERE chat_id=?", (chat_id,)):
            if not isinstance(packed, (bytes, bytearray)) or len(packed) != 36 or packed[:4] != b"\x12\x22\x0a\x20":
                continue
            try:
                md5 = bytes(packed[4:36]).decode("ascii").lower()
            except (UnicodeDecodeError, ValueError):
                continue
            if len(md5) == 32 and all(char in "0123456789abcdef" for char in md5):
                mapping[int(local_id)] = md5
    except sqlite3.DatabaseError:
        return {}
    finally:
        connection.close()
    return mapping


def _session_rows(workspace: Path) -> list[dict]:
    path = workspace / "session" / "session.db"
    connection = sqlite3.connect(f"file:{path.as_posix()}?mode=ro", uri=True)
    try:
        return [dict(zip(("username", "summary", "last_timestamp", "last_type", "last_sender",
                          "last_sender_display", "unread"), row))
                for row in connection.execute(
                    "SELECT username,summary,last_timestamp,last_msg_type,last_msg_sender,last_sender_display_name,unread_count "
                    "FROM SessionTable")]
    finally:
        connection.close()


def _conversation_kind(username: str) -> str:
    if username.endswith(GROUP_SUFFIX):
        return "group"
    if username.startswith("gh_"):
        return "official"
    return "direct"


def list_conversations(account: NativeAccount, workspace: Path) -> list[dict]:
    contacts = _read_contacts(workspace / "contact" / "contact.db")
    avatars = _read_avatars(workspace)
    sources = _message_sources(workspace)
    items: list[dict] = []
    for session in _session_rows(workspace):
        username = str(session["username"])
        source = sources.get(username)
        if not source:
            continue
        shard, table = source
        connection = sqlite3.connect(f"file:{shard.as_posix()}?mode=ro", uri=True)
        try:
            count, first, last = connection.execute(
                f'SELECT COUNT(*),MIN(create_time),MAX(create_time) FROM "{table}"').fetchone()
        finally:
            connection.close()
        if not count:
            continue
        item = {
            "id": f"{NATIVE_PREFIX}{account.folder}:{username}",
            "name": _display_name(username, contacts),
            "kind": _conversation_kind(username),
            "count": int(count),
            "firstDate": _local_day(first),
            "lastDate": _local_day(last),
            "lastActivityUnixMs": str(int(session["last_timestamp"] or last or 0) * 1000),
        }
        if username in avatars:
            item["avatarUri"] = avatars[username]
        items.append(item)
    items.sort(key=lambda item: int(item["lastActivityUnixMs"]), reverse=True)
    # Previews and avatars are produced in the same unlocked read as the list;
    # clicking a row needs no second memory scan and sends no data off-device.
    for item in items:
        username = item["id"].split(":", 2)[2]
        chat, _rows = read_conversation(account, workspace, username=username, contacts=contacts)
        item["previewMessages"] = [
            {"sender": message.get("accountName") or "未知", "time": message.get("timestamp", ""),
             "body": str(message.get("content", ""))[:1800], "type": message.get("type", "other")}
            for message in chat["messages"][-30:]
        ]
    return items


def native_library(root: Path | None = None, *, progress: Callable[[str], None] | None = None,
                   emit: Progress | None = None, cache_dir: Path | None = None) -> dict:
    unlocked = unlock_library(root, progress=progress, key_cache_dir=cache_dir)
    warnings: list[str] = []
    if unlocked.locked:
        warnings.append(f"当前微信进程未解锁另外 {len(unlocked.locked)} 个资料目录；如有旧缓存会继续单独显示。")
    grouped: dict[str, list[dict]] = {}
    with tempfile.TemporaryDirectory(prefix="chat-export-native-") as temporary:
        workspace = Path(temporary)
        for account in unlocked.accounts:
            decrypted = _decrypt_account(account, workspace, emit)
            grouped[account.folder] = list_conversations(account, decrypted)
    cached: list[dict] = []
    if cache_dir is not None:
        from .catalog_cache import load_account_catalogs, save_account_catalog
        for folder, items in grouped.items():
            try:
                save_account_catalog(cache_dir, folder, items)
            except Exception:
                warnings.append("读取缓存未能写入本机用户目录；本次会话仍可正常预览和导出。")
        cached = load_account_catalogs(cache_dir)
    from .catalog_cache import assemble_library
    result = assemble_library(cached, grouped, set(unlocked.offline))
    if cache_dir is not None and len(result.get("accounts", [])) > 1:
        warnings.append("各账号已分开显示；当前登录账号会随手动重新读取更新，其他账号保留上次读取缓存。")
    elif cached and not grouped:
        warnings.append("当前没有可刷新的微信登录；正在显示上次缓存。")
    if unlocked.offline:
        warnings.append("有账号使用本机 DPAPI 加密缓存的数据库密钥离线读取，无需该账号保持登录。")
    result["warnings"] = warnings
    result["verifiedKeys"] = unlocked.stats.verified
    return result


def native_cached(cache_dir: Path | None) -> dict:
    if cache_dir is None:
        return {"items": [], "accounts": [], "warnings": [], "formats": ["html", "xlsx", "txt", "json", "csv", "markdown"]}
    from .catalog_cache import load_cached_library
    return load_cached_library(cache_dir)


def _decode_content(raw, flag: int) -> str:
    if raw is None:
        return ""
    if flag == 4:
        import zstandard
        data = raw if isinstance(raw, (bytes, bytearray, memoryview)) else bytes(raw)
        try:
            data = zstandard.ZstdDecompressor().decompress(bytes(data), max_output_size=64 * 1024 * 1024)
        except zstandard.ZstdError:
            return ""
        return data.decode("utf-8", "replace")
    if isinstance(raw, bytes):
        return raw.decode("utf-8", "replace")
    return str(raw)


def _strip_group_prefix(text: str, *, is_group: bool) -> str:
    if not is_group:
        return text
    match = GROUP_PREFIX.match(text)
    return match.group(2) if match else text


def _xml_root(text: str) -> ET.Element | None:
    start = text.find("<")
    if start < 0:
        return None
    try:
        return ET.fromstring(text[start:])
    except ET.ParseError:
        return None


def _child_text(root: ET.Element | None, *names: str) -> str:
    if root is None:
        return ""
    for name in names:
        node = root.find(f".//{name}")
        if node is not None and node.text:
            return str(node.text).strip()
    return ""


APP_LABELS = {
    1: "链接", 4: "链接", 5: "链接", 6: "文件", 19: "合并转发", 24: "合并转发", 33: "文章",
    36: "小程序", 50: "视频号", 51: "视频号", 53: "视频号", 57: "引用", 62: "拍一拍",
    63: "直播", 82: "直播", 87: "群公告", 2000: "微信支付", 2001: "微信支付",
}
SEMANTIC_TYPES = {1: "text", 3: "image", 34: "voice", 35: "mail", 42: "card", 43: "video",
                  47: "sticker", 48: "location", 49: "app", 50: "call", 10000: "system"}


def describe_message(local_type: int, content: str, *, is_group: bool,
                     contacts: dict[str, str] | None = None) -> dict:
    """Return archive-facing {body, links, referenced?} for one WeRow."""
    base = local_type & 0xFFFFFFFF
    subtype = (local_type >> 32) & 0xFFFFFFFF
    body = _strip_group_prefix(content or "", is_group=is_group).strip("\x00")
    links: list[str] = []
    if base == 1:
        return {"body": body, "links": links}
    if base == 3:
        root = _xml_root(body)
        image = root.find(".//img") if root is not None else None
        image_md5 = image.attrib.get("md5", "").lower() if image is not None else ""
        return {"body": "[图片]", "links": links, "image_md5": image_md5}
    if base == 34:
        return {"body": "[语音]", "links": links}
    if base == 43:
        return {"body": "[视频]", "links": links}
    if base == 47:
        return {"body": "[动画表情]", "links": links}
    if base == 10000:
        root = _xml_root(body)
        if root is not None:
            text = _child_text(root, "replacemsg", "plain", "text")
            if not text:
                text = "".join(root.itertext()).strip()
            body = re.sub(r"\s+", " ", text).strip()
        return {"body": body or "[系统消息]", "links": links}
    root = _xml_root(body)
    if base == 35:
        return {"body": "[邮件] " + (_child_text(root, "subject") or ""), "links": links}
    if base == 42:
        card = root.find(".//msg") if root is not None else None
        nickname = card.attrib.get("nickname", "") if card is not None else ""
        return {"body": "[名片] " + nickname, "links": links}
    if base == 48:
        location = root.find(".//location") if root is not None else None
        name = location.attrib.get("poiname", "") if location is not None else ""
        return {"body": "[位置] " + name, "links": links}
    if base == 50:
        return {"body": "[通话]", "links": links}
    if base == 49 and root is not None:
        app = root.find(".//appmsg")
        if app is None:
            return {"body": "[应用消息]", "links": links}
        title = _child_text(app, "title")
        description = _child_text(app, "des")
        url = _child_text(app, "url")
        if URL_PATTERN.match(url):
            links.append(url)
        xml_type_text = _child_text(app, "type")
        try:
            xml_type = int(xml_type_text) if xml_type_text else subtype
        except ValueError:
            xml_type = subtype
        label = APP_LABELS.get(xml_type) or APP_LABELS.get(subtype) or "应用消息"
        if xml_type == 87:
            title = _child_text(app, "textannouncement", "announcement") or title
        if xml_type == 6:
            description = ""
        if xml_type == 57 and not title:
            title = _child_text(app, "refermsg", "content")
        if xml_type in (2000, 2001) and not title:
            title = "微信支付消息"
        pieces = [f"[{label}]" + (f" {title}" if title else "")]
        if description and description != title:
            pieces.append(description)
        if title and not URL_PATTERN.match(url):
            # Some cards put the readable destination in content.
            pass
        return {"body": "\n".join(pieces).strip(), "links": links}
    if body.lstrip().startswith("<"):
        plain = "".join((root.itertext() if root is not None else []))
        plain = re.sub(r"\s+", " ", plain).strip()
        return {"body": plain or f"[消息类型 {base}]", "links": links}
    return {"body": body or f"[消息类型 {base}]", "links": links}


def read_conversation(account: NativeAccount, workspace: Path, *, username: str,
                      contacts: dict[str, str] | None = None, emit: Progress | None = None) -> tuple[dict, list[dict]]:
    """Read all messages of one conversation and return (ChatLab object, raw rows)."""
    if contacts is None:
        contacts = _read_contacts(workspace / "contact" / "contact.db")
    sources = _message_sources(workspace)
    source = sources.get(username)
    if not source:
        raise NativeExportError("没有找到该会话的消息分片。")
    shard, table = source
    connection = sqlite3.connect(f"file:{shard.as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        sender_rows = {}
        try:
            sender_rows = {int(row[0]): str(row[1]) for row in connection.execute("SELECT rowid,user_name FROM Name2Id")}
        except sqlite3.DatabaseError:
            pass
        rows = list(connection.execute(
            f'SELECT local_id,server_id,local_type,create_time,real_sender_id,message_content,'
            f'WCDB_CT_message_content FROM "{table}" ORDER BY create_time,local_id'))
    finally:
        connection.close()
    is_group = username.endswith(GROUP_SUFFIX)
    display = _display_name(username, contacts)
    output: list[dict] = []
    raw_rows: list[dict] = []
    for index, row in enumerate(rows, 1):
        local_type = int(row["local_type"] or 0)
        base_type = local_type & 0xFFFFFFFF
        content = _decode_content(row["message_content"], int(row["WCDB_CT_message_content"] or 0))
        described = describe_message(local_type, content, is_group=is_group, contacts=contacts)
        sender_username = sender_rows.get(int(row["real_sender_id"] or 0), "")
        sender_name = _display_name(sender_username, contacts) if sender_username else "未知"
        epoch = int(row["create_time"] or 0)
        platform_id = str(row["server_id"] or row["local_id"])
        message = {
            "sender": sender_username or sender_name,
            "accountName": sender_name,
            "timestamp": _row_to_time(epoch),
            "platformMessageId": platform_id,
            "content": described["body"],
            # Do not expose raw WeChat integer types as ChatLab's legacy numeric
            # media enum: its "1" means image, while WeChat's "1" is plain text
            # and would make the archive formatter look for an attachment on
            # every text message.
            "type": SEMANTIC_TYPES.get(base_type, "other"),
        }
        if described.get("links"):
            message["links"] = described["links"]
        output.append(message)
        raw_rows.append({
            "index": index, "local_id": int(row["local_id"] or 0), "server_id": int(row["server_id"] or 0),
            "local_type": local_type, "base_type": base_type, "create_time": epoch,
            "sender_username": sender_username, "body": described["body"], "links": described.get("links", []),
            "image_md5": described.get("image_md5", ""),
        })
        if emit and index % 150 == 0:
            emit({"phase": "messages", "current": index, "total": len(rows), "messages": index})
    meta = {"platform": "wechat", "type": "group" if is_group else "private", "name": display}
    chatlab = {"meta": meta, "messages": output}
    return chatlab, raw_rows


def _parse_native_id(value: str) -> tuple[str, str]:
    if not isinstance(value, str) or not value.startswith(NATIVE_PREFIX):
        raise NativeExportError("会话标识无效。")
    rest = value[len(NATIVE_PREFIX):]
    if ":" not in rest:
        raise NativeExportError("会话标识无效。")
    folder, username = rest.split(":", 1)
    if not folder or not username or "/" in folder or "\\" in folder or "\x00" in username:
        raise NativeExportError("会话标识无效。")
    return folder, username


def _safe_folder_name(value: str) -> str:
    normalized = unicodedata.normalize("NFC", value)
    cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "_", normalized).strip()
    cleaned = "".join(list(cleaned)[:80]).rstrip(". ")
    if not cleaned or re.match(r"^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)", cleaned, re.I):
        return "聊天记录"
    return cleaned


def export_conversation(account: NativeAccount, workspace: Path, *, username: str, output_dir: Path,
                        options, emit: Progress | None = None, image_key: bytes | None = None,
                        xor_key: int | None = None, attach_dir: Path | None = None) -> dict:
    """Export one decrypted conversation using the assistant's existing formatters."""
    from archive import build

    output_dir = Path(output_dir)
    chatlab, raw_rows = read_conversation(account, workspace, username=username, emit=emit)
    if emit:
        emit({"phase": "writing", "current": len(raw_rows), "total": len(raw_rows), "messages": len(raw_rows)})
    images = 0
    missing_images = 0
    with tempfile.TemporaryDirectory(prefix="chat-export-chatlab-") as staging_text:
        staging = Path(staging_text)
        source = staging / "会话.json"
        manifest = None
        manifest_items: list[dict] = []
        if options.images:
            from .media import ImageResolver
            allowed = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}
            resolver = ImageResolver(attach_dir or (account.data_dir / "msg" / "attach"), username)
            resources = read_image_resources(workspace, username)
            media_dir = staging / "media"
            for row in raw_rows:
                if row["base_type"] != 3:
                    continue
                cached_md5 = resources.get(int(row["local_id"]), row.get("image_md5", ""))
                decoded = resolver.decode(cached_md5, aes_key=image_key, xor_key=xor_key)
                if not decoded:
                    missing_images += 1
                    continue
                plain, ext, _origin = decoded
                if ext not in allowed:
                    missing_images += 1
                    continue
                media_dir.mkdir(exist_ok=True)
                digest = hashlib.sha256(plain).hexdigest()
                relative = f"media/{digest}{ext}"
                target = staging / relative
                if not target.exists():
                    target.write_bytes(plain)
                chatlab["messages"][row["index"] - 1]["mediaPath"] = relative
                manifest_items.append({
                    "status": "included", "message_index_1based": row["index"], "media_kind": "image",
                    "original_filename": cached_md5 + ext, "relative_path": relative,
                })
                images += 1
        if manifest_items:
            manifest = staging / "media-manifest.json"
            manifest.write_text(json.dumps({"version": 1, "items": manifest_items}, ensure_ascii=False),
                                encoding="utf-8")
        source.write_text(json.dumps(chatlab, ensure_ascii=False, indent=2), encoding="utf-8")
        final_issues = 0

        def bridge(phase, current, total, issues=0):
            nonlocal final_issues
            if phase == "finished":
                final_issues = int(issues)
            if emit:
                emit({"phase": phase, "current": current, "total": total, "messages": len(raw_rows)})

        final = build(source, None, manifest, options=options, output_dir=output_dir, progress=bridge)
    # Missing images become archive checks themselves (one per placeholder), so
    # final_issues already accounts for them; do not count them twice.
    return {"file": final.name, "count": len(raw_rows), "issues": final_issues,
            "images": images, "missing_images": missing_images}


def export_native(root: Path | None, ids: list[str], output_dir: Path, options, *,
                  progress: Callable[[str], None] | None = None, emit: Progress | None = None,
                  work_dir: Path | None = None, image_key: bytes | None = None,
                  auto_media_key: bool = True, key_cache_dir: Path | None = None) -> dict:
    """Worker entry point: unlock, decrypt to private temp, and export selected chats."""
    if not isinstance(ids, list) or not ids:
        raise NativeExportError("请至少选择一个微信会话。")
    requested = [_parse_native_id(value) for value in ids]
    unlocked = unlock_library(root, progress=progress, key_cache_dir=key_cache_dir)
    accounts = {account.folder: account for account in unlocked.accounts}
    missing = sorted({folder for folder, _ in requested if folder not in accounts})
    if missing:
        raise NativeExportError("该微信账号没有可用的数据库密钥。请登录该微信账号并手动重新读取，成功后会自动保存离线密钥。")
    written = []
    warnings: list[str] = []
    total_count = 0
    total_issues = 0
    total_images = 0
    missing_images = 0
    multi = len(requested) > 1
    if work_dir is not None:
        workspace = Path(work_dir)
        workspace.mkdir(parents=True, exist_ok=True)
        cleanup = False
    else:
        temporary_context = tempfile.TemporaryDirectory(prefix="chat-export-native-")
        workspace = Path(temporary_context.name)
        cleanup = True
    try:
        for account in unlocked.accounts:
            if any(folder == account.folder for folder, _ in requested):
                _decrypt_account(account, workspace, emit)
        account_workspaces = {account.folder: workspace / account.folder for account in unlocked.accounts}
        media_keys: dict[str, tuple[bytes | None, int | None]] = {}
        if options.images:
            from .media import derive_xor_key, sample_v2_ciphertext
            from .winmem import scan_image_key
            for folder in dict.fromkeys(folder for folder, _ in requested):
                attach = accounts[folder].data_dir / "msg" / "attach"
                key = image_key
                if key is None and auto_media_key:
                    if progress:
                        progress("正在检查微信图片密钥（仅当微信刚加载过图片时才会驻留）…")
                    ciphertext = sample_v2_ciphertext(attach)
                    if ciphertext:
                        found = scan_image_key(ciphertext)
                        key = found.key
                media_keys[folder] = (key, derive_xor_key(attach))
        for index, ((folder, username), identifier) in enumerate(zip(requested, ids)):
            account = accounts[folder]
            account_space = account_workspaces[folder]
            contacts = _read_contacts(account_space / "contact" / "contact.db")
            display = _display_name(username, contacts)
            target = Path(output_dir) / (f"{index + 1:03d}-{_safe_folder_name(display)}" if multi else "")
            try:
                result = export_conversation(account, account_space, username=username,
                                             output_dir=target, options=options, emit=emit,
                                             image_key=media_keys.get(folder, (None, None))[0],
                                             xor_key=media_keys.get(folder, (None, None))[1],
                                             attach_dir=account.data_dir / "msg" / "attach")
            except Exception as error:
                if not multi:
                    raise
                warnings.append(f"{display} · {error}")
                shutil.rmtree(target, ignore_errors=True)
                continue
            total_count += result["count"]
            total_issues += result["issues"]
            total_images += result.get("images", 0)
            missing_images += result.get("missing_images", 0)
            written.append({"id": identifier, "name": display, **result})
        if not written:
            raise NativeExportError("选定的会话未能导出：" + (warnings[0].split(" · ", 1)[-1] if warnings else "没有内容"))
    finally:
        if cleanup:
            temporary_context.cleanup()
        elif work_dir is not None:
            shutil.rmtree(Path(work_dir), ignore_errors=True)
    if missing_images:
        if not any(key for key, _xor in media_keys.values()):
            warnings.append(f"有 {missing_images} 张图片未导出：未在微信进程中找到当前图片密钥。"
                            "请保持微信登录并打开任意聊天图片后重试。")
        else:
            warnings.append(f"有 {missing_images} 张图片未解密（可能尚未下载、密钥不匹配或格式不受支持）。")
    return {"written": written, "count": total_count, "issues": total_issues,
            "images": total_images, "missingImages": missing_images,
            "partial": bool(warnings) or len(written) < len(requested), "warnings": warnings}

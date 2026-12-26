import csv
import hashlib
import html
import io
import json
import re
import shutil
import sys
import wave
import webbrowser
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree

IMAGE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}
AUDIO = {".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".aac", ".amr", ".silk"}
VIDEO = {".mp4", ".mov", ".m4v", ".mkv", ".webm", ".avi", ".3gp"}
DOCUMENT = {".pdf", ".zip", ".rar", ".7z", ".doc", ".docx", ".ppt", ".pptx", ".xls", ".xlsx",
            ".pages", ".key", ".numbers", ".rtf", ".txt", ".md", ".csv", ".json", ".odt", ".ods"}
FORMATS = {"html": "index.html", "txt": "聊天记录.txt", "csv": "聊天记录.csv",
           "xlsx": "聊天记录.xlsx", "json": "聊天记录.json", "markdown": "聊天记录.md"}


@dataclass(frozen=True)
class ExportOptions:
    format: str = "html"
    images: bool = True
    voice: bool = True
    emoji: bool = True
    video: bool = False
    files: bool = False
    insights: bool = True
    transcribe: bool = False
    ocr: bool = False
    articles: bool = False
    start: str = ""
    end: str = ""


def read_jsonl(source):
    # ChatLabFormatter.ts in WeFlow 91adcfdb. Members and headers never advance message indices.
    obj = {"members": [], "messages": []}
    with source.open(encoding="utf-8-sig") as stream:
        for number, line in enumerate(stream, 1):
            if not line.strip():
                continue
            try:
                item = json.loads(line)
            except json.JSONDecodeError as exc:
                raise ValueError(f"逐行消息文件的第 {number} 行不是完整的 JSON。") from exc
            if not isinstance(item, dict):
                raise ValueError(f"逐行消息文件的第 {number} 行格式有误。")
            kind = item.pop("_type", "message")
            if kind == "header":
                obj["meta"] = item.get("meta", {})
                obj["chatlab"] = item.get("chatlab", {})
            elif kind == "member":
                obj["members"].append(item)
            elif kind == "message":
                obj["messages"].append(item)
            else:
                raise ValueError(f"第 {number} 行的记录类型不受支持。")
    return obj


def read_source(source):
    if source.suffix.lower() == ".jsonl":
        obj = read_jsonl(source)
    else:
        obj = json.loads(source.read_text(encoding="utf-8-sig"))
    return validate_source(obj)


def validate_source(obj):
    messages = obj.get("messages") if isinstance(obj, dict) else obj
    if not isinstance(messages, list) or not all(isinstance(m, dict) for m in messages):
        raise ValueError("请选择 WeFlow 导出的 ChatLab JSON 消息文件。")
    if not messages:
        raise ValueError("文件中没有聊天消息，请选择其他文件。")
    if not any({"sender", "senderUsername", "senderId", "content", "text", "parsedContent", "rawContent",
                "mediaPath", "mediaLocalPath"} & m.keys() for m in messages):
        raise ValueError("未找到聊天消息，请选择 ChatLab JSON。")
    data = obj if isinstance(obj, dict) else {}
    if not isinstance(data.get("meta"), dict) and isinstance(data.get("session"), dict):
        session = data["session"]
        data["meta"] = {"name": session.get("displayName") or session.get("nickname"),
                        "type": "group" if session.get("type") in ("群聊", "group") else "private"}
    return data, messages


def read_manifest(path):
    obj = json.loads(path.read_text(encoding="utf-8-sig"))
    items = obj.get("items") if isinstance(obj, dict) else None
    if (not isinstance(items, list) or obj.get("version", 1) != 1 or
            not all(isinstance(item, dict) for item in items)):
        raise ValueError("附件清单格式有误，请重新选择 media-manifest.json。")
    return items


def manifest_for(source):
    """Prefer an adjacent per-document manifest, then a shared directory manifest."""
    for name in (source.name + ".media-manifest.json", source.stem + ".media-manifest.json",
                 "media-manifest.json"):
        candidate = source.with_name(name)
        if candidate.is_file() and not candidate.is_symlink() and candidate.resolve().parent == source.parent:
            return candidate
    return None


def media_paths(row, kind):
    return [p["file"] for p in row["parts"] if p["kind"] == kind and p["file"]]


def csv_cell(value):
    # Preserve messages as literal text when imported by spreadsheet software.
    if value.lstrip().startswith(("=", "+", "-", "@", "＝", "＋", "－", "＠")):
        return "'" + value
    return value


def forwarded_rows(message):
    """Keep the text fields exposed by the ChatLab formatter, without resolving embedded media URLs."""
    records = message.get("chatRecords")
    if not isinstance(records, list):
        return []
    parts = []
    for record in records:
        if not isinstance(record, dict):
            continue
        sender = str(record.get("sender") or record.get("sourcename") or "未知")
        parts.append(dict(sender=sender, accountName=str(record.get("accountName") or sender),
                          timestamp=message_time(record), content=str(record.get("content") or record.get("text") or ""),
                          type=record.get("type") if isinstance(record.get("type"), (int, str)) else 0))
    return parts


def forwarded_text(row):
    return "\n".join(
        f'{m["timestamp"].replace("T", " ")} {m["accountName"]}　{m["content"]}'.strip()
        for m in row["forwarded"]
    )


def table_rows(rows):
    yield ["时间", "发送人", "账号", "消息", "链接", "图片与表情", "语音", "视频", "文件", "转写及备注",
           "消息 ID", "回复的消息 ID", "合并转发", "会话"]
    for r in rows:
        yield [r["time"].replace("T", " "), r["name"], r["sender"], r["body"],
               "\n".join(r["links"]), *["\n".join(media_paths(r, kind))
                                         for kind in ("img", "audio", "video", "file")], r["note"],
               r["message_id"], r["reply_id"], forwarded_text(r), r.get("conversation", "")]


def write_excel(tmp, rows):
    import xlsxwriter
    with xlsxwriter.Workbook(str(tmp), {"constant_memory": True, "tmpdir": str(tmp.parent)}) as book:
        sheet = book.add_worksheet("聊天记录")
        heading = book.add_format({"bold": True, "bg_color": "#166648", "font_color": "#FFFFFF", "valign": "vcenter"})
        cell = book.add_format({"valign": "top", "text_wrap": True})
        for col, width in enumerate([22, 19, 21, 58, 32, 26, 26, 26, 26, 35, 26, 26, 48, 24]):
            sheet.set_column(col, col, width)
        sheet.freeze_panes(1, 1)
        sheet.set_row(0, 26)
        for index, values in enumerate(table_rows(rows)):
            for col, value in enumerate(values):
                if sheet.write_string(index, col, value, cell if index else heading) < 0:
                    raise ValueError("内容超过 Excel 行数或单元格长度上限，请改用 JSON 格式。")
        sheet.autofilter(0, 0, len(rows), 13)


def write_json(tmp, rows, group, meta):
    items, messages = [], []
    for i, row in enumerate(rows, 1):
        record = dict(sender=row["sender"], accountName=row["name"], timestamp=row["time"],
                      platformMessageId=row["message_id"], content=row["body"], links=row["links"],
                      note=row["note"])
        if row["reply_id"]:
            record["replyToMessageId"] = row["reply_id"]
        if row["type"] is not None:
            record["type"] = row["type"]
        if row["forwarded"]:
            record["chatRecords"] = row["forwarded"]
        if row.get("conversation"):
            record["conversationName"] = row["conversation"]
        messages.append(record)
        for part in row["parts"]:
            if part["file"]:
                items.append(dict(status="included", message_index_1based=i, media_kind=part["media"],
                                  original_filename=part["name"], relative_path=part["file"]))
    details = {k: meta[k] for k in ("platform", "type", "groupId") if k in meta}
    details["name"] = group
    tmp.write_text(json.dumps(dict(meta=details, messages=messages), ensure_ascii=False, indent=2),
                   encoding="utf-8")
    if items:
        (tmp.parent / "media-manifest.json").write_text(
            json.dumps({"version": 1, "items": items}, ensure_ascii=False, indent=2), encoding="utf-8")


def write_messages(out, rows, options, group, meta):
    final = out / FORMATS[options.format]
    tmp = final.with_suffix(".tmp")
    ordered = sorted(rows, key=lambda row: row["time"])
    if options.format == "html":
        data = json.dumps(ordered, ensure_ascii=False).replace("<", r"\u003c")
        page = Path(__file__).with_name("viewer.html").read_text(encoding="utf-8")
        link = '<p><a href="信息清单.html">打开招聘、需求、简历和其他信息清单</a></p>'
        head, tail = page.split("/*MESSAGES*/")
        head = head.replace("<!--INSIGHTS-->", link if options.insights else "").replace("<!--GROUP-->", html.escape(group))
        tmp.write_text(head + data + tail, encoding="utf-8")
    elif options.format == "xlsx":
        write_excel(tmp, ordered)
    elif options.format == "json":
        write_json(tmp, ordered, group, meta)
    elif options.format == "csv":
        with tmp.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream)
            for cells in table_rows(ordered):
                writer.writerow(map(csv_cell, cells))
    else:
        markdown = options.format == "markdown"
        with tmp.open("w", encoding="utf-8", newline="\n") as stream:
            for r in ordered:
                where = f'[{r["conversation"]}] ' if r.get("conversation") else ""
                header = f'{r["time"].replace("T", " ")} {where}{r["name"]} ({r["sender"]})'
                if markdown:
                    title = re.sub(r"([\\\[\]*_!\x60])", r"\\\1", html.escape(" ".join(header.splitlines())))
                    print("### " + title + "\n", file=stream)
                else:
                    print(header, file=stream)
                reply = ("回复消息 " + r["reply_id"]) if r["reply_id"] else ""
                for line in [reply, r["body"], forwarded_text(r), *r["links"], *(p["file"] for p in r["parts"]), r["note"]]:
                    if line:
                        print("    " + "\n    ".join(line.splitlines()) if markdown else line, file=stream)
                print(file=stream)
    tmp.replace(final)
    return final


def timestamp(value):
    if value is None or value == "":
        return ""
    try:
        n = float(value)
        return datetime.fromtimestamp(n / 1000 if n > 1e11 else n).isoformat(timespec="seconds")
    except (TypeError, ValueError, OverflowError, OSError):
        try:
            return datetime.fromisoformat(str(value)).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
        except (ValueError, OSError, OverflowError):
            return ""


def message_time(message):
    for field in ("timestamp", "createTime", "sentAtUnixMs", "formattedTime"):
        if message.get(field) is not None and message[field] != "":
            if value := timestamp(message[field]):
                return value
    return ""


CHATLAB_MEDIA = {"1": "image", "2": "voice", "3": "video", "4": "file", "5": "emoji"}


def identify_media(item, message, suffix, body):
    kind = item.get("media_kind") or message.get("mediaType")
    if kind in ("voice", "audio"):
        return "voice"
    if kind in ("image", "video", "emoji", "file"):
        return kind
    if (body in ("[表情]", "[动画表情]", "[表情包]") or message.get("localType") == 47
            or str(message.get("type")) == "5"):
        return "emoji"
    if suffix in AUDIO or body in ("[语音]", "[语音消息]") or message.get("localType") == 34:
        return "voice"
    if suffix in VIDEO or body == "[视频]" or message.get("localType") == 43:
        return "video"
    if suffix in IMAGE or body == "[图片]" or message.get("localType") == 3:
        return "image"
    if suffix in DOCUMENT or body == "[文件]":
        return "file"
    return CHATLAB_MEDIA.get(str(message.get("type")))


def local_media(root, path):
    # A message can only refer to a file within the selected source/manifest folder.
    if not path or "\0" in path or path.startswith("//") or re.match(r"^[a-z][a-z0-9+.-]*://", path, re.I):
        return None
    if ".." in path.split("/") or ":" in path[2:] or (":" in path and not re.match("^[a-zA-Z]:/", path)):
        return None
    candidate = root / path
    if not candidate.is_relative_to(root):
        return None
    try:
        resolved = candidate.resolve()
        if resolved.is_relative_to(root) and resolved.is_file():
            return resolved
    except (OSError, RuntimeError, ValueError):
        pass
    return None


def audio_source(target):
    if target.suffix != ".silk":
        return target
    import pysilk
    wav = target.with_suffix(".wav")
    if not wav.exists():
        pcm = io.BytesIO()
        with target.open("rb") as silk:
            pysilk.decode(silk, pcm, 24000)
        temp_wav = wav.with_suffix(".wav.tmp")
        with wave.open(str(temp_wav), "wb") as audio:
            audio.setparams((1, 2, 24000, 0, "NONE", ""))
            audio.writeframes(pcm.getvalue())
        temp_wav.replace(wav)
    return wav


def attachment(kind, root, path, assets, transcribe, item):
    tag = {"voice": "audio", "video": "video", "file": "file"}.get(kind, "img")
    allowed = {"audio": AUDIO, "video": VIDEO, "img": IMAGE, "file": DOCUMENT}
    suffix = Path(path).suffix.lower()
    original = item.get("original_filename")
    # Download names must retain the actual file extension and never contain path components.
    valid = (isinstance(original, str) and 0 < len(original) < 256 and
             not re.search(r'[<>:"/\\|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]', original) and
             Path(original).suffix.lower() == suffix)
    name = original if valid else Path(path).name
    part = dict(kind=tag, media=kind, file="", note="", name=name)
    if item.get("status") not in (None, "included"):
        part["note"] = "WeFlow 未保存此附件，请检查原导出任务。"
        return part
    source = local_media(root, path) if suffix in allowed[tag] else None
    if not source:
        part["note"] = "附件缺失或格式不支持，请核对原文件与媒体清单。"
        return part
    assets.mkdir(exist_ok=True)
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    target = assets / (digest + suffix)
    if not target.exists() or target.stat().st_size != source.stat().st_size:
        shutil.copyfile(source, target)
    part["file"] = "media/" + target.name
    if tag == "audio":
        try:
            audio = audio_source(target)
            part["file"] = "media/" + audio.name
            if transcribe:
                cache = assets / (digest + ".small.zh.txt")
                if not cache.exists():
                    result = transcribe(audio)
                    tmp = cache.with_suffix(".tmp")
                    tmp.write_text(result, encoding="utf-8")
                    tmp.replace(cache)
                part["note"] = cache.read_text(encoding="utf-8") or "未识别到语音"
        except Exception:
            part["note"] = "转写失败，请检查语音组件和模型。" if transcribe else "语音已保留，请用支持 SILK 的工具打开。"
    return part


def build(source, transcribe, manifest=None, *, options=None, output_dir=None, progress=None, inline=None):
    # The original command line keeps its OCR, transcription and article defaults.
    options = options or ExportOptions(transcribe=True, ocr=True, articles=True)
    if options.format not in FORMATS:
        raise ValueError("不支持的导出格式。")
    if inline is None:
        source = source.resolve()
        obj, messages = read_source(source)
    else:
        # Clipboard and API text never acquire a filesystem base for resolving embedded paths.
        if source is not None or not output_dir:
            raise ValueError("文本导出需要指定独立的保存位置。")
        obj, messages = validate_source(inline)
        manifest = False
    members = {str(x.get("platformId")): x for x in obj.get("members", []) or [] if isinstance(x, dict)}
    out = output_dir or source.parent / (source.stem + "-聊天归档")
    assets = out / "media"
    out.mkdir(parents=True, exist_ok=True)
    enabled = {"image": options.images, "emoji": options.emoji, "voice": options.voice,
               "video": options.video, "file": options.files}
    if inline is not None:
        enabled.clear()
    rows = []
    attachments = {}
    if manifest is None:
        manifest = manifest_for(source)
    checks = []
    if manifest and manifest.is_file() and any(enabled.values()):
        for item in read_manifest(manifest):
            i = item.get("message_index_1based")
            if item.get("status") == "item_limit" and item.get("message_id") == "*":
                checks.append((0, "原导出达到附件数量上限，部分附件可能未保存。"))
            elif item.get("media_kind") in (*enabled, "audio"):
                if not str(i).isdecimal() or len(str(i)) > 12 or not 1 <= int(i) <= len(messages):
                    checks.append((0, "附件清单有无法对应的消息序号，请检查清单是否配套。"))
                else:
                    attachments.setdefault(int(i), []).append(item)
    for index, m in enumerate(messages, 1):
        if progress:
            progress("messages", index - 1, len(messages))
        stamp = message_time(m)
        if (options.start and stamp < options.start) or (options.end and (not stamp or stamp > options.end)):
            continue
        person = str(m.get("sender") or m.get("senderUsername") or m.get("senderId") or ("我" if m.get("isSend") else "未知"))
        member = members.get(person, {})
        name = (m.get("groupNickname") or member.get("groupNickname") or m.get("senderDisplayName")
                or m.get("accountName") or member.get("accountName") or person)
        body = str(m.get("parsedContent") or m.get("content") or m.get("text") or "")
        urls = [m.get(k) for k in ("url", "linkUrl", "sourceUrl")]
        if isinstance(m.get("links"), list):
            urls.extend(m["links"])
        raw = str(m.get("rawContent") or body)
        if "<appmsg" in raw:
            try:
                card = ElementTree.fromstring(raw[raw.index("<"):])
                urls.append(card.findtext(".//url"))
                if body == raw:
                    body = card.findtext(".//title") or body
            except (ElementTree.ParseError, ValueError, LookupError):
                pass
        media = m.get("media") or {}
        if not isinstance(media, dict):
            media = {}
        path = m.get("mediaPath") or m.get("mediaLocalPath") or media.get("localPath") or media.get("path") or ""
        if (not path and str(m.get("type")) in CHATLAB_MEDIA and
                re.match(r"^(?:\.[\\/])?media[\\/][^\r\n]+$", body, re.I)):
            path = body
        parts = []
        row = dict(name=str(name), sender=person, time=stamp,
                   body=body, links=[u for u in urls if isinstance(u, str) and re.match(r"^https?://", u, re.I)])
        if m.get("conversationName"):
            row["conversation"] = str(m["conversationName"])
        for item in attachments.get(index, [{}]):
            raw_path = item.get("relative_path") if item else path
            clean = unquote(str(raw_path or "")).replace("\\", "/")
            kind = identify_media(item, m, Path(clean).suffix.lower(), body)
            if not enabled.get(kind):
                continue
            root = manifest.parent.resolve() if item else source.parent
            if kind == "voice" and options.transcribe and progress:
                progress("voice", index - 1, len(messages))
            part = attachment(kind, root, clean, assets, transcribe if options.transcribe else None, item)
            if part["note"] and (not part["file"] or part["note"].startswith(("转写失败", "语音已保留", "未识别到语音"))):
                checks.append((index, part["note"]))
            parts.append(part)
        row["index"] = index
        row["message_id"] = str(m.get("platformMessageId") or m.get("serverId") or m.get("id") or "")
        row["reply_id"] = str(m.get("replyToMessageId") or "")
        row["type"] = m.get("type") if isinstance(m.get("type"), (int, str)) else None
        row["forwarded"] = forwarded_rows(m)
        row["name_source"] = "群昵称" if m.get("groupNickname") or member.get("groupNickname") else ("微信名" if m.get("accountName") or member.get("accountName") or m.get("senderDisplayName") else "账号")
        row['parts'] = parts
        row["note"] = " ".join(dict.fromkeys(filter(None, [str(m.get("note") or ""),
                                  str(m.get("voiceTranscript") or ""), *(p["note"] for p in parts)])))
        rows.append(row)
    if not rows:
        raise ValueError("所选时段内没有聊天消息。")
    if progress:
        progress("writing", len(rows), len(rows))
    meta = obj.get("meta")
    group = str((meta.get("name") if isinstance(meta, dict) else None) or (source.stem if source else "聊天记录"))
    final = write_messages(out, rows, options, group, meta if isinstance(meta, dict) else {})
    if options.insights:
        from insights import write_index
        review = write_index(out, rows, group, main_file=final.name,
                             recognize_images=options.images and options.ocr,
                             fetch_articles=options.articles, progress=progress)
        seen = set(checks)
        checks.extend(issue for issue in review if issue not in seen)
    if checks:
        (out / "导出核对.txt").write_text(
            "序号为原始消息文件中的位置，按 1 起算。\n" +
            "\n".join((f"#{n} " if n else "") + note for n, note in checks), encoding="utf-8-sig")
    if progress:
        progress("finished", len(rows), len(rows), len(checks))
    return final


model = None


def recognize(path):
    global model
    if model is None:
        from faster_whisper import WhisperModel
        try:
            model = WhisperModel("small", device="cpu", compute_type="int8", local_files_only=True)
        except (FileNotFoundError, OSError):
            model = WhisperModel("small", device="cpu", compute_type="int8")
    segments, _ = model.transcribe(str(path), language="zh", condition_on_previous_text=False)
    from opencc import OpenCC
    return OpenCC("t2s").convert("".join(s.text.strip() for s in segments))


if __name__ == "__main__":
    final = build(Path(sys.argv[1]), recognize, Path(sys.argv[2]) if len(sys.argv) > 2 else None)
    print(final)
    webbrowser.open(final.as_uri())

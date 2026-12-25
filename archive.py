import hashlib
import json
import io
import wave
import re
import shutil
import sys
import webbrowser
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree

IMAGE = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}
AUDIO = {".wav", ".mp3", ".m4a", ".ogg", ".opus", ".flac", ".aac", ".amr", ".silk"}

def timestamp(value):
    try:
        n = float(value)
        return datetime.fromtimestamp(n / 1000 if n > 1e11 else n).isoformat(timespec="seconds")
    except (TypeError, ValueError, OverflowError, OSError):
        try:
            return datetime.fromisoformat(str(value)).astimezone().replace(tzinfo=None).isoformat(timespec="seconds")
        except ValueError:
            return ""

def build(source, transcribe, manifest=None):
    source = source.resolve()
    obj = json.loads(source.read_text(encoding="utf-8-sig"))
    messages = obj if isinstance(obj, list) else obj.get("messages")
    if not isinstance(messages, list):
        raise ValueError("请选择 WeFlow 导出的 ChatLab JSON 消息文件")
    members = {str(x.get("platformId")): x for x in obj.get("members", [])} if isinstance(obj, dict) else {}
    out = source.parent / (source.stem + "-聊天归档")
    assets = out / "media"
    assets.mkdir(parents=True, exist_ok=True)
    rows = []
    attachments = {}
    manifest = manifest or source.with_name("media-manifest.json")
    if manifest.is_file():
        for item in json.loads(manifest.read_text(encoding="utf-8-sig")).get("items", []):
            i = item.get("message_index_1based")
            if i and item.get("media_kind") in {"voice", "audio", "image", "emoji"}:
                attachments.setdefault(int(i), []).append(item)
    for index, m in enumerate(messages, 1):
        person = str(m.get("sender") or m.get("senderUsername") or ("我" if m.get("isSend") else "未知"))
        member = members.get(person, {})
        name = m.get("groupNickname") or member.get("groupNickname") or m.get("accountName") or member.get("accountName") or person
        body = str(m.get("parsedContent") or m.get("content") or "")
        urls = [m.get(k) for k in ("url", "linkUrl", "sourceUrl")]
        raw = str(m.get("rawContent") or body)
        if "<appmsg" in raw:
            try:
                card = ElementTree.fromstring(raw[raw.index("<"):])
                urls.append(card.findtext(".//url"))
                if body == raw:
                    body = card.findtext(".//title") or body
            except ElementTree.ParseError:
                pass
        media = m.get("media") or {}
        if not isinstance(media, dict):
            media = {}
        path = m.get("mediaPath") or m.get("mediaLocalPath") or media.get("localPath") or media.get("path") or ""
        parts = []
        row = dict(name=str(name), sender=person, time=timestamp(m.get("timestamp") or m.get("createTime")),
                   body=body, links=[u for u in urls if isinstance(u, str) and re.match(r"^https?://", u, re.I)])
        for item in attachments.get(index, [{}]):
            path = item.get('relative_path', '') if item else path
            suffix = Path(path).suffix.lower()
            voice = item.get("media_kind") in {"voice","audio"} or suffix in AUDIO or m.get("mediaType") == "voice" or m.get("localType") == 34 or str(m.get("type")) == "2" or body == "[语音]"
            picture = item.get("media_kind") in {"image","emoji"} or suffix in IMAGE or m.get("mediaType") == "image" or m.get("localType") == 3 or str(m.get("type")) == "1" or body == "[图片]"
            part = dict(kind="audio" if voice else "img" if picture else "", file="", note="")
            if voice or picture:
                cleaned = unquote(str(path)).replace("\\","/")
                root = manifest.parent.resolve() if item else source.parent
                file = (root / cleaned).resolve() if cleaned and not cleaned.startswith("//") and "://" not in cleaned else None
                if file and file.is_relative_to(root) and file.is_file() and suffix in IMAGE | AUDIO:
                    with file.open("rb") as stream:
                        digest = hashlib.file_digest(stream, "sha256").hexdigest()
                    target = assets / (digest + suffix)
                    if not target.exists() or target.stat().st_size != file.stat().st_size:
                        shutil.copyfile(file, target)
                    part["file"] = "media/" + target.name
                    if voice:
                        cache = assets / (digest + ".small.zh.txt")
                        try:
                            if suffix == ".silk":
                                import pysilk
                                wav = target.with_suffix(".wav")
                                if not wav.exists():
                                    pcm = io.BytesIO()
                                    with file.open("rb") as silk:
                                        pysilk.decode(silk, pcm, 24000)
                                    temp_wav = wav.with_suffix(".wav.tmp")
                                    with wave.open(str(temp_wav), "wb") as audio:
                                        audio.setparams((1, 2, 24000, 0, "NONE", ""))
                                        audio.writeframes(pcm.getvalue())
                                    temp_wav.replace(wav)
                                file = wav
                                part["file"] = "media/" + wav.name
                            if not cache.exists():
                                print("正在转写", file.name, flush=True)
                                result = transcribe(file)
                                tmp = cache.with_suffix(".tmp")
                                tmp.write_text(result, encoding="utf-8")
                                tmp.replace(cache)
                            part["note"] = cache.read_text(encoding="utf-8") or "未识别到语音"
                        except Exception as exc:
                            part["note"] = "转写失败，可重新运行：" + str(exc)
                else:
                    part["note"] = "媒体缺失或格式未支持，请在 WeFlow 中连同媒体一起导出。"
            parts.append(part)
        row["index"] = index
        row["message_id"] = str(m.get("platformMessageId") or m.get("serverId") or "")
        row["name_source"] = "群昵称" if m.get("groupNickname") or member.get("groupNickname") else ("微信名" if m.get("accountName") or member.get("accountName") else "账号")
        row['parts'] = parts
        row['note'] = ' '.join(part['note'] for part in parts)
        rows.append(row)
    data = json.dumps(sorted(rows,key=lambda r:r["time"]), ensure_ascii=False).replace("<",r"\u003c")
    page = Path(__file__).with_name("viewer.html").read_text(encoding="utf-8").replace("/*MESSAGES*/",data)
    tmp = out / "index.tmp"
    tmp.write_text(page, encoding="utf-8")
    final = out / "index.html"
    tmp.replace(final)
    from insights import write_index
    group = (obj.get("meta") or {}).get("name") if isinstance(obj, dict) else None
    write_index(out, rows, str(group or source.stem))
    return final

if __name__ == "__main__":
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
    final = build(Path(sys.argv[1]), recognize, Path(sys.argv[2]) if len(sys.argv) > 2 else None)
    print(final)
    webbrowser.open(final.as_uri())
"""Local ChatLab conversion worker. One UTF-8 JSON request in, JSON Lines out."""
from datetime import datetime
import json
from pathlib import Path
import sys
from time import monotonic

from archive import ExportOptions, build, manifest_for, message_time, read_source, read_manifest, recognize


def send(**message):
    print(json.dumps(message, ensure_ascii=False), flush=True)


def error_label(error):
    if isinstance(error, (json.JSONDecodeError, UnicodeError)):
        return "无法读取文件，请确认是完整的 UTF-8 JSON。"
    if isinstance(error, FileNotFoundError):
        return "文件已移动或被删除。"
    if isinstance(error, PermissionError):
        return "没有权限读写文件，请更换目录。"
    if error.__class__.__name__ in ("OperationalError", "IntegrityError"):
        return "增量归档数据库暂时被占用或无法写入，请关闭占用它的程序后重试。"
    if isinstance(error, OSError):
        return "读写失败，请检查磁盘空间与路径长度。"
    if isinstance(error, ModuleNotFoundError):
        return "缺少导出组件，请根据项目说明安装后台依赖。"
    if isinstance(error, RuntimeError) and any('\u3400' <= char <= '\u9fff' for char in str(error)):
        return str(error)
    if isinstance(error, ValueError):
        return str(error)
    return "请检查 ChatLab 消息文件和媒体清单。"


def inspect_file(path):
    obj, messages = read_source(path)
    meta = obj.get("meta") if isinstance(obj.get("meta"), dict) else {}
    name = str(meta.get("name") or path.stem)
    group = (meta.get("type") in ("group", "group_chat", 1) or
             meta.get("groupId") or len(obj.get("members") or ()) > 2)
    first, last, missing = "", "", 0
    for msg in messages:
        day = message_time(msg)[:10]
        if day:
            first, last = min(day, first or day), max(day, last)
        else:
            missing += 1
    manifest = manifest_for(path)
    return dict(name=name, missingDates=missing, kind="group" if group else "direct", count=len(messages),
                firstDate=first, lastDate=last, manifest=manifest.name if manifest else "")


def local_time(value):
    return datetime.fromtimestamp(value / 1000).isoformat(timespec="seconds") if value else ""


def convert(data):
    config = data["scope"]
    media = config["media"]
    options = ExportOptions(
        format=config["format"], images="image" in media, emoji="emoji" in media,
        video="video" in media, files="file" in media, voice="voice" in media,
        transcribe=config["transcribe"], insights=config["insights"],
        ocr=config["ocr"] and sys.platform == "win32", articles=config["articles"],
        start=local_time(config.get("startTimeUnixMs")), end=local_time(config.get("endTimeUnixMs")),
    )
    total_rows = problems = 0
    last = 0
    previous = ""

    def step(phase, count, total, issues=0):
        nonlocal total_rows, problems, last, previous
        if phase == "finished":
            total_rows, problems = count, issues
            return
        now = monotonic()
        if phase != previous or now - last > 0.12:
            last, previous = now, phase
            send(progress=dict(phase=phase, current=count, total=total))

    manifest = data.get("manifest")
    if manifest:
        manifest = Path(manifest).resolve(strict=True)
    path = build(Path(data["source"]) if data.get("source") else None, recognize, manifest,
                 options=options, output_dir=Path(data["out"]), progress=step, inline=data.get("inline"))
    return dict(file=path.name, count=total_rows, issues=problems)


def native_scope_options(config):
    media = config["media"]
    return ExportOptions(
        format=config["format"], images="image" in media, emoji="emoji" in media,
        video="video" in media, files="file" in media, voice="voice" in media,
        transcribe=bool(config.get("transcribe")) and "voice" in media,
        insights=bool(config.get("insights")), ocr=bool(config.get("ocr")) and sys.platform == "win32",
        articles=bool(config.get("articles")),
        start=local_time(config.get("startTimeUnixMs")), end=local_time(config.get("endTimeUnixMs")),
    )


def native_actions(data):
    from native_wechat.exporter import export_native, native_cached, native_library

    def text_progress(detail):
        send(progress=dict(phase="request", detail=str(detail)[:180]))

    def emit_progress(item):
        # The native exporter only emits primitives; keep the worker protocol flat.
        payload = {key: value for key, value in item.items() if isinstance(value, (str, int, float, bool))}
        send(progress=payload)

    if data["action"] == "native-library":
        return native_library(progress=text_progress, emit=emit_progress,
                              cache_dir=Path(data["cacheDir"]) if data.get("cacheDir") else None)
    if data["action"] == "native-cached":
        return native_cached(Path(data["cacheDir"]) if data.get("cacheDir") else None)
    if data["action"] == "native-export":
        return export_native(None, data["ids"], Path(data["out"]), native_scope_options(data["scope"]),
                             progress=text_progress, emit=emit_progress,
                             work_dir=Path(data["work"]) if data.get("work") else None,
                             key_cache_dir=Path(data["cacheDir"]) if data.get("cacheDir") else None)
    if data["action"] == "native-incremental":
        from native_wechat.incremental import sync_incremental
        return sync_incremental(None, data["ids"], Path(data["archiveDir"]), native_scope_options(data["scope"]),
                                progress=text_progress, emit=emit_progress,
                                work_dir=Path(data["work"]) if data.get("work") else None,
                                key_cache_dir=Path(data["cacheDir"]) if data.get("cacheDir") else None)
    raise ValueError("未知的原生操作。")


def handle(data):
    if data["action"] in ("native-library", "native-cached", "native-export", "native-incremental"):
        return native_actions(data)
    if data["action"] in ("package-check", "package-restore"):
        from weflow_package import package_action
        return package_action(data)
    if data["action"] == "manifest":
        return dict(count=len(read_manifest(Path(data["path"]))))
    if data["action"] == "inspect":
        items = []
        for index, name in enumerate(data["paths"]):
            path = Path(name)
            try:
                items.append(dict(index=index, **inspect_file(path)))
            except Exception as error:
                items.append(dict(index=index, error=error_label(error)))
        return items
    if data["action"] == "convert":
        return convert(data)
    if data["action"] == "check":
        import av
        import faster_whisper
        import opencc
        import pysilk
        import xlsxwriter
        return dict(excel=xlsxwriter.__version__, voice=faster_whisper.__version__,
                    silk=hasattr(pysilk, "decode"), av=av.__version__,
                    chinese=opencc.OpenCC("t2s").convert("轉寫"))
    raise ValueError("未知的处理任务。")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try:
        send(result=handle(json.loads(sys.stdin.buffer.read().decode("utf-8-sig"))))
    except Exception as exc:
        send(error=error_label(exc))
        sys.exit(1)

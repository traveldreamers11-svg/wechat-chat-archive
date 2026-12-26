"""Check an unmodified 1.2.1 release. Never touches WeChat or WeFlow application data."""
from datetime import datetime
from pathlib import Path
import hashlib
import json
import os
import shutil
import tempfile
import zipfile


REFERENCE_HASH = "804a0da311d6ffb6019185ea84b378019b1d082f12e9108621a1e43b92393867"
REFERENCE_BYTES = 349321913


def release_files():
    return json.loads(Path(__file__).with_name("weflow-1.2.1-files.json").read_text(encoding="utf-8"))


def fingerprint(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def original_folder():
    if os.name != "nt" or not os.environ.get("LOCALAPPDATA"):
        raise ValueError("仅支持 Windows x64 便携版。")
    base = Path(os.environ["LOCALAPPDATA"]).resolve(strict=True) / "WeFlowArchive"
    if base.is_symlink() or base.is_junction():
        raise ValueError("程序目录使用了链接，请手动核对 WeFlow 便携目录。")
    return base / "WeFlow-1.2.1"


def check_package(folder):
    """Only the 47 known release paths can be read. No profile scan or arbitrary paths."""
    expected = release_files()
    checked = missing = different = 0
    if folder.is_symlink() or folder.is_junction():
        raise ValueError("程序目录使用了链接，请手动核对 WeFlow 便携目录。")
    for name, size, sha in expected:
        path = folder / name
        try:
            if path.is_symlink() or path.resolve().parent != path.parent or not path.is_file():
                missing += 1
            elif path.stat().st_size != size or fingerprint(path) != sha:
                different += 1
            else:
                checked += 1
        except OSError:
            different += 1
    return dict(total=len(expected), checked=checked, missing=missing, different=different)


def restore_package(package, folder):
    # Restore only from the exact user-supplied ZIP, to the designated app directory.
    # User state in Roaming and WeChat itself are outside this function's scope.
    if not package.is_file() or package.stat().st_size != REFERENCE_BYTES or fingerprint(package) != REFERENCE_HASH:
        raise ValueError("所选文件与已核对的 WeFlow-Lite 1.2.1 原包不一致，未改动任何程序。")
    before = check_package(folder)
    if before["checked"] == before["total"]:
        return dict(**before, restored=False)
    folder.parent.mkdir(exist_ok=True)
    if folder.exists() and not folder.is_dir():
        raise ValueError("目标位置已被占用，未改动任何文件。")
    staged = Path(tempfile.mkdtemp(prefix="restore-1.2.1-", dir=folder.parent))
    backup = None
    try:
        with zipfile.ZipFile(package) as zf:
            for name, size, sha in release_files():
                entry = zf.getinfo(name)
                if entry.file_size != size:
                    raise ValueError("压缩包文件大小不一致。")
                dest = staged / name
                dest.parent.mkdir(exist_ok=True, parents=True)
                with zf.open(entry) as stream, dest.open("xb") as out:
                    shutil.copyfileobj(stream, out, 1024 * 1024)
                if fingerprint(dest) != sha:
                    raise ValueError("解压文件校验失败，未替换原目录。")
        if folder.exists():
            backup = folder.with_name(folder.name + "-backup-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f"))
            if backup.exists():
                raise ValueError("已有同名备份，请稍后重试。")
            folder.rename(backup)
        try:
            staged.rename(folder)
        except Exception:
            if backup and not folder.exists():
                backup.rename(folder)
            raise
        return dict(**check_package(folder), restored=True, backedUp=bool(backup))
    except PermissionError as exc:
        raise ValueError("请正常退出 WeFlow 后再试。请勿关闭微信。") from exc
    finally:
        if staged.parent == folder.parent and staged.name.startswith("restore-1.2.1-") and staged.exists():
            shutil.rmtree(staged)


def package_action(request):
    folder = original_folder()
    if request["action"] == "package-check":
        return check_package(folder)
    if request["action"] == "package-restore":
        return restore_package(Path(request["zip"]), folder)
    raise ValueError("未知校验操作。")

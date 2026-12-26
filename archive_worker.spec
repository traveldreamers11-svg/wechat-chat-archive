# -*- mode: python ; coding: utf-8 -*-
import sys
from PyInstaller.utils.hooks import collect_data_files, collect_dynamic_libs, copy_metadata

data = [("viewer.html", "."), ("weflow-1.2.1-files.json", ".")]
if sys.platform == "win32":
    data.append(("ocr.ps1", "."))
for package in ("faster-whisper", "silk-python", "av", "opencc-python-reimplemented",
                "huggingface-hub", "tokenizers", "ctranslate2", "tqdm", "hf-xet"):
    data += copy_metadata(package)
data += collect_data_files("faster_whisper", subdir="assets")
analysis = Analysis(
    ["archive_worker.py"], pathex=[], binaries=collect_dynamic_libs("ctranslate2"),
    datas=data,
    hiddenimports=["huggingface_hub._snapshot_download", "huggingface_hub.hf_api",
                   "huggingface_hub.file_download", "hf_xet"],
    hookspath=[], runtime_hooks=[],
    excludes=["tkinter", "PySide6", "PyQt6", "webview", "pytest", "IPython"],
    noarchive=False,
)
pyz = PYZ(analysis.pure)
exe = EXE(pyz, analysis.scripts, [], exclude_binaries=True, name="archive-worker",
          console=True, debug=False, strip=False, upx=False)
coll = COLLECT(exe, analysis.binaries, analysis.datas, strip=False, upx=False, name="worker")

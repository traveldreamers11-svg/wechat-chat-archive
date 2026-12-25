import subprocess
import sys
from pathlib import Path

def select(manifest=False):
    dialog = """
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$d = New-Object Windows.Forms.OpenFileDialog
$d.Title = '选择 WeFlow 导出的 ChatLab JSON'
$d.Filter = 'ChatLab JSON (*.json)|*.json'
if ($d.ShowDialog() -eq 'OK') { Write-Output $d.FileName }
"""
    if manifest:
        dialog = dialog.replace("选择 WeFlow 导出的 ChatLab JSON", "可选：选择配套媒体清单，取消可继续导入")
    return subprocess.check_output(["powershell.exe","-NoProfile","-STA","-Command",dialog],encoding="utf-8").strip()

if __name__ == "__main__":
    source = sys.argv[1] if len(sys.argv) > 1 else select()
    if source:
        from importlib.metadata import version, PackageNotFoundError
        requirements = {"faster-whisper":"1.2.1", "silk-python":"0.2.9", "av":"16.0.1", "opencc-python-reimplemented":"0.1.7"}
        try:
            ready = all(version(name) == pin for name, pin in requirements.items())
        except PackageNotFoundError:
            ready = False
        if not ready:
            subprocess.check_call([sys.executable,"-m","pip","install",*[name+"=="+pin for name,pin in requirements.items()]])
        args = [sys.executable, "-X", "utf8", str(Path(__file__).with_name("archive.py")), source]
        if len(sys.argv) > 2:
            args.append(sys.argv[2])
        elif len(sys.argv) == 1 and not Path(source).with_name("media-manifest.json").exists():
            manifest = select(manifest=True)
            if manifest:
                args.append(manifest)
        subprocess.check_call(args)
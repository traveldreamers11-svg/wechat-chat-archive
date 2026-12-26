import subprocess
import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from archive import manifest_for
from desktop import choose_path

REQUIREMENTS = {
    "faster-whisper": "1.2.1", "silk-python": "0.2.9",
    "av": "16.0.1", "opencc-python-reimplemented": "0.1.7",
}


def select(manifest=False):
    return str(choose_path("manifest" if manifest else "source") or "")


def voice_ready():
    try:
        return all(version(name) == pin for name, pin in REQUIREMENTS.items())
    except PackageNotFoundError:
        return False


def ensure_voice_dependencies():
    if not voice_ready():
        subprocess.check_call([sys.executable, "-m", "pip", "install",
                               *[f"{name}=={pin}" for name, pin in REQUIREMENTS.items()]])


def main(argv):
    # The embedded WeFlow export-completion handler supplies the message file
    # and optionally its media manifest. Only a manual launch opens a dialog.
    source = argv[0] if argv else select()
    if source:
        ensure_voice_dependencies()
        args = [sys.executable, "-X", "utf8", str(Path(__file__).with_name("archive.py")), source]
        if len(argv) > 1:
            args.append(argv[1])
        elif not argv and not manifest_for(Path(source).resolve()):
            manifest = select(manifest=True)
            if manifest:
                args.append(manifest)
        subprocess.check_call(args)


if __name__ == "__main__":
    main(sys.argv[1:])

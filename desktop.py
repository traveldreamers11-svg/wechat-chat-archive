"""Optional native file dialogs for the legacy picker.py command only."""
from pathlib import Path
import subprocess
import sys


PROMPTS = {
    "source": "选择 WeFlow 导出的 ChatLab JSON",
    "manifest": "选择配套的 media-manifest.json",
    "destination": "选择归档保存位置",
}


def choose_path(kind):
    title = PROMPTS[kind]
    directory = kind == "destination"
    if sys.platform == "darwin":
        # Use the macOS file panel for this optional legacy entry point.
        command = "choose folder" if directory else 'choose file of type {"public.json"}'
        script = f'''try
    activate
    set chosenItem to {command} with prompt "{title}"
    return POSIX path of chosenItem
on error number -128
    return ""
end try'''
        selection = subprocess.check_output(["osascript", "-e", script], encoding="utf-8")
    else:
        # A short-lived Tk process owns the native Windows file/folder dialog.
        selection = subprocess.check_output(
            [sys.executable, "-X", "utf8", str(Path(__file__).resolve()), kind],
            encoding="utf-8",
        )
    value = selection.rstrip("\r\n")
    return Path(value).resolve() if value else None


def tk_dialog(kind):
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        if kind == "destination":
            return filedialog.askdirectory(parent=root, title=PROMPTS[kind], mustexist=True)
        return filedialog.askopenfilename(parent=root, title=PROMPTS[kind],
                                          filetypes=[("JSON", "*.json")])
    finally:
        root.destroy()


if __name__ == "__main__":
    print(tk_dialog(sys.argv[1]) or "")

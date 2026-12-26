"""Compatibility of the original embedded export callback with the new picker."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import picker


class PickerTests(unittest.TestCase):
    def invoke(self, argv, responses=(), auto_manifest=None):
        with patch.object(picker, "select", side_effect=responses) as select, \
             patch.object(picker, "manifest_for", return_value=auto_manifest), \
             patch.object(picker, "ensure_voice_dependencies") as prepare, \
             patch.object(picker.subprocess, "check_call") as run:
            picker.main(argv)
        return select, prepare, run

    def test_embedded_callback_never_opens_another_dialog(self):
        for paths in (["群聊 消息.json"], ["群聊 消息.json", "附件清单.json"]):
            with self.subTest(paths=paths):
                select, prepare, run = self.invoke(paths)
                select.assert_not_called()
                prepare.assert_called_once_with()
                run.assert_called_once_with([
                    sys.executable, "-X", "utf8", str(Path(picker.__file__).with_name("archive.py")), *paths
                ])

    def test_manual_picker_and_optional_manifest(self):
        select, _, run = self.invoke([], ["消息.json", "配套清单.json"])
        self.assertEqual(select.call_count, 2)
        self.assertEqual(run.call_args.args[0][-2:], ["消息.json", "配套清单.json"])
        select, _, run = self.invoke([], ["消息.json"], auto_manifest=Path("media-manifest.json"))
        select.assert_called_once_with()
        self.assertEqual(run.call_args.args[0][-1], "消息.json")

    def test_cancel_skips_dependencies_and_archive(self):
        _, prepare, run = self.invoke([], [""])
        prepare.assert_not_called()
        run.assert_not_called()

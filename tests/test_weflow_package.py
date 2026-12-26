"""The recovery tests use disposable fake program files. No installed application is touched."""
import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import weflow_package as package


class RecoveryTests(unittest.TestCase):
    def setUp(self):
        workspace = tempfile.TemporaryDirectory(prefix="portable-check-")
        self.addCleanup(workspace.cleanup)
        self.root = Path(workspace.name).resolve()
        self.zip = self.root / "sample.zip"
        self.folder = self.root / "Programs" / "Portable"
        payload = {"program.txt": b"new", "resources/app.txt": b"abc"}
        with ZipFile(self.zip, "w") as zf:
            for name, data in payload.items():
                zf.writestr(name, data)
            zf.writestr("../not-selected.txt", b"unexpected")
        rows = [(name, len(data), hashlib.sha256(data).hexdigest()) for name, data in payload.items()]
        self.enterContext(patch.object(package, "release_files", return_value=rows))
        self.enterContext(patch.object(package, "REFERENCE_BYTES", self.zip.stat().st_size))
        self.enterContext(patch.object(package, "REFERENCE_HASH", package.fingerprint(self.zip)))

    def test_missing_damaged_and_healthy(self):
        self.assertEqual(package.check_package(self.folder)["missing"], 2)
        result = package.restore_package(self.zip, self.folder)
        self.assertTrue(result["restored"])
        self.assertEqual(result["checked"], 2)
        self.assertFalse(result["backedUp"])
        self.assertFalse((self.root / "Programs" / "not-selected.txt").exists())
        self.assertFalse(package.restore_package(self.zip, self.folder)["restored"])
        (self.folder / "program.txt").write_bytes(b"old")
        (self.folder / "outside-scope.bin").write_bytes(b"untouched")
        self.assertEqual(package.check_package(self.folder)["different"], 1)
        result = package.restore_package(self.zip, self.folder)
        self.assertTrue(result["backedUp"])
        backups = list(self.folder.parent.glob("Portable-backup-*"))
        self.assertEqual(len(backups), 1)
        self.assertEqual((backups[0] / "program.txt").read_bytes(), b"old")
        self.assertEqual((backups[0] / "outside-scope.bin").read_bytes(), b"untouched")
        self.assertEqual((self.folder / "program.txt").read_bytes(), b"new")
        self.assertFalse(list(self.folder.parent.glob("restore-*")))

    def test_modified_archive_never_replaces_files(self):
        self.folder.mkdir(parents=True)
        prior = self.folder / "program.txt"
        prior.write_bytes(b"old")
        data = bytearray(self.zip.read_bytes())
        data[10] ^= 1
        self.zip.write_bytes(data)
        with self.assertRaisesRegex(ValueError, "不一致"):
            package.restore_package(self.zip, self.folder)
        self.assertEqual(prior.read_bytes(), b"old")
        self.assertEqual(list(self.folder.parent.iterdir()), [self.folder])

    def test_interrupted_publish_rolls_back(self):
        self.folder.mkdir(parents=True)
        prior = self.folder / "program.txt"
        prior.write_bytes(b"old")
        original = Path.rename

        def fail_publish(path, target):
            if path.name.startswith("restore-"):
                raise PermissionError()
            return original(path, target)

        with patch.object(Path, "rename", fail_publish), self.assertRaisesRegex(ValueError, "正常退出"):
            package.restore_package(self.zip, self.folder)
        self.assertEqual(prior.read_bytes(), b"old")
        self.assertEqual(list(self.folder.parent.iterdir()), [self.folder])

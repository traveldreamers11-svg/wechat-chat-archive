"""Regression checks using small, synthetic messages only."""
import csv
import json
import unittest
from datetime import datetime
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from xml.etree import ElementTree
from zipfile import ZipFile

import archive
import archive_worker
import insights


def dump(file, data):
    file.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8-sig")
    return file


class LocalExportTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="studio-")
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.folder = self.root / "文字 和媒体"
        self.folder.mkdir()
        self.source = self.folder / "出行.json"
        self.media = self.folder / "media"
        self.media.mkdir()
        self.images = []
        for number in range(2):
            path = self.media / f"图 {number}.png"
            path.write_bytes(f"image-fixture-{number}".encode())
            self.images.append(path)
        self.obj = dict(meta=dict(name="旅行/群", type="group"),
                        members=[dict(platformId="test-A", groupNickname="显示名")],
                        messages=[
                            dict(sender="test-A", platformMessageId="100",
                                 timestamp="2026-01-01T00:00:00", content="=1+2"),
                            dict(sender="test-B", type=1, timestamp="2026-01-02T23:59:59",
                                 replyToMessageId="100", content="media/图%201.png"),
                            dict(sender="test-C", timestamp="", content="无日期",
                                 chatRecords=[dict(accountName="转发人", content="转发内容", avatar="private")])])
        dump(self.source, self.obj)

    def export(self, name="result", **options):
        options.setdefault("insights", False)
        return archive.build(self.source, None, options=archive.ExportOptions(**options), output_dir=self.root/name)

    def test_formats(self):
        for kind, filename in archive.FORMATS.items():
            with self.subTest(kind=kind):
                path = self.export(kind, format=kind)
                self.assertEqual(path.name, filename)
                self.assertTrue(path.stat().st_size)
                copied = list((path.parent/"media").glob("*.png"))
                self.assertEqual(len(copied), 1)
                self.assertEqual(copied[0].read_bytes(), self.images[1].read_bytes())
                if kind == "xlsx":
                    with ZipFile(path) as book:
                        self.assertIsNone(book.testzip())
                        sheet = ElementTree.fromstring(book.read("xl/worksheets/sheet1.xml"))
                        self.assertFalse(sheet.findall(".//{*}f"))
                        self.assertEqual(len(sheet.findall(".//{*}row")), 4)
                        self.assertIn("=1+2", "".join(sheet.itertext()))
                elif kind == "csv":
                    with path.open(encoding="utf-8-sig", newline="") as f:
                        rows = list(csv.reader(f))
                    self.assertEqual(rows[2][3], "'=1+2")
                    self.assertEqual(rows[3][11], "100")
                else:
                    data = path.read_text(encoding="utf-8")
                    self.assertIn("显示名", data)
                    self.assertIn("转发内容", data)
                    self.assertNotIn("private", data)

    def test_timestamp_and_jsonl(self):
        for ms in (1770000000000, 1770000000, "1770000000000"):
            self.assertEqual(archive.timestamp(ms), datetime.fromtimestamp(1770000000).isoformat())
        self.assertEqual(archive.message_time({"timestamp": "bad", "formattedTime": "2026-01-01 00:00:00"}),
                         "2026-01-01T00:00:00")
        js = self.source.with_suffix(".jsonl")
        lines = [dict(_type="header", meta={"name": "测试\u2028会话"}),
                 dict(_type="member", platformId="a"), dict(_type="message", sender="a", content="x\u2029y")]
        js.write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in lines), encoding="utf-8-sig")
        self.assertEqual(archive_worker.inspect_file(js)["count"], 1)
        self.assertEqual(archive_worker.inspect_file(js)["missingDates"], 1)
        self.assertEqual(archive.read_source(js)[1][0]["content"], "x\u2029y")
        js.write_text('{}\n{"broken":', encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "第 2 行"):
            archive.read_source(js)

    def test_range_preserves_original_manifest_indices_and_renumbers_output(self):
        dump(self.folder/"media-manifest.json", dict(version=1, items=[]))
        special = dump(self.folder/"出行.json.media-manifest.json", dict(version=1, items=[
            dict(status="included", media_kind="image", relative_path="media/图 0.png",
                 message_index_1based=2, original_filename="所属图片.png")]))
        self.assertEqual(archive.manifest_for(self.source), special)
        file = self.export(format="json", start="2026-01-02T00:00:00", end="2026-01-02T23:59:59")
        result = json.loads(file.read_text(encoding="utf-8"))
        self.assertEqual(len(result["messages"]), 1)
        self.assertEqual(result["messages"][0]["replyToMessageId"], "100")
        items = archive.read_manifest(file.parent/"media-manifest.json")
        self.assertEqual(items[0]["message_index_1based"], 1)
        self.assertEqual(items[0]["original_filename"], "所属图片.png")
        self.assertEqual((file.parent/items[0]["relative_path"]).read_bytes(), self.images[0].read_bytes())
        with self.assertRaisesRegex(ValueError, "没有聊天消息"):
            self.export("empty", start="2027-01-01T00:00:00")
        with self.assertRaisesRegex(ValueError, "清单格式"):
            archive.read_manifest(dump(self.root/"weird.json", dict(version=2, items=[])))

    def test_disabled_media_and_inline_paths(self):
        file = self.export(images=False)
        self.assertFalse((file.parent/"media").exists())
        obj = {"messages": [{"sender":"a", "content":"[图片]", "mediaPath":str(self.images[0])}]}
        text = archive.build(None, None, output_dir=self.root/"inline", inline=obj,
                             options=archive.ExportOptions(insights=False))
        self.assertFalse((text.parent/"media").exists())

    def test_missing_outside_and_bad_status(self):
        (self.root/"outside.png").write_bytes(b"private")
        candidates = ["../outside.png", "//server/a.png", "http://domain/img.png", "data:image/png",
                      "media/../outside.png", "media/图 0.png:other", str(self.root/"outside.png")]
        for path in candidates:
            self.assertIsNone(archive.local_media(self.folder, path))
        items = [dict(status="included", relative_path="%2e%2e/outside.png", message_index_1based=2, media_kind="image"),
                 dict(status="not_found", relative_path="media/图 0.png", message_index_1based=1, media_kind="image"),
                 dict(status="included", message_index_1based=0, media_kind="image"),
                 dict(status="item_limit", message_id="*")]
        dump(self.folder/"media-manifest.json", dict(version=1, items=items))
        file = self.export()
        self.assertFalse((file.parent/"media").exists())
        review = (file.parent/"导出核对.txt").read_text(encoding="utf-8-sig")
        for expected in ("数量上限", "无法对应", "附件缺失", "未保存"):
            self.assertIn(expected, review)

    def test_untrusted_text_and_article_opt_in(self):
        self.obj["meta"]["name"] = '</title><script>invalid()</script>'
        self.obj["messages"][0].update(content="招聘工程师 </script><script>invalid()</script>",
                                      links=["javascript:invalid()", "https://mp.weixin.qq.com/s/a"])
        dump(self.source, self.obj)
        with patch("insights.article", side_effect=AssertionError("unrequested network")), \
             patch("insights.ocr", side_effect=AssertionError("unrequested OCR")):
            page = self.export(insights=True)
        for doc in (page, page.parent/"信息清单.html"):
            text = doc.read_text(encoding="utf-8")
            self.assertNotIn("<script>invalid()", text)
            self.assertNotIn("javascript:invalid()", text)
        with patch("insights.build_opener", side_effect=AssertionError("unrequested network")):
            for url in ("file:///secret", "https://example.test/s", "https://mp.weixin.qq.com.example.org/s/x",
                        "https://mp.weixin.qq.com@x.org/s", "http://mp.weixin.qq.com/s/a"):
                self.assertEqual(insights.article(url), "")

    def test_legacy_schema_and_original_xml_links(self):
        dump(self.source, dict(session=dict(displayName="旅行讨论组", type="群聊"), messages=[
            dict(senderUsername="a", senderDisplayName="小满", formattedTime="2026-01-01 12:00:00",
                 content="<msg><appmsg><title>分享会</title><url>https://example.invalid/1</url></appmsg></msg>")]))
        meta = archive_worker.inspect_file(self.source)
        self.assertEqual((meta["name"], meta["kind"]), ("旅行讨论组", "group"))
        data = json.loads(self.export(format="json").read_text(encoding="utf-8"))
        self.assertEqual(data["messages"][0]["accountName"], "小满")
        self.assertEqual(data["messages"][0]["links"], ["https://example.invalid/1"])
        self.assertEqual(data["messages"][0]["content"], "分享会")

    def test_file_type_and_manifest_safety(self):
        for data in ({}, {"messages":[]}, {"messages":[42]}, {"messages":[{"x":1}]}):
            with self.assertRaises(ValueError):
                archive.validate_source(data)
        part = archive.attachment("image", self.folder, "media/图 0.png", self.root/"copy", None,
                                  {"original_filename":"bad.exe"})
        self.assertEqual(part["name"],"图 0.png")
        self.assertNotIn("bad.exe",part["file"])
        self.assertEqual(archive.csv_cell("  @formula"), "'  @formula")
        self.assertEqual(archive.csv_cell("聊天"),"聊天")


if __name__ == "__main__":
    unittest.main()

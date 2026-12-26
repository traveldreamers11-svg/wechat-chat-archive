import sqlite3
import struct
import tempfile
import unittest
import os
from pathlib import Path
from unittest.mock import patch

import native_wechat.exporter as exporter
from native_wechat.incremental import (_update_conversation, connect_archive, render_persistent_archive,
                                      stable_message_key, sync_message_rows)
from native_wechat.catalog_cache import (account_label, assemble_library, load_account_catalogs,
                                         save_account_catalog)
from native_wechat.key_cache import cached_key_accounts, load_account_keys, save_account_keys
from native_wechat.sqlcipher import active_wal_frames
from native_wechat.winmem import WCDB_CIPHER_MASK, _plausible_image_prefix, candidates_from_blob


class MessagePresentationTests(unittest.TestCase):
    def test_plain_text_and_group_prefix(self):
        self.assertEqual(exporter.describe_message(1, "你好\n世界", is_group=False),
                         {"body": "你好\n世界", "links": []})
        value = exporter.describe_message(1, "wxid_alice:\n你好", is_group=True)
        self.assertEqual(value, {"body": "你好", "links": []})

    def test_image_xml_exposes_asset_md5_but_not_markup(self):
        xml = '<?xml version="1.0"?><msg><img md5="0123456789abcdef0123456789abcdef" length="12" /></msg>'
        value = exporter.describe_message(3, xml, is_group=False)
        self.assertEqual(value["body"], "[图片]")
        self.assertEqual(value["image_md5"], "0123456789abcdef0123456789abcdef")

    def test_appmsg_link_is_human_readable_and_keeps_url(self):
        xml = ('<msg><appmsg><title>示例标题</title><des>示例摘要</des>'
               '<type>5</type><url>https://example.test/article</url></appmsg></msg>')
        value = exporter.describe_message(49, xml, is_group=False)
        self.assertIn("[链接] 示例标题", value["body"])
        self.assertIn("示例摘要", value["body"])
        self.assertEqual(value["links"], ["https://example.test/article"])

    def test_file_quotes_announcement_and_system_notice(self):
        file_xml = "<msg><appmsg><title>资料.pdf</title><type>6</type></appmsg></msg>"
        self.assertEqual(exporter.describe_message(49, file_xml, is_group=False)["body"], "[文件] 资料.pdf")
        notice = ('<sysmsg type="revokemsg"><revokemsg><replacemsg><![CDATA["张三" 撤回了一条消息]]>'
                  '</replacemsg></revokemsg></sysmsg>')
        self.assertEqual(exporter.describe_message(10000, notice, is_group=False)["body"], '"张三" 撤回了一条消息')
        ann = "<msg><appmsg><type>87</type><textannouncement>明天见</textannouncement></appmsg></msg>"
        self.assertEqual(exporter.describe_message(49, ann, is_group=False)["body"], "[群公告] 明天见")

    def test_other_message_types_use_semantic_placeholders(self):
        for kind, expected in [(34, "[语音]"), (43, "[视频]"), (47, "[动画表情]")]:
            self.assertEqual(exporter.describe_message(kind, "", is_group=False)["body"], expected)
        card = '<msg><msg nickname="示例联系人" username="wxid_demo" /></msg>'
        self.assertEqual(exporter.describe_message(42, card, is_group=False)["body"], "[名片] 示例联系人")


class KeyMechanicsTests(unittest.TestCase):
    def test_config_cipher_blob_round_trip(self):
        key = bytes((index * 7 + 3) & 0xFF for index in range(32))
        salt = bytes(range(16))
        plain = b"x'" + key.hex().encode() + salt.hex().encode() + b"'"
        blob = bytes(value ^ WCDB_CIPHER_MASK[index % len(WCDB_CIPHER_MASK)] for index, value in enumerate(plain))
        self.assertEqual(candidates_from_blob(blob), [(key, salt)])
        self.assertEqual(candidates_from_blob(bytes(len(blob))), [])

    def test_image_signature_check_rejects_weak_false_positive(self):
        self.assertTrue(_plausible_image_prefix(b"\xff\xd8\xff\xe0" + b"\x00" * 12))
        self.assertTrue(_plausible_image_prefix(b"\x89PNG\r\n\x1a\n" + b"\x00" * 8))
        self.assertTrue(_plausible_image_prefix(b"RIFF" + b"\x00" * 4 + b"WEBP" + b"\x00" * 4))
        size = (6587).to_bytes(4, "little")
        offset = (54).to_bytes(4, "little")
        self.assertTrue(_plausible_image_prefix(b"BM" + size + b"\x00" * 4 + offset + b"\x00" * 2))
        self.assertFalse(_plausible_image_prefix(b"BM" + bytes(range(14))))
        self.assertFalse(_plausible_image_prefix(b"RIFF" + b"\x00" * 12))

    def test_wal_active_generation_ignores_ring_history(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "fixture.db-wal"
            header = struct.pack(">8I", 0x377F0682, 3007000, 4096, 7, 100, 200, 1, 2)
            frame = lambda pgno, commit, salt1, salt2: struct.pack(">6I", pgno, commit, salt1, salt2, 0, 0) + bytes(4096)
            path.write_bytes(header + frame(2, 0, 99, 222) + frame(3, 3, 99, 222) + frame(9, 0, 98, 333))
            active = active_wal_frames(path)
            self.assertEqual([(pgno, commit) for pgno, commit, _ in active], [(2, 0), (3, 3)])

    def test_cached_media_md5_mapping(self):
        with tempfile.TemporaryDirectory() as temporary:
            workspace = Path(temporary)
            (workspace / "message").mkdir()
            connection = sqlite3.connect(workspace / "message" / "message_resource.db")
            connection.executescript("""
                CREATE TABLE ChatName2Id (user_name TEXT, update_time INTEGER);
                CREATE TABLE MessageResourceInfo (message_local_id INTEGER, chat_id INTEGER, packed_info BLOB);
                INSERT INTO ChatName2Id(rowid,user_name) VALUES(7,'wxid_demo');
            """)
            md5 = b"0123456789abcdef0123456789abcdef"
            connection.execute("INSERT INTO MessageResourceInfo VALUES(?,?,?)",
                               (41, 7, b"\x12\x22\x0a\x20" + md5))
            connection.execute("INSERT INTO MessageResourceInfo VALUES(?,?,?)", (42, 7, b""))
            connection.commit()
            connection.close()
            self.assertEqual(exporter.read_image_resources(workspace, "wxid_demo"), {41: md5.decode()})
            self.assertEqual(exporter.read_image_resources(workspace, "wxid_other"), {})


class NativeIdTests(unittest.TestCase):
    def test_id_round_trip_and_filename_safety(self):
        self.assertEqual(exporter._parse_native_id("native:acct:wxid_demo"), ("acct", "wxid_demo"))
        for bad in ("", "wxid", "native:only", "native::user", "local:a:b"):
            with self.assertRaises(exporter.NativeExportError):
                exporter._parse_native_id(bad)
        self.assertEqual(exporter._safe_folder_name("  名称<>:?  "), "名称____")
        self.assertEqual(exporter._safe_folder_name("CON"), "聊天记录")
        self.assertEqual(exporter._safe_folder_name("..."), "聊天记录")


class WindowsPathDiscoveryTests(unittest.TestCase):
    def test_mydocument_token_and_custom_location(self):
        documents = [Path(r"C:\Users\demo\OneDrive\Documents")]
        self.assertEqual(exporter._roots_from_config_value("MyDocument:", documents),
                         [documents[0] / "xwechat_files"])
        self.assertEqual(exporter._roots_from_config_value(r"D:\WeChatData", documents),
                         [Path(r"D:\WeChatData\xwechat_files"), Path(r"D:\WeChatData")])
        already = [Path(r"D:\xwechat_files")]
        self.assertEqual(exporter._roots_from_config_value(r"D:\xwechat_files", documents), already)
        self.assertEqual(exporter._roots_from_config_value("relative\\path", documents), [])

    def test_config_ini_is_read_and_candidate_has_priority(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            config_dir = root / "Tencent" / "xwechat" / "config"
            config_dir.mkdir(parents=True)
            (config_dir / exporter.WINDOWS_STORAGE_CONFIG).write_bytes(b"MyDocument:")
            env = {key: value for key, value in os.environ.items() if key != "WECHAT_NATIVE_ROOT"}
            env["APPDATA"] = str(root)
            with patch.dict(os.environ, env, clear=True):
                candidates, raw = exporter.wechat_data_root_candidates()
            self.assertEqual(raw, "MyDocument:")
            self.assertTrue(all(path.name.lower() == "xwechat_files" for path in candidates[:2]))
            self.assertTrue(any(path == Path.home() / "xwechat_files" for path in candidates))

    def test_discover_accounts_accepts_root_or_parent_xwechat_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            parent = root / "custom-data"
            actual = parent / "xwechat_files"
            account = actual / "wxid_fixture_abcd"
            (account / "db_storage" / "message").mkdir(parents=True)
            (account / "db_storage" / "contact").mkdir(parents=True)
            self.assertEqual([a.data_dir for a in exporter.discover_accounts(actual)], [account])
            self.assertEqual([a.data_dir for a in exporter.discover_accounts(parent)], [account])
            self.assertEqual(exporter.discover_accounts(root / "missing"), [])


class IncrementalArchiveTests(unittest.TestCase):
    def test_server_key_is_stable_and_local_keys_track_content(self):
        first = stable_message_key(local_id=1, server_id=9001, create_time=100, local_type=1, body="甲", links=[])
        second = stable_message_key(local_id=2, server_id=9001, create_time=200, local_type=1, body="乙", links=[])
        self.assertEqual(first, second)
        local_a = stable_message_key(local_id=7, server_id=0, create_time=100, local_type=1, body="甲", links=[])
        local_b = stable_message_key(local_id=7, server_id=0, create_time=100, local_type=1, body="乙", links=[])
        self.assertNotEqual(local_a, local_b)

    def test_upsert_is_idempotent_updates_changes_and_rewrites_same_html(self):
        import archive
        with tempfile.TemporaryDirectory() as temporary:
            connection = connect_archive(Path(temporary) / "wechat_archive.sqlite3")
            raw = [
                {"local_id": 1, "server_id": 9001, "local_type": 1, "create_time": 100,
                 "sender_username": "wxid_a", "body": "甲", "links": []},
                {"local_id": 2, "server_id": 0, "local_type": 1, "create_time": 110,
                 "sender_username": "wxid_b", "body": "乙", "links": []},
            ]
            messages = [
                {"sender": "wxid_a", "accountName": "甲用户", "type": "text"},
                {"sender": "wxid_b", "accountName": "乙用户", "type": "text"},
            ]
            self.assertEqual(sync_message_rows(connection, account_id="acct", username="room@chatroom",
                                               raw_rows=raw, messages=messages, now=1000),
                             {"added": 2, "updated": 0, "unchanged": 0})
            connection.commit()
            self.assertEqual(sync_message_rows(connection, account_id="acct", username="room@chatroom",
                                               raw_rows=raw, messages=messages, now=1001),
                             {"added": 0, "updated": 0, "unchanged": 2})
            changed = [dict(raw[0], body="甲（已更新）"), raw[1]]
            self.assertEqual(sync_message_rows(connection, account_id="acct", username="room@chatroom",
                                               raw_rows=changed, messages=messages, now=1002),
                             {"added": 0, "updated": 1, "unchanged": 1})
            extra = changed + [dict(raw[0], local_id=3, server_id=9002, create_time=120, body="丙")]
            self.assertEqual(sync_message_rows(connection, account_id="acct", username="room@chatroom",
                                               raw_rows=extra, messages=messages + [messages[0]], now=1003),
                             {"added": 1, "updated": 0, "unchanged": 2})
            rows = connection.execute("SELECT message_key,body FROM messages ORDER BY create_time").fetchall()
            self.assertEqual(len(rows), 3)
            self.assertEqual(rows[0]["body"], "甲（已更新）")
            _update_conversation(connection, account_id="acct", username="room@chatroom", display_name="示例群",
                                 kind="group", now=1003, latest_local_id=3)
            connection.commit()
            options = archive.ExportOptions(format="html", insights=False, images=False, voice=False,
                                            emoji=False, video=False, files=False)
            first = render_persistent_archive(connection, Path(temporary), options)
            html1 = (Path(temporary) / "index.html").read_bytes()
            second = render_persistent_archive(connection, Path(temporary), options)
            html2 = (Path(temporary) / "index.html").read_bytes()
            self.assertEqual(first["file"], "index.html")
            self.assertEqual(first, second)
            self.assertEqual(html1, html2)
            self.assertIn('"conversation": "示例群"'.encode(), html1)
            connection.close()


class CatalogCacheTests(unittest.TestCase):
    def test_saved_catalogs_are_dpapi_protected_and_accounts_stay_separate(self):
        with tempfile.TemporaryDirectory() as temporary:
            from pathlib import Path
            cache = Path(temporary)
            item_a = {"id": "native:acct_a:wxid_a", "name": "账号甲会话", "avatarUri": "data:image/png;base64,AA==",
                      "previewMessages": [{"sender": "甲", "time": "2026-01-01T00:00:00", "body": "仅缓存预览", "type": "text"}]}
            item_b = {"id": "native:acct_b:wxid_b", "name": "账号乙会话", "previewMessages": []}
            save_account_catalog(cache, "acct_a", [item_a], read_at=100)
            save_account_catalog(cache, "acct_b", [item_b], read_at=200)
            files = list(cache.glob("account-*.dpapi"))
            self.assertEqual(len(files), 2)
            self.assertFalse(any("仅缓存预览".encode() in path.read_bytes() for path in files))
            cached = load_account_catalogs(cache)
            self.assertEqual([row["id"] for row in cached], ["acct_b", "acct_a"])
            refreshed_b = [dict(item_b, previewMessages=[{"sender": "乙", "time": "", "body": "新读取", "type": "text"}])]
            library = assemble_library(cached, {"acct_b": refreshed_b})
            self.assertEqual([a["id"] for a in library["accounts"]], ["acct_b", "acct_a"])
            self.assertEqual([a["status"] for a in library["accounts"]], ["unlocked", "cached"])
            self.assertEqual(len(library["items"]), 2)
            second = next(item for item in library["items"] if item["accountId"] == "acct_b")
            self.assertEqual(second["previewMessages"][0]["body"], "新读取")
            self.assertEqual([item["accountId"] for item in library["items"]], ["acct_b", "acct_a"])
            self.assertEqual(account_label("wxid_demo_abcd"), "wxid_demo")

    def test_offline_key_cache_encrypts_and_revalidates_page_hmac(self):
        import hashlib, hmac
        from native_wechat.sqlcipher import derive_mac_key
        with tempfile.TemporaryDirectory() as temporary:
            from pathlib import Path
            cache = Path(temporary)
            key = bytes((index * 11 + 5) & 0xFF for index in range(32))
            salt = bytes(range(16))
            page = bytearray(4096)
            page[:16] = salt
            page[16:4016] = bytes((index * 3 + 1) & 0xFF for index in range(4000))
            page[4016:4032] = bytes(range(16))
            mac_key = derive_mac_key(key, salt)
            page[4032:4096] = hmac.new(mac_key, bytes(page[16:4032]) + struct.pack("<I", 1), hashlib.sha512).digest()
            page1 = bytes(page)
            save_account_keys(cache, "acct_offline_abcd", {salt: key})
            files = list(cache.glob("keys-*.dpapi"))
            self.assertEqual(len(files), 1)
            self.assertNotIn(key.hex().encode(), files[0].read_bytes())
            self.assertEqual(cached_key_accounts(cache), {"acct_offline_abcd"})
            self.assertEqual(load_account_keys(cache, "acct_offline_abcd", {salt: page1}), {salt: key})
            rotated = bytes([page1[0] ^ 1]) + page1[1:]
            self.assertEqual(load_account_keys(cache, "acct_offline_abcd", {salt: rotated}), {})
            self.assertEqual(load_account_keys(cache, "other_account", {salt: page1}), {})


if __name__ == "__main__":
    unittest.main()

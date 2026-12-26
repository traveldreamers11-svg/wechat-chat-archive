"""SQLCipher 4 read-only decryption for WeChat 4.x databases.

Format: 4096-byte pages, AES-256-CBC without padding, HMAC-SHA512 over
ciphertext || IV || little-endian page number; reserve 80 bytes.
"""
from __future__ import annotations

import hashlib
import hmac
import os
import struct
from pathlib import Path

from .win_crypto import aes_cbc_decrypt_no_padding

PAGE_SIZE = 4096
SALT_SIZE = 16
IV_SIZE = 16
HMAC_SIZE = 64
RESERVE_SIZE = 80
CIPHER_SIZE = PAGE_SIZE - RESERVE_SIZE
SQLITE_HEADER = b"SQLite format 3\x00"


class SqlCipherError(RuntimeError):
    pass


def derive_mac_key(enc_key: bytes, salt: bytes) -> bytes:
    if len(enc_key) != 32 or len(salt) != SALT_SIZE:
        raise SqlCipherError("invalid key or salt size")
    mac_salt = bytes(value ^ 0x3A for value in salt)
    return hashlib.pbkdf2_hmac("sha512", enc_key, mac_salt, 2, dklen=32)


def _verify_page(enc_key: bytes, page: bytes, pgno: int, *, page1_salt: bytes | None = None) -> bool:
    if len(page) != PAGE_SIZE:
        return False
    salt = page1_salt if page1_salt is not None else (page[:SALT_SIZE] if pgno == 1 else None)
    if salt is None or len(salt) != SALT_SIZE:
        return False
    mac_key = derive_mac_key(enc_key, salt)
    start = SALT_SIZE if pgno == 1 else 0
    authenticated = page[start:CIPHER_SIZE + IV_SIZE] + struct.pack("<I", pgno)
    expected = hmac.new(mac_key, authenticated, hashlib.sha512).digest()
    return hmac.compare_digest(expected, page[CIPHER_SIZE + IV_SIZE:PAGE_SIZE])


def verify_enc_key(enc_key: bytes, page1: bytes) -> bool:
    """HMAC acceptance test for one database's first encrypted page."""
    try:
        return _verify_page(enc_key, page1, 1)
    except (ValueError, SqlCipherError):
        return False


def verify_raw_key(enc_key: bytes, page1: bytes) -> bool:
    return verify_enc_key(enc_key, page1)


def derive_enc_key_from_passphrase(passphrase: bytes, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha512", passphrase, salt, 256000, dklen=32)


def decrypt_page(enc_key: bytes, page: bytes, pgno: int, *, page1_salt: bytes | None = None,
                 verify: bool = True) -> bytes:
    if len(page) != PAGE_SIZE:
        raise SqlCipherError(f"page {pgno} has length {len(page)}, expected {PAGE_SIZE}")
    salt = page1_salt if page1_salt is not None else (page[:SALT_SIZE] if pgno == 1 else None)
    if verify and not _verify_page(enc_key, page, pgno, page1_salt=salt):
        raise SqlCipherError(f"HMAC mismatch on page {pgno}")
    iv = page[CIPHER_SIZE:CIPHER_SIZE + IV_SIZE]
    if pgno == 1:
        plain = aes_cbc_decrypt_no_padding(enc_key, iv, page[SALT_SIZE:CIPHER_SIZE])
        return SQLITE_HEADER + plain + b"\x00" * RESERVE_SIZE
    plain = aes_cbc_decrypt_no_padding(enc_key, iv, page[:CIPHER_SIZE])
    return plain + b"\x00" * RESERVE_SIZE


def decrypt_main_file(source: Path, destination: Path, enc_key: bytes) -> dict[str, int | str]:
    """Decrypt main database pages only (WAL is applied separately)."""
    source = Path(source)
    destination = Path(destination)
    with source.open("rb") as stream:
        page1 = stream.read(PAGE_SIZE)
    if len(page1) != PAGE_SIZE or not verify_enc_key(enc_key, page1):
        raise SqlCipherError("database key does not match page 1")
    salt = page1[:SALT_SIZE]
    destination.parent.mkdir(parents=True, exist_ok=True)
    temp = destination.with_name(destination.name + f".{os.getpid()}.tmp")
    pages = 0
    with source.open("rb") as source_stream, temp.open("wb") as out:
        while True:
            page = source_stream.read(PAGE_SIZE)
            if not page:
                break
            if len(page) < PAGE_SIZE:
                page += b"\x00" * (PAGE_SIZE - len(page))
            pages += 1
            out.write(decrypt_page(enc_key, page, pages, page1_salt=salt, verify=True))
    os.replace(temp, destination)
    return {"pages": pages, "bytes": destination.stat().st_size}


def active_wal_frames(wal_path: Path) -> list[tuple[int, int, bytes]]:
    """Return the current WCDB/SQLite WAL generation as (pgno, commit_pages, frame).

    WCDB preallocates a 4 MiB WAL and reuses it as a ring.  Older, still
    HMAC-valid generations remain after the active run.  In the observed
    Weixin 4.2.1.11 format the header salt is one greater than the active
    generation's first salt, and the generation starts at frame zero with one
    fixed salt pair.  Standard SQLite WALs (salt equal to header) are accepted
    as well.  Inactive preallocated frames are never applied.
    """
    wal_path = Path(wal_path)
    if not wal_path.is_file():
        return []
    data = wal_path.read_bytes()
    if len(data) < 32 + 24 + PAGE_SIZE:
        return []
    magic, _version, page_size, _ckpt, salt1, _salt2, _c1, _c2 = struct.unpack_from(">8I", data, 0)
    if magic not in (0x377F0682, 0x377F0683) or page_size != PAGE_SIZE:
        return []
    stride = 24 + PAGE_SIZE
    count = (len(data) - 32) // stride
    if count <= 0:
        return []
    first_pgno, _commit, first_s1, first_s2 = struct.unpack_from(">4I", data, 32)
    if first_s1 not in (salt1, (salt1 - 1) & 0xFFFFFFFF):
        return []
    frames: list[tuple[int, int, bytes]] = []
    for index in range(count):
        offset = 32 + index * stride
        pgno, commit_pages, gen_s1, gen_s2 = struct.unpack_from(">4I", data, offset)
        if gen_s1 != first_s1 or gen_s2 != first_s2:
            break
        frames.append((pgno, commit_pages, data[offset + 24:offset + 24 + PAGE_SIZE]))
    return frames


def decrypt_database_snapshot(source: Path, destination: Path, enc_key: bytes, *,
                              include_wal: bool = True, verify: bool = True) -> dict[str, int]:
    """Write a consistent plaintext SQLite snapshot: main DB + active WAL commits.

    No reader opens the live encrypted file with SQLite; only page bytes are
    read.  WAL pages are HMAC-verified, applied in order, and the image is
    truncated at the final commit boundary exactly as SQLite recovery does.
    """
    source = Path(source)
    destination = Path(destination)
    with source.open("rb") as stream:
        main_data = stream.read()
    if len(main_data) < PAGE_SIZE or len(main_data) % PAGE_SIZE:
        raise SqlCipherError("encrypted database is not a whole number of pages")
    page1 = main_data[:PAGE_SIZE]
    if not verify_enc_key(enc_key, page1):
        raise SqlCipherError("database key does not match page 1")
    salt = page1[:SALT_SIZE]
    total_pages = len(main_data) // PAGE_SIZE
    image = bytearray()
    for index in range(total_pages):
        page = main_data[index * PAGE_SIZE:(index + 1) * PAGE_SIZE]
        image.extend(decrypt_page(enc_key, page, index + 1, page1_salt=salt, verify=verify))
    del main_data

    wal_used = 0
    wal_seen = 0
    wal_size = total_pages
    if include_wal:
        frames = active_wal_frames(source.with_name(source.name + "-wal"))
        wal_seen = len(frames)
        last_commit = -1
        for index, (_pgno, commit_pages, _frame) in enumerate(frames):
            if commit_pages:
                last_commit = index
        if last_commit >= 0:
            for pgno, _commit_pages, frame in frames[:last_commit + 1]:
                plain = decrypt_page(enc_key, frame, pgno, page1_salt=salt, verify=verify)
                start = (pgno - 1) * PAGE_SIZE
                if start + PAGE_SIZE > len(image):
                    image.extend(b"\x00" * (start + PAGE_SIZE - len(image)))
                image[start:start + PAGE_SIZE] = plain
                wal_used += 1
            wal_size = frames[last_commit][1]
            if wal_size <= 0:
                raise SqlCipherError("WAL commit has an invalid database size")
            image = image[:wal_size * PAGE_SIZE]

    destination.parent.mkdir(parents=True, exist_ok=True)
    temp = destination.with_name(destination.name + f".{os.getpid()}.tmp")
    temp.write_bytes(image)
    os.replace(temp, destination)
    return {
        "main_pages": total_pages,
        "wal_frames": wal_seen,
        "wal_applied": wal_used,
        "pages": len(image) // PAGE_SIZE,
        "bytes": len(image),
    }

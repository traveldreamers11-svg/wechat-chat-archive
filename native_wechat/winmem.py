"""Read-only access to Weixin.exe process memory and database-key discovery.

WeChat 4.1+ keeps WCDB cipher configurations as XOR-masked strings in the
Weixin process.  This module walks the *current* process memory, validates
every candidate against a real database page (HMAC-SHA512), and never writes
to the target process.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import re
import struct
import sys
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import BinaryIO, Callable, Iterable, Iterator

from .sqlcipher import PAGE_SIZE, SALT_SIZE, verify_enc_key

MEM_COMMIT = 0x1000
PAGE_GUARD = 0x100
PAGE_NOACCESS = 0x01
READABLE = {0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80}
PROCESS_VM_READ = 0x0010
PROCESS_QUERY_INFORMATION = 0x0400
TH32CS_SNAPPROCESS = 0x00000002
MAX_USER_ADDRESS = 0x0000_8000_0000_0000

WCDB_CIPHER_NAME = b"com.Tencent.WCDB.Config.Cipher"
# Machine-code bytes used as a repeating XOR mask by the WCDB config object in
# the Weixin 4.2.1.11 runtime on this machine.  Decoded blobs are validated;
# a different WeChat build naturally produces zero verified keys.
WCDB_CIPHER_MASK = bytes.fromhex(
    "d2c7442458020000004889442450488b"
    "450048844c2448488944254048584c24"
)
WCDB_BLOB_MAX = 1024
WCDB_LITERAL = re.compile(rb"[xX]'([0-9a-fA-F]{64,192})'")
# Older 4.0.x builds kept one of these strings directly in process memory.
LEGACY_RAW = re.compile(rb"[xX]'([0-9a-fA-F]{64,96})'")

if sys.platform == "win32":
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    class _MemoryBasicInformation(ctypes.Structure):
        _fields_ = [
            ("BaseAddress", ctypes.c_uint64),
            ("AllocationBase", ctypes.c_uint64),
            ("AllocationProtect", wt.DWORD),
            ("_padding1", wt.DWORD),
            ("RegionSize", ctypes.c_uint64),
            ("State", wt.DWORD),
            ("Protect", wt.DWORD),
            ("Type", wt.DWORD),
            ("_padding2", wt.DWORD),
        ]

    class _ProcessEntry32W(ctypes.Structure):
        _fields_ = [
            ("dwSize", wt.DWORD), ("cntUsage", wt.DWORD), ("th32ProcessID", wt.DWORD),
            ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wt.DWORD),
            ("cntThreads", wt.DWORD), ("th32ParentProcessID", wt.DWORD),
            ("pcPriClassBase", ctypes.c_long), ("dwFlags", wt.DWORD),
            ("szExeFile", wt.WCHAR * 260),
        ]

    _kernel32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
    _kernel32.OpenProcess.restype = wt.HANDLE
    _kernel32.CloseHandle.argtypes = [wt.HANDLE]
    _kernel32.VirtualQueryEx.argtypes = [
        wt.HANDLE, ctypes.c_uint64, ctypes.POINTER(_MemoryBasicInformation), ctypes.c_size_t
    ]
    _kernel32.VirtualQueryEx.restype = ctypes.c_size_t
    _kernel32.ReadProcessMemory.argtypes = [
        wt.HANDLE, ctypes.c_uint64, ctypes.c_void_p, ctypes.c_size_t, ctypes.POINTER(ctypes.c_size_t)
    ]
    _kernel32.ReadProcessMemory.restype = wt.BOOL
    _kernel32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
    _kernel32.CreateToolhelp32Snapshot.restype = wt.HANDLE
    _kernel32.Process32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(_ProcessEntry32W)]
    _kernel32.Process32FirstW.restype = wt.BOOL
    _kernel32.Process32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(_ProcessEntry32W)]
    _kernel32.Process32NextW.restype = wt.BOOL


class ProcessMemoryError(RuntimeError):
    pass


def list_processes(image_name: str = "Weixin.exe") -> list[int]:
    if sys.platform != "win32":
        raise ProcessMemoryError("WeChat memory acquisition requires Windows")
    snapshot = _kernel32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if snapshot in (0, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    pids: list[int] = []
    try:
        entry = _ProcessEntry32W()
        entry.dwSize = ctypes.sizeof(entry)
        ok = _kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
        while ok:
            if entry.szExeFile.casefold() == image_name.casefold():
                pids.append(int(entry.th32ProcessID))
            ok = _kernel32.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        _kernel32.CloseHandle(snapshot)
    return pids


def read_process_memory(handle: int, address: int, size: int) -> bytes | None:
    if size <= 0:
        return b""
    buffer = ctypes.create_string_buffer(size)
    received = ctypes.c_size_t(0)
    ok = _kernel32.ReadProcessMemory(
        handle, ctypes.c_uint64(address), buffer, size, ctypes.byref(received)
    )
    if not ok:
        return None
    return buffer.raw[:received.value]


@contextmanager
def open_process(pid: int) -> Iterator[int]:
    handle = _kernel32.OpenProcess(PROCESS_VM_READ | PROCESS_QUERY_INFORMATION, False, pid)
    if not handle:
        raise ProcessMemoryError(f"OpenProcess({pid}) failed: WinError {ctypes.get_last_error()}")
    try:
        yield handle
    finally:
        _kernel32.CloseHandle(handle)


def memory_regions(handle: int, max_region_bytes: int = 500 * 1024 * 1024, *,
                   writable_only: bool = False) -> list[tuple[int, int]]:
    regions: list[tuple[int, int]] = []
    address = 0
    info = _MemoryBasicInformation()
    while address < 0x7FFF_FFFF_FFFF:
        if not _kernel32.VirtualQueryEx(handle, address, ctypes.byref(info), ctypes.sizeof(info)):
            break
        if (info.State == MEM_COMMIT and (info.Protect & 0xFF) in READABLE
                and not (info.Protect & PAGE_GUARD) and 0 < info.RegionSize < max_region_bytes):
            if not writable_only or (info.Protect & 0xFF) in {0x04, 0x08, 0x40, 0x80}:
                regions.append((int(info.BaseAddress), int(info.RegionSize)))
        next_address = int(info.BaseAddress + info.RegionSize)
        if next_address <= address:
            break
        address = next_address
    return regions


def iter_region_data(
    handle: int,
    regions: Iterable[tuple[int, int]],
    *,
    chunk_size: int = 4 * 1024 * 1024,
    overlap: int = 0,
) -> Iterator[tuple[int, bytes]]:
    """Yield readable chunks, optionally carrying overlap across chunk bounds."""
    for base, size in regions:
        offset = 0
        tail = b""
        while offset < size:
            amount = min(chunk_size, size - offset)
            chunk = read_process_memory(handle, base + offset, amount) or b""
            data = tail + chunk
            data_base = base + offset - len(tail)
            if data:
                yield data_base, data
            tail = data[-overlap:] if overlap and data else b""
            offset += amount


def _u64(data: bytes, offset: int) -> int:
    if offset < 0 or offset + 8 > len(data):
        return 0
    return struct.unpack_from("<Q", data, offset)[0]


def xor_repeat(data: bytes, mask: bytes) -> bytes:
    return bytes(value ^ mask[index % len(mask)] for index, value in enumerate(data))


def candidates_from_blob(blob: bytes) -> list[tuple[bytes, bytes | None]]:
    """Decode a masked Config.Cipher blob and return (key candidate, salt)."""
    if not blob or len(blob) > WCDB_BLOB_MAX:
        return []
    raw = xor_repeat(blob, WCDB_CIPHER_MASK)
    output: list[tuple[bytes, bytes | None]] = []
    seen: set[tuple[bytes, bytes | None]] = set()
    for match in WCDB_LITERAL.finditer(raw):
        run = match.group(1).decode("ascii").lower()
        starts = [0]
        if len(run) > 96:
            starts.extend(range(0, len(run) - 63, 32))
            starts.append(len(run) - 64)
        for start in dict.fromkeys(starts):
            if start + 64 > len(run):
                continue
            try:
                key = bytes.fromhex(run[start:start + 64])
            except ValueError:
                continue
            if len(set(key)) < 15:
                continue
            embedded = None
            if start + 96 <= len(run):
                try:
                    salt_bytes = bytes.fromhex(run[start + 64:start + 96])
                    if len(salt_bytes) == SALT_SIZE:
                        embedded = salt_bytes
                except ValueError:
                    pass
            item = (key, embedded)
            if item not in seen:
                seen.add(item)
                output.append(item)
    return output


@dataclass
class KeyScanStats:
    pids_seen: int = 0
    pids_read: int = 0
    regions_read: int = 0
    readable_bytes: int = 0
    cipher_name_occurrences: int = 0
    config_nodes: int = 0
    config_blobs: int = 0
    candidates: int = 0
    verified: int = 0
    legacy_candidates: int = 0
    # Never include key bytes in a diagnostics representation.
    def public(self) -> dict[str, int]:
        return {name: int(value) for name, value in self.__dict__.items()}


@dataclass
class KeyScanResult:
    keys: dict[bytes, bytes] = field(default_factory=dict)  # salt bytes -> AES enc key
    stats: KeyScanStats = field(default_factory=KeyScanStats)


def scan_database_keys(
    db_pages: dict[bytes, bytes] | Iterable[tuple[bytes, bytes]],
    *,
    progress: Callable[[str], None] | None = None,
    pids: Iterable[int] | None = None,
) -> KeyScanResult:
    """Find per-database AES keys for the supplied (salt, first page) pairs.

    db_pages maps the 16-byte salt at page 1 offset 0 to the 4096-byte first
    page.  HMAC validation is the acceptance test for every candidate.
    """
    if sys.platform != "win32":
        raise ProcessMemoryError("WeChat memory acquisition requires Windows")
    pages = dict(db_pages)
    result = KeyScanResult()
    stats = result.stats
    remaining = set(pages)
    if not remaining:
        return result
    process_ids = list(pids) if pids is not None else list_processes()
    stats.pids_seen = len(process_ids)
    if not process_ids:
        return result

    def try_key(candidate: bytes, salt_hint: bytes | None) -> int:
        matched = 0
        targets = [salt_hint] if salt_hint in remaining else list(remaining)
        for salt in targets:
            if salt not in remaining:
                continue
            if verify_enc_key(candidate, pages[salt]):
                result.keys[salt] = candidate
                remaining.discard(salt)
                stats.verified += 1
                matched += 1
                if not remaining:
                    break
        return matched

    for pid in process_ids:
        if not remaining:
            break
        try:
            context = open_process(pid)
            handle = context.__enter__()
        except ProcessMemoryError:
            continue
        stats.pids_read += 1
        try:
            regions = memory_regions(handle)
            stats.regions_read += len(regions)
            needle_addresses: set[int] = set()
            for base, data in iter_region_data(handle, regions, overlap=len(WCDB_CIPHER_NAME) - 1):
                pos = data.find(WCDB_CIPHER_NAME)
                while pos >= 0:
                    needle_addresses.add(base + pos)
                    pos = data.find(WCDB_CIPHER_NAME, pos + 1)
            stats.cipher_name_occurrences += len(needle_addresses)
            seen_candidates: set[tuple[bytes, bytes | None]] = set()
            if needle_addresses:
                pair_patterns = [
                    struct.pack("<QQ", address, len(WCDB_CIPHER_NAME))
                    for address in needle_addresses
                ]
                for base, data in iter_region_data(handle, regions, overlap=0x80):
                    stats.readable_bytes += len(data)
                    for pattern in pair_patterns:
                        pos = data.find(pattern)
                        while pos >= 0 and remaining:
                            query = base + pos
                            node = read_process_memory(handle, query - 0x10, 0x50)
                            if node and len(node) >= 0x40:
                                referenced = _u64(node, 0x10)
                                length = _u64(node, 0x18)
                                config_ptr = _u64(node, 0x28)
                                if (referenced in needle_addresses and length == len(WCDB_CIPHER_NAME)
                                        and 0x10000 <= config_ptr < MAX_USER_ADDRESS):
                                    stats.config_nodes += 1
                                    obj = read_process_memory(handle, config_ptr + 0x88, 0x28)
                                    if obj and len(obj) >= 0x18:
                                        data_ptr = _u64(obj, 0x08)
                                        data_len = _u64(obj, 0x10)
                                        if (0 < data_len <= WCDB_BLOB_MAX
                                                and 0x10000 <= data_ptr < MAX_USER_ADDRESS):
                                            blob = read_process_memory(handle, data_ptr, data_len)
                                            if blob and len(blob) == data_len:
                                                stats.config_blobs += 1
                                                for key, embedded_salt in candidates_from_blob(blob):
                                                    item = (key, embedded_salt)
                                                    if item in seen_candidates:
                                                        continue
                                                    seen_candidates.add(item)
                                                    stats.candidates += 1
                                                    try_key(key, embedded_salt)
                            pos = data.find(pattern, pos + 1)
            # Compatibility with 4.0.x builds that retained x'<raw key><salt>'.
            if remaining:
                seen_legacy: set[bytes] = set()
                for _base, data in iter_region_data(handle, regions, overlap=0x100):
                    for match in LEGACY_RAW.finditer(data):
                        run = match.group(1).lower()
                        if len(run) not in (64, 96):
                            continue
                        try:
                            key = bytes.fromhex(run[:64].decode("ascii"))
                        except ValueError:
                            continue
                        if key in seen_legacy or len(set(key)) < 15:
                            continue
                        seen_legacy.add(key)
                        stats.legacy_candidates += 1
                        hint = None
                        if len(run) == 96:
                            try:
                                hint = bytes.fromhex(run[64:96].decode("ascii"))
                            except ValueError:
                                pass
                        try_key(key, hint)
            if progress:
                progress(f"PID {pid}: 已验证 {stats.verified}/{len(pages)} 个数据库密钥")
        finally:
            context.__exit__(None, None, None)
    return result


@dataclass
class ImageKeyResult:
    key: bytes | None = None
    key_length: int = 0
    candidates: int = 0
    pids_scanned: int = 0

    def public(self) -> dict[str, int | bool]:
        return {"found": self.key is not None, "keyLength": self.key_length,
                "candidates": self.candidates, "pidsScanned": self.pids_scanned}


_IMAGE_MAGICS = (b"\xff\xd8\xff", b"\x89PNG", b"GIF8", b"RIFF", b"BM", b"wxgf")
_PRINTABLE_16 = re.compile(rb"(?<![\x20-\x7e])[\x20-\x7e]{16}(?![\x20-\x7e])")
_PRINTABLE_32 = re.compile(rb"(?<![\x20-\x7e])[\x20-\x7e]{32}(?![\x20-\x7e])")


def _plausible_image_prefix(plain: bytes) -> bool:
    if len(plain) != 16:
        return False
    if plain.startswith((b"\xff\xd8\xff", b"\x89PNG", b"GIF8", b"wxgf")):
        return True
    if plain.startswith(b"RIFF"):
        return plain[8:12] == b"WEBP"
    if plain.startswith(b"BM"):
        # A bare "BM" has only 16 bits of evidence.  BMP's reserved field and
        # pixel-data offset make a wrong AES key acceptance negligible.
        size = int.from_bytes(plain[2:6], "little")
        offset = int.from_bytes(plain[10:14], "little")
        return plain[6:10] == b"\x00\x00\x00\x00" and 14 <= offset <= max(size, 14) and size < 512 * 1024 * 1024
    return False


def scan_image_key(ciphertext16: bytes, *, pids: Iterable[int] | None = None,
                   progress: Callable[[str], None] | None = None) -> ImageKeyResult:
    """Find the V2 media AES key among printable fields in Weixin memory.

    A V2 image begins with a 16-byte AES-ECB ciphertext block whose plaintext
    carries a known image signature.  WeChat only keeps the per-account media
    key resident while it is handling images; call this after opening/viewing
    images in the logged-in WeChat.  The key is returned in memory only.
    """
    if len(ciphertext16) != 16:
        raise ValueError("ciphertext16 must contain one AES block")
    from .win_crypto import AesDecryptor

    result = ImageKeyResult()
    if sys.platform != "win32":
        return result
    process_ids = list(pids) if pids is not None else list_processes()
    seen: set[bytes] = set()
    for pid in process_ids:
        try:
            context = open_process(pid)
            handle = context.__enter__()
        except ProcessMemoryError:
            continue
        result.pids_scanned += 1
        try:
            all_regions = memory_regions(handle)
            writable = memory_regions(handle, writable_only=True)
            writable_set = set(writable)
            phases = [writable, [region for region in all_regions if region not in writable_set]]
            for regions in phases:
                for _base, data in iter_region_data(handle, regions):
                    shorts = {match.group() for match in _PRINTABLE_16.finditer(data)}
                    longs = {match.group() for match in _PRINTABLE_32.finditer(data)}
                    for raw in shorts:
                        if raw in seen:
                            continue
                        seen.add(raw)
                        result.candidates += 1
                        try:
                            decryptor = AesDecryptor(raw, mode="ECB", key_bits=128)
                            plain = decryptor.decrypt(ciphertext16)
                            decryptor.close()
                            if _plausible_image_prefix(plain):
                                result.key, result.key_length = raw, len(raw)
                                return result
                        except Exception:
                            continue
                    for raw in longs:
                        if len(raw) == 32 and all(value in b"0123456789abcdefABCDEF" for value in raw):
                            try:
                                decoded_hex = bytes.fromhex(raw.decode("ascii"))
                                if decoded_hex not in seen:
                                    seen.add(decoded_hex)
                                    result.candidates += 1
                                    decryptor = AesDecryptor(decoded_hex, mode="ECB", key_bits=128)
                                    plain = decryptor.decrypt(ciphertext16)
                                    decryptor.close()
                                    if _plausible_image_prefix(plain):
                                        result.key, result.key_length = decoded_hex, 16
                                        return result
                            except Exception:
                                pass
                        first = raw[:16]
                        if first not in seen:
                            seen.add(first)
                            result.candidates += 1
                            try:
                                decryptor = AesDecryptor(first, mode="ECB", key_bits=128)
                                plain = decryptor.decrypt(ciphertext16)
                                decryptor.close()
                                if _plausible_image_prefix(plain):
                                    result.key, result.key_length = first, len(first)
                                    return result
                            except Exception:
                                pass
                        if raw not in seen:
                            seen.add(raw)
                            result.candidates += 1
                            try:
                                decryptor = AesDecryptor(raw, mode="ECB", key_bits=256)
                                plain = decryptor.decrypt(ciphertext16)
                                decryptor.close()
                                if _plausible_image_prefix(plain):
                                    result.key, result.key_length = raw, len(raw)
                                    return result
                            except Exception:
                                pass
            if progress:
                progress(f"PID {pid}: 图片密钥仍未驻留")
        finally:
            context.__exit__(None, None, None)
    return result

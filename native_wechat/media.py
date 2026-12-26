"""WeChat .dat media decoding (V1/V2 AES-ECB + XOR, legacy single-byte XOR)."""
from __future__ import annotations

import hashlib
import struct
from collections import Counter
from pathlib import Path

from .win_crypto import AesDecryptor

V1_MAGIC = b"\x07\x08V1\x08\x07"
V2_MAGIC = b"\x07\x08V2\x08\x07"
V1_KEY = b"cfcd208495d565ef"
IMAGE_MAGICS = {
    ".jpg": (b"\xff\xd8\xff",), ".png": (b"\x89PNG\r\n\x1a\n",), ".gif": (b"GIF87a", b"GIF89a"),
    ".bmp": (b"BM",), ".tif": (b"II*\x00", b"MM\x00*"), ".webp": (b"RIFF",), ".wxgf": (b"wxgf",),
}


def _matches_format(data: bytes, ext: str) -> bool:
    if ext == ".webp":
        return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return any(data.startswith(magic) for magic in IMAGE_MAGICS.get(ext, ()))


def detect_image_extension(data: bytes) -> str:
    for ext in (".jpg", ".png", ".gif", ".bmp", ".webp", ".tif", ".wxgf"):
        if _matches_format(data, ext):
            return ext
    if len(data) >= 12 and data[4:8] == b"ftyp":
        return ".heic"
    return ".bin"


def _unpad(data: bytes) -> bytes | None:
    if not data:
        return None
    amount = data[-1]
    if amount < 1 or amount > 16 or len(data) < amount or data[-amount:] != bytes([amount]) * amount:
        return None
    return data[:-amount]


def _decrypt_aes_ecb(key: bytes, ciphertext: bytes) -> bytes | None:
    if len(key) not in (16, 24, 32) or len(ciphertext) % 16:
        return None
    try:
        decryptor = AesDecryptor(key, mode="ECB", key_bits=len(key) * 8)
        plain = decryptor.decrypt(ciphertext)
        decryptor.close()
        return _unpad(plain)
    except Exception:
        return None


def sample_v2_ciphertext(attach_dir: Path) -> bytes | None:
    """Take one block from a real V2 media file for key validation."""
    attach_dir = Path(attach_dir)
    if not attach_dir.is_dir():
        return None
    # Thumbnail files are the stream WeChat's V2 image loader warms first and
    # have the most stable header layout; fall back to other V2 media.
    ordered = sorted(attach_dir.rglob("*_t.dat"), key=lambda path: path.stat().st_mtime, reverse=True)
    ordered += [path for path in attach_dir.rglob("*.dat") if not path.name.endswith("_t.dat")]
    for path in ordered:
        try:
            with path.open("rb") as stream:
                header = stream.read(31)
        except OSError:
            continue
        if len(header) >= 31 and header[:6] == V2_MAGIC:
            return header[15:31]
    return None


def derive_xor_key(attach_dir: Path, sample_limit: int = 400) -> int | None:
    """Derive the trailing-byte XOR key from V2 images ending in JPEG EOI."""
    attach_dir = Path(attach_dir)
    counts: Counter[int] = Counter()
    seen = 0
    for path in attach_dir.rglob("*.dat"):
        if seen >= sample_limit:
            break
        try:
            with path.open("rb") as stream:
                signature = stream.read(6)
                if signature != V2_MAGIC or path.stat().st_size < 8:
                    continue
                stream.seek(-2, 2)
                tail = stream.read(2)
        except OSError:
            continue
        if len(tail) == 2:
            seen += 1
            a, b = tail[0] ^ 0xFF, tail[1] ^ 0xD9
            if a == b:
                counts[a] += 1
    return counts.most_common(1)[0][0] if counts else None


def _decrypt_legacy_xor(data: bytes) -> tuple[bytes, str] | None:
    if len(data) < 8:
        return None
    candidates = []
    for ext in (".jpg", ".png", ".gif", ".webp", ".tif", ".bmp"):
        for magic in IMAGE_MAGICS[ext]:
            key = data[0] ^ magic[0]
            if key == 0:
                continue
            probe = bytes(value ^ key for value in data[:min(len(data), 24)])
            if probe.startswith(magic):
                candidates.append((ext, key))
    for ext, key in candidates:
        if ext == ".webp":
            continue
        plain = bytes(value ^ key for value in data)
        if _matches_format(plain, ext):
            return plain, ext
    for ext, key in candidates:
        if ext != ".webp":
            continue
        plain = bytes(value ^ key for value in data)
        if _matches_format(plain, ext):
            return plain, ext
    return None


def decrypt_dat_bytes(data: bytes, *, aes_key: bytes | None = None,
                      xor_key: int | None = None) -> tuple[bytes, str] | None:
    """Decode one .dat payload; return (plaintext, extension) or None."""
    if len(data) < 15:
        return None
    signature = data[:6]
    if signature not in (V1_MAGIC, V2_MAGIC):
        return _decrypt_legacy_xor(data)
    key = V1_KEY if signature == V1_MAGIC else aes_key
    if not key:
        return None
    aes_size, xor_size = struct.unpack_from("<LL", data, 6)
    aligned = ((aes_size // 16) + 1) * 16
    if aligned <= 0 or 15 + aligned > len(data) or xor_size > len(data) - 15 - aligned:
        return None
    if xor_key is None:
        xor_key = 0x2D
    encrypted = data[15:15 + aligned]
    decrypted = _decrypt_aes_ecb(key, encrypted)
    if decrypted is None:
        return None
    offset = 15 + aligned
    raw_end = len(data) - xor_size
    if raw_end < offset:
        return None
    raw = data[offset:raw_end]
    tail = bytes(value ^ xor_key for value in data[raw_end:])
    plain = decrypted + raw + tail
    ext = detect_image_extension(plain)
    if ext == ".bin":
        return None
    return plain, ext


def decrypt_dat_file(path: Path, *, aes_key: bytes | None = None,
                     xor_key: int | None = None) -> tuple[bytes, str] | None:
    try:
        return decrypt_dat_bytes(Path(path).read_bytes(), aes_key=aes_key, xor_key=xor_key)
    except OSError:
        return None


class ImageResolver:
    """Map an image message's MD5 to local .dat variants for one conversation."""

    def __init__(self, attach_dir: Path, conversation_username: str):
        self.base = Path(attach_dir) / hashlib.md5(conversation_username.encode("utf-8")).hexdigest()
        self._index: dict[str, list[Path]] | None = None

    def _build(self) -> dict[str, list[Path]]:
        index: dict[str, list[Path]] = {}
        if self.base.is_dir():
            for path in self.base.glob("*/Img/*.dat"):
                stem = path.stem
                md5 = stem[:-2] if stem.endswith(("_t", "_h")) else stem
                index.setdefault(md5, []).append(path)
        return index

    def find(self, md5: str) -> list[Path]:
        if not md5 or len(md5) != 32:
            return []
        if self._index is None:
            self._index = self._build()
        candidates = self._index.get(md5.lower(), [])

        def priority(path: Path) -> tuple[int, str]:
            stem = path.stem
            rank = 0 if stem.endswith("_h") else 1 if stem == md5.lower() else 3 if stem.endswith("_t") else 2
            return rank, str(path)

        return sorted(candidates, key=priority)

    def decode(self, md5: str, *, aes_key: bytes | None, xor_key: int | None) -> tuple[bytes, str, Path] | None:
        for path in self.find(md5):
            decoded = decrypt_dat_file(path, aes_key=aes_key, xor_key=xor_key)
            if decoded:
                return decoded[0], decoded[1], path
        return None

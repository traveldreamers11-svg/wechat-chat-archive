"""Small Windows CNG wrappers used by the native exporter.

Keeping AES in bcrypt.dll avoids a binary crypto dependency in the packaged
assistant.  Only decryption is needed: the exporter never writes to a WeChat
database or media file.
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wt
import sys
from functools import lru_cache


class CryptoError(RuntimeError):
    pass


if sys.platform == "win32":
    _bcrypt = ctypes.WinDLL("bcrypt", use_last_error=True)
    _ULONG = ctypes.c_ulong
    _NTSTATUS = ctypes.c_long
    _bcrypt.BCryptOpenAlgorithmProvider.argtypes = [
        ctypes.POINTER(wt.HANDLE), ctypes.c_wchar_p, ctypes.c_wchar_p, _ULONG
    ]
    _bcrypt.BCryptOpenAlgorithmProvider.restype = _NTSTATUS
    _bcrypt.BCryptCloseAlgorithmProvider.argtypes = [wt.HANDLE, _ULONG]
    _bcrypt.BCryptCloseAlgorithmProvider.restype = _NTSTATUS
    _bcrypt.BCryptSetProperty.argtypes = [
        wt.HANDLE, ctypes.c_wchar_p, ctypes.c_void_p, _ULONG, _ULONG
    ]
    _bcrypt.BCryptSetProperty.restype = _NTSTATUS
    _bcrypt.BCryptGenerateSymmetricKey.argtypes = [
        wt.HANDLE, ctypes.POINTER(wt.HANDLE), ctypes.c_void_p, _ULONG,
        ctypes.c_void_p, _ULONG, _ULONG,
    ]
    _bcrypt.BCryptGenerateSymmetricKey.restype = _NTSTATUS
    _bcrypt.BCryptDestroyKey.argtypes = [wt.HANDLE]
    _bcrypt.BCryptDestroyKey.restype = _NTSTATUS
    _bcrypt.BCryptDecrypt.argtypes = [
        wt.HANDLE, ctypes.c_void_p, _ULONG, ctypes.c_void_p,
        ctypes.c_void_p, _ULONG, ctypes.c_void_p, _ULONG,
        ctypes.POINTER(_ULONG), _ULONG,
    ]
    _bcrypt.BCryptDecrypt.restype = _NTSTATUS

    def _check(status: int, operation: str) -> None:
        if status < 0:
            raise CryptoError(f"{operation} failed (NTSTATUS {status & 0xFFFFFFFF:#010x})")


class AesDecryptor:
    """Reusable AES-CBC/ECB decryption key handle (no padding)."""

    def __init__(self, key: bytes, *, mode: str = "CBC", key_bits: int | None = None):
        if sys.platform != "win32":
            raise CryptoError("Windows CNG is required for native WeChat decryption")
        expected = (key_bits or len(key) * 8)
        if len(key) != expected // 8 or expected not in (128, 192, 256):
            raise CryptoError("invalid AES key length")
        if mode not in ("CBC", "ECB"):
            raise CryptoError("unsupported AES mode")
        self.algorithm = wt.HANDLE()
        self.key = wt.HANDLE()
        _check(_bcrypt.BCryptOpenAlgorithmProvider(
            ctypes.byref(self.algorithm), "AES", None, 0), "BCryptOpenAlgorithmProvider")
        try:
            chaining = ("ChainingMode" + mode + "\0").encode("utf-16-le")
            _check(_bcrypt.BCryptSetProperty(
                self.algorithm, "ChainingMode", chaining, len(chaining), 0), "BCryptSetProperty")
            _check(_bcrypt.BCryptGenerateSymmetricKey(
                self.algorithm, ctypes.byref(self.key), None, 0, key, len(key), 0),
                "BCryptGenerateSymmetricKey")
        except Exception:
            if self.key.value:
                _bcrypt.BCryptDestroyKey(self.key)
            _bcrypt.BCryptCloseAlgorithmProvider(self.algorithm, 0)
            raise
        self.mode = mode

    def decrypt(self, data: bytes, iv: bytes | None = None) -> bytes:
        if not data or len(data) % 16:
            raise CryptoError("AES input is not block aligned")
        if self.mode == "CBC" and (iv is None or len(iv) != 16):
            raise CryptoError("AES-CBC requires a 16-byte IV")
        source = ctypes.create_string_buffer(data, len(data))
        output = ctypes.create_string_buffer(len(data))
        iv_buffer = ctypes.create_string_buffer(iv, 16) if iv is not None else None
        written = _ULONG(0)
        status = _bcrypt.BCryptDecrypt(
            self.key, source, len(data), None,
            iv_buffer, 16 if iv_buffer is not None else 0,
            output, len(output), ctypes.byref(written), 0,
        )
        _check(status, "BCryptDecrypt")
        if written.value != len(data):
            raise CryptoError("AES returned a short plaintext")
        return output.raw[:written.value]

    def close(self) -> None:
        if self.key.value:
            _bcrypt.BCryptDestroyKey(self.key)
            self.key = wt.HANDLE()
        if self.algorithm.value:
            _bcrypt.BCryptCloseAlgorithmProvider(self.algorithm, 0)
            self.algorithm = wt.HANDLE()

    def __del__(self):
        try:
            self.close()
        except Exception:
            pass


@lru_cache(maxsize=64)
def _aes_cbc_for_hex(key_hex: str) -> AesDecryptor:
    return AesDecryptor(bytes.fromhex(key_hex), mode="CBC")


def aes_cbc_decrypt_no_padding(key: bytes, iv: bytes, data: bytes) -> bytes:
    return _aes_cbc_for_hex(key.hex()).decrypt(data, iv)


@lru_cache(maxsize=16)
def _aes_ecb_for_hex(key_hex: str) -> AesDecryptor:
    return AesDecryptor(bytes.fromhex(key_hex), mode="ECB")


def aes_ecb_decrypt_no_padding(key: bytes, data: bytes) -> bytes:
    return _aes_ecb_for_hex(key.hex()).decrypt(data)


if sys.platform == "win32":
    class _DataBlob(ctypes.Structure):
        _fields_ = [("cbData", wt.DWORD), ("pbData", ctypes.POINTER(ctypes.c_ubyte))]

    _crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DataBlob), wt.LPCWSTR, ctypes.POINTER(_DataBlob),
        ctypes.c_void_p, ctypes.c_void_p, wt.DWORD, ctypes.POINTER(_DataBlob),
    ]
    _crypt32.CryptProtectData.restype = wt.BOOL
    _crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DataBlob), ctypes.c_void_p, ctypes.POINTER(_DataBlob),
        ctypes.c_void_p, ctypes.c_void_p, wt.DWORD, ctypes.POINTER(_DataBlob),
    ]
    _crypt32.CryptUnprotectData.restype = wt.BOOL
    _kernel32.LocalFree.argtypes = [ctypes.c_void_p]

    def _dpapi_call(function, data: bytes, entropy: bytes | None, description: str | None = None) -> bytes:
        source = ctypes.create_string_buffer(data, len(data))
        incoming = _DataBlob(len(data), ctypes.cast(source, ctypes.POINTER(ctypes.c_ubyte)))
        ent = None
        if entropy:
            ent_buffer = ctypes.create_string_buffer(entropy, len(entropy))
            ent = _DataBlob(len(entropy), ctypes.cast(ent_buffer, ctypes.POINTER(ctypes.c_ubyte)))
        out = _DataBlob()
        ok = function(ctypes.byref(incoming), description, ctypes.byref(ent) if ent else None,
                      None, None, 0, ctypes.byref(out)) if function is _crypt32.CryptProtectData else \
            function(ctypes.byref(incoming), None, ctypes.byref(ent) if ent else None,
                     None, None, 0, ctypes.byref(out))
        if not ok:
            raise ctypes.WinError(ctypes.get_last_error())
        try:
            return ctypes.string_at(out.pbData, out.cbData)
        finally:
            _kernel32.LocalFree(out.pbData)

    def dpapi_protect(data: bytes, entropy: bytes, description: str) -> bytes:
        return _dpapi_call(_crypt32.CryptProtectData, data, entropy, description)

    def dpapi_unprotect(data: bytes, entropy: bytes) -> bytes:
        return _dpapi_call(_crypt32.CryptUnprotectData, data, entropy)

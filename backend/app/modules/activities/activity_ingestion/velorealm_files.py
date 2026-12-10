"""Identify byte-equivalent re-exports from VeloRealm's FIT writer."""

import hashlib
import os
import struct

import fitdecode

# VeloRealm writes its own 14-byte header, a development manufacturer/product file_id,
# and a final activity definition (local message 5, or 7 when a workout is present).
_FILE_ID = bytes.fromhex("400000000005 000100 010284 020284 03048c 040486 0004ff000000")
_ACTIVITY_FIELDS = bytes.fromhex("0000220007 fd0486 000486 010284 020100 030100 040100 050486")
_UNKNOWN_TIME = 0xFFFFFFFF


def alternate_timezone_footers(path: str) -> dict[str, bytes]:
    """Hash the exact prior representations of a Realm FIT with or without a known local time.

    A known offset can only match a missing offset. With an unknown offset, reconstruct the representations
    written by JavaScript's minute-granularity getTimezoneOffset. The SHA prefix covers every other field.

    Args:
        path: A validated and decompressed FIT file.

    Returns:
        Final six bytes by full SHA-256 of each equivalent encoding, empty for other FIT writers.
    """
    with open(path, "rb") as handle:
        head = handle.read(49)
        size = os.fstat(handle.fileno()).st_size
        if (
            len(head) != 49
            or size < 96
            or head[:4] != b"\x0e\x20\x54\x08"
            or head[8:12] != b".FIT"
            or int.from_bytes(head[4:8], "little") != size - 16
            or head[14:41] != _FILE_ID
            or head[41:45] != head[45:49]
        ):
            return {}
        handle.seek(-47, os.SEEK_END)
        tail = handle.read(47)
        if (
            tail[0] not in (0x45, 0x47)
            or tail[1:27] != _ACTIVITY_FIELDS
            or tail[27] != tail[0] - 0x40
            or tail[-11:-6] != b"\x01\x00\x00\x1a\x01"
        ):
            return {}

        end = int.from_bytes(tail[28:32], "little")
        local_time, crc = struct.unpack("<IH", tail[-6:])
        if local_time != _UNKNOWN_TIME and ((local_time - end) % 60 or abs(local_time - end) > 14 * 3600):
            return {}
        prefix = hashlib.sha256()
        handle.seek(0)
        remaining = size - 6
        while remaining:
            chunk = handle.read(min(remaining, 1024 * 1024))
            if not chunk:
                raise OSError("Staged FIT file changed while reading")
            prefix.update(chunk)
            remaining -= len(chunk)

    targets = range(end - 14 * 3600, end + 14 * 3600 + 1, 60) if local_time == _UNKNOWN_TIME else (_UNKNOWN_TIME,)
    footers = {}
    for target in targets:
        value = target & 0xFFFFFFFF
        # FIT CRC starts at zero and is linear: only the four substituted bytes contribute to the CRC delta.
        delta_crc = fitdecode.utils.compute_crc(struct.pack("<I", local_time ^ value))
        variant = prefix.copy()
        footer = struct.pack("<IH", value, crc ^ delta_crc)
        variant.update(footer)
        footers[variant.hexdigest()] = footer
    return footers


def original_file_bytes(path: str, footer: bytes, digest: str) -> bytes:
    """Recreate the initially imported file, verifying its full stored digest before retention.

    Args:
        path: The staged timezone variant of the original FIT.
        footer: Original local timestamp and CRC that matched the database digest.
        digest: SHA-256 of the file whose retained copy is missing.

    Returns:
        The exact original bytes.
    """
    with open(path, "rb") as handle:
        prefix_size = os.fstat(handle.fileno()).st_size - len(footer)
        original = handle.read(prefix_size) + footer
    if hashlib.sha256(original).hexdigest() != digest:
        raise OSError("The staged FIT no longer matches the original recording")
    return original

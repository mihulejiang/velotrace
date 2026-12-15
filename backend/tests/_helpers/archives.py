"""Small ZIP samples shared by staging, import and bounded-reader tests."""

import io
import struct
import zipfile


def understated_zip(name: str) -> bytes:
    """Return an entry whose headers agree on a size smaller than the actual data."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as writer:
        writer.writestr(name, b"x" * (3 * 64 * 1024))
    data = bytearray(buf.getvalue())
    # Uncompressed size in the local header and central directory.
    struct.pack_into("<I", data, 22, 64)
    struct.pack_into("<I", data, data.index(b"PK\x01\x02") + 24, 64)
    return bytes(data)

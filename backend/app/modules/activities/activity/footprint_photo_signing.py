"""Signed, ``<img>``-compatible URLs for footprint photos and thumbnails.

Same model as activity media: the blob is reachable only through the token-gated
route in :mod:`footprint_photo_public_router`, and only the owner is handed a
token (the list endpoint is owner-scoped). The token binds the photo id; the photo
and its thumbnail share it.
"""

import uuid

import core.signing as core_signing
import modules.activities.activity.footprint_photo_constants as footprint_photo_constants

_SIGNER = core_signing.CapabilitySigner(salt="footprint-photo")


def sign_photo_token(photo_id: uuid.UUID) -> str:
    """Return a signed token binding a URL to ``photo_id``."""
    return _SIGNER.sign(str(photo_id))


def verify_photo_token(photo_id: uuid.UUID, token: str) -> bool:
    """Return whether ``token`` is a valid, unexpired signature for ``photo_id``."""
    return _SIGNER.verify(str(photo_id), token)


def photo_url(key: str, photo_id: uuid.UUID, *, thumb: bool) -> str:
    """Resolve a stored key to a servable URL for the photo or its thumbnail."""
    return core_signing.blob_url(
        footprint_photo_constants.PHOTO_STORAGE_AREA,
        key,
        local_path=f"/activities/heatmap/photos/{photo_id}/{'thumb' if thumb else 'file'}",
        token=sign_photo_token(photo_id),
    )

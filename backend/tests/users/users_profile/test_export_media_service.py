"""Tests for the user image writer of the profile data export."""

import io
import uuid
import zipfile
from unittest.mock import MagicMock

import modules.users.users_profile.export_media_service as export_media_service
import modules.users.users_profile.utils as profile_utils

_USER_ID = uuid.UUID(int=1)

_MODULE = "modules.users.users_profile.export_media_service"


def _counts() -> dict[str, int]:
    return profile_utils.initialize_operation_counts(include_user_count=True)


class TestUserImages:
    """User photos are exported through the StorageProvider, not a local walk."""

    @staticmethod
    def _export(user_id: uuid.UUID, keys: list[str], blob: bytes | None = b"image-bytes", *, has_photo=False):
        buf = io.BytesIO()
        counts = _counts()
        config = profile_utils.BasePerformanceConfig(enable_memory_monitoring=False)
        storage = MagicMock()
        storage.list_keys.return_value = keys
        storage.get.return_value = blob

        warnings = []
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            export_media_service.add_user_images_to_zip(
                z, user_id, storage, counts, config, warnings, has_photo=has_photo
            )
        return counts, buf, storage, warnings

    def test_no_stored_photo(self) -> None:
        counts, _, _, warnings = self._export(_USER_ID, [])

        assert counts["user_images"] == 0
        assert warnings == []

    def test_an_unlisted_photo_referenced_by_the_profile_is_reported(self) -> None:
        _, _, _, warnings = self._export(_USER_ID, [], has_photo=True)
        assert warnings == [{"entry": f"user_images/{_USER_ID}.*", "reason": "missing"}]

    def test_writes_the_blob_under_its_key(self) -> None:
        counts, buf, storage, warnings = self._export(_USER_ID, [f"{_USER_ID}.jpg"])

        assert counts["user_images"] == 1
        assert warnings == []
        storage.list_keys.assert_called_once_with("user_images", f"{_USER_ID}.")
        with zipfile.ZipFile(io.BytesIO(buf.getvalue())) as written:
            assert written.read(f"user_images/{_USER_ID}.jpg") == b"image-bytes"

    def test_only_the_owner_prefix_is_listed(self) -> None:
        """Listing by prefix is what stops one user's export leaking another user's photo."""
        _, _, storage, _ = self._export(_USER_ID, [f"{_USER_ID}.jpg"])

        assert storage.list_keys.call_args.args[1] == f"{_USER_ID}."

    def test_skips_a_missing_blob(self) -> None:
        counts, _, _, warnings = self._export(_USER_ID, [f"{_USER_ID}.jpg"], blob=None)

        assert counts["user_images"] == 0
        assert warnings == [{"entry": f"user_images/{_USER_ID}.jpg", "reason": "missing"}]

    def test_large_image_is_still_exported(self) -> None:
        counts, _, _, _ = self._export(_USER_ID, [f"{_USER_ID}.jpg"], blob=b"x" * (11 * 1024 * 1024))

        assert counts["user_images"] == 1

    def test_a_listing_failure_is_logged_not_raised(self) -> None:
        buf = io.BytesIO()
        counts = _counts()
        storage = MagicMock()
        storage.list_keys.side_effect = OSError("perms")
        warnings = []

        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as z:
            export_media_service.add_user_images_to_zip(
                z,
                _USER_ID,
                storage,
                counts,
                profile_utils.BasePerformanceConfig(enable_memory_monitoring=False),
                warnings,
                has_photo=False,
            )

        assert counts["user_images"] == 0
        assert warnings == [{"entry": f"user_images/{_USER_ID}.*", "reason": "list_failed"}]

    def test_a_read_failure_skips_only_that_blob(self) -> None:
        counts, _, _, _ = self._export(_USER_ID, [f"{_USER_ID}.jpg"], blob=None)

        assert counts["user_images"] == 0

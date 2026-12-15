"""Reading a bulk-import archive member by member: listing, capped copy, text uploads."""

import gzip
import io
import zipfile
import zlib
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi import UploadFile

import core.exceptions as core_exceptions
import core.file_uploads as file_uploads
from tests._helpers.archives import understated_zip


def _zip(tmp_path: Path, members: dict[str, bytes], *, symlink: str | None = None) -> Path:
    path = tmp_path / "a.zip"
    with zipfile.ZipFile(path, "w") as archive:
        for name, data in members.items():
            archive.writestr(name, data)
        if symlink:
            info = zipfile.ZipInfo(symlink)
            info.external_attr = (0o120777 << 16) | 0x10
            archive.writestr(info, "target")
    return path


class TestListZipMembers:
    def test_lists_regular_files_with_their_sizes_and_skips_directories(self, tmp_path):
        archive = _zip(tmp_path, {"a.fit": b"123", "dir/": b"", "dir/b.gpx": b"45"})

        members = file_uploads.list_zip_members(archive)

        assert [(m.name, m.size) for m in members] == [("a.fit", 3), ("dir/b.gpx", 2)]

    def test_a_backslash_name_is_matched_normalised_and_opened_by_its_stored_name(self, tmp_path):
        archive = _zip(tmp_path, {"a\\b.fit": b"data"})

        (member,) = file_uploads.list_zip_members(archive)
        destination = tmp_path / "out.bin"
        with zipfile.ZipFile(archive) as zf:
            written = file_uploads.copy_zip_member(zf, member.stored_name, destination)

        assert (member.name, member.stored_name) == ("a/b.fit", "a\\b.fit")
        assert (written, destination.read_bytes()) == (4, b"data")

    @pytest.mark.parametrize("name", ["../evil.fit", "/abs.fit", "a/../../b.fit", "C:/win.fit"])
    def test_an_entry_that_could_escape_is_refused(self, tmp_path, name):
        archive = _zip(tmp_path, {name: b"x"})

        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.list_zip_members(archive)

    def test_a_symlink_entry_is_refused(self, tmp_path):
        archive = _zip(tmp_path, {"a.fit": b"x"}, symlink="link.fit")

        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.list_zip_members(archive)

    def test_too_many_entries_are_refused_before_any_is_read(self, tmp_path):
        archive = _zip(tmp_path, {f"{n}.fit": b"x" for n in range(5)})

        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.list_zip_members(archive, max_entries=4)

    def test_an_entry_beyond_the_size_cap_is_refused(self, tmp_path, monkeypatch):
        monkeypatch.setattr(file_uploads, "_MAX_EXTRACTED_ENTRY_BYTES", 2)
        archive = _zip(tmp_path, {"a.fit": b"123"})

        with pytest.raises(core_exceptions.PayloadTooLargeError):
            file_uploads.list_zip_members(archive)

    def test_a_total_beyond_the_cap_is_refused(self, tmp_path, monkeypatch):
        monkeypatch.setattr(file_uploads, "MAX_ARCHIVE_UNCOMPRESSED_BYTES", 4)
        archive = _zip(tmp_path, {"a.fit": b"123", "b.fit": b"456"})

        with pytest.raises(core_exceptions.PayloadTooLargeError):
            file_uploads.list_zip_members(archive)

    def test_something_that_is_not_a_zip_is_refused(self, tmp_path):
        path = tmp_path / "x.zip"
        path.write_bytes(b"not a zip")

        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.list_zip_members(path)


class TestZipValidation:
    def test_direct_zip_validation_verifies_decompression(self):
        assert file_uploads._build_security_config().limits.verify_zip_decompression is True
        assert file_uploads.file_validator.config.limits.verify_zip_decompression is True
        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.validate_bytes_sync(
                understated_zip("a.fit"), kind=file_uploads.UploadKind.ZIP, filename="a.zip"
            )

    @pytest.fixture(params=[file_uploads.UploadKind.STAGED_ZIP, file_uploads.UploadKind.PROFILE_ARCHIVE])
    def staged_kind(self, request):
        return request.param

    @pytest.mark.parametrize("streamed", [False, True])
    def test_staging_checks_headers_without_decompressing_entries(self, tmp_path, staged_kind, streamed):
        class Stream(io.BytesIO):
            def seek(self, *args):
                raise io.UnsupportedOperation

        # A non-seekable writer emits data descriptors after the compressed bytes.
        buf = Stream() if streamed else io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as writer:
            writer.writestr("nested/ride.fit.gz", gzip.compress(b"fit"))
        upload = UploadFile(filename="export.zip", file=io.BytesIO(buf.getvalue()))
        with (
            patch.object(zipfile.ZipFile, "open", side_effect=AssertionError) as member,
            patch.object(zlib, "decompressobj", side_effect=AssertionError) as decompress,
        ):
            path = file_uploads.save_validated_upload_sync(
                upload, kind=staged_kind, upload_dir=str(tmp_path), filename="archive.zip"
            )
        member.assert_not_called()
        decompress.assert_not_called()
        assert Path(path).read_bytes() == buf.getvalue()
        assert file_uploads.max_bytes_for(staged_kind) == file_uploads.max_bytes_for(file_uploads.UploadKind.ZIP)
        file_uploads.verify_zip_archive_sync(
            path, profile_archive=staged_kind is file_uploads.UploadKind.PROFILE_ARCHIVE
        )

    def test_staging_refuses_wrong_upload_extension_and_signature(self, staged_kind, tmp_path):
        path = _zip(tmp_path, {"ride.fit": b"data"})
        with pytest.raises(core_exceptions.UnsupportedMediaTypeError):
            file_uploads.validate_local_file_sync(path, kind=staged_kind, filename="export.png")
        with pytest.raises(core_exceptions.UnsupportedMediaTypeError):
            file_uploads.validate_bytes_sync(b"not a zip", kind=staged_kind, filename="export.zip")

    def test_only_profile_archives_allow_more_than_two_thousand_entries_of_one_type(self, tmp_path):
        path = _zip(tmp_path, {f"{i}.fit": b"x" for i in range(2001)})
        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.validate_local_file_sync(path, kind=file_uploads.UploadKind.STAGED_ZIP)
        file_uploads.validate_local_file_sync(path, kind=file_uploads.UploadKind.PROFILE_ARCHIVE)
        file_uploads.verify_zip_archive_sync(path, profile_archive=True)

    @pytest.mark.parametrize("name", ["../bad.fit", "file.exe"])
    def test_staging_refuses_unsafe_member_names(self, staged_kind, tmp_path, name):
        path = _zip(tmp_path, {name: b"data"})
        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.validate_local_file_sync(path, kind=staged_kind)

    def test_staging_refuses_excessive_declared_compression(self, staged_kind):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as writer:
            writer.writestr("ride.fit", b"x" * 8192)
        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.validate_bytes_sync(buf.getvalue(), kind=staged_kind, filename="archive.zip")

    def test_worker_refuses_understated_member_sizes(self, staged_kind, tmp_path):
        path = tmp_path / "archive.zip"
        path.write_bytes(understated_zip("ride.fit"))
        file_uploads.validate_local_file_sync(path, kind=staged_kind)
        with pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.verify_zip_archive_sync(
                path, profile_archive=staged_kind is file_uploads.UploadKind.PROFILE_ARCHIVE
            )


class TestReadZipMemberBytes:
    def test_reads_up_to_the_exact_limit(self, tmp_path):
        data = b"x" * (64 * 1024 + 1)
        path = _zip(tmp_path, {"photo.jpg": data, "empty": b""})
        with zipfile.ZipFile(path) as archive:
            assert file_uploads.read_zip_member_bytes(archive, "photo.jpg", max_bytes=len(data)) == data
            assert file_uploads.read_zip_member_bytes(archive, "empty", max_bytes=0) == b""

    def test_rejects_directories_and_declared_oversize_before_opening(self, tmp_path):
        path = _zip(tmp_path, {"dir/": b"", "dir/data": b"abc"})
        with zipfile.ZipFile(path) as archive, patch.object(archive, "open") as open_member:
            with pytest.raises(core_exceptions.InvalidInputError, match="Archive entry is a directory"):
                file_uploads.read_zip_member_bytes(archive, "dir/")
            with pytest.raises(core_exceptions.PayloadTooLargeError, match="Archive entry exceeds the allowed size"):
                file_uploads.read_zip_member_bytes(archive, "dir/data", max_bytes=2)
            open_member.assert_not_called()

    def test_underreported_size_stops_on_first_chunk_over_the_limit(self, monkeypatch):
        chunk_size = 64 * 1024
        data = understated_zip("activities.csv")
        reads = []
        original_read = zipfile.ZipExtFile.read

        def track_read(src, size=-1):
            reads.append(size)
            return original_read(src, size)

        monkeypatch.setattr(zipfile.ZipExtFile, "read", track_read)
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            with pytest.raises(core_exceptions.PayloadTooLargeError, match="Archive entry exceeds the allowed size"):
                file_uploads.read_zip_member_bytes(archive, "activities.csv", max_bytes=chunk_size)
            assert archive.getinfo("activities.csv").file_size == 64
        assert reads == [chunk_size, chunk_size]

    def test_size_mismatch_within_the_limit_is_corruption(self, tmp_path):
        path = _zip(tmp_path, {"data": b"abc"})
        with zipfile.ZipFile(path) as archive:
            archive.getinfo("data").file_size = 2
            with pytest.raises(core_exceptions.InvalidInputError, match="Archive entry is corrupted"):
                file_uploads.read_zip_member_bytes(archive, "data", max_bytes=4)

    @pytest.mark.parametrize("error", [zipfile.BadZipFile("bad CRC"), zlib.error("deflate"), EOFError()])
    def test_corrupt_entry_is_an_input_error(self, tmp_path, error):
        path = _zip(tmp_path, {"photo.jpg": b"photo"})
        with (
            zipfile.ZipFile(path) as archive,
            patch.object(archive, "open", side_effect=error),
            pytest.raises(core_exceptions.InvalidInputError, match="Archive entry is corrupted") as exc,
        ):
            file_uploads.read_zip_member_bytes(archive, "photo.jpg")
        assert exc.value.__cause__ is error


class TestCopyZipMember:
    def test_writes_the_member_to_a_path_the_caller_chose(self, tmp_path):
        archive = _zip(tmp_path, {"deep/../name.fit": b"data"})
        destination = tmp_path / "out.bin"

        with zipfile.ZipFile(archive) as zf:
            written = file_uploads.copy_zip_member(zf, "deep/../name.fit", destination)

        assert (written, destination.read_bytes()) == (4, b"data")

    def test_a_member_that_inflates_beyond_the_cap_is_cut_and_removed(self, tmp_path):
        archive = _zip(tmp_path, {"a.fit": b"x" * 100})
        destination = tmp_path / "out.bin"

        with zipfile.ZipFile(archive) as zf, pytest.raises(core_exceptions.PayloadTooLargeError):
            file_uploads.copy_zip_member(zf, "a.fit", destination, max_bytes=10)

        assert not destination.exists()

    def test_a_missing_member_is_an_input_error(self, tmp_path):
        archive = _zip(tmp_path, {"a.fit": b"x"})

        with zipfile.ZipFile(archive) as zf, pytest.raises(core_exceptions.InvalidInputError):
            file_uploads.copy_zip_member(zf, "nope.fit", tmp_path / "out.bin")


class TestSaveTextUpload:
    def test_streams_to_a_server_named_file(self, tmp_path):
        upload = UploadFile(filename="../../etc/passwd", file=io.BytesIO(b"a,b\n1,2\n"))

        path = file_uploads.save_text_upload_sync(upload, upload_dir=str(tmp_path), filename="gear.csv", max_bytes=100)

        assert Path(path) == tmp_path / "gear.csv"
        assert Path(path).read_bytes() == b"a,b\n1,2\n"

    def test_an_upload_over_the_cap_is_refused_and_leaves_nothing(self, tmp_path):
        upload = UploadFile(filename="gear.csv", file=io.BytesIO(b"x" * 50))

        with pytest.raises(core_exceptions.PayloadTooLargeError):
            file_uploads.save_text_upload_sync(upload, upload_dir=str(tmp_path), filename="gear.csv", max_bytes=10)

        assert list(tmp_path.iterdir()) == []

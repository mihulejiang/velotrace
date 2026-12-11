"""Tests for Strava bulk-import file handling."""

from __future__ import annotations

import logging
import uuid
from unittest.mock import Mock, patch

import pytest
import sqlalchemy.exc

import core.exceptions as core_exceptions
import modules.activities.activity.contracts as activity_contracts
import modules.strava.bulk_import_service as bulk_import_utils
from core.file_uploads import UploadKind
from tests._helpers.auth import MOCK_USER_ID


def _activity(start_time: str) -> activity_contracts.ActivityCore:
    """An ActivityCore as the FIT parser produces it (start_time coerced to aware UTC)."""
    return activity_contracts.ActivityCore(
        user_id=MOCK_USER_ID,
        name="Workout",
        distance=1000,
        activity_type=1,
        start_time=start_time,
        end_time="2023-10-21T08:41:47",
    )


class TestDoesActivityStartTimeMatchTheCsv:
    """Selects which activity of a multi-activity .fit a Strava CSV row refers to."""

    def test_matching_start_times_are_recognised(self):
        # Regression: ActivityCore coerces start_time to an aware datetime at
        # construction, but this comparison parsed it as an ISO *string*. That
        # raised TypeError for every multi-activity .fit in a Strava export,
        # which the bulk entry caught and turned into "move the whole file to
        # the import-error directory" — so none of its activities imported.
        assert (
            bulk_import_utils.does_activity_start_time_match_the_data_in_strava_activities_csv(
                _activity("2023-10-21T07:41:47"),
                {"activity date": "Oct 21, 2023, 7:41:47 AM"},
            )
            is True
        )

    def test_differing_start_times_are_rejected(self):
        assert (
            bulk_import_utils.does_activity_start_time_match_the_data_in_strava_activities_csv(
                _activity("2023-10-21T07:41:47"),
                {"activity date": "Oct 21, 2023, 8:13:28 AM"},
            )
            is False
        )

    @pytest.mark.parametrize(
        ("activity_start", "csv_date", "expected"),
        [
            ("2026-12-10T12:20:14", "2026年12月10日 12:20:14", True),
            ("2026-03-08T09:13:52", "2026年3月8日 09:13:52", True),
            ("2026-03-08T14:05:09", "2026年3月8日 下午 2:05:09", True),
            ("2026-03-08T09:13:52", "2026年3月8日, 上午9:13:52", True),
            ("2026-03-08T14:05:09", "2026年3月8日\uff0c下午 2:05:09", True),
            ("2026-03-08T00:05:09", "2026年3月8日 上午12:05:09", True),
            ("2026-03-08T12:05:09", "2026年3月8日 下午12:05:09", True),
            ("2026-03-08T09:13:52", "2026-03-08T09:13:52Z", True),
            ("2026-12-10T12:20:14", "2026年12月10日 13:20:14", False),
        ],
    )
    def test_chinese_and_iso_start_times_are_recognised(self, activity_start, csv_date, expected):
        assert (
            bulk_import_utils.does_activity_start_time_match_the_data_in_strava_activities_csv(
                _activity(activity_start),
                {"activity date": csv_date},
            )
            is expected
        )


_GEAR_1 = uuid.uuid4()
_GEAR_2 = uuid.uuid4()
_GEAR_3 = uuid.uuid4()
_ACTIVITY = uuid.uuid4()


class _MockGear:
    def __init__(self, gear_id: uuid.UUID, brand: str | None, model: str | None, nickname: str):
        self.id = gear_id
        self.brand = brand
        self.model = model
        self.nickname = nickname


def test_media_is_validated_as_an_image_before_it_is_stored(monkeypatch):
    """The bytes are checked through the upload pipeline before the media module sees them."""
    validate = Mock()
    store_media = Mock()
    monkeypatch.setattr(bulk_import_utils.file_uploads, "validate_local_file_sync", validate)
    monkeypatch.setattr(bulk_import_utils.activity_media_integration, "attach_media_bytes", store_media)

    bulk_import_utils.create_activity_media_from_strava_bulk_import(_ACTIVITY, "photo.jpg", b"image-bytes", Mock())

    assert validate.call_args.kwargs == {"kind": UploadKind.IMAGE, "filename": "photo.jpg"}
    # The media module owns the key and the storage area; only bytes cross over.
    assert store_media.call_args.args[:3] == (_ACTIVITY, "photo.jpg", b"image-bytes")


def test_a_database_failure_while_storing_media_propagates(monkeypatch):
    """A broken session must reach the caller, which would otherwise keep using it for the next photo."""
    monkeypatch.setattr(bulk_import_utils.file_uploads, "validate_local_file_sync", Mock())
    monkeypatch.setattr(
        bulk_import_utils.activity_media_integration,
        "attach_media_bytes",
        Mock(side_effect=sqlalchemy.exc.OperationalError("insert", {}, Exception("db down"))),
    )

    with pytest.raises(sqlalchemy.exc.SQLAlchemyError):
        bulk_import_utils.create_activity_media_from_strava_bulk_import(_ACTIVITY, "photo.jpg", b"image-bytes", Mock())


def test_a_photo_the_media_module_rejects_is_skipped(monkeypatch, caplog):
    monkeypatch.setattr(bulk_import_utils.file_uploads, "validate_local_file_sync", Mock())
    monkeypatch.setattr(
        bulk_import_utils.activity_media_integration,
        "attach_media_bytes",
        Mock(side_effect=core_exceptions.InvalidInputError("too large")),
    )

    with caplog.at_level(logging.DEBUG, logger=bulk_import_utils.logger.name):
        bulk_import_utils.create_activity_media_from_strava_bulk_import(_ACTIVITY, "photo.jpg", b"image-bytes", Mock())

    assert [record.levelno for record in caplog.records if record.levelno >= logging.WARNING] == [logging.WARNING]


def test_invalid_media_is_rejected_before_it_is_stored(monkeypatch):
    validate = Mock(side_effect=core_exceptions.InvalidInputError("bad image"))
    store_media = Mock()
    monkeypatch.setattr(bulk_import_utils.file_uploads, "validate_local_file_sync", validate)
    monkeypatch.setattr(bulk_import_utils.activity_media_integration, "attach_media_bytes", store_media)

    bulk_import_utils.create_activity_media_from_strava_bulk_import(_ACTIVITY, "photo.jpg", b"not an image", Mock())

    store_media.assert_not_called()


class TestMediaFromTheArchive:
    def _activity(self):
        return Mock(id=_ACTIVITY)

    def test_each_listed_photo_is_read_from_the_exports_media_folder(self, monkeypatch):
        store = Mock()
        monkeypatch.setattr(bulk_import_utils, "create_activity_media_from_strava_bulk_import", store)
        read = Mock(side_effect=lambda name: {"media/a.jpg": b"A", "media/b.jpg": b"B"}.get(name))
        rows = {"ride.fit": {"Media": "media/a.jpg|media/b.jpg"}}

        bulk_import_utils.import_media_from_strava_bulk_export(rows, self._activity(), "ride.fit", read, Mock())

        assert [call.args[1:3] for call in store.call_args_list] == [("a.jpg", b"A"), ("b.jpg", b"B")]

    def test_a_photo_missing_from_the_export_is_skipped_not_fatal(self, monkeypatch):
        store = Mock()
        monkeypatch.setattr(bulk_import_utils, "create_activity_media_from_strava_bulk_import", store)
        read = Mock(side_effect=lambda name: b"B" if name == "media/b.jpg" else None)
        rows = {"ride.fit": {"Media": "media/a.jpg|media/b.jpg"}}

        bulk_import_utils.import_media_from_strava_bulk_export(rows, self._activity(), "ride.fit", read, Mock())

        assert store.call_count == 1

    def test_a_row_without_media_reads_nothing(self, monkeypatch):
        read = Mock()
        rows = {"ride.fit": {"Media": "  "}}

        bulk_import_utils.import_media_from_strava_bulk_export(rows, self._activity(), "ride.fit", read, Mock())

        read.assert_not_called()

    def test_a_path_in_the_manifest_cannot_reach_outside_the_media_folder(self, monkeypatch):
        """Only the base name is used, so a crafted entry cannot name another member."""
        read = Mock(return_value=None)
        rows = {"ride.fit": {"Media": "../activities/secret.fit"}}

        bulk_import_utils.import_media_from_strava_bulk_export(rows, self._activity(), "ride.fit", read, Mock())

        read.assert_called_once_with("media/secret.fit")

    def test_empty_pipe_segments_in_media_are_filtered_out(self, monkeypatch):
        store = Mock()
        monkeypatch.setattr(bulk_import_utils, "create_activity_media_from_strava_bulk_import", store)
        read = Mock(side_effect=lambda name: {"media/a.jpg": b"A", "media/b.jpg": b"B"}.get(name))
        rows = {"ride.fit": {"Media": "||media/a.jpg| |media/b.jpg|"}}

        bulk_import_utils.import_media_from_strava_bulk_export(rows, self._activity(), "ride.fit", read, Mock())

        assert [call.args[1:3] for call in store.call_args_list] == [("a.jpg", b"A"), ("b.jpg", b"B")]


class TestParseActivitiesManifest:
    HEADER = (
        "Activity ID,Activity Date,Activity Name,Activity Type,Activity Description,Elapsed Time,Filename,Activity "
        "Gear,Media\n"
    )

    def _write(self, tmp_path, body: str) -> str:
        path = tmp_path / "activities.csv"
        path.write_text(body)
        return str(path)

    def test_rows_are_keyed_by_the_files_base_name(self, tmp_path):
        path = self._write(
            tmp_path, self.HEADER + '1,"Oct 21, 2023, 7:41:47 AM",Ride,Ride,,10,activities/123.fit.gz,Bike,\n'
        )

        parsed = bulk_import_utils.parse_activities_manifest(path)

        assert list(parsed) == ["123.fit.gz"]
        assert parsed["123.fit.gz"]["Activity Name"] == "Ride"

    def test_a_manifest_without_the_required_headers_is_refused(self, tmp_path):
        path = self._write(tmp_path, "Activity ID,Filename\n1,activities/1.fit\n")

        assert bulk_import_utils.parse_activities_manifest(path) is None

    def test_a_truncated_row_is_skipped_with_a_warning_while_keeping_valid_rows(self, tmp_path, caplog):
        path = self._write(
            tmp_path,
            self.HEADER
            + "1,Oct 21 2023,Ride\n"
            + '2,"Oct 21, 2023, 7:41:47 AM",Good Ride,Ride,,10,activities/good.fit.gz,Bike,\n',
        )

        with caplog.at_level(logging.DEBUG, logger=bulk_import_utils.logger.name):
            parsed = bulk_import_utils.parse_activities_manifest(path)

        records = [record for record in caplog.records if record.levelno >= logging.WARNING]
        assert [record.levelno for record in records] == [logging.WARNING]
        assert parsed is not None
        assert list(parsed) == ["good.fit.gz"]

    def _parse(self, path, caplog):
        with caplog.at_level(logging.DEBUG, logger=bulk_import_utils.logger.name):
            assert bulk_import_utils.parse_activities_manifest(path) is None
        return [record for record in caplog.records if record.levelno >= logging.WARNING]

    def test_missing_headers_are_a_warning(self, tmp_path, caplog):
        path = self._write(tmp_path, "Activity ID,Filename\n1,activities/1.fit\n")

        records = self._parse(path, caplog)

        assert [record.levelno for record in records] == [logging.WARNING]

    def test_a_manifest_over_the_size_cap_is_a_warning(self, tmp_path, caplog):
        path = self._write(tmp_path, self.HEADER)
        with patch.object(
            bulk_import_utils.core_text_imports,
            "read_bounded_csv",
            side_effect=core_exceptions.PayloadTooLargeError("big"),
        ):
            records = self._parse(path, caplog)

        assert [record.levelno for record in records] == [logging.WARNING]
        assert records[0].exc_info is None

    def test_a_manifest_that_is_not_text_is_a_warning(self, tmp_path, caplog):
        path = tmp_path / "activities.csv"
        path.write_bytes(b"\xff\xfe\x00\x81 not utf-8\n")

        records = self._parse(str(path), caplog)

        assert [record.levelno for record in records] == [logging.WARNING]

    def test_a_manifest_that_cannot_be_opened_is_an_error(self, tmp_path, caplog):
        records = self._parse(str(tmp_path / "missing.csv"), caplog)

        assert logging.ERROR in [record.levelno for record in records]

    def test_an_unreadable_manifest_is_refused_not_raised(self, tmp_path):
        assert bulk_import_utils.parse_activities_manifest(str(tmp_path / "missing.csv")) is None

    def test_simplified_chinese_headers_are_normalized(self, tmp_path):
        csv_body = (
            "活动 ID,活动日期,活动名称,活动类型,活动描述,活动装备,文件名,媒体\n"
            "2001,2026年12月10日 12:20:14,午间骑行,骑行,顺风巡航,公路车一号,activities/2001.fit.gz,||media/p1.jpg\n"
        )
        path = tmp_path / "activities.csv"
        path.write_bytes(csv_body.encode("utf-8-sig"))

        parsed = bulk_import_utils.parse_activities_manifest(str(path))
        assert parsed is not None
        assert list(parsed) == ["2001.fit.gz"]
        row = parsed["2001.fit.gz"]
        assert row["Activity ID"] == "2001"
        assert row["Activity Name"] == "午间骑行"
        assert row["Activity Type"] == "骑行"
        assert row["Activity Description"] == "顺风巡航"
        assert row["Activity Gear"] == "公路车一号"
        assert row["Media"] == "||media/p1.jpg"

        metadata = bulk_import_utils.build_metadata_dict("2001.fit.gz", parsed, "2026-12-10T13:00:00Z")
        assert metadata["activity type"] == "Ride"

    def test_traditional_chinese_headers_and_missing_optional_media_column(self, tmp_path):
        csv_body = (
            "活動 ID,活動日期,活動名稱,活動類型,活動描述,活動裝備,檔案名稱\n"
            "3001,2026年5月6日 07:00:00,礫石探索,礫石騎行,河堤碎石路,碎石車,activities/3001.fit.gz\n"
        )
        path = self._write(tmp_path, csv_body)

        parsed = bulk_import_utils.parse_activities_manifest(path)
        assert parsed is not None
        assert parsed["3001.fit.gz"]["Media"] == ""
        metadata = bulk_import_utils.build_metadata_dict("3001.fit.gz", parsed, "2026-05-06T08:00:00Z")
        assert metadata["activity type"] == "GravelRide"

    @pytest.mark.parametrize(
        ("zh_type", "expected"),
        [
            ("骑行", "Ride"),
            ("騎行", "Ride"),
            ("虚拟骑行", "VirtualRide"),
            ("礫石騎行", "GravelRide"),
            ("山地骑行", "MountainBikeRide"),
            ("电动自行车骑行", "EBikeRide"),
            ("跑步", "Run"),
            ("越野跑", "TrailRun"),
            ("虚拟跑步", "VirtualRun"),
            ("健走", "Walk"),
            ("远足", "Hike"),
            ("游泳", "Swim"),
            ("划船", "Rowing"),
            ("椭圆机", "Elliptical"),
            ("跳台阶", "StairStepper"),
            ("力量训练", "WeightTraining"),
            ("瑜伽", "Yoga"),
            ("体能训练", "Workout"),
            ("高山滑雪", "AlpineSki"),
            ("Ride", "Ride"),
        ],
    )
    def test_chinese_activity_types_normalize_to_english(self, zh_type, expected):
        assert bulk_import_utils.normalize_strava_activity_type(zh_type) == expected

    def test_every_localized_and_spaced_strava_activity_type_maps_to_valid_activity_type(self):
        import modules.activities.activity.constants as activity_constants

        for zh_name, canonical_en in bulk_import_utils._STRAVA_ZH_ACTIVITY_TYPES.items():
            resolved = activity_constants.lookup_activity_type_id(canonical_en)
            assert resolved is not None, f"Unmapped Chinese Strava type: {zh_name} -> {canonical_en}"
            assert activity_constants.ActivityType.from_stored(resolved) is not None

        spaced_english_expectations = {
            "Mountain Bike Ride": activity_constants.ActivityType.MTB_RIDE,
            "Gravel Ride": activity_constants.ActivityType.GRAVEL_RIDE,
            "Virtual Ride": activity_constants.ActivityType.VIRTUAL_RIDE,
            "E-Bike Ride": activity_constants.ActivityType.EBIKE_RIDE,
            "E-Mountain Bike Ride": activity_constants.ActivityType.EBIKE_MOUNTAIN_RIDE,
            "Indoor Ride": activity_constants.ActivityType.INDOOR_RIDE,
            "Commuting Ride": activity_constants.ActivityType.COMMUTING_RIDE,
            "Trail Run": activity_constants.ActivityType.TRAIL_RUN,
            "Virtual Run": activity_constants.ActivityType.VIRTUAL_RUN,
            "Weight Training": activity_constants.ActivityType.STRENGTH_TRAINING,
            "Inline Skate": activity_constants.ActivityType.INLINE_SKATING,
            "Table Tennis": activity_constants.ActivityType.TABLE_TENNIS,
            "High Intensity Interval Training": activity_constants.ActivityType.HIIT,
            "Stand Up Paddling": activity_constants.ActivityType.STAND_UP_PADDLING,
            "Alpine Ski": activity_constants.ActivityType.ALPINE_SKI,
            "Nordic Ski": activity_constants.ActivityType.NORDIC_SKI,
            "Jump Rope": activity_constants.ActivityType.JUMP_ROPE,
            "Ice Skate": activity_constants.ActivityType.ICE_SKATE,
            "Elliptical": activity_constants.ActivityType.CARDIO_TRAINING,
            "Stair Stepper": activity_constants.ActivityType.CARDIO_TRAINING,
        }
        for label, expected_type in spaced_english_expectations.items():
            resolved = activity_constants.lookup_activity_type_id(label)
            assert resolved == expected_type.stored, f"{label} resolved to {resolved}, expected {expected_type}"


def _gear(monkeypatch, items):
    monkeypatch.setattr(bulk_import_utils.gears_integration, "get_gear_user", lambda uid, db: items)


def test_gear_dictionary_normal(monkeypatch):
    """Smoosh key is built correctly with clean values."""
    _gear(monkeypatch, [_MockGear(gear_id=_GEAR_1, brand="Nike", model="Pegasus", nickname="Fast Shoes")])

    result = bulk_import_utils.create_gear_dictionary_for_bulk_import(42, Mock())

    assert result["Fast Shoes"] == [_GEAR_1]
    assert result["Nike Pegasus Fast Shoes"] == [_GEAR_1]


def test_gear_dictionary_strips_surrounding_whitespace(monkeypatch):
    _gear(monkeypatch, [_MockGear(gear_id=_GEAR_2, brand="Nike ", model=" Pegasus ", nickname="Fast Shoes ")])

    result = bulk_import_utils.create_gear_dictionary_for_bulk_import(42, Mock())

    assert result["Nike Pegasus Fast Shoes"] == [_GEAR_2]


def test_gear_dictionary_handles_missing_brand_and_model(monkeypatch):
    _gear(monkeypatch, [_MockGear(gear_id=_GEAR_3, brand=None, model=None, nickname="Unbranded")])

    assert bulk_import_utils.create_gear_dictionary_for_bulk_import(42, Mock())["Unbranded"] == [_GEAR_3]


def test_a_user_with_no_gear_gets_an_empty_map_not_an_aborted_import(monkeypatch):
    """No gear only means no activity is linked to one; the import still runs."""
    _gear(monkeypatch, None)

    assert bulk_import_utils.create_gear_dictionary_for_bulk_import(42, Mock()) == {}

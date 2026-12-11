"""Strava gear import takes the CSV as an upload and leaves nothing behind."""

import io
import os
from unittest.mock import MagicMock, patch

import pytest
from fastapi import UploadFile

import core.exceptions as core_exceptions
import modules.gears.gear.schema as gears_schema
import modules.strava.constants as strava_constants
import modules.strava.gear_service as strava_gear_service
from tests._helpers.auth import MOCK_USER_ID


def _upload(content: bytes) -> UploadFile:
    return UploadFile(filename="whatever.csv", file=io.BytesIO(content))


BIKES = b"Bike Name,Bike Brand,Bike Model\nCommuter,Trek,Domane\n"
SHOES = b"Shoe Name,Shoe Brand,Shoe Model\nPegasus,Nike,Pegasus\n"


class TestImportBikes:
    def test_creates_the_listed_bikes_for_the_caller(self):
        db = MagicMock()
        with patch.object(strava_gear_service.gears_integration, "create_multiple_gears") as create:
            count = strava_gear_service.import_gear(_upload(BIKES), MOCK_USER_ID, gears_schema.GearType.BIKE, db)

        gears, user_id, passed_db = create.call_args.args
        assert [g.nickname for g in gears] == ["Commuter"]
        assert (user_id, passed_db, count) == (MOCK_USER_ID, db, 1)
        db.commit.assert_called_once()

    def test_the_temp_file_is_removed_whether_or_not_it_parses(self):
        seen: list[str] = []
        real = strava_gear_service.parse_gear_csv

        def spy(path, gear_type):
            seen.append(path)
            return real(path, gear_type)

        with (
            patch.object(strava_gear_service, "parse_gear_csv", side_effect=spy),
            pytest.raises(core_exceptions.InvalidInputError),
        ):
            strava_gear_service.import_gear(
                _upload(b"Name\nx\n"), MOCK_USER_ID, gears_schema.GearType.BIKE, MagicMock()
            )

        assert not os.path.exists(seen[0])

    def test_an_oversized_upload_is_refused(self):
        big = b"Bike Name,Bike Brand,Bike Model\n" + b"x," * (strava_constants.GEAR_CSV_MAX_BYTES)
        with pytest.raises(core_exceptions.PayloadTooLargeError):
            strava_gear_service.import_gear(_upload(big), MOCK_USER_ID, gears_schema.GearType.BIKE, MagicMock())

    def test_nothing_is_committed_when_the_file_lists_no_gear(self):
        db = MagicMock()
        with patch.object(strava_gear_service.gears_integration, "create_multiple_gears") as create:
            count = strava_gear_service.import_gear(
                _upload(b"Bike Name,Bike Brand,Bike Model\n"), MOCK_USER_ID, gears_schema.GearType.BIKE, db
            )

        create.assert_not_called()
        db.commit.assert_not_called()
        assert count == 0


class TestImportShoes:
    def test_creates_the_listed_shoes_for_the_caller(self):
        db = MagicMock()
        with (
            patch.object(strava_gear_service.gears_integration, "create_multiple_gears") as create,
            patch.object(strava_gear_service.gears_integration, "get_gear_user", return_value=[]),
        ):
            strava_gear_service.import_gear(_upload(SHOES), MOCK_USER_ID, gears_schema.GearType.SHOES, db)

        gears, user_id, passed_db = create.call_args.args
        assert [g.nickname for g in gears] == ["Pegasus"]
        assert (user_id, passed_db) == (MOCK_USER_ID, db)


class TestLocalizedAndIdempotentGearBytesImport:
    def test_parses_simplified_and_traditional_chinese_gear_csvs(self, tmp_path):
        zh_bikes = tmp_path / "bikes_zh.csv"
        zh_bikes.write_bytes("自行车名,自行车品牌,自行车型号\n公路车A,品牌甲,型号1\n".encode("utf-8-sig"))
        rows = strava_gear_service.parse_gear_csv(str(zh_bikes), gears_schema.GearType.BIKE)
        assert rows == [{"Bike Name": "公路车A", "Bike Brand": "品牌甲", "Bike Model": "型号1"}]

        hant_shoes = tmp_path / "shoes_hant.csv"
        hant_shoes.write_bytes("鞋名,鞋品牌,鞋型號\n競速鞋,品牌乙,型號2\n".encode("utf-8-sig"))
        shoe_rows = strava_gear_service.parse_gear_csv(str(hant_shoes), gears_schema.GearType.SHOES)
        assert shoe_rows == [{"Shoe Name": "競速鞋", "Shoe Brand": "品牌乙", "Shoe Model": "型號2"}]

    def test_import_gears_from_csv_bytes_skips_existing_and_creates_missing_only(self):
        from types import SimpleNamespace

        db = MagicMock()
        csv_bytes = (
            "自行车名,自行车品牌,自行车型号,自行车默认的运动类型\n"
            "已有公路车,BrandA,ModelA,骑行\n"
            "新砾石车,BrandB,ModelB,砾石骑行\n"
        ).encode("utf-8-sig")
        existing = [SimpleNamespace(gear_type=gears_schema.GearType.BIKE, nickname="已有公路车 ")]

        with (
            patch.object(strava_gear_service.gears_integration, "get_gear_user", return_value=existing),
            patch.object(strava_gear_service.gears_integration, "create_multiple_gears") as create,
        ):
            created = strava_gear_service.import_gears_from_csv_bytes(
                MOCK_USER_ID, gears_schema.GearType.BIKE, csv_bytes, db
            )

        assert created == 1
        gears_arg = create.call_args.args[0]
        assert [(g.nickname, g.brand, g.model) for g in gears_arg] == [("新砾石车", "BrandB", "ModelB")]
        db.commit.assert_called_once()

    def test_import_gears_from_csv_bytes_is_noop_for_empty_or_duplicate_only_csv(self):
        from types import SimpleNamespace

        db = MagicMock()
        existing = [SimpleNamespace(gear_type=gears_schema.GearType.BIKE, nickname="已有公路车")]
        with (
            patch.object(strava_gear_service.gears_integration, "get_gear_user", return_value=existing),
            patch.object(strava_gear_service.gears_integration, "create_multiple_gears") as create,
        ):
            assert (
                strava_gear_service.import_gears_from_csv_bytes(MOCK_USER_ID, gears_schema.GearType.SHOES, b"", db) == 0
            )
            assert (
                strava_gear_service.import_gears_from_csv_bytes(
                    MOCK_USER_ID,
                    gears_schema.GearType.BIKE,
                    "自行车名,自行车品牌,自行车型号\n已有公路车,BrandA,ModelA\n".encode("utf-8-sig"),
                    db,
                )
                == 0
            )

        create.assert_not_called()
        db.commit.assert_not_called()

    def test_import_gears_from_csv_bytes_unnamed_shoes_are_idempotent_across_batches(self):
        """Repeated multi-batch imports must not renumber unnamed shoes into duplicates."""
        from types import SimpleNamespace

        db = MagicMock()
        csv_bytes = ("鞋名,鞋品牌,鞋型号\n,BrandRun,Alpha 1\n,BrandRun,Beta 2\n主力跑鞋,BrandRun,Gamma 3\n").encode(
            "utf-8-sig"
        )

        stored: list[SimpleNamespace] = []

        def fake_create(gears, _uid, _db):
            for gear in gears:
                stored.append(
                    SimpleNamespace(
                        gear_type=gear.gear_type,
                        nickname=gear.nickname,
                        brand=gear.brand,
                        model=gear.model,
                    )
                )

        with (
            patch.object(
                strava_gear_service.gears_integration, "get_gear_user", side_effect=lambda _u, _d: list(stored)
            ),
            patch.object(
                strava_gear_service.gears_integration, "create_multiple_gears", side_effect=fake_create
            ) as create,
        ):
            first = strava_gear_service.import_gears_from_csv_bytes(
                MOCK_USER_ID, gears_schema.GearType.SHOES, csv_bytes, db
            )
            second = strava_gear_service.import_gears_from_csv_bytes(
                MOCK_USER_ID, gears_schema.GearType.SHOES, csv_bytes, db
            )

        assert first == 3
        assert second == 0
        assert create.call_count == 1
        assert [g.nickname for g in stored] == ["Unnamed Shoe 1", "Unnamed Shoe 2", "主力跑鞋"]

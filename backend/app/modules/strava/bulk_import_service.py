"""The Strava-export specialisation of the bulk-import source, and its archive layout.

A Strava export is a folder of activity files plus an ``activities.csv`` manifest
and a ``media`` directory. Three things follow from that, and all three are facts
about Strava rather than about bulk import:

* the manifest supplies names, descriptions and gear the exported files omit,
* it lists a multi-activity ``.fit`` once per activity inside it, so importing
  every activity from every listing multiplies them (a 5-activity file becomes
  25),
* the photos ship next to the files rather than inside them.

Activities knows nothing about Strava: this module registers a
:class:`BulkImportFormat` that says where the activity files are, where the user
drops them, and how to build the source that answers those three questions.
"""

import csv
import os
import re
import tempfile
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

from sqlalchemy.orm import Session

import core.config as core_config
import core.database as core_database
import core.exceptions as core_exceptions
import core.file_uploads as file_uploads
import core.logger as core_logger
import core.text_imports as core_text_imports
import core.timezone as core_timezone
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.schema as activity_schema
import modules.activities.activity_ingestion.integration_service as activity_ingestion_integration
import modules.activities.activity_media.integration_service as activity_media_integration
import modules.gears.gear.integration_service as gears_integration
import modules.gears.gear.schema as gears_schema
import modules.strava.constants as strava_constants
import modules.strava.gear_service as strava_gear_service

logger = core_logger.get_logger(__name__)

_ACTIVITIES_FOLDER = "activities"


#: The folder of an export holding the activity photos.
MEDIA_FOLDER = "media"

#: How English ``activities.csv`` writes an activity's start, e.g. ``Oct 21, 2023, 8:13:28 AM``.
_STRAVA_CSV_DATE_FORMAT = "%b %d, %Y, %I:%M:%S %p"
_STRAVA_CSV_DATE_FORMAT_24H = "%b %d, %Y, %H:%M:%S"

# Matches ``2026年12月10日 12:20:14``, ``2026年3月8日 上午 9:13:52``, and ``2026年3月8日, 上午9:13:52``.
_CHINESE_DATE_RE = re.compile(
    r"^(?P<year>\d{4})年(?P<month>\d{1,2})月(?P<day>\d{1,2})日"
    r"(?:\s*[,\uff0c])?\s*(?:(?P<meridiem>上午|下午)\s*)?"
    r"(?P<hour>\d{1,2}):(?P<minute>\d{2}):(?P<second>\d{2})$"
)

#: The ``activities.csv`` rows keyed by each activity's filename, each row keyed by canonical English header.
type StravaActivitiesManifest = dict[str, dict[str, str]]

#: English, Simplified Chinese, and Traditional Chinese header aliases mapped to canonical English keys.
_STRAVA_HEADER_ALIASES: dict[str, tuple[str, ...]] = {
    "Filename": ("Filename", "文件名", "檔案名稱"),
    "Activity ID": ("Activity ID", "活动 ID", "活動 ID"),
    "Activity Date": ("Activity Date", "活动日期", "活動日期"),
    "Activity Name": ("Activity Name", "活动名称", "活動名稱"),
    "Activity Type": ("Activity Type", "活动类型", "活動類型"),
    "Activity Description": ("Activity Description", "活动描述", "活動描述"),
    "Activity Gear": ("Activity Gear", "活动装备", "活動裝備"),
    "Media": ("Media", "媒体", "媒體"),
}

_HEADER_ALIAS_TO_CANONICAL: dict[str, str] = {
    alias: canonical for canonical, aliases in _STRAVA_HEADER_ALIASES.items() for alias in aliases
}

# Core headers required for a valid Strava manifest. ``Media`` is optional for older exports.
_STRAVA_ACTIVITIES_HEADERS = {
    "Filename",
    "Activity Description",
    "Activity Gear",
    "Activity ID",
    "Activity Date",
    "Activity Name",
    "Activity Type",
}

#: Localized Chinese Strava sport names normalized to standard English Strava activity type names.
_STRAVA_ZH_ACTIVITY_TYPES: dict[str, str] = {
    "骑行": "Ride",
    "騎行": "Ride",
    "虚拟骑行": "VirtualRide",
    "虛擬騎行": "VirtualRide",
    "砾石骑行": "GravelRide",
    "礫石騎行": "GravelRide",
    "山地骑行": "MountainBikeRide",
    "山地騎行": "MountainBikeRide",
    "电动自行车骑行": "EBikeRide",
    "電動自行車騎行": "EBikeRide",
    "电动山地自行车骑行": "EMountainBikeRide",
    "電動山地自行車騎行": "EMountainBikeRide",
    "室内骑行": "IndoorRide",
    "室內騎行": "IndoorRide",
    "通勤骑行": "CommutingRide",
    "通勤騎行": "CommutingRide",
    "跑步": "Run",
    "越野跑": "TrailRun",
    "越野跑步": "TrailRun",
    "虚拟跑步": "VirtualRun",
    "虛擬跑步": "VirtualRun",
    "健走": "Walk",
    "步行": "Walk",
    "远足": "Hike",
    "遠足": "Hike",
    "徒步": "Hike",
    "健行": "Hike",
    "游泳": "Swim",
    "划船": "Rowing",
    "划船机": "Rowing",
    "划船機": "Rowing",
    "椭圆机": "Elliptical",
    "橢圓機": "Elliptical",
    "跳台阶": "StairStepper",
    "跳台階": "StairStepper",
    "登阶机": "StairStepper",
    "登階機": "StairStepper",
    "举重训练": "WeightTraining",
    "舉重訓練": "WeightTraining",
    "力量训练": "WeightTraining",
    "力量訓練": "WeightTraining",
    "瑜伽": "Yoga",
    "体能训练": "Workout",
    "體能訓練": "Workout",
    "锻炼": "Workout",
    "鍛煉": "Workout",
    "高山滑雪": "AlpineSki",
    "滑雪": "AlpineSki",
    "越野滑雪": "NordicSki",
    "单板滑雪": "Snowboard",
    "單板滑雪": "Snowboard",
    "网球": "Tennis",
    "網球": "Tennis",
    "乒乓球": "TableTennis",
    "羽毛球": "Badminton",
    "足球": "Soccer",
    "滑冰": "IceSkate",
    "轮滑": "InlineSkate",
    "直排輪": "InlineSkate",
    "高强度间歇训练": "HighIntensityIntervalTraining",
    "高強度間歇訓練": "HighIntensityIntervalTraining",
    "跳绳": "JumpRope",
    "跳繩": "JumpRope",
    "风帆冲浪": "Windsurf",
    "風帆衝浪": "Windsurf",
    "冲浪": "Surfing",
    "衝浪": "Surfing",
    "立桨冲浪": "StandUpPaddling",
    "立槳衝浪": "StandUpPaddling",
    "皮划艇": "Kayaking",
    "獨木舟": "Kayaking",
    "帆船": "Sailing",
    "雪鞋健行": "Snowshoe",
}

_EXPORT_ROOT_CSV_FILES = frozenset(
    {
        strava_constants.BULK_IMPORT_ACTIVITIES_FILE,
        strava_constants.BULK_IMPORT_BIKES_FILE,
        strava_constants.BULK_IMPORT_SHOES_FILE,
    }
)


def normalize_strava_activity_type(raw_type: str | None) -> str:
    """Normalize a localized Strava activity type name to its standard English Strava name.

    Args:
        raw_type: Raw ``Activity Type`` value from ``activities.csv``.

    Returns:
        Standard English Strava activity type name, or the trimmed original string when no alias applies.
    """
    cleaned = (raw_type or "").strip()
    if not cleaned:
        return ""
    return _STRAVA_ZH_ACTIVITY_TYPES.get(cleaned, cleaned)


def parse_strava_csv_date(raw_date: str) -> datetime:
    """Parse an activity start timestamp from English, Chinese, or ISO-8601 Strava ``activities.csv``.

    Args:
        raw_date: The ``Activity Date`` / ``活动日期`` cell text.

    Returns:
        UTC-aware datetime.

    Raises:
        ValueError: When the string does not match any supported Strava date format.
    """
    cleaned = raw_date.strip()
    if not cleaned:
        raise ValueError("Empty Strava activity date")

    for fmt in (_STRAVA_CSV_DATE_FORMAT, _STRAVA_CSV_DATE_FORMAT_24H):
        try:
            return datetime.strptime(cleaned, fmt).replace(tzinfo=UTC)
        except ValueError:
            pass

    zh_match = _CHINESE_DATE_RE.match(cleaned)
    if zh_match:
        year = int(zh_match.group("year"))
        month = int(zh_match.group("month"))
        day = int(zh_match.group("day"))
        hour = int(zh_match.group("hour"))
        minute = int(zh_match.group("minute"))
        second = int(zh_match.group("second"))
        meridiem = zh_match.group("meridiem")
        if meridiem == "上午":
            if hour == 12:
                hour = 0
        elif meridiem == "下午" and 1 <= hour <= 11:
            hour += 12
        return datetime(year, month, day, hour, minute, second, tzinfo=UTC)

    iso_dt = datetime.fromisoformat(cleaned)
    return iso_dt.astimezone(UTC) if iso_dt.tzinfo is not None else iso_dt.replace(tzinfo=UTC)


def _normalize_manifest_row(row: dict[str, str]) -> dict[str, str | None]:
    """Map English or Chinese ``activities.csv`` headers in one row to canonical English keys."""
    normalized: dict[str, str | None] = {}
    for raw_key, value in row.items():
        if raw_key is None:
            continue
        stripped = raw_key.strip()
        canonical = _HEADER_ALIAS_TO_CANONICAL.get(stripped)
        if canonical is not None:
            normalized[canonical] = value
        else:
            normalized[stripped] = value
    return normalized


def parse_activities_manifest(manifest_path: str) -> StravaActivitiesManifest | None:
    """Parses an English or Chinese Strava ``activities.csv`` manifest.

    Args:
        manifest_path: Path of the manifest file.

    Returns:
        Dictionary of the manifest's rows keyed by each activity's filename, or
        ``None`` when the file cannot be parsed, lacks the required headers or has a row
        without a filename.
    """
    strava_activities_file_name = os.path.basename(manifest_path)
    try:
        strava_activities_dict: StravaActivitiesManifest = {}
        for raw_row in core_text_imports.read_bounded_csv(manifest_path):
            row = _normalize_manifest_row(raw_row)
            # Check to see if file has headers that will be used during parsing of the file.
            missing_headers = _STRAVA_ACTIVITIES_HEADERS - row.keys()
            if missing_headers:
                logger.warning(
                    "Aborting Strava bulk activities import: required headers missing",
                    extra=core_logger.context(
                        console=True, file_name=strava_activities_file_name, missing=sorted(missing_headers)
                    ),
                )
                return None
            filename_cell = row["Filename"]
            if filename_cell is None:
                # DictReader leaves fields a truncated row lacks as None; skip the damaged row
                # instead of discarding every valid activity in the archive.
                logger.warning(
                    "Strava bulk activities import: skipping a truncated row without a filename",
                    extra=core_logger.context(console=True, file_name=strava_activities_file_name),
                )
                continue
            cleaned_row: dict[str, str] = {key: (value or "") for key, value in row.items()}
            cleaned_row.setdefault("Media", "")
            _, strava_act_file_name = os.path.split(filename_cell.replace("\\", "/"))
            if not strava_act_file_name:
                continue
            strava_activities_dict[strava_act_file_name] = cleaned_row
        logger.info(
            "Strava bulk import: activities.csv parsed",
            extra=core_logger.context(console=True, row_count=len(strava_activities_dict)),
        )
        return strava_activities_dict
    except (core_exceptions.PayloadTooLargeError, csv.Error, UnicodeDecodeError) as err:
        # An oversized, malformed or non-text manifest is the user's file, not a server failure.
        logger.warning(
            "Strava activities CSV parsing aborted",
            extra=core_logger.context(console=True, file_name=strava_activities_file_name, detail=str(err)),
        )
        return None
    except core_exceptions.DomainError as err:
        # ``read_bounded_csv`` raises 424 when the file cannot be stat'd or opened.
        logger.error(
            "Strava activities CSV parsing aborted", extra=core_logger.context(console=True, detail=err.detail)
        )
        return None


def create_gear_dictionary_for_bulk_import(user_id: uuid.UUID, db: Session) -> dict[str, list[uuid.UUID]]:
    """Creates a dictionary that links gear nicknames in VeloTrace to their VeloTrace gear IDs.

    The dictionary includes both base VeloTrace gear nickname and the gear name smoosh
    ("{brand} {model} {name}") that Strava uses for its shoe gear listing in activities.csv

    Args:
        user_id: The importing user.
        db: Database session.

    Returns:
        Dictionary that uses the gear name as a key to look up the gear ID; empty
        when the user has no gear, which only means no activity is linked to one.
    """
    gear_by_name: dict[str, list[uuid.UUID]] = {}
    for item in gears_integration.get_gear_user(user_id, db) or []:
        gear_by_name[item.nickname] = [item.id]
        stripped_nickname = (item.nickname or "").strip()
        if stripped_nickname:
            gear_by_name.setdefault(stripped_nickname, [item.id])
        # Strava apparently exports shoe names as a smoosh of "{brand} {model} {name}", so adding that as a
        # second key for each gear item
        strava_name_smoosh = " ".join(
            part
            for part in [
                (item.brand or "").strip(),
                (item.model or "").strip(),
                (item.nickname or "").strip(),
            ]
            if part
        )
        gear_by_name.setdefault(strava_name_smoosh, [item.id])
    return gear_by_name


def build_metadata_dict(
    file_base_name: str,
    strava_activities: StravaActivitiesManifest | None,
    import_initiated_time: str,
    users_existing_gear_nickname_to_id: dict[str, list[uuid.UUID]] | None = None,
) -> dict[str, Any]:
    """Creates a dictionary with metadata information pulled from a Strava activities file.

    ``metadata_found_in_csv`` tells whether the ``activities.csv`` file had an entry for this activity.

    Args:
        file_base_name: The base filename being processed, also the key into ``strava_activities``.
        strava_activities: The parsed ``activities.csv`` rows keyed by filename, then by column header.
        import_initiated_time: ISO timestamp of when the bulk import was initiated.
        users_existing_gear_nickname_to_id: The user's gear ids by nickname, to resolve the gear the CSV names.

    Returns:
        The metadata found for the activity, always including its ``import_dict``.
    """
    strava_activity_metadata: dict[str, Any] = {}
    row = strava_activities.get(file_base_name) if isinstance(strava_activities, dict) else None
    if not row:
        # In a Strava import but with no data on the file: just the basic import record.
        strava_activity_metadata["metadata_found_in_csv"] = False
        strava_activity_metadata["import_dict"] = build_import_dictionary(file_base_name, import_initiated_time)
        logger.debug(
            "Bulk file import: no data in activities.csv for activity",
            extra=core_logger.context(console=True, file_name=file_base_name),
        )
        return strava_activity_metadata

    # Importing the Strava activity id into ``strava_activity_id`` would make VeloTrace think the activity is
    # linked to Strava by the active linking mechanism, so it only goes in the import record. Media is
    # attached after the activity exists.
    strava_activity_metadata["name"] = row["Activity Name"]
    strava_activity_metadata["description"] = row["Activity Description"]
    strava_activity_metadata["activity type"] = normalize_strava_activity_type(row["Activity Type"])
    # Needed for checking for duplicates within multi-file .fit file Strava bulk imports
    strava_activity_metadata["activity date"] = row["Activity Date"]

    # Gear names in VeloTrace have all +'s swapped to spaces, thus the CSV's name needs the same.
    activity_gear = (row["Activity Gear"] or "").replace("+", " ").strip()
    gear_ids = (users_existing_gear_nickname_to_id or {}).get(activity_gear) if activity_gear else None
    strava_activity_metadata["gear_id"] = gear_ids[0] if gear_ids else None
    if activity_gear and not gear_ids:
        logger.debug(
            "Bulk file import: gear named in activities.csv not found, not adding gear to activity",
            extra=core_logger.context(console=True, file_name=file_base_name, gear=activity_gear),
        )

    strava_activity_metadata["import_dict"] = build_import_dictionary(file_base_name, import_initiated_time, row)
    strava_activity_metadata["metadata_found_in_csv"] = True
    logger.debug(
        "Bulk file import: activities.csv metadata extracted",
        extra=core_logger.context(console=True, file_name=file_base_name),
    )
    return strava_activity_metadata


def build_import_dictionary(
    file_base_name: str,
    import_initiated_time: str,
    strava_row: dict[str, str] | None = None,
) -> dict[str, Any]:
    """Creates the "import_info" dictionary that is added to all activities that are imported from files.

    Functions both for Strava imports and generic bulk imports, depending on whether ``strava_row`` is given.

    Args:
        file_base_name: The base filename being processed, named in the log of an invalid Strava activity id.
        import_initiated_time: ISO timestamp of when the bulk import was initiated.
        strava_row: The file's ``activities.csv`` row in a Strava export import, or ``None`` for a generic import.

    Returns:
        The import record stored on the activity as its ``import_info``.
    """
    if strava_row is None:
        return activity_ingestion_integration.build_import_record(import_initiated_time)

    import_dict = activity_ingestion_integration.build_import_record(import_initiated_time, "Strava bulk import")
    activity_id_value = strava_row.get("Activity ID", "")
    if activity_id_value:
        try:
            import_dict["strava_activity_id"] = int(activity_id_value)
        except (TypeError, ValueError):
            logger.warning(
                "Bulk file import: ignoring invalid Strava activity id",
                extra=core_logger.context(console=True, file_name=file_base_name),
            )
    return import_dict


def does_activity_start_time_match_the_data_in_strava_activities_csv(
    activity: activity_contracts.ActivityCore,  # A parsed activity about to be added to VeloTrace
    # A dictionary containing parsed information from a Strava activities.csv file
    activity_metadata_dict: dict[str, Any],
) -> bool:
    """Strava includes each multi-activity .fit file once for each activity inside the fit file.

    Thus, run without filtering, a 5-activity fit file is imported 5 times for 25 activities imported.

    So, to find out which activity goes with which file, we check if start time of activity aligns with
    start time of the activity's strava activities.csv file data.  If it does import.

    Formatting of times in the two files:
        Activity start time - from VeloTrace activity parser: 2023-10-21T07:41:47
        Activity start time - from Strava activities.csv: Oct 21, 2023, 8:13:28 AM

    Returns: True if the start times match.  False if they do not.
    """
    # ``ActivityCore`` normalizes start_time to an aware UTC datetime at
    # construction, but accepts a string — go through the shared coercion rather
    # than assuming either. Parsing this as a string unconditionally raised
    # TypeError once the contract started coercing, which failed the whole file
    # and sent every multi-activity .fit in a Strava export to the error dir.
    velotrace_parsed_file_start_date = core_timezone.to_utc_aware(activity.start_time)
    if velotrace_parsed_file_start_date is None:
        return False
    strava_csv_start_date = parse_strava_csv_date(activity_metadata_dict["activity date"])
    return velotrace_parsed_file_start_date == strava_csv_start_date


def import_media_from_strava_bulk_export(
    strava_activities: StravaActivitiesManifest,
    created_activity: activity_schema.ActivityRead,
    file_base_name: str,
    read_member: Callable[[str], bytes | None],
    db: Session,
) -> None:
    """Import media files associated with a Strava bulk export activity.

    Reads the pipe-separated media list from the Strava ``activities.csv`` entry
    for the given file, then attaches each referenced image found in the export's
    ``media`` folder.

    Args:
        strava_activities: Strava bulk-import metadata dict keyed by filename,
            then by activities.csv column header.
        created_activity: The newly created activity object to which media will
            be attached.
        file_base_name: Base filename of the activity file, used as the lookup key
            in strava_activities.
        read_member: Reads a member of the archive being imported by name.
        db: SQLAlchemy database session.
    """
    if created_activity.id is None:
        logger.warning(
            "Bulk file import: cannot import media, created activity has no id",
            extra=core_logger.context(console=True, file_name=file_base_name),
        )
        return
    row = strava_activities.get(file_base_name)
    if not row:
        return
    media_string = (row.get("Media") or "").strip()
    if not media_string:
        logger.debug(
            "Bulk file import: no media list in activities.csv",
            extra=core_logger.context(console=True, file_name=file_base_name),
        )
        return
    for raw_media_item in media_string.split("|"):
        media_item = raw_media_item.strip()
        if not media_item:
            continue
        media_file_base_name = os.path.basename(media_item.replace("\\", "/"))
        if not media_file_base_name:
            continue
        data = read_member(f"{MEDIA_FOLDER}/{media_file_base_name}")
        if data is None:
            logger.warning(
                "Bulk file import: media file is not in the export, skipping it",
                extra=core_logger.context(console=True, file_name=media_file_base_name),
            )
            continue
        create_activity_media_from_strava_bulk_import(created_activity.id, media_file_base_name, data, db)


def create_activity_media_from_strava_bulk_import(
    activity_id: uuid.UUID,
    media_strava_filename: str,
    data: bytes,
    db: Session,
) -> None:
    """Attaches a media file from a Strava export to an activity that was just imported.

    The bytes are validated as an image through the unified upload pipeline before
    they are stored and become servable; a rejected file is logged and skipped so
    one bad photo does not fail the activity. A database or storage failure is not the
    photo's, so it propagates to the caller.

    Args:
        activity_id: The imported activity.
        media_strava_filename: The file's name in the export.
        data: The file's bytes.
        db: Database session.
    """
    try:
        with tempfile.TemporaryDirectory(prefix="strava-media-") as work_dir:
            path = os.path.join(work_dir, "media")
            with open(path, "wb") as handle:
                handle.write(data)
            try:
                file_uploads.validate_local_file_sync(
                    path, kind=file_uploads.UploadKind.IMAGE, filename=media_strava_filename
                )
            except core_exceptions.DomainError as err:
                logger.warning(
                    "Bulk file import: rejecting media file that failed image validation",
                    extra=core_logger.context(console=True, file_name=media_strava_filename, detail=err.detail),
                )
                return

        # The media module owns the storage key and area; this only supplies the
        # validated bytes, which keeps the photo reachable on object storage and
        # only through the token-gated route.
        activity_media_integration.attach_media_bytes(activity_id, media_strava_filename, data, db)
        logger.debug(
            "Bulk file import: media file imported",
            extra=core_logger.context(console=True, file_name=media_strava_filename),
        )
    except core_exceptions.DomainError as err:
        logger.warning(
            "Bulk file import: rejecting media file the media module refused",
            extra=core_logger.context(console=True, file_name=media_strava_filename, detail=err.detail),
        )


@dataclass(frozen=True)
class StravaBulkImportSource(activity_ingestion_integration.BulkImportSource):
    """A file from a Strava bulk export.

    Attributes:
        strava_activities: Parsed Strava ``activities.csv``, keyed by filename.
        gear_nickname_to_id: Gear nickname -> internal gear id, used to resolve
            the gear named in the CSV.
        read_member: Reads a member of the archive by name, to reach the photos.
    """

    strava_activities: StravaActivitiesManifest | None = None
    gear_nickname_to_id: dict[str, list[uuid.UUID]] | None = None
    read_member: activity_ingestion_integration.ArchiveMemberReader | None = None

    def metadata_for(self, file_base_name: str) -> dict[str, Any]:
        """Build the supplemental metadata from the matching ``activities.csv`` row.

        Args:
            file_base_name: The original (pre-decompression) base filename, which
                is the key into the ``activities.csv`` data.

        Returns:
            The metadata dict, empty when the import carries no start timestamp.
        """
        if not self.import_initiated_time:
            return {}
        if not self.strava_activities:
            return super().metadata_for(file_base_name)
        return build_metadata_dict(
            file_base_name,
            self.strava_activities,
            self.import_initiated_time,
            self.gear_nickname_to_id,
        )

    def should_import(
        self,
        activity: activity_contracts.ActivityCore,
        activity_metadata: dict[str, Any],
        *,
        activities_in_file: int,
    ) -> bool:
        """Whether one activity parsed from a multi-activity file should be imported.

        The ``activities.csv`` row identifies which activity inside the file this
        listing refers to, by start time; the others are duplicates of listings
        handled elsewhere in the run.

        Args:
            activity: The parsed activity under consideration.
            activity_metadata: Metadata from :meth:`metadata_for`.
            activities_in_file: How many activities the file yielded.

        Returns:
            ``True`` to import, ``False`` to skip as a duplicate listing.
        """
        if activities_in_file <= 1 or not self.strava_activities:
            return True
        if activity_metadata.get("metadata_found_in_csv") is not True:
            return True
        try:
            if does_activity_start_time_match_the_data_in_strava_activities_csv(activity, activity_metadata):
                return True
        except ValueError:
            # A date written in another language cannot be compared; importing may duplicate, skipping loses data.
            logger.warning(
                "Bulk file import: unreadable start date in activities.csv, importing the activity",
                extra=core_logger.context(console=True),
            )
            return True
        logger.debug(
            "Bulk activity import of multi-activity .fit file: skipping likely duplicate import. "
            "Start time does not align with start time for this .fit file in the Strava activities.csv file.",
            extra=core_logger.context(console=True),
        )
        return False

    def apply_metadata(
        self,
        activity: activity_contracts.ActivityCore,
        activity_metadata: dict[str, Any],
    ) -> None:
        """Apply Strava manifest metadata, including normalized activity types, to a parsed activity.

        Args:
            activity: The parsed activity to enrich, mutated in place.
            activity_metadata: Metadata from :meth:`metadata_for`.
        """
        super().apply_metadata(activity, activity_metadata)
        raw_type = activity_metadata.get("activity type")
        if not isinstance(raw_type, str) or not raw_type.strip():
            return
        mapped_id = activity_constants.lookup_activity_type_id(raw_type)
        if mapped_id is None:
            return
        # Preserve more specific FIT cycling/running subtypes when Strava only states generic Ride/Run.
        current_id = activity.activity_type.stored
        if (
            mapped_id == activity_constants.ActivityType.RIDE.stored
            and current_id in activity_constants.PRODUCT_ACTIVITY_TYPE_IDS
            and current_id != mapped_id
        ):
            return
        if (
            mapped_id == activity_constants.ActivityType.RUN.stored
            and current_id in activity_constants.RUNNING_CADENCE_TYPE_IDS
            and current_id != mapped_id
        ):
            return
        activity.activity_type = activity_constants.ActivityType.from_stored(mapped_id)

    def import_side_artifacts(
        self,
        created_activities: list[activity_schema.ActivityRead],
        file_base_name: str,
        db: Session,
    ) -> None:
        """Attach the photos the export ships alongside the activity file.

        Even a multi-activity ``.fit`` is handled correctly by attaching to the
        last created activity — a Strava export's activity directory holds one
        imported activity per file.

        Args:
            created_activities: Activities persisted from the file, in order.
            file_base_name: The file's original base name (the ``activities.csv``
                lookup key).
            db: Database session.
        """
        if not self.strava_activities or not created_activities or self.read_member is None:
            return
        import_media_from_strava_bulk_export(
            self.strava_activities,
            created_activities[-1],
            file_base_name,
            self.read_member,
            db,
        )


def _export_path_parts(member_name: str) -> tuple[str, ...] | None:
    """Split an archive path into clean segments, rejecting OS metadata and hidden entries."""
    normalized = member_name.replace("\\", "/").strip("/")
    if not normalized:
        return None
    parts = tuple(normalized.split("/"))
    if parts[0] == "__MACOSX" or any(not part or part.startswith(".") for part in parts):
        return None
    return parts


def _is_activity_member(member_name: str) -> bool:
    """Whether an archive member is an activity file of a Strava export.

    Accepts files directly inside ``activities/`` or inside a single top-level wrapper
    folder (``<export>/activities/``).

    Args:
        member_name: The member's path inside the archive.

    Returns:
        True for a supported file directly inside the export's ``activities`` folder.
    """
    parts = _export_path_parts(member_name)
    if parts is None or len(parts) not in (2, 3):
        return False
    folder, base = parts[-2], parts[-1]
    return folder == _ACTIVITIES_FOLDER and os.path.splitext(base)[1].lower() in core_config.SUPPORTED_FILE_FORMATS


def _is_export_member(member_name: str) -> bool:
    """Whether a file in the drop folder or archive belongs to a Strava export.

    Args:
        member_name: The file's path relative to the export root (or wrapped one directory deep).

    Returns:
        True for the activity/gear manifests, an activity file or a photo.
    """
    parts = _export_path_parts(member_name)
    if parts is None:
        return False
    if len(parts) in (1, 2) and parts[-1] in _EXPORT_ROOT_CSV_FILES:
        return True
    if _is_activity_member(member_name):
        return True
    return len(parts) in (2, 3) and parts[-2] == MEDIA_FOLDER


def _import_bundled_gear_csvs(
    user_id: uuid.UUID,
    read_member: activity_ingestion_integration.ArchiveMemberReader,
    db: Session,
) -> None:
    """Idempotently import ``bikes.csv`` and ``shoes.csv`` from a Strava archive when present."""
    for filename, gear_type in (
        (strava_constants.BULK_IMPORT_BIKES_FILE, gears_schema.GearType.BIKE),
        (strava_constants.BULK_IMPORT_SHOES_FILE, gears_schema.GearType.SHOES),
    ):
        gear_csv = read_member(filename)
        if not gear_csv:
            continue
        try:
            strava_gear_service.import_gears_from_csv_bytes(user_id, gear_type, gear_csv, db)
        except core_exceptions.DomainError as err:
            logger.warning(
                "Strava bulk import: skipping unreadable gear CSV in archive",
                extra=core_logger.context(console=True, user_id=user_id, file_name=filename, detail=err.detail),
            )


def _build_source(
    user_id: uuid.UUID,
    import_initiated_time: str,
    read_member: activity_ingestion_integration.ArchiveMemberReader,
) -> StravaBulkImportSource:
    """Build the source for one batch from the export's manifest and the user's gear.

    When ``bikes.csv`` or ``shoes.csv`` ships in the same export archive, missing gear
    is created idempotently before building the gear lookup table so every activity
    resolves its gear in one upload.

    Args:
        user_id: The importing user.
        import_initiated_time: ISO timestamp of when the import began.
        read_member: Reads a member of the archive by name.

    Returns:
        The source applied to every file of the batch.

    Raises:
        InvalidInputError: When the archive has no usable ``activities.csv``.
    """
    manifest = read_member(strava_constants.BULK_IMPORT_ACTIVITIES_FILE)
    if manifest is None:
        raise core_exceptions.InvalidInputError("The export has no activities.csv")
    with tempfile.TemporaryDirectory(prefix="strava-manifest-") as work_dir:
        path = os.path.join(work_dir, strava_constants.BULK_IMPORT_ACTIVITIES_FILE)
        with open(path, "wb") as handle:
            handle.write(manifest)
        strava_activities = parse_activities_manifest(path)
    if strava_activities is None:
        raise core_exceptions.InvalidInputError("The export's activities.csv could not be read")

    with core_database.SessionLocal() as db:
        _import_bundled_gear_csvs(user_id, read_member, db)
        gear = create_gear_dictionary_for_bulk_import(user_id, db)

    return StravaBulkImportSource(
        import_initiated_time=import_initiated_time,
        user_id=user_id,
        strava_activities=strava_activities,
        gear_nickname_to_id=gear,
        read_member=read_member,
    )


def drop_directory_for(user_id: uuid.UUID) -> str:
    """Return the directory one user drops their Strava export in.

    Per user, so an import never ingests another user's export and attributes it to whoever started it.

    Args:
        user_id: The owning user's id. A UUID, so the value can only ever be a single path segment.

    Returns:
        Absolute path of that user's Strava-export directory.
    """
    return f"{core_config.settings.FILES_DIR}/{strava_constants.BULK_IMPORT_DIR_NAME}/{user_id}"


def register_bulk_import_format() -> None:
    """Register the Strava export layout with activity ingestion."""
    activity_ingestion_integration.register_bulk_import_format(
        activity_ingestion_integration.BulkImportFormat(
            name=strava_constants.BULK_IMPORT_FORMAT_NAME,
            is_activity_member=_is_activity_member,
            is_export_member=_is_export_member,
            drop_directory=drop_directory_for,
            build_source=_build_source,
        )
    )

"""Pydantic schemas for geotagged footprint photos."""

import math
import re
import uuid
from datetime import UTC, datetime, timedelta, timezone

from pydantic import BaseModel, ConfigDict, Field, field_validator

_OFFSET = re.compile(r"^([+-])(\d{2}):?(\d{2})$")


class FootprintPhotoMeta(BaseModel):
    """What the client read from one photo's EXIF before uploading it.

    The upload itself carries no metadata: the client resizes the photo and the
    server strips anything left, so position and capture time travel here.

    Attributes:
        latitude: Latitude in degrees.
        longitude: Longitude in degrees.
        taken_local: Camera wall-clock time (``DateTimeOriginal``), without an offset.
        offset: The camera's UTC offset (``OffsetTimeOriginal``), e.g. ``+08:00``.
        source_hash: SHA-256 hex of the original file, for re-import dedup.
    """

    latitude: float = Field(..., ge=-90, le=90, description="Latitude in degrees")
    longitude: float = Field(..., ge=-180, le=180, description="Longitude in degrees")
    taken_local: str | None = Field(default=None, description="Camera wall-clock capture time, ISO without offset")
    offset: str | None = Field(default=None, description="Camera UTC offset, e.g. +08:00")
    source_hash: str = Field(..., pattern=r"^[0-9a-f]{64}$", description="SHA-256 of the original file")

    model_config = ConfigDict(extra="forbid")

    @field_validator("latitude", "longitude")
    @classmethod
    def _finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("must be a finite number")
        return value

    def wall_clock(self) -> datetime | None:
        """The camera wall-clock time, or ``None`` when absent or unreadable."""
        if not self.taken_local:
            return None
        try:
            parsed = datetime.fromisoformat(self.taken_local)
        except ValueError:
            return None
        return parsed.replace(tzinfo=None)

    def instant(self) -> datetime | None:
        """The UTC capture instant, when the camera recorded its offset."""
        local = self.wall_clock()
        match = _OFFSET.match(self.offset or "")
        if local is None or match is None:
            return None
        sign = 1 if match.group(1) == "+" else -1
        delta = timedelta(hours=int(match.group(2)), minutes=int(match.group(3)))
        return local.replace(tzinfo=timezone(sign * delta)).astimezone(UTC)

    def has_position(self) -> bool:
        """False for the 0/0 a stripped or redacted GPS block decodes to."""
        return not (self.latitude == 0 and self.longitude == 0)


class FootprintPhotoRead(BaseModel):
    """One photo on the heatmap layer.

    Attributes:
        id: Photo identifier.
        latitude: Latitude in degrees.
        longitude: Longitude in degrees.
        taken_at: Capture instant (UTC), when known.
        taken_local: Camera wall-clock capture time, when known.
        activity_id: The ride in progress when it was taken, if any.
        activity_name: That ride's title.
        url: Signed URL of the photo.
        thumb_url: Signed URL of the map thumbnail.
        width: Stored photo width in pixels.
        height: Stored photo height in pixels.
    """

    id: uuid.UUID = Field(..., description="Photo identifier")
    latitude: float = Field(..., description="Latitude in degrees")
    longitude: float = Field(..., description="Longitude in degrees")
    taken_at: datetime | None = Field(default=None, description="Capture instant in UTC")
    taken_local: datetime | None = Field(default=None, description="Camera wall-clock capture time")
    activity_id: uuid.UUID | None = Field(default=None, description="Activity in progress when taken")
    activity_name: str | None = Field(default=None, description="Title of that activity")
    url: str = Field(..., description="Signed photo URL")
    thumb_url: str = Field(..., description="Signed thumbnail URL")
    width: int | None = Field(default=None, description="Stored photo width in pixels")
    height: int | None = Field(default=None, description="Stored photo height in pixels")

    model_config = ConfigDict(extra="forbid")


class FootprintPhotoList(BaseModel):
    """The user's photos for the current heatmap filter.

    Attributes:
        photos: Photos, newest first.
        truncated: Whether more photos matched than were returned.
        next_offset: Offset of the next page, if any.
    """

    photos: list[FootprintPhotoRead] = Field(default_factory=list, description="Photos, newest first")
    truncated: bool = Field(default=False, description="Whether more photos matched than were returned")
    next_offset: int | None = Field(default=None, description="Offset for the next page or null at the end")

    model_config = ConfigDict(extra="forbid")


class FootprintPhotoFailure(BaseModel):
    """Why one photo of an import batch was not stored.

    Attributes:
        index: Position of the file in the request.
        reason: Machine-readable reason: ``no_location``, ``no_time``, ``outside_ride`` (not taken during a
            ride), ``invalid_image``, ``too_large`` or ``unsupported``.
    """

    index: int = Field(..., description="Position of the file in the request")
    reason: str = Field(..., description="Machine-readable failure reason")

    model_config = ConfigDict(extra="forbid")


class FootprintPhotoImportResult(BaseModel):
    """Outcome of one import batch.

    Attributes:
        imported: Photos newly stored.
        duplicates: Photos already imported before (skipped).
        failed: Photos that were rejected, with the reason.
    """

    imported: int = Field(default=0, description="Photos newly stored")
    duplicates: int = Field(default=0, description="Photos already imported before")
    failed: list[FootprintPhotoFailure] = Field(default_factory=list, description="Rejected photos")

    model_config = ConfigDict(extra="forbid")


class RideWindow(BaseModel):
    """When one ride ran.

    Attributes:
        start_time: Ride start (UTC).
        end_time: Ride end (UTC).
        start_local: Ride start on the wall clock of the ride's time zone.
        end_local: Ride end on the wall clock of the ride's time zone.
    """

    start_time: datetime = Field(..., description="Ride start instant")
    end_time: datetime = Field(..., description="Ride end instant")
    start_local: datetime = Field(..., description="Ride start, wall clock of the ride's time zone")
    end_local: datetime = Field(..., description="Ride end, wall clock of the ride's time zone")

    model_config = ConfigDict(extra="forbid")


class RideWindowList(BaseModel):
    """When the user's rides ran, newest first.

    Attributes:
        windows: Ride time windows.
    """

    windows: list[RideWindow] = Field(default_factory=list, description="Ride time windows, newest first")

    model_config = ConfigDict(extra="forbid")

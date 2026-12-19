"""CRUD operations for geotagged footprint photos."""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import Select, and_, delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

import core.exceptions as core_exceptions
import modules.activities.activity.constants as activity_constants
import modules.activities.activity.contracts as activity_contracts
import modules.activities.activity.models as activity_models
import modules.activities.activity.query as activity_query

Photo = activity_models.FootprintPhoto


@dataclass(frozen=True, slots=True)
class PhotoRow:
    """A photo with the name of the ride it was taken on, for the heatmap layer."""

    id: uuid.UUID
    latitude: float
    longitude: float
    taken_at: datetime | None
    taken_local: datetime | None
    activity_id: uuid.UUID | None
    activity_name: str | None
    photo_path: str
    thumb_path: str
    width: int | None
    height: int | None


def get_by_source_hash(user_id: uuid.UUID, source_hash: str, db: Session) -> Photo | None:
    """Return the user's photo imported from the same original file, if any."""
    return db.execute(
        select(Photo).where(Photo.user_id == user_id, Photo.source_hash == source_hash)
    ).scalar_one_or_none()


#: Two imports of one photo (an original HEIC and the JPEG a phone transcoded it to) hash differently but
#: share the capture second and spot. ~2 m in latitude; a transcode keeps the coordinates exactly.
_SAME_SPOT_DEGREES = 0.00002


def find_same_capture(
    user_id: uuid.UUID, taken_local: datetime, latitude: float, longitude: float, db: Session
) -> Photo | None:
    """Return the user's photo taken at the same second and spot, if any (a copy of the same photo)."""
    return (
        db.execute(
            select(Photo).where(
                Photo.user_id == user_id,
                Photo.taken_local == taken_local,
                func.abs(Photo.latitude - latitude) <= _SAME_SPOT_DEGREES,
                func.abs(Photo.longitude - longitude) <= _SAME_SPOT_DEGREES,
            )
        )
        .scalars()
        .first()
    )


def get_owned(photo_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> Photo | None:
    """Return a photo when it belongs to the user."""
    return db.execute(select(Photo).where(Photo.id == photo_id, Photo.user_id == user_id)).scalar_one_or_none()


def get_by_id(photo_id: uuid.UUID, db: Session) -> Photo | None:
    """Return a photo by id, whoever owns it (the blob route authorizes by signed token)."""
    return db.get(Photo, photo_id)


def create(db: Session, **fields: object) -> Photo:
    """Insert a photo row from its column values, in a savepoint.

    A conflict rolls back only this row, so the caller's transaction stays usable and a profile restore can skip
    the photo and go on.

    Raises:
        ConflictError: When the same original was imported concurrently.
    """
    photo = Photo(**fields)
    try:
        with db.begin_nested():
            db.add(photo)
    except IntegrityError as err:
        raise core_exceptions.ConflictError("Photo already imported") from err
    return photo


def referenced_keys(keys: list[str], db: Session) -> set[str]:
    """Tell which of the given storage keys a photo row names, as its photo or its thumbnail.

    Args:
        keys: Keys found in the photo area.
        db: Database session.

    Returns:
        The keys to keep.
    """
    rows = db.execute(
        select(Photo.photo_path, Photo.thumb_path).where(Photo.photo_path.in_(keys) | Photo.thumb_path.in_(keys))
    ).all()
    named = {key for row in rows for key in row}
    return named.intersection(keys)


def delete_owned(photo_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> None:
    """Delete one of the user's photo rows."""
    db.execute(delete(Photo).where(Photo.id == photo_id, Photo.user_id == user_id))


#: Photos are placed for rides only, the activities the heatmap draws.
_is_ride = activity_models.Activity.activity_type.in_(activity_constants.PRODUCT_ACTIVITY_TYPE_IDS)


@dataclass(frozen=True, slots=True)
class RideWindow:
    """When a ride ran, as an instant range and as the wall clock in its own time zone."""

    start_time: datetime
    end_time: datetime
    start_local: datetime
    end_local: datetime


def list_ride_windows(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int = 5000,
) -> list[RideWindow]:
    """List when the user's rides ran, optionally within a local-date window, newest first."""
    activity = activity_models.Activity
    stmt = select(activity.start_time, activity.end_time, activity.timezone).where(
        activity.user_id == user_id, activity.is_hidden.is_(False), _is_ride
    )
    conditions = activity_query.local_date_range_conditions(start_date, end_date, end_exclusive=False)
    if conditions:
        stmt = stmt.where(*conditions)
    rows = db.execute(stmt.order_by(activity.start_time.desc()).limit(limit)).all()
    windows = []
    for row in rows:
        zone = _activity_zone(row.timezone)
        windows.append(
            RideWindow(
                start_time=row.start_time,
                end_time=row.end_time,
                start_local=row.start_time.astimezone(zone).replace(tzinfo=None),
                end_local=row.end_time.astimezone(zone).replace(tzinfo=None),
            )
        )
    return windows


def _activity_zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name) if name else ZoneInfo("UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def find_covering_activity(
    user_id: uuid.UUID,
    taken_at: datetime | None,
    taken_local: datetime | None,
    db: Session,
) -> tuple[uuid.UUID, datetime] | None:
    """Find the user's ride that was in progress when a photo was taken.

    With a known instant the match is exact. With only the camera's wall-clock
    time, each nearby activity is compared in its own time zone, which is how the
    camera clock would have read during that ride.

    Returns:
        The activity id and the photo's capture instant (resolved through the
        activity's zone when only the wall-clock time was known), or ``None``.
    """
    activity = activity_models.Activity
    if taken_at is not None:
        row = db.execute(
            select(activity.id)
            .where(
                activity.user_id == user_id,
                activity.is_hidden.is_(False),
                _is_ride,
                activity.start_time <= taken_at,
                activity.end_time >= taken_at,
            )
            .order_by(activity.start_time.desc())
            .limit(1)
        ).first()
        return (row.id, taken_at) if row else None
    if taken_local is None:
        return None

    # A wall-clock time is at most ~14 h off UTC: only activities around it can cover it.
    approx = taken_local.replace(tzinfo=ZoneInfo("UTC"))
    window = timedelta(hours=15)
    rows = db.execute(
        select(activity.id, activity.start_time, activity.end_time, activity.timezone)
        .where(
            activity.user_id == user_id,
            activity.is_hidden.is_(False),
            _is_ride,
            activity.start_time <= approx + window,
            activity.end_time >= approx - window,
        )
        .order_by(activity.start_time.desc())
    ).all()
    for candidate in rows:
        instant = taken_local.replace(tzinfo=_activity_zone(candidate.timezone))
        if candidate.start_time <= instant <= candidate.end_time:
            return candidate.id, instant
    return None


# The photo columns and its ride's name, one type parameter per selected column (SQLAlchemy 2.1).
_PhotoRowSelect = Select[
    uuid.UUID,
    float,
    float,
    datetime | None,
    datetime | None,
    uuid.UUID | None,
    str | None,
    str,
    str,
    int | None,
    int | None,
]


def _row_select() -> _PhotoRowSelect:
    return select(
        Photo.id,
        Photo.latitude,
        Photo.longitude,
        Photo.taken_at,
        Photo.taken_local,
        Photo.activity_id,
        activity_models.Activity.name.label("activity_name"),
        Photo.photo_path,
        Photo.thumb_path,
        Photo.width,
        Photo.height,
    ).outerjoin(activity_models.Activity, Photo.activity_id == activity_models.Activity.id)


def get_row_owned(photo_id: uuid.UUID, user_id: uuid.UUID, db: Session) -> PhotoRow | None:
    """Return one of the user's photos with its ride name, or ``None``."""
    row = db.execute(_row_select().where(Photo.id == photo_id, Photo.user_id == user_id)).first()
    return PhotoRow(**row._asdict()) if row else None


def list_for_user(
    user_id: uuid.UUID,
    db: Session,
    *,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int,
    offset: int = 0,
) -> list[PhotoRow]:
    """List the user's photos, newest first, optionally within a local-date window.

    The window is matched on the camera's wall-clock date (falling back to the UTC
    instant), the same calendar day the user sees on the photo. Photos with no
    capture time at all only appear when no window is set.
    """
    when = func.coalesce(Photo.taken_local, func.timezone("UTC", Photo.taken_at))
    stmt = _row_select().where(Photo.user_id == user_id)
    conditions = []
    if start_date is not None:
        conditions.append(when >= datetime.combine(start_date, time.min))
    if end_date is not None:
        conditions.append(when < datetime.combine(end_date + timedelta(days=1), time.min))
    if conditions:
        stmt = stmt.where(and_(*conditions))
    stmt = stmt.order_by(when.desc().nullslast(), Photo.created_at.desc(), Photo.id.desc()).offset(offset).limit(limit)
    return [PhotoRow(**row._asdict()) for row in db.execute(stmt).all()]


def list_archive_records(user_id: uuid.UUID, db: Session) -> list[activity_contracts.FootprintPhotoArchiveRecord]:
    """Return every footprint photo of a user in stable creation order, for profile export.

    Args:
        user_id: Owner of the photos.
        db: Database session.

    Returns:
        The user's footprint photo records.
    """
    rows = (
        db.execute(select(Photo).where(Photo.user_id == user_id).order_by(Photo.created_at.asc(), Photo.id.asc()))
        .scalars()
        .all()
    )
    return [activity_contracts.FootprintPhotoArchiveRecord.model_validate(row) for row in rows]

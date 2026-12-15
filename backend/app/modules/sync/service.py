"""Walk everything a user's records did since a cursor: changes and deletions, in one order.

Every record type is two sources: its records by ``(updated_at, id)`` and its tombstones by ``(deleted_at, id)``.
The walk merges all sources in ``(stamp, rank, id)`` order, where the rank is the source's place in
:data:`_SOURCES`, so a page continues exactly where the previous one stopped even when many rows share a stamp.

Rows stamped in the last :data:`SETTLE` are held back. Postgres stamps a row when its transaction starts, so a
transaction still open when a page is read can later commit a row stamped before that page's end; waiting past
the longest transaction this application runs keeps such a row from being skipped.

Every record id and every tombstone id is a UUID. Ids are only compared within one rank, as the last tie-break.
"""

import json
import uuid
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Protocol

from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session

import core.cryptography as core_cryptography
import core.exceptions as core_exceptions
import core.logger as core_logger
import core.sync as core_sync
import core.types as core_types
import modules.activities.activity.integration_service as activity_integration
import modules.gears.gear.integration_service as gear_integration
import modules.gears.gear_components.integration_service as gear_components_integration
import modules.health.health_fasting.integration_service as health_fasting_integration
import modules.health.health_poop.integration_service as health_poop_integration
import modules.health.health_sleep.integration_service as health_sleep_integration
import modules.health.health_steps.integration_service as health_steps_integration
import modules.health.health_targets.integration_service as health_targets_integration
import modules.health.health_water.integration_service as health_water_integration
import modules.health.health_weight.integration_service as health_weight_integration
import modules.sync.schema as sync_schema

logger = core_logger.get_logger(__name__)

#: How long a change is held back before a page reports it; longer than any transaction this application runs.
SETTLE = timedelta(minutes=2)

_Type = sync_schema.SyncType


class _Changed(Protocol):
    """A changed record as a module returns it: its id and when it last changed."""

    @property
    def id(self) -> uuid.UUID | None: ...

    @property
    def updated_at(self) -> datetime | None: ...


#: Reads a type's changed records after a position: ``(user_id, after, until, limit, db)``.
_ChangedReader = Callable[[uuid.UUID, core_sync.Position | None, datetime, int, Session], Sequence[_Changed]]

#: Reads a type's tombstones after a position: ``(user_id, after, until, limit, db)``.
_DeletedReader = Callable[[uuid.UUID, core_sync.Position | None, datetime, int, Session], Sequence[core_sync.Deletion]]


@dataclass(frozen=True)
class _TypeSources:
    """Where one record type's changes and deletions come from.

    Attributes:
        sync_type: The record type.
        scope: The scope a caller needs to sync it.
        changed: Reads its changed records, each with ``id`` and ``updated_at``.
        deleted: Reads its tombstones as :class:`core.sync.Deletion`.
        change: The change model of the type.
    """

    sync_type: sync_schema.SyncType
    scope: str
    changed: _ChangedReader
    deleted: _DeletedReader
    change: type[BaseModel]


_TYPES: tuple[_TypeSources, ...] = (
    _TypeSources(
        _Type.ACTIVITY,
        "activities:read",
        activity_integration.list_changed_activities,
        activity_integration.list_activity_deletions,
        sync_schema.ActivityChange,
    ),
    _TypeSources(
        _Type.HEALTH_WEIGHT,
        "health:read",
        health_weight_integration.list_changed_health_weight,
        health_weight_integration.list_health_weight_deletions,
        sync_schema.HealthWeightChange,
    ),
    _TypeSources(
        _Type.HEALTH_STEPS,
        "health:read",
        health_steps_integration.list_changed_health_steps,
        health_steps_integration.list_health_steps_deletions,
        sync_schema.HealthStepsChange,
    ),
    _TypeSources(
        _Type.HEALTH_SLEEP,
        "health:read",
        health_sleep_integration.list_changed_health_sleep,
        health_sleep_integration.list_health_sleep_deletions,
        sync_schema.HealthSleepChange,
    ),
    _TypeSources(
        _Type.HEALTH_WATER,
        "health:read",
        health_water_integration.list_changed_health_water,
        health_water_integration.list_health_water_deletions,
        sync_schema.HealthWaterChange,
    ),
    _TypeSources(
        _Type.HEALTH_POOP,
        "health:read",
        health_poop_integration.list_changed_health_poop,
        health_poop_integration.list_health_poop_deletions,
        sync_schema.HealthPoopChange,
    ),
    _TypeSources(
        _Type.HEALTH_FASTING,
        "health:read",
        health_fasting_integration.list_changed_health_fasting,
        health_fasting_integration.list_health_fasting_deletions,
        sync_schema.HealthFastingChange,
    ),
    _TypeSources(
        _Type.HEALTH_TARGETS,
        "health-targets:read",
        health_targets_integration.list_changed_health_targets,
        health_targets_integration.list_health_targets_deletions,
        sync_schema.HealthTargetsChange,
    ),
    _TypeSources(
        _Type.GEAR,
        "gears:read",
        gear_integration.list_changed_gears,
        gear_integration.list_gear_deletions,
        sync_schema.GearChange,
    ),
    _TypeSources(
        _Type.GEAR_COMPONENT,
        "gears:read",
        gear_components_integration.list_changed_gear_components,
        gear_components_integration.list_gear_component_deletions,
        sync_schema.GearComponentChange,
    ),
)

#: The cursor format: the version of what a cursor encodes, so a cursor of an older shape is refused.
_CURSOR_FORMAT = 5

#: The place of a change in the walk: ``(stamp, rank, id)``.
_Order = tuple[datetime, int, uuid.UUID]


@dataclass(frozen=True)
class _Cursor:
    """Where a sync stopped, and when the server said so.

    Attributes:
        position: The ``(stamp, rank, id)`` of the last change reported, or None before the first.
        issued_at: When the cursor was issued; one older than the tombstone retention is refused.
        user_id: Owner of the records in the walk.
        types: Record types included in the walk so far.
    """

    position: _Order | None
    issued_at: datetime
    user_id: uuid.UUID
    types: frozenset[str]

    def encode(self) -> str:
        """Return the cursor as the opaque string a client sends back.

        Returns:
            The encrypted cursor.
        """
        stamp, rank, row_id = self.position if self.position is not None else (None, None, None)
        raw = {
            "f": _CURSOR_FORMAT,
            "s": stamp.isoformat() if stamp is not None else None,
            "r": rank,
            "i": str(row_id) if row_id is not None else None,
            "t": self.issued_at.isoformat(),
            "u": str(self.user_id),
            "y": sorted(self.types),
        }
        return core_cryptography.encrypt_token_fernet(json.dumps(raw))


class _RawCursor(BaseModel):
    f: int | None = None
    s: datetime | None = None
    r: int | None = None
    # Any type, so a cursor of an older format (an integer id) reaches the format check and expires.
    i: object = None
    t: datetime
    u: object = None
    y: object = None


def _check_rank(rank: int) -> None:
    # An even rank is a type's changed records, an odd one its tombstones.
    if not 0 <= rank // 2 < len(_TYPES):
        raise core_exceptions.InvalidInputError("Invalid sync cursor")


def _decode(cursor: str) -> _Cursor:
    try:
        raw = _RawCursor.model_validate_json(core_cryptography.decrypt_token_fernet(cursor) or "")
    except (ValidationError, core_exceptions.UndecryptableError) as err:
        raise core_exceptions.InvalidInputError("Invalid sync cursor") from err
    if raw.f != _CURSOR_FORMAT:
        logger.warning("Refused a sync cursor of an older format")
        raise core_exceptions.SyncExpiredError()
    if not isinstance(raw.u, str) or not isinstance(raw.y, list):
        raise core_exceptions.InvalidInputError("Invalid sync cursor")
    known_types = {source.sync_type for source in _TYPES}
    if any(not isinstance(item, str) or item not in known_types for item in raw.y):
        raise core_exceptions.InvalidInputError("Invalid sync cursor")
    try:
        user_id = uuid.UUID(raw.u)
        position = None
        if raw.s is not None and raw.r is not None and raw.i is not None:
            if not isinstance(raw.i, str):
                raise core_exceptions.InvalidInputError("Invalid sync cursor")
            _check_rank(raw.r)
            position = (raw.s, raw.r, uuid.UUID(raw.i))
    except ValueError as err:
        raise core_exceptions.InvalidInputError("Invalid sync cursor") from err
    return _Cursor(position, raw.t, user_id, frozenset(raw.y))


def _after(rank: int, position: _Order | None) -> core_sync.Position | None:
    # A source ranked before the cursor's has reported everything at the cursor's stamp, the cursor's own source
    # continues after its id, and a source ranked after it has reported nothing at that stamp yet.
    if position is None:
        return None
    stamp, cursor_rank, row_id = position
    _check_rank(rank)
    if rank < cursor_rank:
        return stamp, core_types.MAX_UUID
    if rank == cursor_rank:
        return stamp, row_id
    return stamp, core_types.NIL_UUID


@dataclass(frozen=True)
class _Entry:
    order: _Order
    change: BaseModel


def _record_entries(source: _TypeSources, rank: int, records: Sequence[_Changed]) -> list[_Entry]:
    entries = []
    for record in records:
        if record.id is None or record.updated_at is None:
            raise ValueError(f"A stored {source.sync_type} record has no id or updated_at")
        change = source.change.model_validate({"id": record.id, "changed_at": record.updated_at, "record": record})
        entries.append(_Entry((record.updated_at, rank, record.id), change))
    return entries


def _deletion_entries(source: _TypeSources, rank: int, deletions: Sequence[core_sync.Deletion]) -> list[_Entry]:
    entries = []
    for deletion in deletions:
        change = source.change.model_validate({"id": deletion.record_id, "changed_at": deletion.deleted_at})
        stamp, tombstone_id = deletion.position
        entries.append(_Entry((stamp, rank, tombstone_id), change))
    return entries


def sync(
    user_id: uuid.UUID,
    scopes: Collection[str],
    db: Session,
    *,
    cursor: str | None,
    types: Collection[sync_schema.SyncType] | None,
    num_records: int,
    now: datetime | None = None,
) -> sync_schema.SyncPage:
    """Read a slice of what changed in the user's records since a cursor.

    Args:
        user_id: The authenticated user, whose records are walked.
        scopes: The caller's scopes; a type is synced only with the scope that reads it.
        db: Database session.
        cursor: The cursor of the previous page or sync, or None to start from the beginning.
        types: The record types to sync. Omit to continue the cursor's types or start with all readable types.
        num_records: The most changes to return.
        now: The instant to use, defaulting to the database clock.

    Returns:
        The changes, the cursor to continue from and whether more are waiting.

    Raises:
        InvalidInputError: When the cursor is invalid, belongs to another user or omits a requested type.
        PermissionDeniedError: When a requested or inherited type needs a scope the caller lacks.
        SyncExpiredError: When the cursor is older than the deletions the server remembers.
    """
    previous = _decode(cursor) if cursor is not None else None
    if previous is not None and previous.user_id != user_id:
        raise core_exceptions.InvalidInputError("Invalid sync cursor")

    requested = previous.types if types is None and previous is not None else types
    if requested is not None:
        missing = sorted({source.scope for source in _TYPES if source.sync_type in requested} - set(scopes))
        if missing:
            logger.warning(
                "Refused a sync of types the caller's scopes cannot read",
                extra=core_logger.context(user_id=user_id, missing=missing),
            )
            raise core_exceptions.PermissionDeniedError(f"Syncing these types needs {', '.join(missing)}")
    effective_types = frozenset(
        source.sync_type
        for source in _TYPES
        if (requested is None or source.sync_type in requested) and source.scope in scopes
    )
    if previous is not None and not effective_types.issubset(previous.types):
        raise core_exceptions.InvalidInputError("Invalid sync cursor")

    resolved_now = core_sync.current_database_time(db) if now is None else now
    if previous is not None and previous.issued_at < resolved_now - core_sync.TOMBSTONE_RETENTION:
        logger.warning(
            "Refused a sync cursor older than the tombstone retention", extra=core_logger.context(user_id=user_id)
        )
        raise core_exceptions.SyncExpiredError()
    position = previous.position if previous is not None else None
    until = resolved_now - SETTLE
    entries: list[_Entry] = []
    for index, source in enumerate(_TYPES):
        if source.sync_type not in effective_types:
            continue
        changed_rank, deleted_rank = 2 * index, 2 * index + 1
        changed = source.changed(user_id, _after(changed_rank, position), until, num_records + 1, db)
        entries.extend(_record_entries(source, changed_rank, changed))
        deleted = source.deleted(user_id, _after(deleted_rank, position), until, num_records + 1, db)
        entries.extend(_deletion_entries(source, deleted_rank, deleted))
    entries.sort(key=lambda entry: entry.order)
    page = entries[:num_records]
    if page:
        position = page[-1].order
    return sync_schema.SyncPage.model_validate(
        {
            "changes": [entry.change for entry in page],
            "next_cursor": _Cursor(position, resolved_now, user_id, effective_types).encode(),
            "has_more": len(entries) > num_records,
        }
    )

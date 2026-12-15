"""API route that reports what changed in the caller's records, served under ``/sync``."""

from typing import Annotated

from fastapi import APIRouter, Query, Security

import core.dependencies as core_dependencies
import core.pagination as core_pagination
import modules.auth.dependencies as auth_dependencies
import modules.sync.schema as sync_schema
import modules.sync.service as sync_service

router = APIRouter()

#: Changes a sync page returns when ``num_records`` is not given.
_DEFAULT_NUM_RECORDS = 100


@router.get(
    "",
    response_model=sync_schema.SyncPage,
    # No scope of its own: each record type needs the scope that reads it, so the service checks them.
    dependencies=[Security(auth_dependencies.check_scopes, scopes=[])],
)
def read_sync(
    token_user_id: auth_dependencies.CurrentUserId,
    scopes: auth_dependencies.CurrentScopes,
    db: core_dependencies.DbSession,
    cursor: Annotated[str | None, Query()] = None,
    types: Annotated[list[sync_schema.SyncType] | None, Query()] = None,
    num_records: Annotated[int | None, Query(ge=1, le=core_pagination.MAX_NUM_RECORDS)] = None,
) -> sync_schema.SyncPage:
    """Report what changed in the caller's records since a cursor, oldest first, deletions included.

    Without a cursor the walk starts from the beginning. Send `next_cursor` as `cursor` while `has_more` is true.
    Once it is false, keep the cursor for the next sync. Changes appear about two minutes after they happen.
    A change carries the record as its owner reads it. A deletion carries `record: null`.

    Repeat `types` to select record types. Omit it to continue the cursor's selection or start with all readable types.
    Missing a scope for a selected or inherited type returns `403`. Activities require `activities:read`, health
    records `health:read`, targets `health-targets:read` and gear and components `gears:read`.
    Changing users or widening the selection returns `400`. A cursor older than 90 days or of an expired format
    returns `410` with `urn:velotrace:error:sync-expired`. Discard the local copy and start over in that case.
    """
    return sync_service.sync(
        token_user_id,
        scopes,
        db,
        cursor=cursor,
        types=types,
        num_records=num_records or _DEFAULT_NUM_RECORDS,
        require_scopes=auth_dependencies.require_scopes,
    )

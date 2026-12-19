"""ORM↔schema transformation for activity ingestion jobs.

``crud`` calls these at its edges so ORM rows never leave the persistence layer.
"""

import uuid

from pydantic import TypeAdapter

import modules.activities.activity_ingestion.constants as activity_ingestion_constants
import modules.activities.activity_ingestion.contracts as activity_ingestion_contracts
import modules.activities.activity_ingestion.models as activity_ingestion_models
import modules.activities.activity_ingestion.schema as activity_ingestion_schema

_receipt = TypeAdapter(activity_ingestion_contracts.ActivityImportReceipt)


def read_receipt(
    orm_job: activity_ingestion_models.ActivityIngestionJob,
) -> activity_ingestion_contracts.ActivityImportReceipt | None:
    """Restore the counters saved with the job cursor, if this job recorded them."""
    if orm_job.import_receipt is None:
        return None
    return _receipt.validate_python(orm_job.import_receipt)


def to_read_schema(
    orm_job: activity_ingestion_models.ActivityIngestionJob,
) -> activity_ingestion_schema.ActivityIngestionJobRead:
    """Convert an ORM ``ActivityIngestionJob`` row to its read schema.

    Args:
        orm_job: The ORM model instance.

    Returns:
        The job's read schema.
    """
    return activity_ingestion_schema.ActivityIngestionJobRead(
        id=orm_job.id,
        kind=activity_ingestion_constants.IngestionJobKind(orm_job.kind).job_kind,
        filename=orm_job.filename,
        import_source=orm_job.import_source,
        files_total=orm_job.files_total,
        files_done=orm_job.files_done,
        files_failed=orm_job.files_failed,
        import_receipt=read_receipt(orm_job),
        provider=orm_job.provider,
        status=activity_ingestion_constants.IngestionJobStatus(orm_job.status).job_state,
        error_code=(
            activity_ingestion_constants.IngestionJobErrorCode(orm_job.error_code) if orm_job.error_code else None
        ),
        activity_ids=[uuid.UUID(activity_id) for activity_id in orm_job.activity_ids or []],
        created_at=orm_job.created_at,
        updated_at=orm_job.updated_at,
        finished_at=orm_job.completed_at,
    )

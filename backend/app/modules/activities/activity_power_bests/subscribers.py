"""Event subscribers computing a created ride's power bests off the ingestion path.

Mirrors the geocoding subscriber: a durable ``*_for_event`` core that **raises** so the job runner can retry and
dead-letter, and an ``on_*`` bus subscriber that **swallows** so a failure never breaks the import. The scheduled
backfill (``scheduled_jobs.run_power_bests_backfill``) is the reconciliation net for anything missed.
"""

import jasil.event_versioning as platform_event_versioning
from jasil.events import Event
from jasil.jobs.registry import JobHandlerRegistry
from jasil.providers import EventBusProvider
from jasil.subscribers import best_effort

import core.database as core_database
import core.logger as core_logger
import modules.activities.activity.events as activity_events
import modules.activities.activity_power_bests.service as power_bests_service

logger = core_logger.get_logger(__name__)

# Stable durable-subscriber id (independent of module path) so job history and dedup survive refactors.
POWER_BESTS_SUBSCRIBER_ID = "activity_power_bests.compute"


def compute_power_bests_for_event(event: Event) -> None:
    """Compute a created activity's power bests; raises on failure so the durable runner retries.

    Args:
        event: The ``activity.created`` event.
    """
    payload = platform_event_versioning.parse_payload(activity_events.ActivityCreatedPayload, event)
    with core_database.SessionLocal() as db:
        power_bests_service.compute_power_bests(payload.activity_id, payload.user_id, db)
    logger.debug(
        "Computed power bests for created activity",
        extra=core_logger.context(activity_id=str(payload.activity_id), user_id=payload.user_id),
    )


# Bus subscriber: swallows any error so a failure never breaks activity import; the backfill catches up.
on_activity_created_power_bests = best_effort(compute_power_bests_for_event)


def register_bus_subscribers(events: EventBusProvider) -> None:
    """Register the power-bests subscriber for ``activity.created``.

    Args:
        events: The event-bus provider to subscribe on.
    """
    events.subscribe(activity_events.ACTIVITY_CREATED, on_activity_created_power_bests)


def register_durable_handlers(registry: JobHandlerRegistry) -> None:
    """Register the power-bests handler as a durable job subscriber.

    Args:
        registry: The durable-subscriber registry to register on.
    """
    registry.register(activity_events.ACTIVITY_CREATED, POWER_BESTS_SUBSCRIBER_ID, compute_power_bests_for_event)

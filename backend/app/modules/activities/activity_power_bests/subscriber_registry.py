"""Subscriber registration and reconciliation for power bests."""

from jasil.jobs.reconciliation import DurableSubscriberNet
from jasil.jobs.registry import JobHandlerRegistry
from jasil.providers import EventBusProvider

import modules.activities.activity_power_bests.scheduled_jobs as power_bests_scheduled_jobs
import modules.activities.activity_power_bests.subscribers as power_bests_subscribers


def register_bus_subscribers(events: EventBusProvider) -> None:
    """Register power-bests bus subscribers.

    Args:
        events: The event bus to subscribe on.
    """
    power_bests_subscribers.register_bus_subscribers(events)


def register_durable_handlers(registry: JobHandlerRegistry) -> None:
    """Register power-bests durable handlers.

    Args:
        registry: The durable-handler registry to register on.
    """
    power_bests_subscribers.register_durable_handlers(registry)


DURABLE_SUBSCRIBER_NETS: tuple[DurableSubscriberNet, ...] = (
    DurableSubscriberNet(
        power_bests_subscribers.POWER_BESTS_SUBSCRIBER_ID,
        power_bests_scheduled_jobs.run_power_bests_backfill,
    ),
)

"""Scheduled work owned by the power-bests package."""

import core.database as core_database
import core.scheduler as core_scheduler
import modules.activities.activity_power_bests.constants as power_bests_constants
import modules.activities.activity_power_bests.service as power_bests_service


def run_power_bests_backfill() -> None:
    """Scheduled reconciliation net: compute power bests for activities with power that have none.

    Scheduler-invoked, with no request to carry a session, so this entry point opens it; the scheduler's lock keeps
    it to one replica.
    """
    with core_database.SessionLocal() as db:
        power_bests_service.backfill_missing_power_bests(db)


def recurring_jobs() -> tuple[core_scheduler.ScheduledJob, ...]:
    """Return the power-bests reconciliation job.

    Returns:
        The jobs to schedule.
    """
    return (
        core_scheduler.ScheduledJob(
            run_power_bests_backfill,
            power_bests_constants.BACKFILL_INTERVAL_MINUTES,
            "backfill missing power bests",
            lock_name=power_bests_constants.BACKFILL_LOCK_NAME,
        ),
    )


def schedule_power_bests_backfill() -> None:
    """Queue one power-bests reconciliation pass."""
    core_scheduler.run_once(
        run_power_bests_backfill,
        job_id="velotrace_backfill_power_bests_oneshot",
        description="power-bests backfill",
        lock_name=power_bests_constants.BACKFILL_LOCK_NAME,
    )

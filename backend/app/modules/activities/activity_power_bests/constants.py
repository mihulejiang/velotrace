"""Constants of the power-bests package."""

from datetime import date

#: The durations a ride's best average power is kept for, in seconds: 1 s to an hour.
POWER_BEST_DURATIONS_SECONDS: tuple[int, ...] = (1, 5, 10, 30, 60, 120, 300, 600, 1200, 1800, 3600)

#: A gap between power samples longer than this is a stop: the rider made no power through it. A shorter gap
#: holds the earlier sample, which is how a head unit that records every few seconds is read.
MAX_SAMPLE_GAP_SECONDS = 30

#: Scheduler lock of the backfill, so one replica runs it at a time.
BACKFILL_LOCK_NAME = "power_bests_backfill"

#: How often the backfill runs, in minutes.
BACKFILL_INTERVAL_MINUTES = 24 * 60

#: First local date of an all-time power curve: the earliest date a date window accepts
#: (``core.date_range.WindowDate``), before any recorded ride.
ALL_TIME_START_DATE = date(1900, 1, 1)

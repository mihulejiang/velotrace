"""Best average power of each ride over standard durations, for power curves and power records.

Computed from the ride's power stream when ``activity.created`` arrives, so the import path stays free of the
work, and backfilled on a schedule for rides the subscriber missed or that were stored before this existed.
Deleting the activity deletes its row.
"""

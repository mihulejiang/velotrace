"""Realtime hint types a module may push through ``integration_service.push_to_user``.

A hint says that data changed; the client fetches the data through the normal API. The
notification hints live in :mod:`modules.notifications.constants`.
"""

#: A background job the user is waiting on changed state (it finished, failed or asked for input).
#: The hint carries the job's ``job_id`` and ``kind`` so a client waiting on it can read ``GET /jobs/{job_id}`` at
#: once instead of on its next poll.
JOB_STATUS_CHANGED_MESSAGE = "JOB_STATUS_CHANGED"

#: A provider stored, changed or deleted the user's gear.
GEARS_CHANGED_MESSAGE = "GEARS_CHANGED"

#: Garmin Connect rejected the account's token.
GARMIN_ACCOUNT_UNLINKED_MESSAGE = "GARMIN_ACCOUNT_UNLINKED"

#: Strava rejected the account's token. A revocation includes the scheduled deletion date in ``delete_on``.
STRAVA_ACCOUNT_UNLINKED_MESSAGE = "STRAVA_ACCOUNT_UNLINKED"

#: The grace period ended and the user's Strava activities and gear were deleted.
STRAVA_DATA_DELETED_MESSAGE = "STRAVA_DATA_DELETED"

#: A provider sync stored or changed the user's health data.
HEALTH_CHANGED_MESSAGE = "HEALTH_CHANGED"

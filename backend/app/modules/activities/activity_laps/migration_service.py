"""The activity-lap operations exposed only to data migrations."""

import modules.activities.activity_laps.crud as activity_laps_crud

rewrite_lap_average_speed_from_timer_time = activity_laps_crud.rewrite_lap_average_speed_from_timer_time

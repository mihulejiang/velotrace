"""The activity operations exposed only to data migrations."""

import modules.activities.activity.crud as activity_crud

get_activity_thumbnail_keys = activity_crud.get_activity_thumbnail_keys
replace_activity_thumbnail_keys = activity_crud.replace_activity_thumbnail_keys
rewrite_average_speed_from_timer_time = activity_crud.rewrite_average_speed_from_timer_time
get_activity_by_id = activity_crud.get_activity_by_id
repair_gpx_metrics = activity_crud.repair_gpx_metrics

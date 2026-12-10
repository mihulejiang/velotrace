"""GPX stream repair exposed to data migrations."""

import modules.activities.activity_streams.crud as activity_streams_crud

repair_gpx_power_stream = activity_streams_crud.repair_gpx_power_stream
restore_gpx_segment_starts = activity_streams_crud.restore_gpx_segment_starts

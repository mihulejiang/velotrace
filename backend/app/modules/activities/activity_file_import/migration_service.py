"""The GPX parser and lap sensor calculations shared with historical-file repair."""

import modules.activities.activity_file_import.gpx_parser as gpx_parser
import modules.activities.activity_file_import.parser_utils as parser_utils

parse_gpx_file = gpx_parser.parse_gpx_file
TimedStream = parser_utils.TimedStream
lap_sensor_metrics = parser_utils.lap_sensor_metrics

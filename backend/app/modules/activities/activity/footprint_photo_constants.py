"""Constants for geotagged footprint photos."""

#: Storage area the photos and their thumbnails live under. On ``local`` it maps to
#: ``{DATA_DIR}/footprint_photos``; on S3 it is the object key prefix.
PHOTO_STORAGE_AREA = "footprint_photos"

#: Most photos one import request may carry. The client splits a larger pick into
#: batches, so a phone import of hundreds of photos stays within the upload rate limit.
MAX_PHOTOS_PER_REQUEST = 20

#: Longest edge of the stored photo, in pixels. Phone originals are reduced to this.
PHOTO_MAX_DIMENSION = 2048

#: Longest edge of the thumbnail drawn on the map, in pixels.
THUMB_MAX_DIMENSION = 320

#: Most photos returned for one heatmap view, newest first.
MAX_LISTED_PHOTOS = 5000

#: Section key, JSON entry and blob folder in a profile archive.
PROFILE_ARCHIVE_KEY = "footprint_photos"
PROFILE_ARCHIVE_PATH = "data/footprint_photos.json"
PROFILE_ARCHIVE_FOLDER = "footprint_photos/"
PROFILE_ARCHIVE_FILES_COUNT_KEY = "footprint_photo_files"

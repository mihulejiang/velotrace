# Importing data

Choose **Import** on the home page, or drop the files there. Select one or more FIT, TCX, GPX or GZ files, or a ZIP. VeloTrace detects the archive type automatically. A VeloTrace backup opens the existing restore confirmation. The two activity archive formats are listed below.

- *Generic bulk import* - activity files such as .fit, .tcx, .gpx and .gz.
- *Importing from a Strava bulk export* - activities, activity metadata (name, description, gear) and photos from a Strava export, plus bikes and shoes.

Nike Run Club data can be imported with the generic bulk import after converting it, see [Importing data from a Nike Run Club export](#importing-data-from-a-nike-run-club-export).

Generic and Strava bulk imports limit each ZIP entry to **200 MiB** uncompressed, including files in `activities/`. [Strava CSVs and `media/` files](#importing-data-from-a-strava-bulk-export-beta) have tighter limits. Other limits depend on how you import.

| Import method | ZIP size | Total uncompressed | Total entries | Files per extension |
| --- | --- | --- | --- | --- |
| **Upload a ZIP** to the server (maximum compression ratio **100:1** per entry and overall) | 500 MiB | 2 GiB | 10,000 | 2,000 |
| **Import from your folder on the server** | — | 8 GiB | 20,000 | No separate limit |
| Local mobile importer (Open With or Share) | 500 MiB (shown as **500 MB**) | 2 GiB | 20,000 | No separate limit |

You can upload a ZIP even on a hosted instance. If you self-host and your export is too large to upload, put the files in your own folder on the server and start the import from the page. VeloTrace packs the folder directly, so the upload limits don't apply. It removes the files only after staging them successfully.

Server bulk imports run in the background. One can run per user at a time. The home page follows a submitted job and reports imports and duplicates. If a file fails, open the failure list to see its name and reason. The retry button processes only failed files still available in this session, including readable members of a generic ZIP. Keep Strava files with their manifest to preserve gear and photo links. If a result is unconfirmed, check your activities before resubmitting.

On mobile, VeloTrace keeps a decompressed GZ activity with the matching FIT, GPX or TCX extension. Downloading a previously imported GZ file also uses the detected format.

## Duplicate detection

VeloTrace checks every imported activity, whatever the source (upload, bulk import, Garmin Connect or Strava), so importing the same data twice is safe.

- **Same activity again:** an activity you already have is skipped and nothing new is created. It is recognised by its Strava or Garmin Connect activity id, or, for plain files, by the file's content plus the activity's start time. Re-running a bulk import, or uploading the same file twice, does not create duplicates. A multi-activity `.fit` file is handled per activity.
- **Same activity from another source:** if a file lacks a provider ID and its start time matches a stored activity, VeloTrace keeps the new activity but hides it. If they are distinct, filter the activity list by **Excluded**, open the ride and choose **Include in statistics**. The [ride stays private](sharing-and-privacy.md#hiding-details).

## Generic bulk import

Import a ZIP directly from home. For a server folder, place the files in your own folder, then open **Settings → Advanced import**.

- Folder: `data/activity_files/bulk_import/<your user id>/`, where `<your user id>` is your account's UUID, shown in the address of your profile page (`/user/<id>`). The Import page shows no folder path

The folder is chosen by the account that starts the import, so each user only ever imports the files in their own folder. Files placed in another user's folder are never read.

Files with the extensions .fit, .tcx, .gpx and .gz are imported; other files are ignored and left alone. Folders inside the ZIP or the import folder are fine.

### Notes on the generic bulk import

.fit files are preferred. Strava and Garmin Connect's conversion of .fit to .gpx introduces additional data into the file, leading to minor variances such as extra meters of distance and elevation gain.

**There is currently no mechanism to undo or revert an import.** Back up your database before importing if you have any doubts about the process or whether duplicates exist.

A file that could not be imported does not stop the others: it is counted as failed, and its bytes are kept in the `bulk_import_errors` storage area under `<user id>/<import id>/<file name>`. They are deleted after the job retention (`JOBS_RETENTION_DAYS`, 90 days by default). A finished import with failed files still shows as completed, with the failure count.

Elevation is smoothed on import (a median filter of 9 samples followed by a 21-sample moving average, over the whole activity) for .fit, .gpx and .tcx files and for Strava sync. The elevation graph uses the smoothed series, and elevation gain/loss that VeloTrace derives from the elevation data uses the same series. Gain/loss totals recorded by the device in a .fit file are kept as they are and can differ from the graph. Activities that already exist keep their raw elevation: importing them again is skipped as a duplicate and does not replace them.

Reverse geocoding services may rate limit large imports; locations that could not be resolved are filled in by a scheduled job later.

## Importing data from a Strava bulk export (BETA)

Request your data export on Strava's website. Choose **Import** on the home page and select the Strava ZIP. Keep `activities.csv`, the `activities/` folder and any `media/`, `bikes.csv` and `shoes.csv` together. VeloTrace imports bundled gear before matching it to activities.

The server and the local mobile importer recognize **English, Simplified Chinese, and Traditional Chinese** CSV headers. Keep your Strava profile in any of these languages. Reimporting the same ZIP does not duplicate activities, gear or photos.

### CSV limits

The server limits apply to both Strava ZIP uploads and **Import activities (server folder)**. Sizes are uncompressed.

| CSV file | Server | Local mobile importer |
| --- | --- | --- |
| `activities.csv` | 10 MiB and 100,000 data rows | 20 MiB |
| `bikes.csv` and `shoes.csv` (each) | 2 MiB and 100,000 data rows | 2 MiB |

If `activities.csv` exceeds a limit, the import stops before processing activities. Both importers reject standalone gear CSVs that exceed their limits.

- The **server** stops the import if a bundled gear CSV exceeds the **50 MiB** read limit. Otherwise it skips any gear CSV over 2 MiB or 100,000 data rows and continues with the activities.
- The **local mobile importer** stops the ZIP import if either gear CSV exceeds **2 MiB**.

### Gear (bikes and shoes)

To import gear separately, open **Settings → Advanced import** and choose **Import bikes** or **Import shoes** on the Strava card. Use the name, brand and model columns from the export.

| CSV | English | Simplified Chinese | Traditional Chinese |
| --- | --- | --- | --- |
| `bikes.csv` | `Bike Name`, `Bike Brand`, `Bike Model` | `自行车名`, `自行车品牌`, `自行车型号` | `自行車名`, `自行車品牌`, `自行車型號` |
| `shoes.csv` | `Shoe Name`, `Shoe Brand`, `Shoe Model` | `鞋名`, `鞋品牌`, `鞋型号` | `鞋名`, `鞋品牌`, `鞋型號` |

Both importers mark new gear as active and skip components and unnamed bikes.

- The **server** checks for duplicate nicknames across all gear types, ignoring case. A bike named `Road` prevents importing a shoe named `road`. Standalone CSV imports trim surrounding whitespace. They treat `+` as a space when checking for blank shoe names but preserve it in names like `Pegasus+`.
- The **local mobile importer** compares trimmed nicknames within each gear type (bike or shoe) for gear bundled in a ZIP. The comparison is case-sensitive.

For unnamed shoes in a ZIP, both importers assign names in CSV order, such as `Unnamed Shoe 1` and `Unnamed Shoe 2`. They can also recognize an existing unnamed shoe by brand and model.

VeloTrace matches `Activity Gear` against the nickname or `{brand} {model} {nickname}`, treating `+` in the activity field as a space. If a shoe is listed by brand and model alone, you may need to select it manually. Open the **Gear** tab on the [activity page](activities.md#the-activity-page) and choose **Add gear** or **Change gear**.

### Activities and photos

On a self-hosted server you can also extract the ZIP into `data/activity_files/strava_import/<your user id>/` and choose **Settings → Advanced import → Import activities (server folder)**.

- VeloTrace matches files to `activities.csv` by filename (`Filename`, `文件名` or `檔案名稱`). It applies the name, description and matched gear, and keeps the Strava ID in the server's import record.
- For a FIT file containing multiple activities, the start time identifies the matching activity. The importer reads localized dates in English and Chinese, including 24-hour times and `AM`/`PM` or `上午`/`下午`, as well as ISO 8601 timestamps.
- Recognized localized activity types map to their Strava equivalents. For example, both `骑行` and `騎行` map to `Ride`.
- The optional `Media`, `媒体` or `媒體` column lists files in `media/`. Identical photos are skipped by content hash within each activity.

Both importers ignore media comments. After saving the activity, they check each referenced `media/` file against a **50 MiB** uncompressed read limit before checking its type. If a file such as a video exceeds that limit, the activity stays saved, but the importer adds one to the failed-file count and skips all remaining items in that activity's `Media` column.

For files up to 50 MiB, a failed image check skips only that file and leaves the failed-file count unchanged.

- The **server** saves only JPEG (`.jpg` or `.jpeg`), PNG (`.png`) and WebP (`.webp`) images up to **20 MiB** and **50 megapixels**. It logs and skips videos, other formats (including HEIC, AVIF and GIF) and images over either limit.
- The **local mobile importer** checks file headers and accepts JPEG, PNG, WebP, GIF, HEIC and AVIF up to the 50 MiB read limit. It skips videos and other files.

Before importing, remove files over 50 MiB from `media/` in a copy of the export, or remove their paths from the `Media` column in `activities.csv`. Files over 200 MiB must be removed from the ZIP itself because both importers reject them during archive validation.

For a small test, use a **separate test account** or back up your data first. In a copy of the export, keep only a few files in `activities/`. Leave any `bikes.csv` and `shoes.csv` intact, with all rows in their original order.

You can leave `activities.csv` intact if it fits the [CSV limits](#csv-limits). If it exceeds a limit, split it into smaller batches, even for a test import. Keep the header row and only the rows matching the files in each batch's `activities/` folder.

For a Strava ZIP uploaded to the server, keep only the `media/` files those activities reference. Even unused media counts toward the limits of **2,000 files per extension** (such as `.jpg`) and **10,000 total entries**.

- The server imports and commits all new gear from each accepted gear CSV before processing `activities/`. The gear stays in your account even if an activity fails.
- Omitting a gear CSV on your main account leaves test activities without links to the missing gear. A later full import skips duplicate activities and won't add those links.
- Removing rows from `shoes.csv` can renumber unnamed shoes. A later full import may then skip the wrong shoe if its generated nickname or its brand and model match a shoe from the test.

### Limitations

**There is no undo for an import.** Back up your data before starting. Large exports are processed in batches. Follow progress on the Import page.

## Importing data from a Nike Run Club export

Nike Run Club has no export button in the app, but Nike sends your data on request: sign in at <https://www.nike.com/member/settings/privacy> and click "Request Data" under "Download Your Data". The export is a ZIP with one .tcx file per run. These files can't be imported directly: the values are wrapped in whitespace, heart rate is stored in trackpoints without GPS, and pauses and run names are lost.

Convert them to .fit first with the third-party tool [nrc2fit](https://github.com/ycanerol/nrc2fit):

```sh
uvx --from git+https://github.com/ycanerol/nrc2fit nrc2fit nikeuserdata.zip nrc-fit/
```

Then import the .fit files with the generic bulk import: zip the `nrc-fit` folder and import it from the home page, or copy its files into your folder, `data/activity_files/bulk_import/<your user id>/`. Run names, moving time, heart rate, cadence, treadmill runs, and NRC's mood and perceived effort are carried over.

## Developer notes

While most of the import processes are documented over in the features / importing area, this document houses notes specifically targeted to developers.

### Upload validation

All multipart import uploads are validated through `backend.app.core.file_uploads` before they are parsed or persisted. Use `read_validated_upload_sync(file, kind=...)` for uploads that are consumed in memory or handed to the storage provider, and `save_validated_upload_sync(file, kind=..., upload_dir=..., filename=...)` for uploads that are written to disk, such as the profile ZIP import. Every entry point is synchronous: the `safeuploads` validators refuse a thread that runs an event loop, so call them from a synchronous route, a job or a worker pool.

Activity uploads use server-generated filenames and `UploadKind.ACTIVITY` or `UploadKind.GZIP`; decompressed gzip payloads are re-validated as `UploadKind.ACTIVITY` before parsing. Validation failures are raised as `core.exceptions` domain errors: `PayloadTooLargeError` (413) for a size violation, `InvalidInputError` (400) for content the validators reject and `ProcessingError` (500) otherwise. They are rendered as problem documents (see [Errors, concurrency and rate limits](../integrate/errors-and-limits.md)); the `safeuploads` error code is logged, not returned.

### Bulk import

When items are imported either through a bulk import or Strava bulk import, the dictionary "import_info" is created for the activity to record information on the import.

The import_info dictionary should include at least the following fields:
* imported (boolean)
* import_source (str) - e.g., "Strava bulk import" or "Basic bulk import"
* strava_activity_id (int) - holds Strava's internal activity ID for Strava activities when imported from a bulk Strava import
* import_ISO_time (str) - an ISO formatted string holding the time of import.  This will be the time the entire import was triggered, and should be the same for all files of a single bulk import.

If this dictionary exists for an activity, then the file was imported with one of those two functions.  Checking the "imported" field of the import_info dict can double-check this.

These fields allow determination of when files were imported (to facilitate future creation of the ability to roll back an import), and also allow separation of imported Strava activities from Strava activities added via linking with Strava as a service.

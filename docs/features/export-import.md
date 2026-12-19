# Exporting and importing your data

You can download a copy of your data and restore it later, on the same server or on another one. This is useful for backups, for moving to a new instance, and for keeping your own archive.

Open **Settings → My profile** and find the **Your data** card. It has an **Export data** and an **Import data** button.

## Export

Export asks you to confirm your identity first: enter your password (or sign in again with your identity provider if your account has no password) and, when MFA is on, an MFA code. This keeps a stolen session from taking your data. Export then builds a ZIP archive named `user_<your id>_export.zip` in the background, so you can leave the page while it runs. When it is ready a **Download export** button appears, and the archive stays available for two hours. The archive contains:

- your profile, privacy settings, goals, default gear and integration settings
- gear and gear components
- activities with their laps, sets, streams, workout steps and other detail
- the original activity files and activity media
- weight, sleep, steps, water, fasting and bowel movement records, and health targets
- your profile photo

If a retained file is missing or cannot be read, the export shows a warning and remains downloadable. Check `export_warnings.json` in the ZIP for affected entries and `counts.json` for the exported counts. An activity recorded without a retained original does not by itself trigger a warning.

The archive does **not** include your password, MFA configuration, or other security settings. It also does not include your account's access level or status, so importing cannot be used to change them.

!!! note
    Large accounts take a while to export. If the server runs low on memory or the export takes too long, it stops with an error instead of producing a broken archive.

## Import

Choose **Import data** and select a `.zip` archive created by an export. An archive exported from a different account is refused (`wrong_account`): the archive's username or email must match your account's, and nothing is imported. The import:

- **adds** the data to your current account. It does not replace or delete what you already have.
- matches your own activities by their IDs and by recognized provider or original-file identities. New backups keep the original file hash for file-based imports. When no source identity is available, the archive activity ID identifies a repeat restore. Matching rides keep their edits. Missing originals and photos can be restored from a complete copy.
- links gear by nickname and restores each archived component once. Two purchases of the same component stay separate.
- honors explicit inclusion and exclusion choices within the backup, including multiple rides counted at the same time. An already-counted ride in the destination takes priority over a new arrival at the same start. An excluded ride never reserves the start. Older records without an inclusion choice use the first counted ride at that start.
- adds health records. Weight, sleep, steps and water replace your record for the same date; fasting sessions and bowel movements you already have at the same time are skipped.
- updates your profile fields, goals and privacy settings from the archive.
- reports new and matched activities and warns about files omitted during export. An archive with nothing importable is rejected with an error.

Because an import cannot be undone, back up your database first if you are unsure. See [Updates and backups](../getting-started/operations.md).

### Limits

Upload validation limits a portable ZIP to **500 MiB** compressed, **2 GiB** uncompressed in total, **500 MiB** uncompressed per entry and **10,000 total entries**. The compression ratio must not exceed **100:1** for any entry or the archive as a whole. VeloTrace **rejects the entire ZIP before import** if it exceeds any of these limits. The importer's internal limit of 100,000 entries does not raise the upload limit.

VeloTrace monitors memory use and sets the batch size and limits below based on available memory when the import starts.

| Available memory | Maximum JSON entry size | Activities per batch | Maximum activities | Time limit |
| ---------------- | ----------------------- | -------------------- | ------------------ | ---------- |
| More than 2 GiB | 256 MiB | 250 | 20,000 | 2 hours |
| More than 1 GiB up to 2 GiB | 128 MiB | 125 | 10,000 | 1 hour |
| 1 GiB or less | 64 MiB | 50 | 5,000 | 30 minutes |

VeloTrace also limits **cumulative uncompressed reads to 2 GiB**. It rereads every activity stream JSON file for each batch of up to 250 activities. With a large ride history, even a ZIP under 500 MiB can exceed this limit.

- **Import rolled back (`too_large`).** Exceeding the read limit before commit rolls back all database changes from the import. When stream reads exhaust the limit, VeloTrace can no longer read `data/user_default_gear.json`, which every export includes.
- **Missing streams after a successful import.** A stream JSON file of up to 500 MiB uncompressed can still exceed the JSON entry limit in the table. If the ZIP passes upload validation and cumulative reads stay within 2 GiB, VeloTrace skips only that file. Affected activities may lack GPS or sensor streams.
- **Incomplete files (`files_incomplete`).** After the database commit, VeloTrace restores the original activity files, media and profile photo. If it exceeds the read limit, encounters a storage error or times out during this step, the records remain in the database. After fixing the cause, restore the same ZIP or a complete copy to fill missing files. A restore also reapplies the profile and health settings in that archive. If an older version restored a ride without retaining its original identity, a matching start alone can only flag a possible duplicate.

Check the restored routes, sensor streams and files before deleting the originals.

VeloTrace refuses oversized or corrupt ZIPs and files that are not VeloTrace exports. To move more activities than the limit allows, use a [bulk import](importing.md) of the original files instead.

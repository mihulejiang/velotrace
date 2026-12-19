/**
 * Local API handlers for auth, public config, user profile, privacy settings,
 * default gear, and user overview / per-sport stats.
 */

import { DEFAULT_PUBLIC_SERVER_SETTINGS } from '@/features/config/services/serverSettings'
import type { ActivityType } from '@/features/activities/types'
import type { ProfileExportStatus, ProfileImportStatus } from '@/features/profile/types'

import type { Schemas } from '@/types'

import { sportOfActivityType } from '../compute/metrics'
import { LOCAL_USER_ID } from '../db/database'
import { PROFILE_EXPORT_PATH, type SqlRow } from '../db/driver'
import { parseFieldClocks, serializeFieldClocks, stampFieldClocks } from '../db/hlc'
import { ZipFormatError } from '../parsers/zipReader'
import { BulkImportError } from './bulkImport'
import {
  addDaysIsoDate,
  asUploadedFile,
  buildPage,
  checkIfMatch,
  cleanupUnreferencedMediaFile,
  jsonResponse,
  type LocalEngineContext,
  type LocalJobRecord,
  preconditionFailedResponse,
  problemResponse,
  readFormData,
  readJsonBody,
  resolveLocalMediaUrl,
  startOfWeekIso,
  todayLocalDate,
  versionedJsonResponse,
} from './httpHelpers'
import { createProfileBackupToFile, importProfileArchive } from './profileBackup'
import { OlderProfileArchiveError } from './serverProfile'

interface ProfileArchiveFile {
  source: Blob | Uint8Array
  filename: string
}

async function uploadedArchive(request: Request): Promise<ProfileArchiveFile> {
  let file
  try {
    file = asUploadedFile((await readFormData(request)).get('file'))
  } catch {
    throw new BulkImportError(422, 'invalid-input', 'Invalid multipart upload')
  }
  if (!file) throw new BulkImportError(422, 'invalid-input', 'Missing file field')
  return { source: file.blob ?? new Uint8Array(await file.arrayBuffer()), filename: file.name }
}

/** Runs HTTP and native profile transfers through the same exclusive job slot. */
export async function transferProfile(
  ctx: LocalEngineContext,
  request: Request | ProfileArchiveFile,
  kind: 'profile_export' | 'profile_import',
) {
  for (const existing of ctx.jobs.values()) {
    if (
      existing.kind === kind &&
      (existing.status === 'pending' || existing.status === 'running')
    ) {
      return problemResponse(409, 'conflict', 'Profile transfer already in progress', {
        job_id: existing.id,
      })
    }
  }
  const job: LocalJobRecord & (ProfileExportStatus | ProfileImportStatus) = {
    id: ctx.db.newId(),
    created_at: new Date().toISOString(),
    finished_at: null,
    status: 'running',
    error_code: null,
    ...(kind === 'profile_export' ? { kind, size_bytes: null } : { kind, imported: null }),
  }
  // Claim the job before reading the form or snapshot so simultaneous requests cannot both start.
  ctx.jobs.set(job.id, job)
  try {
    if (job.kind === 'profile_export') {
      const result = await ctx.db.withWriteLock(() =>
        createProfileBackupToFile(ctx.db, PROFILE_EXPORT_PATH),
      )
      job.size_bytes = result.size
    } else {
      const file = request instanceof Request ? await uploadedArchive(request) : request
      const { imported, incomplete } = await importProfileArchive(ctx, file.source, file.filename)
      job.imported = imported
      if (incomplete) job.error_code = 'files_incomplete'
    }
    job.status = job.error_code ? 'failed' : 'succeeded'
  } catch (error) {
    job.status = 'failed'
    if (job.kind === 'profile_import' && error instanceof OlderProfileArchiveError) {
      job.error_code = 'older_version'
      return job
    }
    if (
      job.kind === 'profile_import' &&
      (error instanceof ZipFormatError || error instanceof BulkImportError)
    ) {
      const tooLarge =
        error instanceof ZipFormatError ? error.code === 'too_large' : error.status === 413
      job.error_code = tooLarge ? 'too_large' : 'invalid_file'
      if (!(request instanceof Request)) return job
      if (error instanceof BulkImportError)
        return problemResponse(error.status, error.problemSlug, error.message)
      return problemResponse(
        tooLarge ? 413 : 400,
        tooLarge ? 'payload-too-large' : 'invalid-input',
        error.message,
      )
    }
    job.error_code = 'processing_failed'
  } finally {
    job.finished_at = new Date().toISOString()
  }
  return job
}

export interface UserProfileRow extends SqlRow {
  id: string
  version: number
  name: string
  username: string
  email: string
  city: string | null
  birthdate: string | null
  gender: string
  units: string
  weight_units: string | null
  currency: string
  height: number | null
  weight_kg: number | null
  max_hr: number | null
  ftp: number | null
  preferred_language: string
  first_day_of_week: string
  timezone: string
  photo_path: string | null
  preferences_json: string
  privacy_json: string
  default_gear_json: string
  sync_seq: number
  updated_at: string
  field_clocks_json: string
}

export async function getLocalProfileRow(ctx: LocalEngineContext): Promise<UserProfileRow> {
  const row = await ctx.db.queryOne<UserProfileRow>('SELECT * FROM user_profile WHERE id = ?', [
    LOCAL_USER_ID,
  ])
  if (!row) {
    throw new Error('Local user_profile row missing')
  }
  return row
}

function parseJsonObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    return JSON.parse(raw) as Record<string, unknown>
  } catch {
    return {}
  }
}

export async function buildUserMeDto(
  ctx: LocalEngineContext,
  row: UserProfileRow,
): Promise<Record<string, unknown>> {
  const privacy = parseJsonObject(row.privacy_json)
  const avatarUrl = row.photo_path
    ? await resolveLocalMediaUrl(ctx, row.photo_path, 'image/jpeg')
    : null
  return {
    id: row.id,
    version: row.version,
    name: row.name,
    username: row.username,
    email: row.email,
    email_verified: true,
    pending_email: null,
    pending_email_expires_at: null,
    external_auth_count: 0,
    city: row.city,
    birthdate: row.birthdate,
    gender: row.gender,
    units: row.units,
    weight_units: row.weight_units,
    currency: row.currency,
    height: row.height,
    max_heart_rate: row.max_hr,
    ftp: row.ftp,
    preferred_language: row.preferred_language,
    first_day_of_week: row.first_day_of_week,
    timezone: row.timezone,
    access_type: 'regular',
    active: true,
    has_local_password: false,
    mfa_enabled: false,
    deletion_requested_at: null,
    integrations_version: 1,
    is_strava_linked: false,
    strava_revoked_at: null,
    strava_data_deletion_at: null,
    is_garminconnect_linked: false,
    photo_path: avatarUrl,
    privacy_settings_version: Number(privacy.version ?? 1),
    default_activity_visibility: privacy.default_activity_visibility ?? 'private',
    hide_activity_start_time: Boolean(privacy.hide_activity_start_time ?? false),
    hide_activity_location: Boolean(privacy.hide_activity_location ?? false),
    hide_activity_map: Boolean(privacy.hide_activity_map ?? false),
    hide_activity_hr: Boolean(privacy.hide_activity_hr ?? false),
    hide_activity_power: Boolean(privacy.hide_activity_power ?? false),
    hide_activity_cadence: Boolean(privacy.hide_activity_cadence ?? false),
    hide_activity_elevation: Boolean(privacy.hide_activity_elevation ?? false),
    hide_activity_speed: Boolean(privacy.hide_activity_speed ?? false),
    hide_activity_pace: Boolean(privacy.hide_activity_pace ?? false),
    hide_activity_laps: Boolean(privacy.hide_activity_laps ?? false),
    hide_activity_workout_sets_steps: Boolean(privacy.hide_activity_workout_sets_steps ?? false),
    hide_activity_gear: Boolean(privacy.hide_activity_gear ?? false),
    discoverable: Boolean(privacy.discoverable ?? false),
  }
}

export async function buildPublicUserDto(
  ctx: LocalEngineContext,
  row: UserProfileRow,
): Promise<Record<string, unknown>> {
  const avatarUrl = row.photo_path
    ? await resolveLocalMediaUrl(ctx, row.photo_path, 'image/jpeg')
    : null
  return {
    id: row.id,
    name: row.name,
    username: row.username,
    city: row.city,
    photo_path: avatarUrl,
    is_active: true,
  }
}

function emptyActivityStats(): Record<
  string,
  { distance: number; time: number; calories: number }
> {
  return {
    run: { distance: 0, time: 0, calories: 0 },
    bike: { distance: 0, time: 0, calories: 0 },
    swim: { distance: 0, time: 0, calories: 0 },
    walk: { distance: 0, time: 0, calories: 0 },
    hike: { distance: 0, time: 0, calories: 0 },
    rowing: { distance: 0, time: 0, calories: 0 },
    snow_ski: { distance: 0, time: 0, calories: 0 },
    snowboard: { distance: 0, time: 0, calories: 0 },
    windsurf: { distance: 0, time: 0, calories: 0 },
    stand_up_paddling: { distance: 0, time: 0, calories: 0 },
    surf: { distance: 0, time: 0, calories: 0 },
    kayaking: { distance: 0, time: 0, calories: 0 },
    sailing: { distance: 0, time: 0, calories: 0 },
    snow_shoeing: { distance: 0, time: 0, calories: 0 },
    inline_skating: { distance: 0, time: 0, calories: 0 },
    other: { distance: 0, time: 0, calories: 0 },
  }
}

export async function computeActivityStatsForRange(
  ctx: LocalEngineContext,
  startDate: string,
  endDateExclusive: string,
): Promise<{
  stats: Record<string, { distance: number; time: number; calories: number }>
  count: number
}> {
  const rows = await ctx.db.query<{
    activity_type: string
    distance: number
    total_timer_time: number | null
    calories: number | null
    local_date: string
  }>(
    'SELECT activity_type, distance, total_timer_time, calories, local_date FROM activities WHERE is_hidden = ? AND local_date >= ? AND local_date < ?',
    [0, startDate, endDateExclusive],
  )
  const stats = emptyActivityStats()
  for (const row of rows) {
    const sport = sportOfActivityType(row.activity_type as ActivityType)
    const bucket = stats[sport] ?? stats.other!
    bucket.distance += Number(row.distance ?? 0)
    bucket.time += Number(row.total_timer_time ?? 0)
    bucket.calories += Number(row.calories ?? 0)
  }
  return { stats, count: rows.length }
}

async function updateProfilePhoto(ctx: LocalEngineContext, path: string | null) {
  const row = await getLocalProfileRow(ctx)
  const seq = await ctx.db.nextSyncSeq()
  const clocks = stampFieldClocks(
    parseFieldClocks(row.field_clocks_json),
    ['photo_path'],
    await ctx.db.tickHlc(),
  )
  await ctx.db.execute(
    'UPDATE user_profile SET photo_path = ?, sync_seq = ?, updated_at = ?, field_clocks_json = ? WHERE id = ?',
    [path, seq, new Date().toISOString(), serializeFieldClocks(clocks), LOCAL_USER_ID],
  )
  if (row.photo_path !== path) await cleanupUnreferencedMediaFile(ctx, row.photo_path)
}

/** Handles auth, config, profile, privacy, default gear, and user overview routes. */
export async function handleProfileAndAuthRoutes(
  ctx: LocalEngineContext,
  method: string,
  path: string,
  search: URLSearchParams,
  request: Request,
): Promise<Response | null> {
  // Public config & onboarding
  if (method === 'GET' && path === '/public/server-settings') {
    const profile = await getLocalProfileRow(ctx)
    return jsonResponse({
      ...DEFAULT_PUBLIC_SERVER_SETTINGS,
      units: profile.units,
      currency: profile.currency,
    })
  }
  if (method === 'GET' && path === '/public/onboarding') {
    return jsonResponse({ onboarding_required: false })
  }

  // Automatic local session auth
  if (method === 'POST' && (path === '/auth/local-sign-in' || path === '/auth/refresh')) {
    return jsonResponse({
      next_step: 'tokens',
      access_token: 'velotrace-local-mobile-token',
      token_type: 'bearer',
      session_id: LOCAL_USER_ID,
    })
  }
  if (method === 'POST' && path === '/auth/logout') {
    return jsonResponse({ idp_logout_url: null })
  }
  if (method === 'POST' && path === '/ws/ticket') {
    return jsonResponse({ ticket: 'local-mobile-idle' })
  }
  if (method === 'GET' && (path === '/about' || path === '/about/version' || path === '/version')) {
    const version = '1.0.0'
    if (path !== '/about') return jsonResponse({ version })
    return jsonResponse({
      name: 'VeloTrace API',
      version,
      license: {
        name: 'GNU Affero General Public License v3.0 or later',
        identifier: 'AGPL-3.0-or-later',
        url: 'https://spdx.org/licenses/AGPL-3.0-or-later.html',
      },
    } satisfies Schemas['AboutResponse'])
  }

  if (method === 'POST' && (path === '/profile/export' || path === '/profile/import')) {
    const result = await transferProfile(
      ctx,
      request,
      path === '/profile/export' ? 'profile_export' : 'profile_import',
    )
    return result instanceof Response ? result : jsonResponse(result, 202)
  }
  if (method === 'GET' && path === '/profile/export/download') {
    const bytes = await ctx.db.driver.readFile(PROFILE_EXPORT_PATH)
    if (!bytes) return problemResponse(404, 'not-found', 'Profile export not found')
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename=user_${LOCAL_USER_ID}_export.zip`,
      },
    })
  }

  // Profile read & update
  if (method === 'GET' && path === '/profile') {
    const row = await getLocalProfileRow(ctx)
    return versionedJsonResponse(await buildUserMeDto(ctx, row), row.version)
  }

  if (method === 'PATCH' && path === '/profile') {
    const row = await getLocalProfileRow(ctx)
    const stale = checkIfMatch(request.headers, row.version)
    if (stale) return stale

    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const editedFields: string[] = []
    const nextName = typeof body.name === 'string' ? body.name : row.name
    if ('name' in body) editedFields.push('name')
    const nextCity = 'city' in body ? ((body.city as string | null) ?? null) : row.city
    if ('city' in body) editedFields.push('city')
    const nextBirthdate =
      'birthdate' in body ? ((body.birthdate as string | null) ?? null) : row.birthdate
    if ('birthdate' in body) editedFields.push('birthdate')
    const nextGender = typeof body.gender === 'string' ? body.gender : row.gender
    if ('gender' in body) editedFields.push('gender')
    const nextUnits = typeof body.units === 'string' ? body.units : row.units
    if ('units' in body) editedFields.push('units')
    const nextWeightUnits =
      'weight_units' in body ? ((body.weight_units as string | null) ?? null) : row.weight_units
    if ('weight_units' in body) editedFields.push('weight_units')
    const nextCurrency = typeof body.currency === 'string' ? body.currency : row.currency
    if ('currency' in body) editedFields.push('currency')
    const nextHeight =
      'height' in body ? (body.height === null ? null : Number(body.height)) : row.height
    if ('height' in body) editedFields.push('height')
    const nextMaxHr =
      'max_heart_rate' in body
        ? body.max_heart_rate === null
          ? null
          : Math.round(Number(body.max_heart_rate))
        : row.max_hr
    if ('max_heart_rate' in body) editedFields.push('max_hr')
    const nextFtp =
      'ftp' in body ? (body.ftp === null ? null : Math.round(Number(body.ftp))) : row.ftp
    if ('ftp' in body) editedFields.push('ftp')
    const nextLang =
      typeof body.preferred_language === 'string' ? body.preferred_language : row.preferred_language
    if ('preferred_language' in body) editedFields.push('preferred_language')
    const nextFirstDay =
      typeof body.first_day_of_week === 'string' ? body.first_day_of_week : row.first_day_of_week
    if ('first_day_of_week' in body) editedFields.push('first_day_of_week')
    const nextTz =
      typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone : row.timezone
    if ('timezone' in body) editedFields.push('timezone')

    const nextVersion = row.version + 1
    const seq = await ctx.db.nextSyncSeq()
    const stamp = await ctx.db.tickHlc()
    const clocks = stampFieldClocks(parseFieldClocks(row.field_clocks_json), editedFields, stamp)
    const nowIso = new Date().toISOString()

    const res = await ctx.db.execute(
      `UPDATE user_profile SET
        version = ?, name = ?, city = ?, birthdate = ?, gender = ?, units = ?,
        weight_units = ?, currency = ?, height = ?, max_hr = ?, ftp = ?,
        preferred_language = ?, first_day_of_week = ?, timezone = ?,
        sync_seq = ?, updated_at = ?, field_clocks_json = ?
       WHERE id = ? AND version = ?`,
      [
        nextVersion,
        nextName,
        nextCity,
        nextBirthdate,
        nextGender,
        nextUnits,
        nextWeightUnits,
        nextCurrency,
        nextHeight,
        nextMaxHr,
        nextFtp,
        nextLang,
        nextFirstDay,
        nextTz,
        seq,
        nowIso,
        serializeFieldClocks(clocks),
        LOCAL_USER_ID,
        row.version,
      ],
    )
    if (res.changes !== 1) return preconditionFailedResponse()
    const updated = await getLocalProfileRow(ctx)
    return versionedJsonResponse(await buildUserMeDto(ctx, updated), updated.version)
  }

  // Privacy settings
  if (method === 'PATCH' && path === '/profile/privacy') {
    const row = await getLocalProfileRow(ctx)
    const privacy = parseJsonObject(row.privacy_json)
    const currentVer = Number(privacy.version ?? 1)
    const stale = checkIfMatch(request.headers, currentVer)
    if (stale) return stale

    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const nextPrivacy = { ...privacy, ...body, version: currentVer + 1 }
    const seq = await ctx.db.nextSyncSeq()
    const stamp = await ctx.db.tickHlc()
    const clocks = stampFieldClocks(parseFieldClocks(row.field_clocks_json), ['privacy'], stamp)
    const res = await ctx.db.execute(
      'UPDATE user_profile SET privacy_json = ?, sync_seq = ?, updated_at = ?, field_clocks_json = ? WHERE id = ? AND privacy_json = ?',
      [
        JSON.stringify(nextPrivacy),
        seq,
        new Date().toISOString(),
        serializeFieldClocks(clocks),
        LOCAL_USER_ID,
        row.privacy_json,
      ],
    )
    if (res.changes !== 1) return preconditionFailedResponse()
    return versionedJsonResponse(nextPrivacy, currentVer + 1)
  }

  // Profile photo
  if (method === 'PUT' && path === '/profile/photo') {
    const form = await readFormData(request)
    const file = asUploadedFile(form.get('file'))
    if (!file) {
      return problemResponse(422, 'validation-failed', 'Missing profile photo file')
    }
    const bytes = new Uint8Array(await file.arrayBuffer())
    const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg'
    const stored = await ctx.db.writeMediaFile(bytes, ext)
    await updateProfilePhoto(ctx, stored.path)
    return jsonResponse({
      photo_path: await resolveLocalMediaUrl(ctx, stored.path, file.type || 'image/jpeg'),
    })
  }
  if (method === 'DELETE' && path === '/profile/photo') {
    await updateProfilePhoto(ctx, null)
    return new Response(null, { status: 204 })
  }

  // Default gear
  if (method === 'GET' && path === '/profile/default-gear') {
    const row = await getLocalProfileRow(ctx)
    const dg = parseJsonObject(row.default_gear_json)
    const version = Number(dg.version ?? 1)
    return versionedJsonResponse(dg, version)
  }
  if (method === 'PATCH' && path === '/profile/default-gear') {
    const row = await getLocalProfileRow(ctx)
    const dg = parseJsonObject(row.default_gear_json)
    const version = Number(dg.version ?? 1)
    const stale = checkIfMatch(request.headers, version)
    if (stale) return stale

    const body = (await readJsonBody<Record<string, unknown>>(request)) ?? {}
    const nextDg = { ...dg, ...body, version: version + 1 }
    const seq = await ctx.db.nextSyncSeq()
    const clocks = stampFieldClocks(
      parseFieldClocks(row.field_clocks_json),
      ['default_gear'],
      await ctx.db.tickHlc(),
    )
    const res = await ctx.db.execute(
      'UPDATE user_profile SET default_gear_json = ?, sync_seq = ?, updated_at = ?, field_clocks_json = ? WHERE id = ? AND default_gear_json = ?',
      [
        JSON.stringify(nextDg),
        seq,
        new Date().toISOString(),
        serializeFieldClocks(clocks),
        LOCAL_USER_ID,
        row.default_gear_json,
      ],
    )
    if (res.changes !== 1) return preconditionFailedResponse()
    return versionedJsonResponse(nextDg, version + 1)
  }

  // User public profile & overview
  const userOverviewMatch = /^\/users\/([^/]+)\/overview$/.exec(path)
  if (method === 'GET' && userOverviewMatch) {
    const profile = await getLocalProfileRow(ctx)
    const anchor = search.get('date') || todayLocalDate(profile.timezone)
    const weekStart = startOfWeekIso(anchor, profile.first_day_of_week)
    const weekEnd = addDaysIsoDate(weekStart, 7)
    const monthStart = `${anchor.slice(0, 7)}-01`
    const monthDate = new Date(`${monthStart}T00:00:00Z`)
    monthDate.setUTCMonth(monthDate.getUTCMonth() + 1)
    const monthEnd = monthDate.toISOString().slice(0, 10)

    const [weekRes, monthRes] = await Promise.all([
      computeActivityStatsForRange(ctx, weekStart, weekEnd),
      computeActivityStatsForRange(ctx, monthStart, monthEnd),
    ])

    return jsonResponse({
      user: await buildPublicUserDto(ctx, profile),
      week_stats: weekRes.stats,
      month_stats: monthRes.stats,
      month_activity_count: monthRes.count,
      followers_count: null,
      following_count: null,
    })
  }

  const userStatsMatch = /^\/users\/([^/]+)\/activities\/stats$/.exec(path)
  if (method === 'GET' && userStatsMatch) {
    const profile = await getLocalProfileRow(ctx)
    const period = search.get('period') || 'week'
    const anchor = search.get('date') || todayLocalDate(profile.timezone)
    let startDate: string
    let endDateExclusive: string
    if (period === 'month') {
      startDate = `${anchor.slice(0, 7)}-01`
      const d = new Date(`${startDate}T00:00:00Z`)
      d.setUTCMonth(d.getUTCMonth() + 1)
      endDateExclusive = d.toISOString().slice(0, 10)
    } else {
      startDate = startOfWeekIso(anchor, profile.first_day_of_week)
      endDateExclusive = addDaysIsoDate(startDate, 7)
    }
    const { stats } = await computeActivityStatsForRange(ctx, startDate, endDateExclusive)
    return jsonResponse(stats)
  }

  const userProfileMatch = /^\/users\/([^/]+)$/.exec(path)
  if (method === 'GET' && userProfileMatch) {
    const profile = await getLocalProfileRow(ctx)
    return jsonResponse(await buildPublicUserDto(ctx, profile))
  }

  // Empty fallbacks for server-only lists in single-user local mode
  if (
    method === 'GET' &&
    (path === '/api-keys' || path === '/users/me/api-keys' || path === '/profile/api-keys')
  ) {
    return jsonResponse(buildPage([], 1, 50))
  }

  return null
}

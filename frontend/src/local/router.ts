/**
 * Local API dispatcher routing `/api/v1/*` HTTP requests to on-device SQLite handlers.
 */

import type { LocalDatabase } from './db/database'
import {
  handleActivityRoutes,
  ingestActivityFileBytes,
  type IngestFileResult,
} from './handlers/activities'
import { handleAnalyticsRoutes } from './handlers/analytics'
import {
  bulkImportArchiveBytes,
  type BulkImportArchiveResult,
  handleBulkImportRoutes,
} from './handlers/bulkImport'
import { type LocalEngineContext, problemResponse, withLocalWrite } from './handlers/httpHelpers'
import { handleProfileAndAuthRoutes, transferProfile } from './handlers/profile'
import { handleResourceRoutes } from './handlers/resources'

const API_PREFIX = '/api/v1'

export class LocalApiEngine {
  readonly context: LocalEngineContext

  constructor(readonly db: LocalDatabase) {
    this.context = {
      db,
      jobs: new Map(),
      mediaUrls: new Map(),
    }
  }

  /** Directly ingests an activity file from native "Open with VeloTrace" / Share intents. */
  async ingestFile(
    bytes: Uint8Array,
    filename: string,
    options?: { transferBytes?: boolean },
  ): Promise<IngestFileResult> {
    return ingestActivityFileBytes(this.context, bytes, filename, options)
  }

  /** Directly ingests a `.zip` archive (auto-detecting Strava vs generic) from native open-with intents. */
  async ingestArchive(
    archive: Uint8Array | Blob,
    filename: string,
    source: 'strava' | 'generic' | 'auto' = 'auto',
  ): Promise<BulkImportArchiveResult> {
    return bulkImportArchiveBytes(this.context, archive, filename, source)
  }

  /** Restores a native share in place and records the same job the profile card follows. */
  async importProfileBackup(zipSource: Uint8Array | Blob, filename: string) {
    const result = await transferProfile(
      this.context,
      { source: zipSource, filename },
      'profile_import',
    )
    if (result instanceof Response || result.kind !== 'profile_import') {
      throw new Error('Profile import already in progress')
    }
    return result
  }

  /** Dispatches a single `/api/v1/*` request and returns an OpenAPI-compatible `Response`. */
  async handleRequest(request: Request): Promise<Response> {
    const parsedUrl = new URL(request.url, 'http://local.velotrace')
    const pathname = parsedUrl.pathname
    const apiIdx = pathname.indexOf(API_PREFIX)
    if (apiIdx < 0) {
      return problemResponse(404, 'not-found', 'Not an API route')
    }

    const subPath = pathname.slice(apiIdx + API_PREFIX.length) || '/'
    const method = request.method.toUpperCase()
    const search = parsedUrl.searchParams

    const dispatch = async (ctx: LocalEngineContext) => {
      const response =
        (await handleProfileAndAuthRoutes(ctx, method, subPath, search, request)) ??
        (await handleAnalyticsRoutes(ctx, method, subPath, search, request)) ??
        (await handleBulkImportRoutes(ctx, method, subPath, search, request)) ??
        (await handleActivityRoutes(ctx, method, subPath, search, request)) ??
        (await handleResourceRoutes(ctx, method, subPath, search, request))

      if (response) return response
      return problemResponse(
        404,
        'not-found',
        `Local mobile endpoint not implemented: ${method} ${subPath}`,
      )
    }

    try {
      // Transfer jobs claim their slot before queuing writes. The background ZIP job
      // outlives its HTTP response, so each file acquires its own lock.
      const transfer =
        method === 'POST' &&
        ['/profile/export', '/profile/import', '/activities/bulk-import'].includes(subPath)
      if (method === 'GET' || transfer) return await dispatch(this.context)
      return await withLocalWrite(this.context, dispatch)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return problemResponse(500, 'internal-error', message)
    }
  }
}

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
import { type LocalEngineContext, problemResponse } from './handlers/httpHelpers'
import { handleProfileAndAuthRoutes } from './handlers/profile'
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
  async ingestFile(bytes: Uint8Array, filename: string): Promise<IngestFileResult> {
    return ingestActivityFileBytes(this.context, bytes, filename)
  }

  /** Directly ingests a `.zip` archive (auto-detecting Strava vs generic) from native open-with intents. */
  async ingestArchive(
    bytes: Uint8Array,
    filename: string,
    source: 'strava' | 'generic' | 'auto' = 'auto',
  ): Promise<BulkImportArchiveResult> {
    return bulkImportArchiveBytes(this.context, bytes, filename, source)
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

    try {
      const response =
        (await handleProfileAndAuthRoutes(this.context, method, subPath, search, request)) ??
        (await handleAnalyticsRoutes(this.context, method, subPath, search, request)) ??
        (await handleBulkImportRoutes(this.context, method, subPath, search, request)) ??
        (await handleActivityRoutes(this.context, method, subPath, search, request)) ??
        (await handleResourceRoutes(this.context, method, subPath, search, request))

      if (response) return response
      return problemResponse(
        404,
        'not-found',
        `Local mobile endpoint not implemented: ${method} ${subPath}`,
      )
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return problemResponse(500, 'internal-error', message)
    }
  }
}

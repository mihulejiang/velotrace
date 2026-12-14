import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

import { fetchPowerCurve, fetchTrainingLoad } from '@/features/training/services/training'
import { windowStart } from '@/features/training/utils/trainingWindow'

const requested: string[] = []
vi.mock('@/services/http', () => ({
  apiFetch: vi.fn<(path: string) => Promise<object>>(async (path) => {
    requested.push(`GET /api/v1${path}`)
    return {}
  }),
}))

/** The demo day: `DEMO_NOW` in `src/demo/install.ts`. */
const DEMO_DAY = '2026-12-04'
const manifest: Record<string, unknown> = JSON.parse(
  readFileSync(join(process.cwd(), 'demo', 'fixtures', 'manifest.json'), 'utf8'),
)

// A request missing from the recording is answered with another window's data, so the page shows the wrong rides.
describe('demo training fixtures', () => {
  it('hold every training-load window the training page asks for', async () => {
    for (const days of [90, 180, 365]) {
      requested.length = 0
      await fetchTrainingLoad({ startDate: windowStart(days, DEMO_DAY), endDate: DEMO_DAY })
      expect(manifest).toHaveProperty([requested[0]!])
    }
  })

  it('hold every power-curve window the training page asks for', async () => {
    for (const startDate of [windowStart(90, DEMO_DAY), windowStart(365, DEMO_DAY), null]) {
      requested.length = 0
      await fetchPowerCurve({ startDate })
      expect(manifest).toHaveProperty([requested[0]!])
    }
  })
})

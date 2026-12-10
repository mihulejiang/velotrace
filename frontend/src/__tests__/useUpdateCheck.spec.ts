import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref, toValue, type MaybeRefOrGetter } from 'vue'

const enabledFlags: MaybeRefOrGetter<boolean>[] = []

vi.mock('@tanstack/vue-query', () => ({
  useQuery: (options: { enabled: MaybeRefOrGetter<boolean> }) => {
    enabledFlags.push(options.enabled)
    return { data: ref(undefined) }
  },
}))
vi.mock('@/features/auth/composables/useCurrentUser', () => ({ useIsAdmin: () => ref(true) }))

import { useUpdateCheck } from '@/features/core/composables/useUpdateCheck'

describe('useUpdateCheck', () => {
  afterEach(() => {
    enabledFlags.length = 0
    window.env = undefined
    vi.unstubAllEnvs()
  })

  it('checks GitHub releases for an admin of a server-hosted web app', () => {
    useUpdateCheck()
    expect(toValue(enabledFlags[0])).toBe(true)
  })

  it('never checks in the online demo, whose recorded version is not a deployment to update', () => {
    vi.stubEnv('VITE_DEMO', 'true')
    useUpdateCheck()
    expect(enabledFlags.map((flag) => toValue(flag))).toEqual([false, false, false])
  })
})

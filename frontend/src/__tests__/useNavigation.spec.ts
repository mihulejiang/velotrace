import { describe, expect, it, vi } from 'vitest'

import { useNavigation, isNavActive } from '@/composables/useNavigation'

const mocks = vi.hoisted(() => ({ auth: { isAuthenticated: true } }))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/features/auth/stores/auth', () => ({
  useAuthStore: () => mocks.auth,
}))

describe('useNavigation', () => {
  it('uses the same four destinations on desktop and mobile', () => {
    mocks.auth.isAuthenticated = true
    const { primaryLinks } = useNavigation()
    expect(primaryLinks.value.map((link) => link.name)).toEqual([
      'home',
      'heatmap',
      'summary',
      'training',
    ])
    expect(primaryLinks.value[1]?.query).toEqual({ mode: 'lines3d' })
    expect(isNavActive('home', 'activities')).toBe(true)
    expect(isNavActive('home', 'activity')).toBe(true)
    expect(isNavActive('home', 'heatmap')).toBe(false)
    expect(isNavActive('heatmap', 'heatmap')).toBe(true)
  })

  it('shows nothing to signed-out visitors', () => {
    mocks.auth.isAuthenticated = false
    expect(useNavigation().primaryLinks.value).toEqual([])
  })
})

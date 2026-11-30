import { describe, expect, it, vi } from 'vitest'

import { useNavigation } from '@/composables/useNavigation'

const mocks = vi.hoisted(() => ({ auth: { isAuthenticated: true } }))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

vi.mock('@/features/auth/stores/auth', () => ({
  useAuthStore: () => mocks.auth,
}))

describe('useNavigation', () => {
  it('puts the ride pages at the top level and leaves health to the account menus', () => {
    mocks.auth.isAuthenticated = true
    const { primaryLinks } = useNavigation()
    expect(primaryLinks.value.map((link) => link.name)).toEqual([
      'activities',
      'heatmap',
      'summary',
      'training',
      'gears',
      'search',
    ])
    expect(primaryLinks.value.every((link) => !link.children)).toBe(true)
  })

  it('shows nothing to signed-out visitors', () => {
    mocks.auth.isAuthenticated = false
    expect(useNavigation().primaryLinks.value).toEqual([])
  })
})

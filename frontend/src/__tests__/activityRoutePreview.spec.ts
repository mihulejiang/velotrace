import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'

import ActivityRoutePreview from '@/features/activities/components/ActivityRoutePreview.vue'
import { apiFetch } from '@/services/http'

vi.mock('@/services/http', () => ({ apiFetch: vi.fn<typeof apiFetch>() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

describe('activity route preview', () => {
  it.each([
    { breaks: undefined, expected: 'MLLL' },
    { breaks: [2], expected: 'MLML' },
  ])('renders the GPS subpaths for $breaks', async ({ breaks, expected }) => {
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private callback: ResizeObserverCallback) {}
        observe() {
          this.callback(
            [{ contentRect: { width: 300, height: 200 } } as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          )
        }
        disconnect() {}
      },
    )
    vi.mocked(apiFetch).mockResolvedValue({
      points: [
        [116, 40],
        [116.01, 40],
        [116.04, 40.01],
        [116.05, 40],
      ],
      breaks,
    })
    const wrapper = mount(ActivityRoutePreview, {
      props: { activityId: 'ride', variant: 'thumb' },
      global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] },
    })
    await flushPromises()
    expect(wrapper.findAll('path').map((p) => p.attributes('d')?.replace(/[^ML]/g, ''))).toEqual([
      expected,
      expected,
    ])
  })
})

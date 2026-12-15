import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { mount } from '@vue/test-utils'
import { h, ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { setImageSourceResolver } from '@/components/ui/image/imageSource'
import HeatmapGallery from '@/features/heatmap/components/HeatmapGallery.vue'
import PhotoLightbox from '@/features/heatmap/components/PhotoLightbox.vue'
import { usePhotoGallery } from '@/features/heatmap/composables/usePhotoGallery'
import type { FootprintPhoto } from '@/features/heatmap/types'
import i18n from '@/i18n'

const photos: FootprintPhoto[] = [
  {
    id: 'p1',
    latitude: 40,
    longitude: 116,
    takenAt: null,
    takenLocal: null,
    activityId: null,
    activityName: null,
    url: '/full.jpg',
    thumbUrl: '/thumb.jpg',
    width: null,
    height: null,
  },
]

describe('footprint photo sources', () => {
  beforeEach(() => setImageSourceResolver((src) => '/proxy' + src))
  afterEach(() => setImageSourceResolver((src) => src))

  it('resolves the gallery cover, selected group, ride strip and compact cover', async ({
    onTestFinished,
  }) => {
    const compact = ref(false)
    const wrapper = mount(
      {
        setup() {
          const gallery = usePhotoGallery(photos, [], false)
          return () =>
            h(HeatmapGallery, {
              gallery,
              loading: false,
              error: false,
              truncated: false,
              compact: compact.value,
              formatDistance: String,
            })
        },
      },
      {
        global: { plugins: [i18n, [VueQueryPlugin, { queryClient: new QueryClient() }]] },
      },
    )
    onTestFinished(() => wrapper.unmount())
    const sources = () => wrapper.findAll('img').map((image) => image.attributes('src'))
    expect(sources()).toEqual(['/proxy/thumb.jpg'])
    await wrapper.get('img').trigger('click')
    expect(sources()).toEqual(['/proxy/thumb.jpg', '/proxy/thumb.jpg'])
    compact.value = true
    await wrapper.vm.$nextTick()
    expect(sources()).toEqual(['/proxy/thumb.jpg'])
  })

  it('resolves the full image in the lightbox', ({ onTestFinished }) => {
    const wrapper = mount(PhotoLightbox, {
      props: { photos, index: 0 },
      global: { plugins: [i18n], stubs: { teleport: true } },
    })
    onTestFinished(() => wrapper.unmount())
    expect(wrapper.get('img').attributes('src')).toBe('/proxy/full.jpg')
  })
})

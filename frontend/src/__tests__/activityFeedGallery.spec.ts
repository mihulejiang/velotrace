import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityPhotoViewer from '@/features/activities/components/ActivityPhotoViewer.vue'

const images = Array.from({ length: 8 }, (_, i) => ({
  id: String(i),
  url: '/photo-' + i,
  activityId: 'one',
}))
const media = ref(images)
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useActivityMediaQuery: () => ({ data: media }),
  useDeleteActivityMediaMutation: () => ({ isPending: ref(false) }),
}))

function gallery(feed: boolean, isOwner = true) {
  return mount(ActivityGallery, {
    props: { points: [], activityId: 'one', feed, isOwner },
    global: { plugins: [i18n], stubs: { ActivityPhotoViewer: true, ConfirmDialog: true } },
  })
}
beforeEach(() => {
  media.value = images
})
describe('feed photo previews', () => {
  it('limits the preview, opens the clicked original, and stays in range after removal', async () => {
    const wrapper = gallery(true)
    const tiles = wrapper.findAll('button')
    expect(tiles).toHaveLength(5)
    expect(tiles[4]!.text()).toContain('+3')
    await tiles[2]!.trigger('click')
    const viewer = wrapper.getComponent(ActivityPhotoViewer)
    expect(viewer.props('index')).toBe(2)
    expect(viewer.props('canDelete')).toBe(true)
    expect(viewer.props('photos')).toHaveLength(8)
    viewer.vm.$emit('update:index', 7)
    media.value = images.slice(0, 7)
    await wrapper.vm.$nextTick()
    expect(viewer.props('index')).toBe(6)
    media.value = []
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(ActivityPhotoViewer).exists()).toBe(false)
    expect(wrapper.find('button').exists()).toBe(false)
    wrapper.unmount()
  })
  it('shows a single photo without a counter or owner actions for a visitor', async () => {
    media.value = images.slice(0, 1)
    const wrapper = gallery(true, false)
    expect(wrapper.text()).not.toContain('+')
    await wrapper.get('button').trigger('click')
    expect(wrapper.getComponent(ActivityPhotoViewer).props('canDelete')).toBe(false)
    wrapper.unmount()
  })
  it('keeps the existing slide controls in activity detail', async () => {
    const wrapper = gallery(false)
    expect(wrapper.findAll('img')).toHaveLength(8)
    const next = wrapper.get(
      'button[aria-label="' + i18n.global.t('activities.gallery.next') + '"]',
    )
    await next.trigger('click')
    expect(wrapper.get('[aria-hidden=false] img').attributes('src')).toContain('photo-1')
    wrapper.unmount()
  })
})

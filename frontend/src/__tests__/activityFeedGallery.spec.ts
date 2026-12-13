import { ref } from 'vue'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { ConfirmDialog } from '@/components/ui/confirm-dialog'
import ActivityGallery from '@/features/activities/components/ActivityGallery.vue'
import ActivityPhotoViewer from '@/features/activities/components/ActivityPhotoViewer.vue'
import { buildAlignedTrack } from '@/features/activities/utils/trackTelemetry'

const mapModule = vi.hoisted(() => ({
  loads: 0,
  mount: vi.fn<() => void>(),
  report: vi.fn<(error: unknown, context: { scope: string }) => void>(),
}))
vi.mock('@/composables/useTelemetry', () => ({
  useTelemetry: () => ({ captureError: mapModule.report }),
}))
vi.mock('@/features/activities/components/Activity3DMap.vue', () => {
  mapModule.loads++
  return {
    __esModule: true,
    default: {
      name: 'Activity3DMap',
      setup: () => mapModule.mount(),
      props: ['photoCount', 'expanded', 'replay'],
      template: '<div />',
    },
  }
})

const initialLoads = mapModule.loads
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
    global: {
      plugins: [i18n],
      stubs: { ActivityPhotoViewer: true, ConfirmDialog: true },
    },
  })
}
beforeEach(() => {
  media.value = images
})
describe('activity gallery', () => {
  it('imports the gallery without the interactive map module', () => {
    expect(initialLoads).toBe(0)
  })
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
  it('keeps the original photo in view when other photos are removed or reordered', async () => {
    const wrapper = gallery(true)
    await wrapper.findAll('button')[2]!.trigger('click')
    const viewer = wrapper.getComponent(ActivityPhotoViewer)
    media.value = images.slice(1)
    await wrapper.vm.$nextTick()
    expect(viewer.props('index')).toBe(1)
    media.value = [...images].reverse()
    await wrapper.vm.$nextTick()
    expect(viewer.props('index')).toBe(5)
    wrapper.unmount()
  })
  it('opens even a failed preview for a full-size retry and disables native image dragging', async () => {
    const wrapper = gallery(true)
    const tile = wrapper.get('button')
    const preview = tile.get('img')
    expect(preview.attributes('draggable')).toBe('false')
    await preview.trigger('error')
    expect(tile.find('svg').exists()).toBe(true)
    await tile.trigger('click')
    expect(wrapper.getComponent(ActivityPhotoViewer).props('index')).toBe(0)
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
  it.each([true, false])(
    'keeps the map in place while viewing photos (owner %s)',
    async (owner) => {
      const wrapper = gallery(false, owner)
      const points = [
        { lat: 40, lng: 116 },
        { lat: 40, lng: 116.01 },
      ]
      const telemetry = buildAlignedTrack([
        {
          id: 'm',
          streamType: 'map',
          hrZones: null,
          waypoints: points.map(({ lat, lng }) => ({ lat, lon: lng })),
        },
      ])
      await wrapper.setProps({ points, telemetry })
      await vi.dynamicImportSettled()
      expect(mapModule.loads).toBe(1)
      const map = wrapper.getComponent({ name: 'Activity3DMap' })
      map.vm.$emit('routeReady')
      expect(wrapper.emitted('routeReady')).toEqual([[]])
      expect(map.props('photoCount')).toBe(8)
      expect(wrapper.find('.rounded-card').exists()).toBe(true)
      expect(wrapper.find('img, button').exists()).toBe(false)
      map.vm.$emit('expand')
      expect(wrapper.emitted('expand')).toEqual([[]])
      await wrapper.setProps({ expanded: true })
      expect(wrapper.find('.rounded-card').exists()).toBe(false)
      expect(map.props('expanded')).toBe(true)
      expect(map.props('replay')).toBe(false)
      map.vm.$emit('photos')
      await wrapper.vm.$nextTick()
      const viewer = wrapper.getComponent(ActivityPhotoViewer)
      expect(viewer.props('index')).toBe(0)
      expect(viewer.props('canDelete')).toBe(owner)
      viewer.vm.$emit('update:index', 3)
      viewer.vm.$emit('close')
      await wrapper.vm.$nextTick()
      map.vm.$emit('photos')
      await wrapper.vm.$nextTick()
      const reopened = wrapper.getComponent(ActivityPhotoViewer)
      expect(reopened.props('index')).toBe(3)
      if (owner) reopened.vm.$emit('delete', images[3]!)
      await wrapper.vm.$nextTick()
      expect(wrapper.findComponent(ConfirmDialog).exists()).toBe(owner)
      if (owner) wrapper.getComponent(ConfirmDialog).vm.$emit('update:open', false)
      media.value = []
      await wrapper.vm.$nextTick()
      expect(wrapper.findComponent(ActivityPhotoViewer).exists()).toBe(false)
      expect(map.props('photoCount')).toBe(0)
      map.vm.$emit('replay')
      expect(wrapper.emitted('replay')).toEqual([[]])
      await wrapper.setProps({ replay: true })
      expect(map.props('replay')).toBe(true)
      expect(wrapper.getComponent({ name: 'Activity3DMap' }).element).toBe(map.element)
      wrapper.unmount()
    },
  )
  it('replaces the entry preview with a recoverable map error and keeps photos accessible', async () => {
    const wrapper = gallery(false)
    const error = new TypeError('Failed to fetch dynamically imported module: Activity3DMap.js')
    mapModule.mount.mockImplementationOnce(() => {
      throw error
    })
    await wrapper.setProps({
      points: [{ lat: 40, lng: 116 }],
      telemetry: buildAlignedTrack([
        { id: 'm', streamType: 'map', hrZones: null, waypoints: [{ lat: 40, lon: 116 }] },
      ]),
    })
    await vi.dynamicImportSettled()
    expect(wrapper.emitted('mapLoadError')).toEqual([[]])
    expect(wrapper.emitted('routeReady')).toBeUndefined()
    expect(mapModule.report).toHaveBeenCalledWith(error, { scope: 'Activity3DMap' })
    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain(i18n.global.t('app.configError.reload'))
    await alert.get('button:last-child').trigger('click')
    expect(wrapper.getComponent(ActivityPhotoViewer).props('index')).toBe(0)
    wrapper.unmount()
  })
  it('keeps the existing slide controls in activity detail without an interactive map', async () => {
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

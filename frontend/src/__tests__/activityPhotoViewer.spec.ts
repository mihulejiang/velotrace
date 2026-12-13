import { afterEach, describe, expect, it } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'

import i18n from '@/i18n'
import ActivityPhotoViewer from '@/features/activities/components/ActivityPhotoViewer.vue'

const photos = Array.from({ length: 7 }, (_, i) => ({
  id: String(i),
  url: `/photo-${i}.jpg`,
  activityId: 'ride',
}))
const trigger = document.createElement('button')
let cleanup: () => void
async function open(index: number, canDelete = false) {
  document.body.append(trigger)
  trigger.focus()
  const wrapper = mount(ActivityPhotoViewer, {
    attachTo: document.body,
    props: { photos, index, canDelete },
    global: { plugins: [i18n] },
  })
  cleanup = () => wrapper.unmount()
  await flushPromises()
  const dialog = new DOMWrapper(document.querySelector<HTMLElement>('[role=dialog]')!)
  return { wrapper, dialog }
}
afterEach(() => {
  cleanup()
  trigger.remove()
})

describe('activity photo viewer', () => {
  it('shows the requested photo, only loads its neighbours and keeps deletion owner-only', async () => {
    const { wrapper, dialog } = await open(3)
    expect(dialog.text()).toContain('4 / 7')
    expect(dialog.findAll('img').map((node) => node.attributes('src'))).toEqual([
      '/photo-2.jpg',
      '/photo-3.jpg',
      '/photo-4.jpg',
    ])
    expect(dialog.findAll('img').map((node) => node.attributes('fetchpriority'))).toEqual([
      'low',
      'high',
      'low',
    ])
    const remove = `[aria-label="${i18n.global.t('activities.media.deleteTitle')}"]`
    expect(dialog.find(remove).exists()).toBe(false)
    await wrapper.setProps({ canDelete: true })
    await dialog.get(remove).trigger('click')
    expect(wrapper.emitted('delete')).toEqual([[photos[3]]])
  })

  it('lets the viewer retry a missing image in place', async () => {
    const { dialog } = await open(2)
    const current = dialog.get('[aria-hidden="false"]')
    await current.get('img').trigger('error')
    const retry = current.get('button')
    expect(retry.text()).toBe(i18n.global.t('app.error.retry'))
    await retry.trigger('click')
    expect(current.get('img').attributes('src')).toBe('/photo-2.jpg')
    await current.get('img').trigger('load')
    expect(current.attributes('aria-busy')).toBe('false')
  })

  it('respects bounds, responds to arrow keys, and returns focus on close', async () => {
    const { wrapper, dialog } = await open(0)
    const close = dialog.get(`[aria-label="${i18n.global.t('activities.gallery.close')}"]`)
    await close.trigger('keydown', { key: 'ArrowLeft' })
    await close.trigger('keydown', { key: 'ArrowRight' })
    await wrapper.setProps({ index: 6 })
    await close.trigger('keydown', { key: 'ArrowRight' })
    await close.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.emitted('update:index')).toEqual([[1], [5]])
    await close.trigger('click')
    await flushPromises()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(document.activeElement).toBe(trigger)
  })

  it('uses the release position and locks a horizontal drag even if the finger drifts', async () => {
    const { wrapper, dialog } = await open(2)
    const image = dialog.get('[src="/photo-2.jpg"]')
    const start = { clientX: 120, clientY: 80 }
    await image.trigger('touchstart', { touches: [start] })
    await image.trigger('touchmove', { touches: [{ clientX: 52, clientY: 80 }] })
    await image.trigger('touchend', { changedTouches: [start] })
    expect(wrapper.emitted('update:index')).toBeUndefined()
    await image.trigger('touchstart', { touches: [start] })
    await image.trigger('touchmove', { touches: [{ clientX: 100, clientY: 80 }] })
    await image.trigger('touchmove', { touches: [{ clientX: 89, clientY: 112 }] })
    await image.trigger('touchend', { changedTouches: [{ clientX: 54, clientY: 96 }] })
    expect(wrapper.emitted('update:index')).toEqual([[3]])
  })

  it('dismisses on a deliberate downward drag, ignoring cancelled and short drags', async () => {
    const { wrapper, dialog } = await open(2)
    const image = dialog.get('[src="/photo-2.jpg"]')
    const start = { clientX: 120, clientY: 80 }
    const pull = async (dy: number, event = 'touchend') => {
      const end = { clientX: 112, clientY: start.clientY + dy }
      await image.trigger('touchstart', { touches: [start] })
      await image.trigger('touchmove', { touches: [end] })
      await image.trigger(event, { changedTouches: [end] })
      await flushPromises()
    }
    await pull(140, 'touchcancel')
    await pull(35)
    await pull(-145)
    expect(wrapper.emitted('close')).toBeUndefined()
    await pull(120)
    expect(wrapper.emitted('update:index')).toBeUndefined()
    expect(wrapper.emitted('close')).toHaveLength(1)
    expect(document.activeElement).toBe(trigger)
  })

  it('turns pages on horizontal swipes, ignoring diagonal movement and pinches', async () => {
    const { wrapper, dialog } = await open(2)
    const image = dialog.get('[src="/photo-2.jpg"]')
    const start = { clientX: 120, clientY: 80 }
    const swipe = async (clientX: number, clientY: number, touches = [start]) => {
      await image.trigger('touchstart', { touches })
      await image.trigger('touchmove', { touches: [{ clientX, clientY }] })
      await image.trigger('touchend', { changedTouches: [{ clientX, clientY }] })
    }
    await swipe(90, 80)
    await swipe(60, 135)
    await swipe(200, 80, [start, start])
    await image.trigger('touchstart', { touches: [start] })
    await image.trigger('touchmove', { touches: [{ clientX: 119, clientY: 83 }] })
    await image.trigger('touchmove', { touches: [{ clientX: 52, clientY: 83 }] })
    await image.trigger('touchend')
    await swipe(200, 82)
    expect(wrapper.emitted('update:index')).toEqual([[3], [1]])
  })
})

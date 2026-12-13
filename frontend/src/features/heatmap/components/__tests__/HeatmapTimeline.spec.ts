import { mount } from '@vue/test-utils'
import { describe, it, expect, vi } from 'vitest'
import HeatmapTimeline from '../HeatmapTimeline.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (s: string) => s, locale: { value: 'en-US' } }),
}))
const times = [3, 12, 26].map((day) => Date.UTC(2026, 10, day, 9))
const props = {
  rides: times.map((time) => ({
    time,
    ride: { distance: 1000, startTime: new Date(time).toISOString(), timezone: null },
  })),
  index: null,
  playing: false,
  label: 'November',
}
describe('phone timeline', () => {
  it('uses the recorded calendar day for fixed-offset labels and month ticks', () => {
    const startTime = '2026-12-31T21:00:00Z'
    const rides = ['UTC', 'UTC+05:30'].map((timezone) => ({
      time: Date.parse(startTime),
      ride: { startTime, timezone, distance: 1000 },
    }))
    const wrapper = mount(HeatmapTimeline, { props: { ...props, rides, compact: true } })
    expect(wrapper.text()).toContain('1/1/27')
    expect(wrapper.get<HTMLElement>('.major-tick').element.style.left).toBe('50%')
    expect(wrapper.findAll('div[aria-hidden="true"] > span').map((item) => item.text())).toEqual(
      expect.arrayContaining(['12/31', '1/1']),
    )
    wrapper.unmount()
  })

  it('shares the map date for rides with no recorded time zone', () => {
    const rides = ['2026-12-31T23:30:00Z', '2027-01-01T00:30:00Z'].map((startTime) => ({
      time: Date.parse(startTime),
      ride: { startTime, timezone: null, distance: 1000 },
    }))
    const wrapper = mount(HeatmapTimeline, { props: { ...props, rides, compact: true } })
    expect(wrapper.text()).toContain('1/1/27')
    expect(wrapper.get<HTMLElement>('.major-tick').element.style.left).toBe('50%')
    wrapper.unmount()
  })

  it('marks local month boundaries and reads the selected ride in the current display units', async () => {
    const startTime = '2026-11-30T18:00:00Z'
    const rides = ['America/Los_Angeles', 'Asia/Shanghai'].map((timezone, i) => ({
      time: Date.parse(startTime),
      ride: { startTime, timezone, distance: 1000 * (i + 1) },
    }))
    const wrapper = mount(HeatmapTimeline, {
      props: {
        ...props,
        rides,
        index: 0,
        formatDistance: (meters: number) => (meters / 1609.344).toFixed(2) + ' mi',
      },
    })
    expect(wrapper.get<HTMLElement>('.major-tick').element.style.left).toBe('50%')
    expect(wrapper.text()).toContain('0.62 mi')
    expect(wrapper.get('[role=slider]').attributes('aria-valuetext')).toContain('0.62 mi')
    await wrapper.setProps({ index: 1 })
    expect(wrapper.text()).toContain('1.24 mi')
    await wrapper.setProps({ rides: props.rides })
    expect(wrapper.find('.major-tick').exists()).toBe(false)
    wrapper.unmount()
  })

  it('captures the dragging pointer and reports one release even when capture and focus are lost', async () => {
    const wrapper = mount(HeatmapTimeline, { props })
    const slider = wrapper.get('input')
    const capture = vi.fn<(id: number) => void>()
    Object.defineProperty(slider.element, 'setPointerCapture', { value: capture })
    await slider.trigger('pointerdown', { pointerId: 7, button: 2 })
    expect(wrapper.emitted('begin')).toBeUndefined()
    await slider.trigger('pointerdown', { pointerId: 11, button: 0 })
    expect(capture).toHaveBeenCalledWith(11)
    await slider.trigger('pointerup', { pointerId: 12 })
    expect(wrapper.emitted('end')).toBeUndefined()
    await slider.trigger('pointerup', { pointerId: 11 })
    await slider.trigger('lostpointercapture', { pointerId: 11 })
    await slider.trigger('blur')
    expect(wrapper.emitted('begin')).toEqual([[]])
    expect(wrapper.emitted('end')).toEqual([[]])
    wrapper.unmount()
  })

  it('treats repeated navigation keys as a single gesture and releases on focus loss', async () => {
    const wrapper = mount(HeatmapTimeline, { props })
    const slider = wrapper.get('input')
    await slider.trigger('keydown', { key: 'Tab' })
    await slider.trigger('keyup', { key: 'Tab' })
    expect(wrapper.emitted('begin')).toBeUndefined()
    expect(wrapper.emitted('end')).toBeUndefined()
    await slider.trigger('keydown', { key: 'Home' })
    await slider.trigger('keydown', { key: 'Home', repeat: true })
    await slider.trigger('keyup', { key: 'Home' })
    await slider.trigger('keydown', { key: 'End' })
    await slider.trigger('blur')
    await slider.trigger('keyup', { key: 'End' })
    expect(wrapper.emitted('begin')).toEqual([[], []])
    expect(wrapper.emitted('end')).toEqual([[], []])
    wrapper.unmount()
  })
  it('fits the full local date beside the count and reset in a landscape sheet', () => {
    const wrapper = mount(HeatmapTimeline, { props: { ...props, compact: true, index: 1 } })
    expect(wrapper.text()).toContain('11/12/26')
    expect(wrapper.text()).toContain('2 / 3')
    wrapper.unmount()
  })
  it('distinguishes the first and last dates in the same month', () => {
    const wrapper = mount(HeatmapTimeline, { props })
    expect(wrapper.text()).toContain('11/3')
    expect(wrapper.text()).toContain('11/26')
    wrapper.unmount()
  })
  it('labels each end in the timezone of the ride, even across calendar days', () => {
    const time = Date.parse('2026-12-01T18:00:00Z')
    const rides = ['America/Los_Angeles', 'Asia/Shanghai'].map((timezone, i) => ({
      time: time + i,
      ride: { distance: 1000, timezone, startTime: new Date(time + i).toISOString() },
    }))
    const wrapper = mount(HeatmapTimeline, { props: { ...props, rides } })
    expect(wrapper.text()).toContain('12/1')
    expect(wrapper.text()).toContain('12/2')
    wrapper.unmount()
  })
  it('scrubs within a ride and keeps the displayed progress in sync without losing the final ride', async () => {
    const wrapper = mount(HeatmapTimeline, { props })
    const slider = wrapper.get('input[type="range"]')
    expect(slider.attributes('max')).toBe('3')
    await slider.setValue('1.25')
    expect(wrapper.emitted('seek')).toEqual([[1.25]])
    wrapper.vm.setPosition(2.4)
    expect((slider.element as HTMLInputElement).valueAsNumber).toBeCloseTo(2.4)
    await wrapper.setProps({ index: 1 })
    await wrapper.get('[aria-label="activities.heatmap.showAll"]').trigger('click')
    expect(wrapper.emitted('update:index')).toEqual([[null]])
    wrapper.unmount()
  })

  it('moves one ride at a time with the keyboard like the desktop slider', async () => {
    const wrapper = mount(HeatmapTimeline, { props })
    const slider = wrapper.get('[role=slider]')
    await slider.trigger('keydown', { key: 'ArrowLeft' })
    await slider.trigger('keydown', { key: 'Home' })
    await slider.trigger('keydown', { key: 'End' })
    expect(wrapper.emitted('update:index')).toEqual([[1], [0], [null]])
    wrapper.unmount()
  })
  it('keeps native range navigation within a single filtered ride', async () => {
    const wrapper = mount(HeatmapTimeline, { props: { ...props, rides: props.rides.slice(0, 1) } })
    const slider = wrapper.get('input')
    for (const key of ['Home', 'ArrowRight', 'End']) {
      const press = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
      slider.element.dispatchEvent(press)
      expect(press.defaultPrevented).toBe(false)
      await slider.trigger('keyup', { key })
    }
    expect(wrapper.emitted('update:index')).toBeUndefined()
    expect(wrapper.emitted('end')).toHaveLength(3)
    wrapper.unmount()
  })
})

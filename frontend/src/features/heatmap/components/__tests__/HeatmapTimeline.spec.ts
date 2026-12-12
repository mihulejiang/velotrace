import { mount } from '@vue/test-utils'
import { describe, it, expect, vi } from 'vitest'
import HeatmapTimeline from '../HeatmapTimeline.vue'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (s: string) => s, locale: { value: 'en-US' } }),
}))
const times = [3, 12, 26].map((day) => new Date(2026, 10, day, 9).getTime())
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
})

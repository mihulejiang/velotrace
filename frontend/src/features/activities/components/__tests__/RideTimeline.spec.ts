import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import RideTimeline from '../RideTimeline.vue'

const points = [-30, null, 15, 60, 5].map((elevationM) => ({ elevationM }))
const props = { points, progress: 1.5, label: 'Track position', reading: '1.2 km' }

describe('ride replay timeline', () => {
  it('marks each photo sample once, even without elevation, and never adds out-of-range marks', async () => {
    const wrapper = mount(RideTimeline, {
      props: { ...props, photoIndices: [-1, 0, 2, 2, 4, 5, NaN] },
    })
    const markers = () =>
      wrapper.findAll<HTMLElement>('.photo-mark').map(({ element }) => element.style.left)
    expect(markers()).toEqual(['0%', '50%', '100%'])
    expect(wrapper.findAll('.major-tick')).toHaveLength(3)
    await wrapper.setProps({ points: points.map(() => ({ elevationM: null })) })
    expect(markers()).toEqual(['0%', '50%', '100%'])
    await wrapper.setProps({ photoIndices: [] })
    expect(markers()).toEqual([])
    wrapper.unmount()
  })
  it('keeps gaps and fractional progress while native scrubbing steps through whole samples', async () => {
    const wrapper = mount(RideTimeline, { props })
    const slider = wrapper.get<HTMLInputElement>('input[type="range"]')
    expect(slider.attributes('aria-label')).toBe(props.label)
    expect(slider.attributes('aria-valuetext')).toBe(props.reading)
    expect(slider.element.max).toBe('4')
    expect(slider.element.step).toBe('1')
    const progress = () => slider.element.parentElement!.style.getPropertyValue('--progress')
    const bars = () => wrapper.findAll<HTMLElement>('.played-bars span')
    expect(progress()).toBe('37.5%')
    const heights = bars().map(({ element }) => parseFloat(element.style.height))
    expect(heights[0]).toBeGreaterThan(0)
    expect(heights[1]).toBe(0)
    expect(heights[2]).toBeGreaterThan(heights[0]!)
    expect(heights[3]).toBe(100)
    const first = bars()[0]!.element
    await wrapper.setProps({ progress: 3.25, reading: '3 km' })
    expect(progress()).toBe('81.25%')
    expect(bars()[0]!.element).toBe(first)
    expect(slider.attributes('aria-valuetext')).toBe('3 km')
    wrapper.unmount()
  })

  it('omits unavailable elevation, bounds the preview and keeps peaks in long rides', async () => {
    const missing = Array.from({ length: 1200 }, () => ({ elevationM: null }))
    const wrapper = mount(RideTimeline, { props: { ...props, points: missing } })
    expect(wrapper.find('.played-bars').exists()).toBe(false)
    expect(wrapper.get('input').attributes('max')).toBe('1199')
    await wrapper.setProps({ points: missing.map((_, i) => ({ elevationM: i === 33 ? 40 : 20 })) })
    const bars = wrapper.findAll<HTMLElement>('.played-bars span')
    expect(bars.length).toBeLessThanOrEqual(120)
    expect(bars.filter(({ element }) => element.style.height === '100%')).toHaveLength(1)
    wrapper.unmount()
  })

  it('forwards pointer and keyboard scrub gestures to the ride clock', async () => {
    const wrapper = mount(RideTimeline, { props })
    const slider = wrapper.get('input')
    await slider.trigger('pointerdown')
    await slider.setValue('2')
    await slider.trigger('pointercancel')
    await slider.trigger('keydown', { key: 'End' })
    await slider.trigger('keyup', { key: 'End' })
    expect(wrapper.emitted('begin')).toEqual([
      [expect.objectContaining({ type: 'pointerdown' })],
      [expect.objectContaining({ key: 'End' })],
    ])
    expect(wrapper.emitted('input')).toEqual([
      [expect.objectContaining({ target: slider.element })],
    ])
    expect(wrapper.emitted('end')).toHaveLength(2)
    wrapper.unmount()
  })
})

import { expect, it } from 'vitest'
import { GLOBE_TRANSITION_MS, localizeRideMap, rideMapInk, rideMapOptions } from '@/utils/rideMap'
import i18n, { loadLocaleMessages } from '@/i18n'

it('updates native map and dock control labels in place when switching languages', async () => {
  const container = document.createElement('div')
  const nav = document.createElement('div')
  container.innerHTML =
    '<canvas class="maplibregl-canvas"></canvas><summary class="maplibregl-ctrl-attrib-button"></summary>'
  nav.innerHTML =
    '<button class="maplibregl-ctrl-zoom-in"></button><button class="maplibregl-ctrl-zoom-out"></button><button class="maplibregl-ctrl-compass"></button>'
  const canvas = container.querySelector('canvas')!
  const buttons = [...nav.children, container.querySelector('summary')!]
  const labels = () => buttons.map((el) => el.getAttribute('aria-label'))
  const { t, locale } = i18n.global
  localizeRideMap(container, nav, t)
  expect(labels().slice(0, 2)).toEqual(['Zoom in', 'Zoom out'])
  await loadLocaleMessages('zh-Hans')
  try {
    locale.value = 'zh-Hans'
    localizeRideMap(container, nav, t)
    expect(labels()).toEqual(['放大', '缩小', '拖动旋转地图，点击朝北', '显示或隐藏地图来源'])
    expect(buttons.map((el) => el.getAttribute('title'))).toEqual(labels())
    expect(canvas.getAttribute('aria-label')).toBe('活动路线地图')
  } finally {
    locale.value = 'en'
  }
})

it('bounds native pan inertia and leaves reduced motion to MapLibre', () => {
  const options = rideMapOptions(() => 0)
  const { maxSpeed, linearity, deceleration } = options.dragPan
  const glideSeconds = maxSpeed / (linearity * deceleration)
  expect(glideSeconds).toBeGreaterThan(0)
  expect(glideSeconds).toBeLessThanOrEqual(0.5)
  expect(options).not.toHaveProperty('reduceMotion')
  expect(GLOBE_TRANSITION_MS).toBeGreaterThanOrEqual(400)
  expect(GLOBE_TRANSITION_MS).toBeLessThanOrEqual(650)
})

it('keeps the route visible over satellite imagery regardless of the app surface', () => {
  expect(rideMapInk('satellite')).toEqual({ streets: false, brand: '#5dcaa5', outline: '#e1f5ee' })
})

import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { expect, it } from 'vitest'

import RideMapLayers from '@/components/map/RideMapLayers.vue'
import HeatmapLayers from '@/features/heatmap/components/HeatmapLayers.vue'
import i18n, { loadLocaleMessages } from '@/i18n'

function mountLayers(presetUrl = '') {
  return mount(HeatmapLayers, {
    attachTo: document.body,
    global: { plugins: [i18n] },
    props: {
      basemap: 'dark',
      terrain: false,
      mode: 'lines3d',
      gallery: true,
      photos: false,
      grid: false,
      presetUrl,
      overlayUrl: '',
      overlayOpacity: 0.6,
      explorer: null,
      height: 1,
      opacity: 0.6,
      radius: 1,
    },
  })
}

it('toggles a configured community layer from its label without entering a tile URL', async () => {
  const preset = location.origin + '/tiles/{z}/{x}/{y}.png'
  const wrapper = mountLayers(preset)
  try {
    await wrapper.get('button[aria-label="Layers"]').trigger('click')
    await flushPromises()
    const menu = new DOMWrapper(document.body).get('[data-slot="popover-content"]')
    expect(menu.find('form').exists()).toBe(false)
    const toggle = menu.get<HTMLInputElement>('input[aria-label="Community heatmap"]')
    expect(toggle.element.checked).toBe(false)
    await menu
      .findAll('label')
      .find((label) => label.text() === 'Community heatmap')!
      .trigger('click')
    expect(wrapper.emitted('update:overlayUrl')).toEqual([[preset]])
    await wrapper.setProps({ overlayUrl: preset })
    expect(menu.find('input[aria-label="Community opacity"]').exists()).toBe(true)
    await toggle.setValue(false)
    expect(wrapper.emitted('update:overlayUrl')).toEqual([[preset], ['']])
  } finally {
    wrapper.unmount()
  }
})

it('returns to a disabled preset when a custom source is cleared', async () => {
  const preset = location.origin + '/tiles/{z}/{x}/{y}.png'
  const wrapper = mountLayers(preset)
  try {
    await wrapper.setProps({ overlayUrl: preset })
    await wrapper.get('button[aria-label="Layers"]').trigger('click')
    await flushPromises()
    const menu = new DOMWrapper(document.body).get('[data-slot="popover-content"]')
    await menu.get('button[aria-label="XYZ tile URL"]').trigger('click')
    const custom = 'https://example.org/{z}/{x}/{y}.png'
    await menu.get('form input').setValue(custom)
    await menu.get('form').trigger('submit')
    await wrapper.setProps({ overlayUrl: custom })
    await menu.get('button[aria-expanded="false"]').trigger('click')
    await menu
      .findAll('form button')
      .find((button) => button.text() === 'Clear')!
      .trigger('click')
    await wrapper.setProps({ overlayUrl: '' })
    const toggle = menu.get<HTMLInputElement>('input[aria-label="Community heatmap"]')
    expect(toggle.element.checked).toBe(false)
    await toggle.setValue(true)
    expect(wrapper.emitted('update:overlayUrl')).toEqual([[custom], [''], [preset]])
  } finally {
    wrapper.unmount()
  }
})

it('keeps a blocked tile address editable and applies the corrected source', async () => {
  const policy = document.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "connect-src 'self' https://*.openstreetmap.org"
  document.head.append(policy)
  const wrapper = mountLayers()
  try {
    await wrapper.get('button[aria-label="Layers"]').trigger('click')
    await flushPromises()
    const menu = new DOMWrapper(document.body).get('[data-slot="popover-content"]')
    await menu.get('button[aria-expanded="false"]').trigger('click')
    const blocked = 'https://tiles.example.org/{z}/{x}/{y}.png'
    await menu.get('form input').setValue(blocked)
    await menu.get('form').trigger('submit')
    expect(wrapper.emitted('update:overlayUrl')).toBeUndefined()
    expect(menu.get<HTMLInputElement>('form input').element.value).toBe(blocked)
    expect(menu.get('form input').attributes('aria-invalid')).toBe('true')
    expect(menu.get('[role="alert"]').text()).toContain('CSP_ADDITIONAL_CONNECT_SRC')

    const allowed = 'https://tiles.openstreetmap.org/{z}/{x}/{y}.png'
    await menu.get('form input').setValue(allowed)
    expect(menu.find('[role="alert"]').exists()).toBe(false)
    await menu.get('form').trigger('submit')
    expect(wrapper.emitted('update:overlayUrl')).toEqual([[allowed]])
    expect(menu.find('form').exists()).toBe(false)
  } finally {
    wrapper.unmount()
    policy.remove()
  }
})

it('adds heatmap controls to the common layers menu and forwards each change', async () => {
  const wrapper = mountLayers()
  try {
    expect(wrapper.findComponent(RideMapLayers).exists()).toBe(true)
    await wrapper.get('button[aria-label="Layers"]').trigger('click')
    await flushPromises()
    const menu = new DOMWrapper(document.body).get('[data-slot="popover-content"]')
    expect(menu.attributes('aria-label')).toBe('Layers')
    const choices = menu.findAll('[role="group"] button')
    expect(choices.map((button) => button.text())).toEqual(['Satellite', 'Standard', 'Dark'])
    expect(choices[2]!.attributes('aria-pressed')).toBe('true')
    await choices[1]!.trigger('click')
    expect(wrapper.emitted('update:basemap')).toEqual([['osm']])
    const toggles = menu.findAll('[role="switch"]')
    expect(toggles).toHaveLength(3)
    await toggles[0]!.setValue(true)
    expect(wrapper.emitted('update:terrain')).toEqual([[true]])
    await toggles[1]!.setValue(true)
    expect(wrapper.emitted('update:grid')).toEqual([[true]])
    expect(toggles[2]!.attributes('disabled')).toBeDefined()
    await menu.get('input[aria-label="Opacity"]').setValue('0.35')
    expect(wrapper.emitted('update:opacity')).toEqual([[0.35]])
    await menu.get('button[aria-expanded="false"]').trigger('click')
    expect(menu.get('button[type="submit"]').attributes('disabled')).toBeDefined()
    const address = menu.get('form input')
    await address.setValue('https://{x}.example.org/{z}/{y}')
    await menu.get('form').trigger('submit')
    expect(menu.get('[role="alert"]').text()).toContain('XYZ')
    expect(wrapper.emitted('update:overlayUrl')).toBeUndefined()
    const path = '/rides/{z}/{x}/{y}@2x.png'
    await address.setValue(path)
    await menu.get('form').trigger('submit')
    const toggle = menu.get('input[aria-label="Community heatmap"]')
    await menu.get('input[aria-label="Community opacity"]').setValue('0.45')
    expect(wrapper.emitted('update:overlayOpacity')).toEqual([[0.45]])
    expect(wrapper.emitted('update:opacity')).toEqual([[0.35]])
    await toggle.setValue(false)
    await toggle.setValue(true)
    expect(wrapper.emitted('update:overlayUrl')).toEqual([
      [location.origin + path],
      [''],
      [location.origin + path],
    ])
  } finally {
    wrapper.unmount()
  }
})

it('lets a single ride use just the shared controls and react to language and layer changes', async () => {
  const wrapper = mount(RideMapLayers, {
    attachTo: document.body,
    global: { plugins: [i18n] },
    props: { basemap: 'satellite', terrain: false },
  })
  const original = i18n.global.locale.value
  try {
    await wrapper.get('button[aria-label="Layers"]').trigger('click')
    await flushPromises()
    const menu = new DOMWrapper(document.body).get('[data-slot="popover-content"]')
    expect(menu.findAll('[role="switch"]')).toHaveLength(1)
    expect(menu.findAll('input[type="range"]')).toHaveLength(0)
    expect(menu.findAll('img')).toHaveLength(3)
    expect(menu.get('[aria-pressed="true"]').text()).toBe('Satellite')
    await loadLocaleMessages('zh-Hans')
    i18n.global.locale.value = 'zh-Hans'
    await wrapper.setProps({ basemap: 'dark', terrain: true })
    expect(wrapper.get('button').attributes('aria-label')).toBe('图层')
    expect(menu.attributes('aria-label')).toBe('图层')
    expect(menu.get('[aria-pressed="true"]').text()).toBe('暗黑')
    expect(menu.text()).toContain('3D 地形')
    expect(menu.get<HTMLInputElement>('input[role="switch"]').element.checked).toBe(true)
  } finally {
    wrapper.unmount()
    i18n.global.locale.value = original
  }
})

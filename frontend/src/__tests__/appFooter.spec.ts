import { describe, expect, it } from 'vitest'

import { mount } from '@vue/test-utils'

import i18n from '@/i18n'
import AppFooter from '@/components/layout/AppFooter.vue'

function mountFooter() {
  return mount(AppFooter, { global: { plugins: [i18n] } })
}

describe('AppFooter', () => {
  it('displays the VeloTrace brand name and 2026 copyright', () => {
    const text = mountFooter().text()

    expect(text).toContain('VeloTrace')
    expect(text).toContain('© 2026 VeloTrace')
  })

  it('links only to the VeloTrace source code and license', () => {
    const wrapper = mountFooter()
    const hrefs = wrapper
      .get('nav[aria-label="Project"]')
      .findAll('a')
      .map((link) => link.attributes('href'))

    expect(hrefs).toEqual([
      'https://github.com/mihulejiang/velotrace',
      'https://github.com/mihulejiang/velotrace/blob/main/LICENSE',
    ])
    expect(wrapper.find('nav[aria-label="Community"]').exists()).toBe(false)
    expect(wrapper.html()).not.toContain('endurain')
  })

  it('opens every footer link in a new tab without leaking the opener', () => {
    for (const link of mountFooter().findAll('a')) {
      expect(link.attributes('target')).toBe('_blank')
      expect(link.attributes('rel')).toBe('noopener noreferrer')
    }
  })
})

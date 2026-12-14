import { flushPromises, mount } from '@vue/test-utils'
import { computed, defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'

import { useRouteQueryReplacement } from '@/composables/useRouteQuery'

function setup() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['summary', 'training'].map((name) => ({
      name,
      path: '/' + name,
      component: { render: () => null },
    })),
  })
  const viewType = ref('year')
  const page = defineComponent({
    setup() {
      useRouteQueryReplacement(computed(() => ({ viewType: viewType.value })))
      return () => h('section')
    },
  })
  return { router, page, viewType }
}

describe('useRouteQueryReplacement', () => {
  it('writes the shown state back when a link reopens the same page without it', async () => {
    const { router, page } = setup()
    await router.push('/summary?viewType=year')
    const wrapper = mount(page, { global: { plugins: [router] } })
    await flushPromises()

    await router.push('/summary')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/summary?viewType=year')
    wrapper.unmount()
  })

  it('leaves the query of another page alone while the old page is still mounted', async () => {
    const { router, page } = setup()
    await router.push('/summary?viewType=year')
    const wrapper = mount(page, { global: { plugins: [router] } })
    await flushPromises()

    await router.push('/training?window=180')
    await flushPromises()

    expect(router.currentRoute.value.fullPath).toBe('/training?window=180')
    wrapper.unmount()
  })
})

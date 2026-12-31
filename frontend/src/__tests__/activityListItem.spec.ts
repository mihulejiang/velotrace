import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, RouterLinkStub } from '@vue/test-utils'

import i18n from '@/i18n'
import ActivityListItem from '@/features/activities/components/ActivityListItem.vue'
import {
  ACTIVITY_METRIC_COLUMNS,
  ACTIVITY_EXTRA_COLUMNS,
} from '@/features/activities/utils/activityListColumns'
import { makeActivitySummary } from './fixtures/activity'

/** Stands in for the network-backed preview; renders its fallback slot. */
const RoutePreviewStub = defineComponent({
  name: 'ActivityRoutePreview',
  props: { activityId: String, variant: String },
  setup(_, { slots }) {
    return () => h('div', { 'data-test': 'route-preview' }, slots.default?.())
  },
})

function mountItem() {
  return mount(ActivityListItem, {
    props: {
      activity: makeActivitySummary({ mapThumbnailUrl: null }),
      units: 'metric',
      columns: ACTIVITY_METRIC_COLUMNS,
    },
    global: {
      plugins: [i18n],
      stubs: { RouterLink: RouterLinkStub, ActivityRoutePreview: RoutePreviewStub },
    },
  })
}

describe('ActivityListItem', () => {
  it('labels excluded rides even when the list includes both statuses', async () => {
    const wrapper = mountItem()
    const label = i18n.global.t('activities.hidden')
    expect(wrapper.text()).not.toContain(label)
    await wrapper.setProps({ activity: makeActivitySummary({ isHidden: true }) })
    expect(wrapper.text()).toContain(label)
  })

  it.each([null, 0])(
    'opens from the entire row and shows elapsed time when timer is %s',
    async (timer) => {
      const wrapper = mountItem()
      await wrapper.setProps({
        activity: makeActivitySummary({ totalTimerTime: timer, totalElapsedTime: 3600 }),
      })
      const link = wrapper.getComponent(RouterLinkStub)
      expect(link.text()).toBe(makeActivitySummary().name)
      expect(link.classes()).toContain('after:inset-0')
      expect(wrapper.classes()).toContain('relative')
      expect(wrapper.get('p.sm\\:hidden').text()).toContain('1:00:00')
      expect(wrapper.findAll('p.text-metric').map((p) => p.text())).toContain('1:00:00')
    },
  )

  it('shows a thumbnail-sized route preview for the activity', () => {
    const wrapper = mountItem()
    const preview = wrapper.findComponent(RoutePreviewStub)
    expect(preview.exists()).toBe(true)
    expect(preview.props('variant')).toBe('thumb')
    expect(preview.props('activityId')).toBe(wrapper.props('activity').id)
  })

  it('keeps each narrow-screen metric together without truncating the speed or sorted column', async () => {
    const wrapper = mountItem()
    await wrapper.setProps({
      activity: makeActivitySummary({ activityType: 'ride', calories: 570 }),
      columns: [...ACTIVITY_METRIC_COLUMNS, ACTIVITY_EXTRA_COLUMNS.calories],
    })
    const metrics = wrapper.get('p.sm\\:hidden')
    expect(metrics.classes()).not.toContain('truncate')
    expect(metrics.get('span:last-child').text()).toContain('570')
  })

  it('passes the activity type icon as the fallback until a route arrives', () => {
    expect(mountItem().get('[data-test="route-preview"]').find('svg').exists()).toBe(true)
  })
})

import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount, RouterLinkStub } from '@vue/test-utils'

import i18n from '@/i18n'
import ActivityListItem from '@/features/activities/components/ActivityListItem.vue'
import { ACTIVITY_METRIC_COLUMNS } from '@/features/activities/utils/activityListColumns'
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
  it('shows a thumbnail-sized route preview for the activity', () => {
    const wrapper = mountItem()
    const preview = wrapper.findComponent(RoutePreviewStub)
    expect(preview.exists()).toBe(true)
    expect(preview.props('variant')).toBe('thumb')
    expect(preview.props('activityId')).toBe(wrapper.props('activity').id)
  })

  it('passes the activity type icon as the fallback until a route arrives', () => {
    expect(mountItem().get('[data-test="route-preview"]').find('svg').exists()).toBe(true)
  })
})

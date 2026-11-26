import { describe, expect, it } from 'vitest'
import { mount, RouterLinkStub } from '@vue/test-utils'

import i18n from '@/i18n'
import ActivityListItem from '@/features/activities/components/ActivityListItem.vue'
import { ACTIVITY_METRIC_COLUMNS } from '@/features/activities/utils/activityListColumns'
import { makeActivitySummary } from './fixtures/activity'

function mountItem(mapThumbnailUrl: string | null) {
  return mount(ActivityListItem, {
    props: {
      activity: makeActivitySummary({ mapThumbnailUrl }),
      units: 'metric',
      columns: ACTIVITY_METRIC_COLUMNS,
    },
    global: { plugins: [i18n], stubs: { RouterLink: RouterLinkStub } },
  })
}

describe('ActivityListItem', () => {
  it('shows the route map thumbnail when the activity has one', () => {
    const img = mountItem('/api/v1/activities/1/thumbnail?t=abc').find('img')
    expect(img.exists()).toBe(true)
    expect(img.attributes('src')).toBe('/api/v1/activities/1/thumbnail?t=abc')
  })

  it('falls back to the activity type icon without a thumbnail', () => {
    expect(mountItem(null).find('img').exists()).toBe(false)
  })
})

import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { nextTick } from 'vue'

import ActivityGradeCard from '@/features/activities/components/ActivityGradeCard.vue'
import i18n, { loadLocaleMessages } from '@/i18n'

const summary = {
  maxGradePct: 6,
  minGradePct: -3,
  avgClimbGradePct: 4,
  climbDistanceM: 1000,
  flatDistanceM: 154500,
  descentDistanceM: 0,
  climbSharePct: 1,
  flatSharePct: 99,
  descentSharePct: 0,
}

it('keeps long distances separate from percentages in each grade column', () => {
  const wrapper = mount(ActivityGradeCard, {
    props: { summary, units: 'metric' },
    global: { plugins: [i18n] },
  })
  expect(
    wrapper.findAll('dl > div').map((column) => column.findAll('dt, dd').map((el) => el.text())),
  ).toEqual([
    ['Climb', '1%', '1.0 km'],
    ['Flat', '99%', '154.5 km'],
    ['Descent', '0%', '0.0 km'],
  ])
  wrapper.unmount()
})

it('updates the grade legend when switching language and distance units in place', async () => {
  await loadLocaleMessages('zh-Hans')
  const wrapper = mount(ActivityGradeCard, {
    props: { summary, units: 'metric' },
    global: { plugins: [i18n] },
  })
  try {
    i18n.global.locale.value = 'zh-Hans'
    await nextTick()
    expect(wrapper.text()).toContain('154.5 公里')
    await wrapper.setProps({ units: 'imperial' })
    expect(wrapper.text()).toContain('96.0 英里')
    i18n.global.locale.value = 'en'
    await nextTick()
    expect(wrapper.text()).toContain('96.0 mi')
  } finally {
    i18n.global.locale.value = 'en'
    wrapper.unmount()
  }
})

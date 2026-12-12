import { QueryClient, VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount, RouterLinkStub } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import PersonalRecordsCard from '@/features/training/components/PersonalRecordsCard.vue'
import PowerCurveCard from '@/features/training/components/PowerCurveCard.vue'
import TrainingView from '@/features/training/views/TrainingView.vue'
import { windowStart } from '@/features/training/utils/trainingWindow'
import i18n from '@/i18n'
import { apiFetch } from '@/services/http'
import type { Schemas } from '@/types'

vi.mock('@/services/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/http')>()),
  apiFetch: vi.fn<typeof apiFetch>(),
}))
vi.mock('@/features/activities/composables/useActivityDetail', () => ({
  useDisplayUnits: () => 'metric',
}))

enableAutoUnmount(afterEach)

const { t } = i18n.global
const sample: Schemas['TrainingLoadResponse'] = {
  start_date: '2026-12-01',
  end_date: '2026-12-02',
  ftp_watts: 245,
  max_heart_rate_bpm: 190,
  resting_heart_rate_bpm: 60,
  has_measured_resting_heart_rate: false,
  rides_without_load: 0,
  days: [
    { date: '2026-12-01', load: 84, fitness: 23, fatigue: 41, form: -9 },
    { date: '2026-12-02', load: 0, fitness: 22.5, fatigue: 35.1, form: -18 },
  ],
  rides: [
    { activity_id: '1', date: '2026-12-01', load: 84, intensity_factor: 0.85, source: 'power' },
  ],
}

function mountTraining(
  load: Schemas['TrainingLoadResponse'] = sample,
  failOnce = false,
  power: Schemas['PowerCurvePoint'][] = [],
) {
  vi.mocked(apiFetch)
    .mockReset()
    .mockImplementation(async (path) => {
      if (path.startsWith('/activities/summaries/training-load')) {
        if (failOnce) {
          failOnce = false
          throw new Error('Load failed')
        }
        return load
      }
      if (path === '/activities/summaries/personal-records') return {}
      if (path.startsWith('/activities/power-curve'))
        return { end_date: sample.end_date, points: power, rides_with_power: power.length }
      throw new Error(path)
    })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return mount(TrainingView, {
    global: {
      plugins: [i18n, [VueQueryPlugin, { queryClient }]],
      stubs: { RouterLink: RouterLinkStub },
    },
  })
}

describe('TrainingView', () => {
  it('leads with form and weekly load, with the calculation and reference values folded away', async () => {
    const view = mountTraining()
    expect(view.find('[aria-busy="true"]').exists()).toBe(true)
    await flushPromises()
    expect(view.findAll('h1').map((title) => title.text())).toEqual([t('training.title')])
    expect(view.get('dt').text()).toBe(t('training.load.form'))
    expect(view.get('dd').text()).toContain(t('training.load.zone.productive'))
    expect(view.get('dl').text()).toContain('84')
    const details = view.get('details')
    expect(details.attributes('open')).toBeUndefined()
    expect(details.text()).toContain(t('training.load.explain'))
    expect(details.text()).toContain(t('training.load.zoneHint'))
    expect(details.text()).toContain('245 W')
    expect(details.text()).toContain(t('training.load.currentFtpNote'))
    const ride = view.getComponent(RouterLinkStub)
    expect(ride.props('to')).toEqual({ name: 'activity', params: { id: '1' } })
    expect(ride.text()).toContain('0.85')
  })

  it('keeps a tapped day readable, allows keyboard navigation and resets on range changes', async () => {
    const view = mountTraining()
    await flushPromises()
    const chart = view.get('[role="slider"]')
    vi.spyOn(chart.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 0, 200, 120))
    expect(chart.attributes('aria-valuetext')).toContain('22.5')
    await chart.trigger('pointerdown', { pointerType: 'touch', clientX: 30 })
    await chart.trigger('pointerleave', { pointerType: 'touch' })
    expect(chart.attributes('aria-valuetext')).toContain('84')
    await chart.trigger('keydown', { key: 'ArrowRight' })
    expect(chart.attributes('aria-valuetext')).toContain('22.5')
    await chart.trigger('keydown', { key: 'Home' })
    expect(chart.attributes('aria-valuetext')).toContain('84')
    await view.get('header [role="group"]').findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/summaries/training-load?start_date=${windowStart(180)}`,
      expect.anything(),
    )
    expect(view.get('[role="slider"]').attributes('aria-valuetext')).toContain('22.5')
  })

  it('retains the charts while their next ranges load, marking the previous data busy', async () => {
    const view = mountTraining(sample, false, [
      { activity_id: '2', date: sample.end_date, duration_seconds: 60, watts: 310 },
    ])
    await flushPromises()
    let resolveLoad!: (data: Schemas['TrainingLoadResponse']) => void
    let resolveCurve!: (data: Schemas['PowerCurveResponse']) => void
    vi.mocked(apiFetch)
      .mockReturnValueOnce(new Promise((resolve) => (resolveLoad = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (resolveCurve = resolve)))
    const ranges = view.findAll('[role="group"]')
    await ranges[0]!.findAll('button')[1]!.trigger('click')
    await ranges[1]!.findAll('button')[1]!.trigger('click')
    expect(view.find('[aria-busy="true"] [role="slider"]').exists()).toBe(true)
    expect(view.find('[aria-busy="true"] table').exists()).toBe(true)
    resolveLoad({ ...sample, days: [], rides: [] })
    resolveCurve({ end_date: sample.end_date, rides_with_power: 0, points: [] })
    await flushPromises()
    expect(view.find('[aria-busy="true"]').exists()).toBe(false)
    expect(view.text()).toContain(t('training.load.empty'))
    expect(view.text()).toContain(t('training.curve.empty'))
  })

  it('links the full record to the ride and keeps power filters independent of the load range', async () => {
    const view = mountTraining(sample, false, [
      { activity_id: '2', date: sample.end_date, duration_seconds: 60, watts: 310 },
    ])
    await flushPromises()
    const recordLink = view.getComponent(PersonalRecordsCard).getComponent(RouterLinkStub)
    const curveLink = view.getComponent(PowerCurveCard).getComponent(RouterLinkStub)
    expect(recordLink.props('to')).toEqual({ name: 'activity', params: { id: '2' } })
    expect(curveLink.props('to')).toEqual(recordLink.props('to'))
    expect(recordLink.text()).toContain('310 W')
    expect(curveLink.text()).toContain(t('training.curve.ride'))
    const curve = view.get(`[role="group"][aria-label="${t('training.curve.window')}"]`)
    await curve.findAll('button')[1]!.trigger('click')
    await flushPromises()
    expect(apiFetch).toHaveBeenCalledWith(
      `/activities/power-curve?start_date=${windowStart(365)}`,
      expect.anything(),
    )
    expect(view.get('header [aria-pressed="true"]').text()).toBe(t('training.window.days90'))
  })

  it('shows missing data and a profile action without assigning a zone to an empty history', async () => {
    const view = mountTraining({
      ...sample,
      days: [{ date: sample.end_date, load: 0, fitness: 0, fatigue: 0, form: 0 }],
      rides: [],
      rides_without_load: 2,
      ftp_watts: null,
    })
    await flushPromises()
    expect(view.text()).toContain(t('training.load.empty'))
    expect(view.text()).not.toContain(t('training.load.zone.neutral'))
    expect(view.text()).toContain(t('training.load.withoutLoad', { n: 2 }, 2))
    expect(view.getComponent(RouterLinkStub).props('to')).toEqual({ name: 'settings-profile' })
    expect(view.text()).toContain(t('training.records.empty'))
    expect(view.text()).toContain(t('training.curve.empty'))
  })

  it('retries a failed request and retains trends carried over from before the selected window', async () => {
    const view = mountTraining(
      {
        ...sample,
        days: [{ date: sample.end_date, load: 0, fitness: 13, fatigue: 0, form: 14 }],
        rides: [],
      },
      true,
    )
    await flushPromises()
    await view.get('[role="alert"] button').trigger('click')
    await flushPromises()
    expect(view.find('[role="alert"]').exists()).toBe(false)
    expect(view.get('dd').text()).toContain(t('training.load.zone.fresh'))
  })
})
